"""로그인과 세션 (TRD 6.1, 6.2)."""

from datetime import timedelta

from fastapi import Request, Response
from sqlalchemy import delete, or_, select, update
from sqlalchemy.orm import Session

from app.config import Settings
from app.db import run_transaction
from app.errors import AppError, ErrorCode
from app.models import User, UserSession, UserStatus, utcnow
from app.security import (
    HashBusyError,
    hash_password,
    hash_token,
    needs_rehash,
    new_token,
    verify_password,
)

SESSION_LIFETIME = timedelta(days=30)
SESSION_IDLE = timedelta(days=7)
# 요청마다 쓰지 않도록 마지막 사용 시각은 이 간격으로만 고친다.
TOUCH_INTERVAL = timedelta(minutes=1)


# --- 쿠키 (API 계약 2.2) ---


def _cookie_name(settings: Settings) -> str:
    if settings.cookie_secure:
        return "__Host-session"
    # 쿠키는 같은 주소의 다른 포트와 함께 쓰인다. 흔한 이름이면 다른 서비스의 쿠키와 서로 덮어쓴다.
    return "portal-session" if settings.plain_http else "session"


def read_session_cookie(request: Request) -> str | None:
    return request.cookies.get(_cookie_name(request.app.state.settings))


def set_session_cookie(response: Response, settings: Settings, token: str) -> None:
    response.set_cookie(
        _cookie_name(settings),
        token,
        max_age=int(SESSION_LIFETIME.total_seconds()),
        secure=settings.cookie_secure,
        httponly=True,
        samesite="lax",
    )


def delete_session_cookie(response: Response, settings: Settings) -> None:
    # __Host- 쿠키는 지울 때도 Secure와 Path=/가 있어야 브라우저가 받아들인다.
    response.delete_cookie(
        _cookie_name(settings), secure=settings.cookie_secure, httponly=True, samesite="lax"
    )


# --- 세션 ---


def log_in(
    session: Session, *, email: str, password: str, old_token: str | None
) -> tuple[User, str]:
    """비밀번호를 확인하고 새 세션을 만든다. 회원과 쿠키에 담을 토큰을 준다.

    비밀번호가 틀리면 INVALID_CREDENTIALS, 맞지만 활성 회원이 아니면 ACCOUNT_*를 던진다.
    """
    found = session.execute(
        select(User.id, User.password_hash, User.status).where(User.email == email)
    ).one_or_none()
    session.rollback()  # 해시 자리를 기다리는 동안 DB 연결을 잡고 있지 않는다.

    if not verify_password(found.password_hash if found else None, password) or not found:
        raise AppError(ErrorCode.INVALID_CREDENTIALS)
    _check_status(found.status)
    new_hash = None
    if needs_rehash(found.password_hash):
        try:
            new_hash = hash_password(password)
        except HashBusyError:
            pass  # 비밀번호는 맞았다. 다시 해시하는 일은 다음 로그인에 맡긴다.
    token = new_token()

    def start(session: Session) -> User:
        # 검증하는 사이의 정지나 비밀번호 변경을 놓치지 않게 회원 행을 잠그고 다시 확인한다.
        user = session.get_one(User, found.id, with_for_update=True)
        if user.password_hash == found.password_hash:
            user.password_hash = new_hash or user.password_hash
        elif not verify_password(user.password_hash, password):
            raise AppError(ErrorCode.INVALID_CREDENTIALS)
        _check_status(user.status)

        now = utcnow()
        # 이 브라우저의 이전 세션과, 회원의 만료된 세션을 함께 지운다.
        if old_token:
            session.execute(
                delete(UserSession).where(UserSession.token_hash == hash_token(old_token))
            )
        session.execute(
            delete(UserSession).where(
                UserSession.user_id == user.id,
                or_(
                    UserSession.expires_at <= now,
                    UserSession.last_seen_at <= now - SESSION_IDLE,
                ),
            )
        )
        session.add(
            UserSession(
                user_id=user.id,
                token_hash=hash_token(token),
                created_at=now,
                last_seen_at=now,
                expires_at=now + SESSION_LIFETIME,
            )
        )
        return user

    return run_transaction(session, start), token


def _check_status(status: UserStatus) -> None:
    if status == "pending":
        raise AppError(ErrorCode.ACCOUNT_PENDING)
    if status == "suspended":
        raise AppError(ErrorCode.ACCOUNT_SUSPENDED)


def log_out(session: Session, token: str) -> None:
    statement = delete(UserSession).where(UserSession.token_hash == hash_token(token))
    run_transaction(session, lambda session: session.execute(statement).close())


def find_session_user(session: Session, token: str) -> User | None:
    """세션이 살아 있고 활성 상태인 회원. 상태는 매번 DB에서 읽는다."""
    now = utcnow()
    found = session.execute(
        select(User, UserSession.id, UserSession.last_seen_at)
        .join(UserSession, UserSession.user_id == User.id)
        .where(
            UserSession.token_hash == hash_token(token),
            UserSession.expires_at > now,
            UserSession.last_seen_at > now - SESSION_IDLE,
            User.status == "active",
        )
    ).one_or_none()
    if not found:
        return None
    user, session_id, last_seen_at = found
    if last_seen_at <= now - TOUCH_INTERVAL:
        statement = (
            update(UserSession)
            .where(UserSession.id == session_id, UserSession.last_seen_at < now)
            .values(last_seen_at=now)
        )
        run_transaction(session, lambda session: session.execute(statement).close())
    return user
