"""프로그램별 의견과 개선 요청 (5단계 계약 4장).

잠금 순서는 회원 행 → 의견 행이다. 볼 수 있는지는 잠그지 않고 확인한다 (계약 6장).
"""

import uuid
from collections.abc import Mapping, Sequence
from datetime import timedelta
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.access import (
    FeedbackBox,
    FoundFeedback,
    feedback_visible_to,
    find_deletable_feedback,
    find_respondable_feedback,
    find_visible_program,
    lock_member,
    select_feedback,
)
from app.db import MISSING_PARENT, run_transaction
from app.errors import AppError, ErrorCode
from app.models import Feedback, FeedbackKind, FeedbackStatus, Program, User, utcnow
from app.security import RateLimiter, RateRule

SEND = RateRule("feedback", limit=10, window_seconds=60 * 60)


def list_feedback(
    session: Session,
    member: User,
    *,
    box: FeedbackBox,
    program_id: uuid.UUID | None,
    status: FeedbackStatus | None,
    kind: FeedbackKind | None,
    page: int,
    size: int,
) -> tuple[Sequence[FoundFeedback], int]:
    """`box`가 `all`인지는 확인하지 않는다. `AllowedFeedbackBox`로 받은 값만 넘긴다."""
    conditions = [feedback_visible_to(member)]
    if box == "received":
        conditions.append(Program.owner_id == member.id)
    elif box == "sent":
        conditions.append(Feedback.author_id == member.id)
    if program_id:
        conditions.append(Feedback.program_id == program_id)
    if status:
        conditions.append(Feedback.status == status)
    if kind:
        conditions.append(Feedback.kind == kind)

    count = select(func.count()).select_from(Feedback)
    count = count.join(Program, Program.id == Feedback.program_id).where(*conditions)
    total = session.scalar(count) or 0
    offset = (page - 1) * size
    if offset >= total:  # DB가 받지 못하는 큰 값도 여기서 걸러진다.
        return [], total
    rows = session.execute(
        select_feedback(member)
        .where(*conditions)
        .order_by(Feedback.created_at.desc(), Feedback.id.desc())
        .offset(offset)
        .limit(size)
    )
    return [(feedback, program, name) for feedback, program, name in rows], total


def create_feedback(
    session: Session,
    limiter: RateLimiter,
    *,
    member_id: uuid.UUID,
    program_id: uuid.UUID,
    kind: FeedbackKind,
    body: str,
) -> FoundFeedback:
    def create(session: Session) -> FoundFeedback:
        author = lock_member(session, member_id)
        program = find_visible_program(session, author, program_id)
        now = utcnow()
        feedback = Feedback(
            program_id=program.id,
            author_id=author.id,
            kind=kind,
            body=body,
            status="open",
            created_at=now,
            updated_at=now,
        )
        session.add(feedback)
        session.flush()
        return feedback, program, author.name

    hit = limiter.acquire((SEND, str(member_id)))
    try:
        return run_transaction(session, create)
    except Exception as exc:
        hit.release()  # 저장하지 못한 것은 세지 않는다.
        if isinstance(exc, IntegrityError) and exc.orig and exc.orig.args[0] == MISSING_PARENT:
            raise AppError(ErrorCode.NOT_FOUND) from None  # 확인한 뒤에 지워졌다.
        raise


def respond(
    session: Session, *, actor_id: uuid.UUID, feedback_id: uuid.UUID, values: Mapping[str, Any]
) -> FoundFeedback:
    """`values`에 있는 `status`, `reply`만 바꾼다."""

    def change(session: Session) -> FoundFeedback:
        actor = lock_member(session, actor_id)
        _, program, author_name = find_respondable_feedback(session, actor, feedback_id)
        # 의견 행만 잠그고 다시 읽는다. 그사이 다른 사람이 바꾼 값과 비교해야 한다.
        feedback = session.scalar(
            select(Feedback)
            .where(Feedback.id == feedback_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if not feedback:
            raise AppError(ErrorCode.NOT_FOUND)
        changed = {name: new for name, new in values.items() if getattr(feedback, name) != new}
        for name, new in changed.items():
            setattr(feedback, name, new)
        if changed:
            feedback.updated_at = max(utcnow(), feedback.updated_at + timedelta(milliseconds=1))
        return feedback, program, author_name

    return run_transaction(session, change)


def delete_feedback(session: Session, *, actor_id: uuid.UUID, feedback_id: uuid.UUID) -> None:
    def remove(session: Session) -> None:
        actor = lock_member(session, actor_id)
        find_deletable_feedback(session, actor, feedback_id)
        removed = session.scalar(
            delete(Feedback).where(Feedback.id == feedback_id).returning(Feedback.id)
        )
        if not removed:  # 확인한 뒤에 다른 요청이 지웠다.
            raise AppError(ErrorCode.NOT_FOUND)

    run_transaction(session, remove)
