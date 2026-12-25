"""관리자 기능 (API 계약 3.8). 모든 엔드포인트는 `CurrentAdmin`을 받는다."""

import uuid

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.access import CurrentAdmin
from app.db import SessionDep
from app.errors import AppError, ErrorCode
from app.outputs import UtcTime
from app.services.password_reset import create_reset_link

router = APIRouter(prefix="/api/admin")


class ResetLinkResponse(BaseModel):
    url: str = Field(repr=False)
    expires_at: UtcTime


@router.post("/users/{user_id}/reset-link", status_code=201)
def make_reset_link(
    user_id: uuid.UUID, admin: CurrentAdmin, request: Request, session: SessionDep
) -> ResetLinkResponse:
    settings = request.app.state.settings
    if settings.smtp_host:
        raise AppError(ErrorCode.MAIL_CONFIGURED)
    link = create_reset_link(session, settings, user_id)
    return ResetLinkResponse(url=link.url, expires_at=link.expires_at)
