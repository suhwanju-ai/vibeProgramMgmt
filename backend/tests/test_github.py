"""GitHub 저장소 읽기 (이슈 #16, TRD 7.2와 7.3, 3단계 계약 7장)."""

import gzip
import json
import logging
import socket
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import httpx
import pytest
import respx
from pydantic import SecretStr

from app.services import github
from app.services.github import GithubError, Repository, read_contents, read_repository

API = "https://api.github.com"
BASE = f"{API}/repos/example/mytool"
URL = "https://github.com/example/mytool"
TOKEN = SecretStr("github_pat_do_not_leak_1234567890")
REPO: dict[str, Any] = {
    "full_name": "example/mytool",
    "private": False,
    "description": "Photo organizer",
    "homepage": "https://mytool.example.com",
    "topics": ["photo", "cli"],
    "default_branch": "main",
}
PUBLIC = Repository("example", "mytool", False, None, None, (), "main")
PRIVATE = Repository("example", "mytool", True, None, None, (), "main")
MB = 1024 * 1024
RETRY_SECONDS = github.RETRY_SECONDS  # `no_wait`가 바꾸기 전의 값


@pytest.fixture(autouse=True)
def no_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(github, "RETRY_SECONDS", 0)


def blob(path: str, **values: Any) -> dict[str, Any]:
    return {"path": path, "mode": "100644", "type": "blob", "size": 10} | values


def mock_all(outside: respx.MockRouter) -> dict[str, respx.Route]:
    tree = [{"path": "src", "mode": "040000", "type": "tree"}, blob("package.json")]
    replies = {
        "languages": httpx.Response(200, json={"HTML": 5, "Python": 900, "CSS": 30}),
        "readme": httpx.Response(200, text="# 내 도구"),
        "releases/latest": httpx.Response(200, json={"tag_name": "v1.2.0"}),
        "git/trees/main?recursive=1": httpx.Response(200, json={"tree": tree}),
        "contents/package.json": httpx.Response(200, text='{"name": "mytool"}'),
    }
    return {
        path: outside.get(f"{BASE}/{path}").mock(return_value=reply)
        for path, reply in replies.items()
    }


def mock_tree(outside: respx.MockRouter, *entries: Any) -> None:
    mock_all(outside)["git/trees/main?recursive=1"].mock(
        return_value=httpx.Response(200, json={"tree": list(entries), "truncated": True})
    )


def contents(
    repository: Repository = PUBLIC, token: SecretStr | None = None
) -> github.RepositoryContents:
    result = read_contents(repository, token, consented=True)
    assert result is not None
    return result


def requested(outside: respx.MockRouter) -> list[str]:
    return [call.request.url.raw_path.decode() for call in outside.calls]


# --- 주소 ---


@pytest.mark.parametrize(
    "url",
    [
        "",
        "https://gitlab.com/a/b",
        "http://github.com/a/b",
        "https://github.com.evil.com/a/b",
        "https://github.com@evil.com/a/b",
        "https://github.com\\@evil.com/a/b",
        "https://api.github.com/a/b",
        "http://169.254.169.254/a/b",
        "https://[::1/a/b",
        "https://github.com:99999/a/b",
        "https://\uff47ithub.com\u2100/a/b",
        "https://github.com/a/\ud800",
        "https://github.com/a/...git",
        "https://github.com/\u0661/b",
    ],
)
def test_other_address_makes_no_request(outside: respx.MockRouter, url: str) -> None:
    with pytest.raises(ValueError, match="^GITHUB_URL_INVALID$"):
        read_repository(url, TOKEN)
    assert not outside.calls


# --- 정상 ---


def test_reads_everything(outside: respx.MockRouter) -> None:
    outside.get(BASE).respond(json=REPO)
    mock_all(outside)
    repository = read_repository(f"{URL}.git/tree/main", TOKEN)
    assert (repository.github_url, repository.is_private) == (URL, False)
    assert repository.description == "Photo organizer"
    assert repository.homepage == "https://mytool.example.com"
    assert repository.topics == ("photo", "cli")
    result = contents(repository, TOKEN)
    assert result.languages == ("Python", "CSS", "HTML")
    assert result.readme == "# 내 도구"
    assert result.release_tag == "v1.2.0"
    assert result.tree == ("src/", "package.json")
    assert [(file.path, file.content) for file in result.dependency_files] == [
        ("package.json", '{"name": "mytool"}')
    ]
    assert len(outside.calls) == 6
    for call in outside.calls:
        headers = call.request.headers
        assert call.request.url.host == "api.github.com"
        assert headers["authorization"] == f"Bearer {TOKEN.get_secret_value()}"
        assert headers["x-github-api-version"] == "2026-03-10"
        assert headers["user-agent"] == "program-portal"
        assert headers["accept-encoding"] == "identity"
        is_raw = "/readme" in call.request.url.path or "/contents/" in call.request.url.path
        assert headers["accept"] == (github.RAW_TYPE if is_raw else github.JSON_TYPE)


