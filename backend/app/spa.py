"""빌드된 화면 제공 (API 계약 2.8, CSP는 TRD 11장)."""

from pathlib import Path

from starlette.exceptions import HTTPException
from starlette.responses import Response
from starlette.staticfiles import StaticFiles
from starlette.types import Scope

CSP = (
    "default-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; "
    "form-action 'self'; frame-ancestors 'none'"
)


class SpaFiles(StaticFiles):
    """빌드 파일이 있으면 그 파일을, 없으면 index.html을 준다. `/api/`는 제외한다."""

    def __init__(self, directory: Path) -> None:
        super().__init__(directory=directory)

    async def get_response(self, path: str, scope: Scope) -> Response:
        if scope["path"].startswith("/api/"):
            raise HTTPException(404)
        try:
            response = await super().get_response(path, scope)
        except (HTTPException, OSError) as exc:
            # OSError: 파일 이름으로 쓸 수 없는 글자나 너무 긴 경로
            if isinstance(exc, HTTPException) and exc.status_code == 405:
                raise
            response = await super().get_response("index.html", scope)
        if response.headers.get("content-type", "").startswith("text/html"):
            response.headers["Content-Security-Policy"] = CSP
            response.headers["Cache-Control"] = "no-cache"  # 배포하면 바로 새 화면을 받게 한다.
        return response
