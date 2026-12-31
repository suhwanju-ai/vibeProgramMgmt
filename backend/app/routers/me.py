"""내 정보, GitHub 토큰, 내 프로그램, 즐겨찾기, 메뉴의 건수.

1단계 API 계약 3.5, 3.11, 3.12, 2단계 4.7, 6장, 3단계 4.6, 5단계 3.2, 6단계 5.3, 7.1.
"""

import uuid

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, StrictBool
from sqlalchemy.orm import Session

from app.access import CurrentMember
from app.config import Settings
from app.db import SessionDep
from app.inputs import (
    DEFAULT_PAGE_SIZE,
    GithubTokenText,
    PageNumber,
    PageSize,
    RequestModel,
    SearchText,
    TagFilter,
)
from app.models import ProgramStatus, ProgramType, Role, User, Visibility, utcnow
from app.outputs import Page, UtcTime
from app.routers.programs import ProgramItem, describe_item
from app.security import SecretBoxDep
from app.services.alerts import Attention, count_alerts
from app.services.background import ChecksEnabledDep
from app.services.files import used_bytes
from app.services.github_tokens import TokenInfo, delete_token, read_token_info, save_token
from app.services.importer import read_import_quota
from app.services.programs import ProgramSort, list_favorites, list_programs
from app.services.repo_checks import allow_background
from app.services.settings import quota_bytes

router = APIRouter(prefix="/api/me")


class GithubTokenInfo(BaseModel):
    registered: bool = False
    last4: str | None = None
    updated_at: UtcTime | None = None
    allow_background_check: bool = False


class GithubTokenRequest(RequestModel):
    token: GithubTokenText


class GithubTokenPermission(RequestModel):
    allow_background_check: StrictBool


class AlertsInfo(BaseModel):
    """메뉴에 표시할 건수 (6단계 계약 7.1)."""

    model_config = ConfigDict(from_attributes=True)

    changed_repositories: int
    down_sites: int  # 관리자는 전체, 회원은 본인 것


class Storage(BaseModel):
    """내가 소유한 프로그램의 파일 합계와 한도 (2단계 계약 6장)."""

    used_bytes: int
    quota_bytes: int
    max_image_bytes: int
    max_installer_bytes: int


class Imports(BaseModel):
    """오늘(한국 시간) 남은 자동 정리 횟수. 관리자는 둘 다 null이다 (3단계 계약 4.6)."""

    model_config = ConfigDict(from_attributes=True)

    remaining_today: int | None
    daily_limit: int | None


class Me(BaseModel):
    id: uuid.UUID
    email: str
    name: str
    role: Role
    created_at: UtcTime
    github_token: GithubTokenInfo
    storage: Storage
    imports: Imports


def describe_token(token: TokenInfo | None) -> GithubTokenInfo:
    if not token:
        return GithubTokenInfo()
    return GithubTokenInfo(
        registered=True,
        last4=token.last4,
        updated_at=token.updated_at,
        allow_background_check=token.allow_background,
    )


def describe_me(session: Session, user: User, settings: Settings) -> Me:
    """로그인 응답과 `GET /api/me`가 함께 쓴다."""
    return Me(
        id=user.id,
        email=user.email,
        name=user.name,
        role=user.role,
        created_at=user.created_at,
        github_token=describe_token(read_token_info(session, user_id=user.id)),
        storage=Storage(
            used_bytes=used_bytes(session, user.id),
            quota_bytes=quota_bytes(session),
            max_image_bytes=settings.max_image_bytes,
            max_installer_bytes=settings.max_installer_bytes,
        ),
        imports=Imports.model_validate(read_import_quota(session, user, utcnow())),
    )


@router.get("")
def read_me(user: CurrentMember, session: SessionDep, request: Request) -> Me:
    return describe_me(session, user, request.app.state.settings)


@router.get("/alerts")
def read_my_alerts(
    member: CurrentMember, session: SessionDep, checks_enabled: ChecksEnabledDep
) -> AlertsInfo:
    return AlertsInfo.model_validate(count_alerts(session, member, checks_enabled=checks_enabled))


@router.get("/programs")
def read_my_programs(
    member: CurrentMember,
    session: SessionDep,
    checks_enabled: ChecksEnabledDep,
    tag: TagFilter,
    page: PageNumber = 1,
    size: PageSize = DEFAULT_PAGE_SIZE,
    q: SearchText = "",
    type: ProgramType | None = None,
    status: ProgramStatus | None = None,
    category_id: uuid.UUID | None = None,
    visibility: Visibility | None = None,
    attention: Attention | None = None,
    sort: ProgramSort = "updated",
) -> Page[ProgramItem]:
    """본인이 등록한 프로그램. 관리자도 본인 것만 나온다."""
    found, total = list_programs(
        session,
        member,
        q=q,
        type=type,
        status=status,
        category_id=category_id,
        tags=tag,
        owner_id=member.id,
        visibility=visibility,
        attention=attention,
        checks_enabled=checks_enabled,
        sort=sort,
        page=page,
        size=size,
    )
    items = [describe_item(member, item) for item in found]
    return Page(items=items, total=total, page=page, size=size)


@router.get("/favorites")
def read_my_favorites(
    member: CurrentMember,
    session: SessionDep,
    checks_enabled: ChecksEnabledDep,
    page: PageNumber = 1,
    size: PageSize = DEFAULT_PAGE_SIZE,
) -> Page[ProgramItem]:
    """즐겨찾기한 프로그램 중 지금 볼 수 있는 것. 관리자도 본인이 추가한 것만 나온다."""
    found, total = list_favorites(
        session, member, checks_enabled=checks_enabled, page=page, size=size
    )
    items = [describe_item(member, item) for item in found]
    return Page(items=items, total=total, page=page, size=size)


# 회원 ID는 로그인한 본인에게서만 얻는다. 남의 토큰은 관리자도 바꾸거나 지울 수 없다.


@router.put("/github-token")
def put_github_token(
    body: GithubTokenRequest, user: CurrentMember, session: SessionDep, box: SecretBoxDep
) -> GithubTokenInfo:
    return describe_token(save_token(session, box, user_id=user.id, token=body.token))


@router.patch("/github-token")
def update_github_token(
    body: GithubTokenPermission, user: CurrentMember, session: SessionDep
) -> GithubTokenInfo:
    """본인이 누르지 않아도 저장소 변경을 확인하는 데 쓰도록 허용하거나 취소한다 (R-4)."""
    allow = body.allow_background_check
    return describe_token(allow_background(session, user_id=user.id, allow=allow))


@router.delete("/github-token", status_code=204)
def delete_github_token(user: CurrentMember, session: SessionDep) -> None:
    delete_token(session, user_id=user.id)