def test_no_token_sends_no_authorization(outside: respx.MockRouter) -> None:
    route = outside.get(BASE).respond(json=REPO)
    read_repository(URL, None)
    assert "authorization" not in route.calls.last.request.headers


def test_environment_is_not_used(
    outside: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    options: list[Any] = []
    client = httpx.Client

    def make(**kwargs: Any) -> httpx.Client:
        options.append((kwargs["trust_env"], kwargs["follow_redirects"]))
        return client(**kwargs)

    monkeypatch.setattr(httpx, "Client", make)
    outside.get(BASE).respond(json=REPO)
    read_repository(URL, TOKEN)
    assert options == [(False, False)]


def test_missing_optional_information(outside: respx.MockRouter) -> None:
    """README와 릴리스가 없고 빈 저장소여도 나머지로 진행한다."""
    routes = mock_all(outside)
    routes["readme"].respond(404)
    routes["releases/latest"].respond(404)
    routes["git/trees/main?recursive=1"].respond(409)
    result = contents()
    assert result.languages == ("Python", "CSS", "HTML")
    assert (result.readme, result.release_tag) == (None, None)
    assert (result.tree, result.dependency_files) == ((), ())
    assert len(outside.calls) == 4


@pytest.mark.parametrize("status", [302, 403, 404, 409, 410, 451, 500, 503])
def test_optional_failures_are_blank(outside: respx.MockRouter, status: int) -> None:
    outside.route().respond(status)
    result = contents()
    assert (result.languages, result.readme, result.release_tag) == ((), None, None)
    assert (result.tree, result.dependency_files) == ((), ())


def test_optional_fields_may_be_missing_or_wrong(outside: respx.MockRouter) -> None:
    values = {"description": None, "homepage": "", "topics": [1, "", "ok"], "default_branch": 3}
    outside.get(BASE).respond(json=REPO | values)
    repository = read_repository(URL, None)
    assert (repository.description, repository.homepage) == (None, None)
    assert (repository.topics, repository.default_branch) == (("ok",), None)
    mock_all(outside)
    assert contents(repository).tree == ()


def test_lone_surrogates_are_replaced(outside: respx.MockRouter) -> None:
    body = json.dumps(REPO | {"description": "a\ud800b", "default_branch": "\udfff"})
    outside.get(BASE).respond(content=body.encode())
    repository = read_repository(URL, None)
    assert repository.description == "a\ufffdb"
    outside.route().respond(404)
    assert contents(repository).tree == ()


# --- 비공개 동의 ---


def test_private_without_consent_reads_nothing(outside: respx.MockRouter) -> None:
    outside.get(BASE).respond(json=REPO | {"private": True})
    repository = read_repository(URL, TOKEN)
    assert repository.is_private
    assert read_contents(repository, TOKEN, consented=False) is None
    assert requested(outside) == ["/repos/example/mytool"]


def test_private_with_consent(outside: respx.MockRouter) -> None:
    mock_all(outside)
    assert contents(PRIVATE, TOKEN).readme == "# 내 도구"


# --- 폴더 구조와 의존성 파일 ---


def test_dependency_files_are_shallow_first(outside: respx.MockRouter) -> None:
    mock_tree(
        outside,
        blob("a/b/go.mod"),
        blob("z/App.csproj"),
        blob("a/package.json", mode="100755"),
        blob("b/pom.xml"),
        blob("requirements.txt", mode="120000"),
        blob("Cargo.toml", mode="160000", type="commit"),
        blob("pyproject.toml", size=MB + 1),
        blob("package.json.bak"),
        "broken",
        {"path": None},
    )
    outside.route(path__startswith="/repos/example/mytool/contents/").respond(text="x")
    result = contents()
    assert [file.path for file in result.dependency_files] == [
        "a/package.json",
        "b/pom.xml",
        "z/App.csproj",
    ]
    assert len(result.tree) == 8


@pytest.mark.parametrize(
    "name",
    [
        "package.json",
        "pyproject.toml",
        "requirements.txt",
        "Cargo.toml",
        "go.mod",
        "pom.xml",
        "build.gradle",
        "build.gradle.kts",
        "pubspec.yaml",
        "My.App.csproj",
    ],
)
def test_every_dependency_file_name(outside: respx.MockRouter, name: str) -> None:
    """TRD 7.3의 대상을 모두 읽는다. 크기가 딱 1MB인 파일까지다."""
    mock_tree(outside, blob(f"app/{name}", size=MB))
    outside.get(f"{BASE}/contents/app/{name}").respond(content=b"x" * MB)
    assert [file.path for file in contents().dependency_files] == [f"app/{name}"]


def test_unreadable_dependency_file_is_skipped(outside: respx.MockRouter) -> None:
    mock_tree(outside, blob("go.mod"), blob("package.json"))
    outside.get(f"{BASE}/contents/go.mod").respond(content=b"x" * (MB + 1))
    assert [file.path for file in contents().dependency_files] == ["package.json"]


def test_paths_cannot_reach_another_address(outside: respx.MockRouter) -> None:
    """조작한 폴더 구조로 토큰을 가진 회원의 다른 저장소를 읽을 수 없다."""
    mock_tree(
        outside,
        blob("../../secret/contents/package.json"),
        blob("./package.json"),
        blob("a//package.json"),
        blob("/package.json"),
        blob("a?ref=x#%2e%2e/package.json"),
    )
    outside.route(path__startswith="/repos/example/mytool/contents/").respond(text="x")
    contents(token=TOKEN)
    assert requested(outside)[4:] == [
        "/repos/example/mytool/contents/a%3Fref%3Dx%23%252e%252e/package.json"
    ]


@pytest.mark.parametrize(
    ("branch", "path"),
    [
        ("feat/새 것?", "feat/%EC%83%88%20%EA%B2%83%3F?recursive=1"),
        ("../../../../user", None),
        ("..", None),
    ],
)
def test_branch_is_encoded(outside: respx.MockRouter, branch: str, path: str | None) -> None:
    outside.route().respond(404)
    contents(Repository("example", "mytool", False, None, None, (), branch))
    expected = [f"/repos/example/mytool/git/trees/{path}"] if path else []
    assert requested(outside)[:-3] == expected


# --- 크기와 형식 ---


def test_long_readme_is_cut(outside: respx.MockRouter) -> None:
    routes = mock_all(outside)
    routes["readme"].respond(content=b"x" + "가".encode() * MB)
    readme = contents().readme
    assert readme is not None and set(readme[1:]) == {"가"}
    assert MB - 3 <= len(readme.encode()) <= MB


def test_invalid_utf8_is_replaced(outside: respx.MockRouter) -> None:
    mock_all(outside)["readme"].respond(content=b"ok \xff\xea\xb0")
    assert contents().readme == "ok \ufffd\ufffd"


def test_too_large_tree_is_blank(outside: respx.MockRouter) -> None:
    route = mock_all(outside)["git/trees/main?recursive=1"]
    route.respond(content=b'{"tree": []' + b" " * (8 * MB) + b"}")
    result = contents()
    assert (result.tree, result.readme) == ((), "# 내 도구")
    assert route.call_count == 1


@pytest.mark.parametrize(
    "reply",
    [
        {"content": b"<html>"},
        {"content": b"\xff"},
        {"content": b"[" * 200_000},
        {"content": b'{"a": ' + b"9" * 5000 + b"}"},
        {"json": []},
        {"json": {}},
        {"json": REPO | {"full_name": "example"}},
        {"json": REPO | {"full_name": "example/.."}},
        {"json": REPO | {"full_name": "example/a/b"}},
        {"json": REPO | {"private": None}},
        {"json": REPO | {"private": 0}},
        {"content": gzip.compress(b"{}"), "headers": {"Content-Encoding": "gzip"}},
        {"status_code": 500},
        {"status_code": 503, "headers": {"Retry-After": "5"}},
    ],
)
def test_unreadable_repository(outside: respx.MockRouter, reply: dict[str, Any]) -> None:
    route = outside.get(BASE).respond(**reply)
    assert failure().code == "GITHUB_UNAVAILABLE"
    assert route.call_count == 2


# --- 오류 변환 ---


def failure(read: Callable[[], object] = lambda: read_repository(URL, TOKEN)) -> GithubError:
    with pytest.raises(GithubError) as caught:
        read()
    return caught.value


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (401, "GITHUB_TOKEN_INVALID"),
        (403, "GITHUB_FORBIDDEN"),
        (404, "GITHUB_REPO_NOT_FOUND"),
        (451, "GITHUB_FORBIDDEN"),
        (400, "GITHUB_UNAVAILABLE"),
        (204, "GITHUB_UNAVAILABLE"),
        (304, "GITHUB_UNAVAILABLE"),
    ],
)
def test_status_codes(outside: respx.MockRouter, status: int, code: str) -> None:
    route = outside.get(BASE).respond(status, headers={"X-RateLimit-Remaining": "10"})
    error = failure()
    assert (error.code, error.retry_at) == (code, None)
    assert route.call_count == 1


