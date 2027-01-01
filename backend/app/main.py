"""앱 생성과 미들웨어. 실행: `uvicorn app.main:create_app --factory`"""

import logging
import re
import time
import uuid
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import Settings
from app.db import make_engine, make_session_factory
from app.errors import AppError, ErrorCode, error_response, register_error_handlers
from app.logs import configure_logging, request_id_var
from app.routers import (
    admin,
    auth,
    categories,
    feedback,
    files,
    health,
    help,
    imports,
    integrations,
    me,
    programs,
    versions,
)
from app.security import OriginMiddleware, RateLimiter, SecretBox
from app.services.background import BackgroundCheck, BackgroundRunner
from app.services.cleanup import FileCleaner
from app.services.help import DOCUMENTS, DocumentsError, HelpDesk, load_documents
from app.services.importer import ImportWorker
from app.services.mailer import MailQueue
from app.services.repo_checks import RepositoryChecker
from app.services.site_checks import SiteChecker
from app.services.storage import MAX_IMAGE_CONVERSIONS
from app.spa import SpaFiles

FRONTEND_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"

MAX_BODY_BYTES = 64 * 1024
# Markdown 세 항목이나 README를 한글로 채우면 64KiB를 넘는다 [K-20].
MAX_PROGRAM_BODY_BYTES = 512 * 1024
# README는 200,000자(한글 약 600KB)까지 받는다.
MAX_README_BODY_BYTES = 1024 * 1024
PROGRAM_PATH = re.compile(r"/api/programs/[^/]+")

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


def _body_limit(method: str, path: str) -> int:
    """FastAPI는 JSON 본문을 의존성보다 먼저 읽으므로 한도를 경로로 고른다 (API 계약 3.6)."""
    if method == "POST" and path == "/api/imports/readme":
        return MAX_README_BODY_BYTES
    creates = method == "POST" and path == "/api/programs"
    updates = method == "PATCH" and PROGRAM_PATH.fullmatch(path)
    return MAX_PROGRAM_BODY_BYTES if creates or updates else MAX_BODY_BYTES


class BodyLimitMiddleware:
    """본문이 한도를 넘으면 읽기를 멈추고 422로 답한다.

    본문을 직접 읽는 파일 올리기는 읽기 전에 `request.state.max_body_bytes`로 한도를 바꾼다.
    FastAPI의 `max_body_size`는 오류를 일반 텍스트 413으로 바꿔 계약 2.4의 형식을 지킬 수 없다.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        state = scope.setdefault("state", {})
        limit = _body_limit(scope["method"], scope["path"])
        received = 0

        async def receive_with_limit() -> Message:
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > state.get("max_body_bytes", limit):
                raise HTTPException(413)  # errors.py가 VALIDATION_ERROR로 바꾼다.
            return message

        await self.app(scope, receive_with_limit, send)


def create_app(
    settings: Settings | None = None,
    frontend_dist: Path = FRONTEND_DIST,
    documents: Path = DOCUMENTS,
    *,
    run_imports: bool = True,
    run_checks: bool = True,
) -> FastAPI:
    """`run_imports`가 거짓이면 자동 정리를 저장만 하고 처리하지 않는다.

    `run_checks`가 거짓이면 주기 확인의 스레드를 만들지 않는다. `BACKGROUND_CHECKS=false`와 달리
    상태는 `off`가 아니고, `app.state`의 `repo_checker`와 `site_checker`의 `run_due()`로 직접
    확인할 수 있다.

    `documents`는 AI 도움말의 안내 문서가 있는 폴더다. 읽지 못하면 도움말만 503이다.
    """
    configure_logging()
    settings = settings or Settings()
    engine = make_engine(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.mail_queue = MailQueue()
        app.state.image_pool = ThreadPoolExecutor(MAX_IMAGE_CONVERSIONS, "image")
        app.state.import_worker = ImportWorker(
            app.state.session_factory,
            app.state.secret_box,
            threads=settings.import_workers if run_imports else 0,
        )
        cleaner = FileCleaner(app.state.session_factory, settings.data_dir)
        app.state.repo_checker = RepositoryChecker(app.state.session_factory, app.state.secret_box)
        app.state.site_checker = SiteChecker(app.state.session_factory)
        checks: list[BackgroundCheck] = [app.state.repo_checker, app.state.site_checker]
        if not run_checks or not settings.background_checks:
            checks = []
        runner = BackgroundRunner(checks)
        yield
        runner.close()
        app.state.import_worker.close()
        cleaner.close()
        app.state.image_pool.shutdown(cancel_futures=True)
        app.state.mail_queue.close()
        engine.dispose()

    # API 문서는 개발 환경(COOKIE_SECURE=false)에서만 연다. 운영을 http로 써도 열지 않는다.
    is_dev = not settings.cookie_secure and not settings.plain_http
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
    app.state.rate_limiter = RateLimiter()
    app.state.secret_box = SecretBox(settings.encryption_keys)
    try:
        guides = load_documents(documents)
    except DocumentsError:
        logger.exception("help documents unavailable")
        guides = None
    app.state.help_desk = HelpDesk(guides, app.state.secret_box)

    app.add_middleware(BodyLimitMiddleware)
    app.add_middleware(OriginMiddleware, public_origin=settings.public_origin)
    app.add_middleware(RequestMiddleware)  # 나중에 더한 것이 바깥이다.
    register_error_handlers(app)
    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(me.router)
    app.include_router(admin.router)
    app.include_router(integrations.router)
    app.include_router(categories.router)
    app.include_router(programs.router)
    app.include_router(versions.router)
    app.include_router(feedback.router)
    app.include_router(files.router)
    app.include_router(imports.router)
    app.include_router(help.router)

    # 맞는 경로가 없을 때만 화면을 준다. 화면을 빌드하지 않은 개발 환경에서는 404다.
    if (frontend_dist / "index.html").is_file():
        app.router.default = SpaFiles(frontend_dist)
    return app
