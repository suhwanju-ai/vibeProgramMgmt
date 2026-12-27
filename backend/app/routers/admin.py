"""관리자 기능 (1단계 API 계약 3.8~3.10, 2단계 7.2, 4단계 3장). 모두 `CurrentAdmin`을 받는다."""

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from app.access import CurrentAdmin
from app.db import SessionDep
from app.errors import AppError, ErrorCode
from app.inputs import (
    DEFAULT_PAGE_SIZE,
    CategoryName,
    PageNumber,
    PageSize,
    RequestModel,
    SearchText,
    SortOrder,
    not_sent,
)
from app.models import Category, Role, UserStatus
from app.outputs import Page, UtcTime
from app.routers.categories import CategoryItem
from app.services import categories, users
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


class CategoryUpdate(RequestModel):
    name: CategoryName = Field(default_factory=not_sent)
    sort_order: SortOrder = Field(default_factory=not_sent)


class CategoryCreate(RequestModel):
    name: CategoryName
    sort_order: SortOrder = Field(default_factory=not_sent)  # 생략하면 가장 뒤


@router.get("/users")
def read_users(
    admin: CurrentAdmin,
    session: SessionDep,
    page: PageNumber = 1,
    size: PageSize = DEFAULT_PAGE_SIZE,
    status: UserStatus | None = None,
    q: SearchText = "",
) -> Page[UserItem]:
    found, total = users.list_users(session, status=status, q=q, page=page, size=size)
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


def require_category(category_id: uuid.UUID, admin: CurrentAdmin, session: SessionDep) -> uuid.UUID:
    """본문을 검사하기 전에 401, 403, 404로 답한다."""
    if not session.get(Category, category_id):
        raise AppError(ErrorCode.NOT_FOUND)
    return category_id


@router.post("/categories", status_code=201)
def create_category(body: CategoryCreate, admin: CurrentAdmin, session: SessionDep) -> CategoryItem:
    category = categories.create_category(
        session, actor_id=admin.id, name=body.name, sort_order=body.sort_order
    )
    return CategoryItem.model_validate(category)


@router.patch("/categories/{category_id}")
def update_category(
    category_id: Annotated[uuid.UUID, Depends(require_category)],
    body: CategoryUpdate,
    admin: CurrentAdmin,
    session: SessionDep,
) -> CategoryItem:
    category = categories.update_category(
        session,
        actor_id=admin.id,
        category_id=category_id,
        values=body.model_dump(exclude_unset=True),
    )
    return CategoryItem.model_validate(category)


@router.delete("/categories/{category_id}", status_code=204)
def delete_category(category_id: uuid.UUID, admin: CurrentAdmin, session: SessionDep) -> None:
    categories.delete_category(session, actor_id=admin.id, category_id=category_id)