def test_retries_once(outside: respx.MockRouter) -> None:
    outside.get(BASE).mock(side_effect=[httpx.Response(502), httpx.Response(200, json=REPO)])
    assert read_repository(URL, None).name == "mytool"


@pytest.mark.parametrize("failed", [httpx.Response(502), httpx.ReadTimeout("slow")])
@pytest.mark.parametrize("path", ["readme", "contents/package.json"])
def test_optional_information_is_retried_once(
    outside: respx.MockRouter, path: str, failed: httpx.Response | Exception
) -> None:
    route = mock_all(outside)[path]
    route.mock(side_effect=[failed, httpx.Response(200, text="ok")])
    result = contents()
    assert "ok" in (result.readme, result.dependency_files[0].content)
    assert route.call_count == 2


@pytest.mark.parametrize(
    "error",
    [
        httpx.ConnectError("sensitive"),
        httpx.ConnectTimeout("sensitive"),
        httpx.ReadTimeout("sensitive"),
        httpx.RemoteProtocolError("sensitive"),
        UnicodeError("sensitive"),
    ],
)
def test_connection_errors(outside: respx.MockRouter, error: Exception) -> None:
    route = outside.get(BASE).mock(side_effect=error)
    assert str(failure()) == "GITHUB_UNAVAILABLE"
    assert route.call_count == 2


