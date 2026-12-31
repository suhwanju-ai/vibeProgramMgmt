"""회원의 GitHub 토큰 (TRD 6.6, PRD G-7, M-6)."""

import uuid
from dataclasses import dataclass
from datetime import datetime

from pydantic import SecretStr
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from app.db import run_transaction
from app.errors import AppError, ErrorCode
from app.models import GithubToken, utcnow
from app.security import SecretBox


@dataclass(frozen=True)
class TokenInfo:
    """본인에게 보여 주는 정보. 원문과 암호문은 없다."""

    last4: str
    updated_at: datetime
    allow_background: bool


def read_token_info(session: Session, *, user_id: uuid.UUID) -> TokenInfo | None:
    row = session.execute(
        select(GithubToken.last4, GithubToken.updated_at, GithubToken.allow_background).where(
            GithubToken.user_id == user_id
        )
    ).one_or_none()
    return TokenInfo(row.last4, row.updated_at, row.allow_background) if row else None


def save_token(
    session: Session, box: SecretBox, *, user_id: uuid.UUID, token: SecretStr
) -> TokenInfo:
    """등록하거나 교체한다. 교체하면 자동 확인의 허용은 그대로 남는다.

    이전 암호문은 읽지 않으므로 암호화 키를 잃은 뒤에도 교체할 수 있다. 한 문장으로 저장해
    같은 회원의 첫 등록이 동시에 와도 실패하지 않고 마지막 값이 남는다.
    """
    last4, updated_at = token.get_secret_value()[-4:], utcnow()
    values = {"encrypted_token": box.encrypt(token), "last4": last4, "updated_at": updated_at}
    statement = (
        insert(GithubToken).values(user_id=user_id, **values).on_duplicate_key_update(**values)
    )

    def save(session: Session) -> TokenInfo:
        session.execute(statement)
        info = read_token_info(session, user_id=user_id)
        assert info  # 방금 저장했고, 커밋할 때까지 그 행을 잠그고 있다.
        return info

    return run_transaction(session, save)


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


def set_allow_background(
    session: Session, *, user_id: uuid.UUID, allow: bool
) -> tuple[TokenInfo, bool]:
    """트랜잭션 안에서 부른다. 바뀌었는지도 함께 준다. 토큰이 없으면 NOT_FOUND를 던진다."""
    mine = GithubToken.user_id == user_id
    before = session.scalar(select(GithubToken.allow_background).where(mine).with_for_update())
    if before is None:
        raise AppError(ErrorCode.NOT_FOUND)
    session.execute(
        update(GithubToken)
        .where(mine)
        # `updated_at`은 토큰을 바꾼 시각이다. 적지 않으면 `onupdate`가 바꾼다.
        .values(allow_background=allow, updated_at=GithubToken.updated_at)
    )
    info = read_token_info(session, user_id=user_id)
    assert info
    return info, before != allow


def read_background_token(session: Session, *, owner_id: uuid.UUID) -> str | None:
    """저장소 변경 확인에 쓸 프로그램 소유자의 토큰 암호문. 허용하지 않았으면 None이다 (R-4).

    `owner_id`에는 확인할 `Program.owner_id`만 넘긴다. 요청에 쓰기 전에 `allows_owner_token`으로
    소유자가 저장한 주소인지도 확인한다. 자동 정리에는 쓰지 않는다(G-7).
    """
    return session.scalar(
        select(GithubToken.encrypted_token).where(
            GithubToken.user_id == owner_id, GithubToken.allow_background
        )
    )
