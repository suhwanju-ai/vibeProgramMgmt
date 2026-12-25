"""서버 상태 (API 계약 3.1)."""

import logging
import tempfile
from pathlib import Path

from fastapi import APIRouter, Request
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.db import SessionDep
from app.errors import AppError, ErrorCode

router = APIRouter()
logger = logging.getLogger(__name__)


@router.get("/api/health")
def health(request: Request, session: SessionDep) -> dict[str, str]:
    # 어느 점검이 실패했는지는 로그에만 남기므로 둘 다 확인한다.
    checks = [_database_ok(session), _volume_ok(request.app.state.settings.data_dir)]
    if not all(checks):
        raise AppError(ErrorCode.SERVICE_UNAVAILABLE)
    return {"status": "ok"}


def _database_ok(session: Session) -> bool:
    try:
        session.execute(text("SELECT 1"))
    except SQLAlchemyError:
        logger.exception("health check failed", extra={"check": "database"})
        return False
    return True


def _volume_ok(data_dir: Path) -> bool:
    try:
        with tempfile.TemporaryFile(dir=data_dir) as file:
            file.write(b"ok")
            file.flush()
    except OSError:
        logger.exception("health check failed", extra={"check": "volume"})
        return False
    return True