SOON = int(time.time()) + 3000


@pytest.mark.parametrize("status", [403, 429])
@pytest.mark.parametrize(
    ("headers", "expected"),
    [
        ({"Retry-After": "120"}, 120),
        ({"Retry-After": "0"}, 0),
        ({"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(SOON)}, SOON),
        (
            {"Retry-After": "7", "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(SOON)},
            7,
        ),
        ({"Retry-After": "soon"}, 60),
        ({"Retry-After": "-5"}, 60),
        ({"Retry-After": "9" * 400}, 60),
        ({"Retry-After": "9999999999"}, 60),
        ({"X-RateLimit-Remaining": "0"}, 60),
        ({"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1"}, 60),
        ({"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "9" * 30}, 60),
    ],
)
def test_rate_limit(
    outside: respx.MockRouter, status: int, headers: dict[str, str], expected: int
) -> None:
    route = outside.get(BASE).respond(status, headers=headers)
    check_rate_limit(failure, expected)
    assert route.call_count == 1


def test_429_without_headers(outside: respx.MockRouter) -> None:
    outside.get(BASE).respond(429)
    check_rate_limit(failure, 60)


def check_rate_limit(read: Callable[[], GithubError], expected: int) -> None:
    before = datetime.now(UTC) - timedelta(milliseconds=1)
    error = read()
    after = datetime.now(UTC)
    assert error.code == "GITHUB_RATE_LIMITED"
    assert error.retry_at is not None
    if expected == SOON:
        assert error.retry_at == datetime.fromtimestamp(SOON, UTC)
    else:
        assert before <= error.retry_at - timedelta(seconds=expected) <= after


@pytest.mark.parametrize(
    "path",
    [
        "languages",
        "readme",
        "releases/latest",
        "git/trees/main?recursive=1",
        "contents/package.json",
    ],
)
def test_token_and_limit_errors_stop_later_requests(outside: respx.MockRouter, path: str) -> None:
    routes = mock_all(outside)
    routes[path].respond(401)
    assert failure(contents).code == "GITHUB_TOKEN_INVALID"
    assert requested(outside)[-1].endswith(path)
    routes[path].respond(403, headers={"Retry-After": "30"})
    check_rate_limit(lambda: failure(contents), 30)
    assert requested(outside)[-1].endswith(path)


# --- 리디렉션 ---


def test_renamed_repository(outside: respx.MockRouter) -> None:
    outside.get(BASE).respond(301, headers={"Location": f"{API}/repositories/1"})
    moved = outside.get(f"{API}/repositories/1").respond(json=REPO | {"full_name": "New/name"})
    repository = read_repository(URL, TOKEN)
    assert repository.github_url == "https://github.com/New/name"
    assert moved.calls.last.request.headers["authorization"].endswith(TOKEN.get_secret_value())
    outside.route().respond(404)
    contents(repository)
    assert all(path.startswith("/repos/New/name/") for path in requested(outside)[2:])


@pytest.mark.parametrize(("hops", "works"), [(3, True), (4, False)])
def test_redirect_count(outside: respx.MockRouter, hops: int, works: bool) -> None:
    replies = [httpx.Response(302, headers={"Location": "/repos/example/mytool"})] * hops
    route = outside.get(BASE).mock(side_effect=[*replies, httpx.Response(200, json=REPO)])
    if works:
        assert read_repository(URL, None).name == "mytool"
    else:
        assert failure().code == "GITHUB_UNAVAILABLE"
    assert route.call_count == 4


@pytest.mark.parametrize(
    "location",
    [
        "https://evil.example.com/",
        "//evil.example.com/",
        "https://api.github.com.evil.example.com/",
        "https://api.github.com./",
        "https://api.github.com@evil.example.com/",
        "https://user:pw@api.github.com/",
        "https://api.github.com:8443/",
        "http://api.github.com/",
        "http://169.254.169.254/",
        "file:///etc/passwd",
        "https://[::1",
        ":https://a]/",
        "https://xn--a/",
        "https://" + "a" * 70 + ".com/",
        "https://a:99999999/",
        "",
    ],
)
def test_redirect_to_other_host(outside: respx.MockRouter, location: str) -> None:
    outside.get(BASE).respond(302, headers={"Location": location})
    assert failure().code == "GITHUB_UNAVAILABLE"
    assert {str(call.request.url) for call in outside.calls} == {BASE}


# --- 전체 시간 ---


def test_time_limits(outside: respx.MockRouter) -> None:
    """TRD 7.3의 연결 5초와 응답 20초, 계약 7.3의 1초 뒤 다시 시도."""
    route = outside.get(BASE).respond(json=REPO)
    read_repository(URL, None)
    timeout = route.calls.last.request.extensions["timeout"]
    assert (timeout["connect"], timeout["read"]) == (5, 20)
    assert (github.TOTAL_SECONDS, RETRY_SECONDS) == (20, 1)


def test_time_limit_covers_connecting(
    outside: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    """DNS나 연결이 늦어도 제때 끝나고, 늦게 연결되면 토큰을 보내지 않는다."""
    outside.route().pass_through()
    monkeypatch.setattr(github, "TOTAL_SECONDS", 0.3)
    connect = socket.create_connection
    with socket.create_server(("127.0.0.1", 0)) as server:
        server.settimeout(10)

        def connect_late(address: tuple[str, int], *args: Any, **kwargs: Any) -> socket.socket:
            assert address[0] == "api.github.com"
            time.sleep(1)
            return connect(server.getsockname(), *args, **kwargs)

        monkeypatch.setattr(socket, "create_connection", connect_late)
        started = time.perf_counter()
        assert failure().code == "GITHUB_UNAVAILABLE"
        assert 0.5 <= time.perf_counter() - started < 1.8
        for _ in range(2):
            late, _address = server.accept()
            with late:
                late.settimeout(10)
                assert late.recv(1024) == b""


def test_time_limit_covers_slow_body(
    outside: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    """조금씩 보내 읽기 제한에 걸리지 않아도 전체 시간이 지나면 끊는다."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            try:
                self.wfile.write(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n")
                for _ in range(50):
                    self.wfile.write(b" ")
                    time.sleep(0.1)
            except OSError:
                pass  # 앱이 연결을 끊었다.
            self.close_connection = True

        def log_message(self, *_: object) -> None: ...

    outside.route().pass_through()
    monkeypatch.setattr(github, "TOTAL_SECONDS", 0.5)
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        monkeypatch.setattr(github, "API", f"http://127.0.0.1:{server.server_port}")
        started = time.perf_counter()
        try:
            assert failure().code == "GITHUB_UNAVAILABLE"
        finally:
            server.shutdown()
    assert 0.9 <= time.perf_counter() - started < 3


# --- 비밀 값 ---


def test_nothing_sensitive_is_exposed(
    outside: respx.MockRouter, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger="app")
    outside.get(BASE).respond(json=REPO | {"private": True})
    mock_all(outside)
    repository = read_repository(URL, TOKEN)
    result = contents(repository, TOKEN)
    shown = repr((repository, result, result.dependency_files))
    outside.get(BASE).respond(401, text=f"mytool {TOKEN.get_secret_value()}")
    error = failure()
    shown += repr(error) + str(error.__cause__)
    for text in (TOKEN.get_secret_value(), "mytool", "내 도구"):
        assert text not in shown + "".join(
            record.getMessage() for record in caplog.records if record.name.startswith("app")
        )
