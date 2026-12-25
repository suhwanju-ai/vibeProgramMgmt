"""GitHub 저장소 주소 (TRD 7.2). GitHub를 부르는 코드는 3단계에서 더한다."""

import re
from urllib.parse import urlsplit

_OWNER = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})")
_REPO = re.compile(r"[A-Za-z0-9._-]{1,100}")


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
