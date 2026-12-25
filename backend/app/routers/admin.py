"""관리자 기능 (API 계약 3.8~3.10). 모든 엔드포인트는 `CurrentAdmin`을 받는다."""

import uuid
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field

from app.access import CurrentAdmin
from app.db import SessionDep
from app.errors import AppError, ErrorCode
from app.inputs import DEFAULT_PAGE_SIZE, PageNumber, PageSize, RequestModel
from app.models import Role, UserStatus
from app.outputs import Page, UtcTime
from app.services import users
from app.services.password_reset import create_reset_link

router = APIRouter(prefix="/api/admin")


class UserItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    name: str
    role: Role
    status: UserStatus
    created_at: UtcTime


class StatusRequest(RequestModel):
    status: Literal["active", "suspended"]


class ResetLinkResponse(BaseModel):
    url: str = Field(repr=False)
    expires_at: UtcTime


@router.get("/users")
def read_users(
    admin: CurrentAdmin,
    session: SessionDep,
    page: PageNumber = 1,
    size: PageSize = DEFAULT_PAGE_SIZE,
    status: UserStatus | None = None,
) -> Page[UserItem]:
    found, total = users.list_users(session, status=status, page=page, size=size)
    items = [UserItem.model_validate(user) for user in found]
    return Page(items=items, total=total, page=page, size=size)


@router.patch("/users/{user_id}")
def update_user(
    user_id: uuid.UUID, body: StatusRequest, admin: CurrentAdmin, session: SessionDep
) -> UserItem:
    user = users.change_status(session, actor_id=admin.id, user_id=user_id, status=body.status)
    return UserItem.model_validate(user)


@router.post("/users/{user_id}/reset-link", status_code=201)
def make_reset_link(
    user_id: uuid.UUID, admin: CurrentAdmin, request: Request, session: SessionDep
) -> ResetLinkResponse:
    settings = request.app.state.settings
    if settings.smtp_host:
        raise AppError(ErrorCode.MAIL_CONFIGURED)
    link = create_reset_link(session, settings, user_id, actor_id=admin.id)
    return ResetLinkResponse(url=link.url, expires_at=link.expires_at)
