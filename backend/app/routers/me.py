"""내 정보 (API 계약 3.5)."""

import uuid

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.access import CurrentMember
from app.db import SessionDep
from app.models import GithubToken, Role, User
from app.outputs import UtcTime

router = APIRouter(prefix="/api/me")


class GithubTokenInfo(BaseModel):
    registered: bool = False
    last4: str | None = None
    updated_at: UtcTime | None = None


class Me(BaseModel):
    id: uuid.UUID
    email: str
    name: str
    role: Role
    created_at: UtcTime
    github_token: GithubTokenInfo


def describe_me(session: Session, user: User) -> Me:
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
    )


@router.get("")
def read_me(user: CurrentMember, session: SessionDep) -> Me:
    return describe_me(session, user)
