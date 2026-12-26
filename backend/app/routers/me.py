"""내 정보와 GitHub 토큰 (API 계약 3.5, 3.11, 3.12)."""

import uuid

from fastapi import APIRouter, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.access import CurrentMember
from app.config import Settings
from app.db import SessionDep
from app.inputs import GithubTokenText, RequestModel
from app.models import GithubToken, Role, User
from app.outputs import UtcTime
from app.security import SecretBoxDep
from app.services.files import quota_bytes, used_bytes
from app.services.github_tokens import delete_token, save_token

router = APIRouter(prefix="/api/me")


class GithubTokenInfo(BaseModel):
    registered: bool = False
    last4: str | None = None
    updated_at: UtcTime | None = None


class GithubTokenRequest(RequestModel):
    token: GithubTokenText


class Storage(BaseModel):
    """내가 소유한 프로그램의 파일 합계와 한도 (2단계 계약 6장)."""

    used_bytes: int
    quota_bytes: int
    max_image_bytes: int
    max_installer_bytes: int


class Me(BaseModel):
    id: uuid.UUID
    email: str
    name: str
    role: Role
    created_at: UtcTime
    github_token: GithubTokenInfo
    storage: Storage


def describe_me(session: Session, user: User, settings: Settings) -> Me:
    """로그인 응답과 `GET /api/me`가 함께 쓴다."""
    token = session.execute(
        select(GithubToken.last4, GithubToken.updated_at).where(GithubToken.user_id == user.id)
    ).one_or_none()
    return Me(
        id=user.id,
        email=user.email,
        name=user.name,
        role=user.role,
        created_at=user.created_at,
        github_token=GithubTokenInfo(
            registered=True, last4=token.last4, updated_at=token.updated_at
        )
        if token
        else GithubTokenInfo(),
        storage=Storage(
            used_bytes=used_bytes(session, user.id),
            quota_bytes=quota_bytes(session),
            max_image_bytes=settings.max_image_bytes,
            max_installer_bytes=settings.max_installer_bytes,
        ),
    )


@router.get("")
def read_me(user: CurrentMember, session: SessionDep, request: Request) -> Me:
    return describe_me(session, user, request.app.state.settings)


# 회원 ID는 로그인한 본인에게서만 얻는다. 남의 토큰은 관리자도 바꾸거나 지울 수 없다.


@router.put("/github-token")
def put_github_token(
    body: GithubTokenRequest, user: CurrentMember, session: SessionDep, box: SecretBoxDep
) -> GithubTokenInfo:
    last4, updated_at = save_token(session, box, user_id=user.id, token=body.token)
    return GithubTokenInfo(registered=True, last4=last4, updated_at=updated_at)


@router.delete("/github-token", status_code=204)
def delete_github_token(user: CurrentMember, session: SessionDep) -> None:
    delete_token(session, user_id=user.id)
