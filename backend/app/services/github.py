"""GitHub 저장소 주소 검사와 읽기 (TRD 7.2, 7.3, 3단계 계약 7장).

사용자가 준 주소로는 요청하지 않는다. 소유자와 저장소 이름만 뽑아 `API` 주소를 새로 만든다.
응답 본문, 저장소 이름, 라이브러리의 오류 문구는 로그와 예외에 넣지 않는다.
"""

import codecs
import json
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, Never
from urllib.parse import quote, urlsplit

import httpx
from pydantic import SecretStr

from app.models import utcnow
from app.services.outbound import OvertimeError, Trace, run_within

type GithubCode = Literal[
    "GITHUB_REPO_NOT_FOUND",
    "GITHUB_TOKEN_INVALID",
    "GITHUB_RATE_LIMITED",
    "GITHUB_FORBIDDEN",
    "GITHUB_UNAVAILABLE",
]

# 회원에게 그대로 보여 주는 문구 (3단계 계약 5.4). 자동 정리와 저장소 변경 확인이 함께 쓴다.
MESSAGES: dict[GithubCode, str] = {
    "GITHUB_REPO_NOT_FOUND": "저장소가 없거나 볼 권한이 없습니다.",
    "GITHUB_TOKEN_INVALID": (
        "등록한 GitHub 토큰을 쓸 수 없습니다. 내 설정에서 토큰을 다시 등록해 주세요."
    ),
    "GITHUB_RATE_LIMITED": "GitHub 호출 한도를 넘었습니다.",
    "GITHUB_FORBIDDEN": "GitHub가 이 저장소를 읽는 것을 허용하지 않았습니다.",
    "GITHUB_UNAVAILABLE": "GitHub에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.",
}

API = "https://api.github.com"
JSON_TYPE = "application/vnd.github+json"
RAW_TYPE = "application/vnd.github.raw+json"
CONNECT_SECONDS = 5
TOTAL_SECONDS: float = 20  # DNS 조회, 연결, 리디렉션을 포함한 한 번의 시도
RETRY_SECONDS: float = 1
MAX_REDIRECTS = 3
MAX_TEXT_BYTES = 1024 * 1024
MAX_JSON_BYTES = 8 * 1024 * 1024
MAX_DEPENDENCY_FILES = 3
DEFAULT_WAIT = timedelta(seconds=60)
MAX_WAIT = timedelta(days=1)  # 이보다 긴 대기 시간은 틀린 값으로 본다.
DEPENDENCY_FILES = {
    "package.json",
    "pyproject.toml",
    "requirements.txt",
    "Cargo.toml",
    "go.mod",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    "pubspec.yaml",
}

_OWNER = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})")
_REPO = re.compile(r"[A-Za-z0-9._-]{1,100}")
_SHA = re.compile(r"[0-9a-f]{40,64}")
_ETAG = re.compile(r"[\x21-\x7e]{1,200}")
_SURROGATE = re.compile(r"[\ud800-\udfff]")


