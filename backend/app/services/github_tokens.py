"""회원의 GitHub 토큰 (TRD 6.6, PRD G-7, M-6)."""

import uuid
from datetime import datetime

from pydantic import SecretStr
from sqlalchemy import delete, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from app.db import run_transaction
from app.models import GithubToken, utcnow
from app.security import SecretBox


def save_token(
    session: Session, box: SecretBox, *, user_id: uuid.UUID, token: SecretStr
) -> tuple[str, datetime]:
    """등록하거나 교체하고, 끝 4자리와 저장 시각을 준다.

    이전 암호문은 읽지 않으므로 암호화 키를 잃은 뒤에도 교체할 수 있다. 한 문장으로 저장해
    같은 회원의 첫 등록이 동시에 와도 실패하지 않고 마지막 값이 남는다.
    """
    last4, updated_at = token.get_secret_value()[-4:], utcnow()
    values = {"encrypted_token": box.encrypt(token), "last4": last4, "updated_at": updated_at}
    statement = (
        insert(GithubToken).values(user_id=user_id, **values).on_duplicate_key_update(**values)
    )
    run_transaction(session, lambda session: session.execute(statement).close())
    return last4, updated_at


def delete_token(session: Session, *, user_id: uuid.UUID) -> None:
    """없으면 아무 일도 하지 않는다."""
    statement = delete(GithubToken).where(GithubToken.user_id == user_id)
    run_transaction(session, lambda session: session.execute(statement).close())


def load_requester_token(
    session: Session, box: SecretBox, *, requested_by: uuid.UUID
) -> SecretStr | None:
    """자동 정리를 요청한 본인의 토큰 원문. 등록하지 않았으면 None이다.

    `requested_by`에는 `ImportJob.requested_by`만 넘긴다. 프로그램 소유자의 ID를 넘기면 관리자가
    다시 정리할 때 회원의 토큰을 쓰게 된다 (G-7). 원문은 응답, 로그, DB에 넣지 않는다.

    암호문을 읽을 수 없으면 `SecretUnreadableError`를 던진다. 토큰이 없는 것처럼 계속하면
    비공개 저장소가 '없는 저장소'로 잘못 안내되므로, 토큰을 다시 등록하라고 알려야 한다.
    """
    encrypted = session.scalar(
        select(GithubToken.encrypted_token).where(GithubToken.user_id == requested_by)
    )
    return None if encrypted is None else box.decrypt(encrypted)
