"""비밀번호 재설정 링크와 새 비밀번호 저장 (TRD 6.3).

토큰을 만들 때도 쓸 때도 회원 행을 먼저 잠근다. 그래서 한 회원의 일은 차례로 처리되고, 로그인과
겹쳐도 지운 뒤에 옛 비밀번호로 만든 세션이 끼어들지 않는다.
"""

import logging
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.orm import Session, sessionmaker

from app.config import Settings
from app.db import run_transaction
from app.errors import AppError, ErrorCode
from app.models import PasswordResetToken, User, UserSession, utcnow
from app.security import hash_password, hash_token, new_token
from app.services.mailer import send_mail

RESET_LIFETIME = timedelta(minutes=30)

MAIL_SUBJECT = "[프로그램 관리 포털] 비밀번호 재설정"
MAIL_BODY = """\
비밀번호 재설정 요청을 받았습니다. 아래 링크를 열어 새 비밀번호를 정해 주세요.

{url}

링크는 30분 동안 한 번만 쓸 수 있습니다. 새로 요청하면 이전 링크는 쓸 수 없습니다.
요청한 적이 없다면 이 메일을 무시해 주세요. 비밀번호는 바뀌지 않습니다.
"""

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ResetLink:
    url: str = field(repr=False)
    expires_at: datetime


def create_reset_link(session: Session, settings: Settings, user_id: uuid.UUID) -> ResetLink:
    """새 링크를 만들고 이전 링크를 무효로 한다. 회원이 없으면 NOT_FOUND를 던진다.

    이전 토큰을 지우므로 만료된 행도 회원마다 하나를 넘지 않아 따로 정리하지 않는다.
    """
    token = new_token()

    def replace(session: Session) -> datetime:
        if not session.get(User, user_id, with_for_update=True):
            raise AppError(ErrorCode.NOT_FOUND)
        session.execute(delete(PasswordResetToken).where(PasswordResetToken.user_id == user_id))
        expires_at = utcnow() + RESET_LIFETIME
        session.add(
            PasswordResetToken(user_id=user_id, token_hash=hash_token(token), expires_at=expires_at)
        )
        return expires_at

    expires_at = run_transaction(session, replace)
    # 요청의 Host 헤더를 쓰면 남의 주소로 가는 링크를 만들 수 있으므로 설정값만 쓴다.
    return ResetLink(f"{settings.public_origin}/reset-password#token={token}", expires_at)


def mail_reset_link(factory: sessionmaker[Session], settings: Settings, email: str) -> None:
    """가입된 이메일이면 링크를 보낸다. 응답 뒤에 `MailQueue`에서 실행한다.

    가입 여부에 따라 달라지는 일을 모두 여기서 하므로 응답 시간으로 알 수 없다. 실패해도
    요청한 사람에게 알리지 않고 로그에만 남긴다.
    """
    with factory() as session:
        user_id = session.scalar(select(User.id).where(User.email == email))
        if not user_id:
            return
        link = create_reset_link(session, settings, user_id)
    # 연결을 돌려준 뒤에 보낸다.
    extra = {"user_id": str(user_id)}
    try:
        send_mail(settings, to=email, subject=MAIL_SUBJECT, body=MAIL_BODY.format(url=link.url))
    except Exception:
        logger.exception("password reset mail failed", extra=extra)
    else:
        logger.info("password reset mail sent", extra=extra)


def reset_password(session: Session, *, token: str, password: str) -> uuid.UUID:
    """토큰을 써서 비밀번호를 바꾸고 회원의 세션을 모두 지운다. 회원 상태는 그대로다 [K-9]."""
    token_hash = hash_token(token)
    # 틀린 토큰으로 비싼 해시를 시키지 못하게 먼저 확인한다.
    user_id = _find_token(session, token_hash).user_id
    session.rollback()  # 해시 자리를 기다리는 동안 DB 연결을 잡고 있지 않는다.
    # 토큰을 쓰기 전에 해시한다. 서버가 바빠 429가 되어도 링크를 다시 쓸 수 있다.
    password_hash = hash_password(password)

    def save(session: Session) -> None:
        user = session.get_one(User, user_id, with_for_update=True)
        # 해시하는 사이에 다른 요청이 썼거나 새 링크로 바뀌었는지, 잠근 뒤 다시 확인한다.
        found = _find_token(session, token_hash)
        found.used_at = utcnow()
        user.password_hash = password_hash
        session.execute(delete(UserSession).where(UserSession.user_id == user_id))

    run_transaction(session, save)
    return user_id


def _find_token(session: Session, token_hash: bytes) -> PasswordResetToken:
    found = session.scalar(
        select(PasswordResetToken).where(
            PasswordResetToken.token_hash == token_hash,
            PasswordResetToken.used_at.is_(None),
            PasswordResetToken.expires_at > utcnow(),
        )
    )
    if not found:
        raise AppError(ErrorCode.RESET_TOKEN_INVALID)
    return found