class GithubError(Exception):
    """작업을 `failed`로 끝낼 오류. `retry_at`은 `GITHUB_RATE_LIMITED`에만 있다."""

    def __init__(self, code: GithubCode, retry_at: datetime | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.retry_at = retry_at


# 비공개 저장소는 이름도 정보이므로 아래 자료의 repr에는 값을 넣지 않는다.
@dataclass(frozen=True, repr=False)
class Repository:
    """저장소 기본 정보. 이름이 바뀐 저장소이면 `owner`와 `name`은 새 이름이다."""

    owner: str
    name: str
    is_private: bool
    description: str | None
    homepage: str | None
    topics: tuple[str, ...]
    default_branch: str | None

    @property
    def github_url(self) -> str:
        return f"https://github.com/{self.owner}/{self.name}"


@dataclass(frozen=True, repr=False)
class DependencyFile:
    path: str
    content: str


@dataclass(frozen=True, repr=False)
class RepositoryContents:
    """읽지 못했거나 없는 정보는 `None` 또는 빈 튜플이다. 모두 신뢰하지 않는 입력이다."""

    languages: tuple[str, ...]  # 많이 쓴 순서
    readme: str | None
    release_tag: str | None
    tree: tuple[str, ...]  # 모든 단계의 경로. 폴더는 `/`로 끝난다.
    dependency_files: tuple[DependencyFile, ...]
    head_sha: str | None = None  # 폴더 구조의 커밋(또는 트리) SHA


@dataclass(frozen=True, repr=False)
class Head:
    """기본 브랜치의 최근 커밋. 커밋이 없는 저장소이면 `commit_sha`가 빈 글자다."""

    commit_sha: str
    tree_sha: str | None = None
    etag: str | None = None


def parse_github_url(raw: str) -> tuple[str, str]:
    """GitHub 저장소 주소에서 (owner, repo)를 뽑는다. 아니면 ValueError."""
    try:
        parts = urlsplit(raw.strip())
        port = parts.port
    except ValueError as exc:
        raise ValueError("GITHUB_URL_INVALID") from exc
    if (
        parts.scheme != "https"
        or parts.hostname not in {"github.com", "www.github.com"}
        or port not in {None, 443}
        or parts.username is not None
    ):
        raise ValueError("GITHUB_URL_INVALID")
    segments = [s for s in parts.path.split("/") if s]
    if len(segments) < 2:
        raise ValueError("GITHUB_URL_INVALID")
    owner, repo = segments[0], segments[1].removesuffix(".git")
    if not _OWNER.fullmatch(owner) or not _REPO.fullmatch(repo) or repo in {".", ".."}:
        raise ValueError("GITHUB_URL_INVALID")
    return owner, repo


def read_repository(github_url: str, token: SecretStr | None) -> Repository:
    """기본 정보만 읽는다. 저장소를 읽지 못하면 `GithubError`를 던진다.

    GitHub 저장소 주소가 아니면 아무 요청도 하지 않고 `ValueError`를 던진다. `token`은 작업을
    요청한 본인의 것이다(G-7). 오래 걸리므로 DB 연결을 돌려준 뒤에 부른다.
    """
    owner, repo = parse_github_url(github_url)
    return _get(f"/repos/{owner}/{repo}", token, _repository)


def read_contents(
    repository: Repository, token: SecretStr | None, *, consented: bool
) -> RepositoryContents | None:
    """나머지 정보를 읽는다. 비공개이고 동의가 없으면 아무 요청도 하지 않고 `None`을 준다(G-8).

    일부를 읽지 못하면 그 정보만 비운다. 토큰 오류와 호출 한도 초과만 `GithubError`로 던진다.
    """
    if repository.is_private and not consented:
        return None
    base = f"/repos/{repository.owner}/{repository.name}"
    # 커밋을 먼저 읽는다. 나중에 읽으면 그사이 생긴 커밋을 정리한 것으로 잘못 안다 (R-5).
    tree = None
    if branch := _quote_path(repository.default_branch or ""):
        tree = _optional(f"{base}/git/trees/{branch}?recursive=1", token, _tree)
    entries = tree.entries if tree else []
    languages = _optional(f"{base}/languages", token, _languages)
    readme = _optional(f"{base}/readme", token, _readme, RAW_TYPE, MAX_TEXT_BYTES)
    release_tag = _optional(f"{base}/releases/latest", token, _release_tag)
    files = []
    for path in _dependency_paths(entries):
        url_path = f"{base}/contents/{_quote_path(path)}"
        content = _optional(url_path, token, _whole_text, RAW_TYPE, MAX_TEXT_BYTES)
        if content is not None:
            files.append(DependencyFile(path, content))
    return RepositoryContents(
        languages=languages or (),
        readme=readme,
        release_tag=release_tag,
        tree=tuple(entry.path + "/" * entry.is_folder for entry in entries),
        dependency_files=tuple(files),
        head_sha=tree.sha if tree else None,
    )


def read_head(
    github_url: str,
    token: SecretStr | None,
    *,
    etag: str | None,
    before_request: Callable[[], None],
) -> Head | None:
    """최근 커밋의 번호만 읽는다. `etag`를 받은 뒤로 바뀌지 않았으면 `None`이다 (6단계 계약 5.4).

    커밋 글과 작성자는 꺼내지 않는다. `before_request`는 다시 시도와 리디렉션을 포함해 요청을 보내기
    직전마다 부르고, 예외를 던지면 보내지 않는다. 다른 스레드에서 부른다.
    """
    owner, repo = parse_github_url(github_url)
    options = _Options(etag=etag, before_request=before_request, accepted=(200, 304, 409))
    return _get(f"/repos/{owner}/{repo}/commits?per_page=1", token, _head, options=options)


def _quote_path(path: str) -> str | None:
    """조각마다 인코딩한다. 다른 API 주소가 될 수 있는 경로면 None이다.

    httpx는 `.`과 `..` 조각을 풀어 버린다. 조작한 폴더 구조의 `../../다른-저장소/...`를 그대로
    쓰면 회원의 토큰으로 동의하지 않은 저장소를 읽게 된다.
    """
    segments = path.split("/")
    if any(segment in ("", ".", "..") for segment in segments):
        return None
    return "/".join(quote(segment, safe="") for segment in segments)


# --- 응답 읽기 ---


class _UnreadableError(Exception):
    """연결 실패, 시간 초과, 5xx, 형식이 틀린 응답. 한 번 더 해 본다."""


@dataclass(frozen=True, repr=False)
class _Reply:
    status: int
    headers: httpx.Headers
    content: bytes = b""
    is_cut: bool = False  # 크기 제한을 넘어 앞부분만 받았다.


@dataclass(frozen=True, repr=False)
class _Entry:
    path: str
    is_folder: bool
    is_file: bool
    size: int


@dataclass(frozen=True, repr=False)
class _Tree:
    sha: str | None
    entries: list[_Entry]


@dataclass(frozen=True, repr=False)
class _Options:
    etag: str | None = None
    before_request: Callable[[], None] = lambda: None
    accepted: tuple[int, ...] = (200,)  # 오류로 보지 않고 `parse`에 넘길 상태 코드


_DEFAULT = _Options()


def _json(reply: _Reply) -> Any:
    if reply.is_cut:
        raise GithubError("GITHUB_UNAVAILABLE")  # 다시 받아도 크기는 같다.
    try:
        return json.loads(reply.content)
    except ValueError, RecursionError:
        raise _UnreadableError from None


def _object(reply: _Reply) -> dict[str, Any]:
    value = _json(reply)
    if not isinstance(value, dict):
        raise _UnreadableError
    return value


def _string(value: object) -> str | None:
    """빈 값이면 None. JSON에 든 반쪽 글자(서로게이트)는 UTF-8로 쓸 수 없어 바꾼다."""
    return _SURROGATE.sub("\ufffd", value) or None if isinstance(value, str) else None


def _readme(reply: _Reply) -> str:
    """길면 앞부분만 쓴다. 잘린 곳의 반쪽 글자는 버린다."""
    decoder = codecs.getincrementaldecoder("utf-8")("replace")
    return decoder.decode(reply.content, final=not reply.is_cut)


def _whole_text(reply: _Reply) -> str:
    if reply.is_cut:
        raise GithubError("GITHUB_UNAVAILABLE")
    return reply.content.decode("utf-8", "replace")


def _repository(reply: _Reply) -> Repository:
    data = _object(reply)
    owner, _, name = (_string(data.get("full_name")) or "").partition("/")
    is_private = data.get("private")
    if (
        not _OWNER.fullmatch(owner)
        or not _REPO.fullmatch(name)
        or name in {".", ".."}
        or not isinstance(is_private, bool)  # 모르면 공개로 보지 않는다.
    ):
        raise _UnreadableError
    topics = data.get("topics")
    return Repository(
        owner=owner,
        name=name,
        is_private=is_private,
        description=_string(data.get("description")),
        homepage=_string(data.get("homepage")),
        topics=tuple(filter(None, map(_string, topics))) if isinstance(topics, list) else (),
        default_branch=_string(data.get("default_branch")),
    )


def _languages(reply: _Reply) -> tuple[str, ...]:
    sizes = {
        name: size
        for key, size in _object(reply).items()
        if isinstance(size, int) and (name := _string(key))
    }
    return tuple(sorted(sizes, key=lambda name: -sizes[name]))


def _release_tag(reply: _Reply) -> str | None:
    return _string(_object(reply).get("tag_name"))


def _sha(value: object) -> str | None:
    return value if isinstance(value, str) and _SHA.fullmatch(value) else None


def _head(reply: _Reply) -> Head | None:
    if reply.status == 304:
        return None
    if reply.status == 409:  # 빈 저장소
        return Head("")
    commits = _json(reply)
    if commits == []:
        return Head("")
    try:
        commit_sha = _sha(commits[0]["sha"])
        tree_sha = _sha(commits[0]["commit"]["tree"]["sha"])
    except KeyError, IndexError, TypeError:
        raise _UnreadableError from None
    if not commit_sha:
        raise _UnreadableError
    etag = reply.headers.get("etag", "")
    return Head(commit_sha, tree_sha, etag if _ETAG.fullmatch(etag) else None)


def _tree(reply: _Reply) -> _Tree:
    data = _object(reply)
    items = data.get("tree")
    if not isinstance(items, list):
        raise _UnreadableError
    entries = []
    for item in items:
        if isinstance(item, dict) and (path := _string(item.get("path"))):
            size = item.get("size")
            entry = _Entry(
                path,
                is_folder=item.get("type") == "tree",
                # 심볼릭 링크(120000)와 서브모듈(160000)은 일반 파일이 아니다.
                is_file=item.get("mode") in ("100644", "100755"),
                size=size if isinstance(size, int) else 0,
            )
            entries.append(entry)
    return _Tree(_sha(data.get("sha")), entries)


def _dependency_paths(entries: list[_Entry]) -> list[str]:
    """얕은 경로부터, 같은 깊이면 글자 순으로 고른다."""
    paths = [
        entry.path
        for entry in entries
        if entry.is_file
        and entry.size <= MAX_TEXT_BYTES
        and (
            (name := entry.path.rpartition("/")[2]) in DEPENDENCY_FILES or name.endswith(".csproj")
        )
        and _quote_path(entry.path)
    ]
    return sorted(paths, key=lambda path: (path.count("/"), path))[:MAX_DEPENDENCY_FILES]


# --- 요청 ---


def _optional[T](
    path: str,
    token: SecretStr | None,
    parse: Callable[[_Reply], T],
    accept: str = JSON_TYPE,
    limit: int = MAX_JSON_BYTES,
) -> T | None:
    """`_get`과 같지만, 이 정보만 비우고 계속할 수 있는 실패이면 None이다."""
    try:
        return _get(path, token, parse, accept, limit)
    except GithubError as exc:
        if exc.code in ("GITHUB_TOKEN_INVALID", "GITHUB_RATE_LIMITED"):
            raise
        return None


def _get[T](
    path: str,
    token: SecretStr | None,
    parse: Callable[[_Reply], T],
    accept: str = JSON_TYPE,
    limit: int = MAX_JSON_BYTES,
    options: _Options = _DEFAULT,
) -> T:
    """`path`는 이미 인코딩한 API 경로다. 읽을 수 없으면 한 번 더 한 뒤 `GithubError`를 던진다."""

    def send(trace: Trace) -> _Reply:
        return _send(path, token, accept, limit, options, trace)

    for attempt in range(2):
        if attempt:
            time.sleep(RETRY_SECONDS)
        try:
            reply = run_within(TOTAL_SECONDS, send, name="github")
            if reply.status not in options.accepted:
                _check_status(reply)
            return parse(reply)
        except OvertimeError, _UnreadableError:
            pass
    raise GithubError("GITHUB_UNAVAILABLE")


def _send(
    path: str,
    token: SecretStr | None,
    accept: str,
    limit: int,
    options: _Options,
    trace: Trace,
) -> _Reply:
    headers = {
        "Accept": accept,
        "Accept-Encoding": "identity",  # 압축으로 크기를 속이지 못하게 한다.
        "User-Agent": "program-portal",
        "X-GitHub-Api-Version": "2026-03-10",
    }
    if token:
        headers["Authorization"] = f"Bearer {token.get_secret_value()}"
    if options.etag:
        headers["If-None-Match"] = options.etag
    timeout = httpx.Timeout(TOTAL_SECONDS, connect=min(CONNECT_SECONDS, TOTAL_SECONDS))
    try:
        url = httpx.URL(API + path)
        # 환경의 프록시와 netrc를 쓰면 토큰이 다른 곳으로 가거나 바뀔 수 있다.
        with httpx.Client(trust_env=False, follow_redirects=False, timeout=timeout) as client:
            for _ in range(MAX_REDIRECTS + 1):
                options.before_request()
                with client.stream(
                    "GET", url, headers=headers, extensions={"trace": trace}
                ) as response:
                    if response.status_code not in (301, 302, 303, 307, 308):
                        return _read(response, limit)
                    url = _redirect_target(url, response.headers.get("location", ""))
    # 깨진 주소(IDNA로 바꿀 수 없는 호스트, 잘못된 Location)는 httpx가 ValueError를 그대로 던진다.
    except httpx.HTTPError, httpx.InvalidURL, ValueError:
        raise _UnreadableError from None
    raise GithubError("GITHUB_UNAVAILABLE")


def _redirect_target(current: httpx.URL, location: str) -> httpx.URL:
    """토큰은 `https://api.github.com`에만 보낸다. 주소에 든 사용자 정보도 받지 않는다."""
    target = current.join(location)
    allowed = ("https", "api.github.com", None, b"")
    if (target.scheme, target.host, target.port, target.userinfo) != allowed:
        raise GithubError("GITHUB_UNAVAILABLE")
    return target


def _read(response: httpx.Response, limit: int) -> _Reply:
    reply = _Reply(response.status_code, response.headers)
    if reply.status != 200:
        return reply
    if reply.headers.get("content-encoding", "identity").lower() != "identity":
        raise _UnreadableError
    content = bytearray()
    for chunk in response.iter_raw():
        content += chunk
        if len(content) > limit:
            return _Reply(reply.status, reply.headers, bytes(content[:limit]), is_cut=True)
    return _Reply(reply.status, reply.headers, bytes(content))


def _check_status(reply: _Reply) -> Never:
    """받아들일 수 없는 상태 코드를 오류로 바꾼다."""
    status, headers = reply.status, reply.headers
    if status == 401:
        raise GithubError("GITHUB_TOKEN_INVALID")
    if status == 429 or (status == 403 and ("retry-after" in headers or _is_used_up(headers))):
        raise GithubError("GITHUB_RATE_LIMITED", _retry_at(headers))
    if status == 404:
        raise GithubError("GITHUB_REPO_NOT_FOUND")
    if status in (403, 451):
        raise GithubError("GITHUB_FORBIDDEN")
    if status >= 500:
        raise _UnreadableError
    raise GithubError("GITHUB_UNAVAILABLE")


def _is_used_up(headers: httpx.Headers) -> bool:
    return _number(headers.get("x-ratelimit-remaining")) == 0


def _retry_at(headers: httpx.Headers) -> datetime:
    """`retry-after`가 먼저다. 값이 없거나 틀리면 1분 뒤다."""
    now = utcnow()
    retry_at = None
    if (seconds := _number(headers.get("retry-after"))) is not None:
        retry_at = now + timedelta(seconds=seconds)
    elif _is_used_up(headers) and (reset := _number(headers.get("x-ratelimit-reset"))) is not None:
        retry_at = datetime.fromtimestamp(reset, UTC)
    return retry_at if retry_at and now <= retry_at <= now + MAX_WAIT else now + DEFAULT_WAIT


def _number(value: str | None) -> int | None:
    """날짜 계산이 넘치지 않는 크기의 정수만 읽는다."""
    return int(value) if value and re.fullmatch(r"[0-9]{1,10}", value) else None
