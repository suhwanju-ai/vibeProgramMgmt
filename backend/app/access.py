"""공개 범위와 권한 판단. 라우터에서 따로 비교하지 않고 이 모듈만 쓴다 (TRD 6.5)."""

from typing import Annotated

from fastapi import Depends, Request

from app.db import SessionDep
from app.errors import AppError, ErrorCode
from app.models import User
from app.services.sessions import find_session_user, read_session_cookie


def require_member(request: Request, session: SessionDep) -> User:
    """로그인한 활성 회원(관리자 포함). 아니면 401."""
    token = read_session_cookie(request)
    user = find_session_user(session, token) if token else None
    if not user:
        raise AppError(ErrorCode.UNAUTHENTICATED)
    request.state.user_id = str(user.id)  # 접속 로그에 남는다.
    return user


CurrentMember = Annotated[User, Depends(require_member)]


def require_admin(user: CurrentMember) -> User:
    """관리자. 로그인하지 않았으면 401, 관리자가 아니면 403."""
    if user.role != "admin":
        raise AppError(ErrorCode.FORBIDDEN)
    return user


CurrentAdmin = Annotated[User, Depends(require_admin)]


def recheck_admin(user: User | None) -> None:
    """요청을 확인한 뒤에 정지된 관리자를 막는다. 행을 잠그고 다시 읽은 회원을 넘긴다."""
    if not user or user.status != "active":
        raise AppError(ErrorCode.UNAUTHENTICATED)
    if user.role != "admin":
        raise AppError(ErrorCode.FORBIDDEN)
