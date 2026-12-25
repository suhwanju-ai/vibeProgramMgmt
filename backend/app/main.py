"""앱 생성과 미들웨어. 실행: `uvicorn app.main:create_app --factory`"""

import logging
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import Settings
from app.db import make_engine, make_session_factory
from app.errors import AppError, ErrorCode, error_response, register_error_handlers
from app.logs import configure_logging, request_id_var
from app.routers import health
from app.spa import SpaFiles

FRONTEND_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"

logger = logging.getLogger(__name__)


class RequestMiddleware:
    """요청 ID, 접속 로그, API 캐시 금지, 처리하지 못한 예외의 500 응답."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started = time.perf_counter()
        status: int | None = None
        # 로그인 확인 뒤 request.state.user_id를 넣으면 접속 로그에 남는다.
        state = scope.setdefault("state", {})

        async def send_with_headers(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                if scope["path"].startswith("/api/"):
                    MutableHeaders(scope=message).setdefault("Cache-Control", "no-store")
            await send(message)

        token = request_id_var.set(str(uuid.uuid7()))
        try:
            await self.app(scope, receive, send_with_headers)
        except Exception:
            logger.exception("unhandled error")
            if status is not None:
                raise  # 이미 보내던 응답은 연결을 끊어 잘렸음을 알린다.
            response = error_response(AppError(ErrorCode.INTERNAL_ERROR))
            await response(scope, receive, send_with_headers)
        finally:
            logger.info(
                "request",
                extra={
                    "method": scope["method"],
                    "path": scope["path"],
                    "status": status,
                    "duration_ms": round((time.perf_counter() - started) * 1000, 1),
                    "user_id": state.get("user_id"),
                },
            )
            request_id_var.reset(token)


def create_app(settings: Settings | None = None, frontend_dist: Path = FRONTEND_DIST) -> FastAPI:
    configure_logging()
    settings = settings or Settings()
    engine = make_engine(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        yield
        engine.dispose()

    # API 문서는 개발 환경(COOKIE_SECURE=false)에서만 연다.
    is_dev = not settings.cookie_secure
    app = FastAPI(
        title="프로그램 관리 포털",
        lifespan=lifespan,
        openapi_url="/openapi.json" if is_dev else None,
        docs_url="/docs" if is_dev else None,
        redoc_url=None,
        redirect_slashes=False,
    )
    app.state.settings = settings
    app.state.session_factory = make_session_factory(engine)

    app.add_middleware(RequestMiddleware)
    register_error_handlers(app)
    app.include_router(health.router)

    # 맞는 경로가 없을 때만 화면을 준다. 화면을 빌드하지 않은 개발 환경에서는 404다.
    if (frontend_dist / "index.html").is_file():
        app.router.default = SpaFiles(frontend_dist)
    return app
