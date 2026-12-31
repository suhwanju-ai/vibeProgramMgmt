"""즐겨찾기, 조회수와 다운로드 수 (5단계 계약 3장).

같은 사람인지는 메모리의 `RateLimiter`로만 확인하고, 누가 무엇을 봤는지는 DB에 남기지 않는다.
"""

import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from sqlalchemy import Uuid, bindparam, delete, func, select, text
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.access import can_edit, can_see_stats, find_visible_program, lock_member
from app.db import MISSING_PARENT, run_transaction
from app.errors import AppError, ErrorCode
from app.models import Program, ProgramFavorite, ProgramStats, User, utcnow
from app.security import RateLimiter, RateRule

DAY = 24 * 60 * 60
VIEW = RateRule("program view", limit=1, window_seconds=DAY)
DOWNLOAD = RateRule("file download", limit=1, window_seconds=DAY)

logger = logging.getLogger(__name__)


# --- 응답에 더하는 항목 ---


@dataclass(frozen=True)
class StatCounts:
    view_count: int
    download_count: int
    favorite_count: int


@dataclass(frozen=True)
class Usage:
    is_favorite: bool
    stats: StatCounts | None  # 볼 수 없는 사람에게는 None


def read_usage(
    session: Session, viewer: User | None, programs: Sequence[Program]
) -> dict[uuid.UUID, Usage]:
    """프로그램 수와 관계없이 조회 수가 같다. 방문자에게는 조회하지 않는다."""
    favorites: set[uuid.UUID] = set()
    if viewer and programs:
        favorites.update(
            session.scalars(
                select(ProgramFavorite.program_id).where(
                    ProgramFavorite.user_id == viewer.id,
                    ProgramFavorite.program_id.in_([program.id for program in programs]),
                )
            )
        )
    stats = _read_stats(session, [item.id for item in programs if can_see_stats(viewer, item)])
    return {
        program.id: Usage(is_favorite=program.id in favorites, stats=stats.get(program.id))
        for program in programs
    }


def _read_stats(session: Session, program_ids: list[uuid.UUID]) -> dict[uuid.UUID, StatCounts]:
    if not program_ids:
        return {}
    counts = {
        program_id: (views, downloads)
        for program_id, views, downloads in session.execute(
            select(
                ProgramStats.program_id, ProgramStats.view_count, ProgramStats.download_count
            ).where(ProgramStats.program_id.in_(program_ids))
        )
    }
    favorites = {
        program_id: count
        for program_id, count in session.execute(
            select(ProgramFavorite.program_id, func.count())
            .where(ProgramFavorite.program_id.in_(program_ids))
            .group_by(ProgramFavorite.program_id)
        )
    }
    return {id: StatCounts(*counts.get(id, (0, 0)), favorites.get(id, 0)) for id in program_ids}


# --- 즐겨찾기 ---


def add_favorite(session: Session, *, member_id: uuid.UUID, program_id: uuid.UUID) -> None:
    """이미 추가했으면 처음 추가한 시각을 그대로 둔다."""

    def add(session: Session) -> None:
        member = lock_member(session, member_id)
        find_visible_program(session, member, program_id)
        statement = insert(ProgramFavorite).values(
            user_id=member_id, program_id=program_id, created_at=utcnow()
        )
        session.execute(statement.on_duplicate_key_update(created_at=ProgramFavorite.created_at))

    try:
        run_transaction(session, add)
    except IntegrityError as exc:
        if exc.orig and exc.orig.args[0] == MISSING_PARENT:  # 확인한 뒤에 지워졌다.
            raise AppError(ErrorCode.NOT_FOUND) from None
        raise


def remove_favorite(session: Session, *, member_id: uuid.UUID, program_id: uuid.UUID) -> None:
    """없는 프로그램이나 볼 수 없는 프로그램이어도 똑같이 끝난다."""

    def remove(session: Session) -> None:
        lock_member(session, member_id)
        session.execute(
            delete(ProgramFavorite).where(
                ProgramFavorite.user_id == member_id, ProgramFavorite.program_id == program_id
            )
        )

    run_transaction(session, remove)


# --- 세기 ---


def count_view(
    session: Session, limiter: RateLimiter, viewer: User | None, ip: str, program: Program
) -> None:
    if not can_edit(viewer, program):
        _count_once(session, limiter, VIEW, "view_count", viewer, ip, program.id, program.id)


def count_download(
    session: Session,
    limiter: RateLimiter,
    viewer: User | None,
    ip: str,
    program: Program,
    file_id: uuid.UUID,
) -> None:
    if not can_edit(viewer, program):
        _count_once(session, limiter, DOWNLOAD, "download_count", viewer, ip, program.id, file_id)


def _count_once(
    session: Session,
    limiter: RateLimiter,
    rule: RateRule,
    column: Literal["view_count", "download_count"],
    viewer: User | None,
    ip: str,
    program_id: uuid.UUID,
    target_id: uuid.UUID,
) -> None:
    """같은 사람이 같은 대상을 24시간 안에 다시 열면 세지 않는다. 세지 못해도 예외를 내지 않는다."""
    who = str(viewer.id) if viewer else ip
    try:
        hit = limiter.acquire((rule, f"{target_id} {who}"))
    except AppError:
        return
    try:
        run_transaction(session, lambda session: _increase(session, column, program_id))
    except SQLAlchemyError:
        hit.release()
        logger.exception("usage count failed")


def _increase(
    session: Session, column: Literal["view_count", "download_count"], program_id: uuid.UUID
) -> None:
    """1을 더한다. 값을 읽고 나서 쓰지 않으므로 동시에 와도 빠지지 않는다.

    INSERT는 외래 키 때문에 프로그램 행의 잠금을 기다린다. 행이 있으면 UPDATE만 해서 수정이나
    파일 올리기를 기다리지 않게 하고, 처음 셀 때도 1초까지만 기다린다.
    """
    limit = "SET STATEMENT innodb_lock_wait_timeout = 1 FOR"
    add = f"{column} = {column} + 1"
    statements = (
        f"{limit} UPDATE program_stats SET {add} WHERE program_id = :program_id",
        f"{limit} INSERT INTO program_stats (program_id, {column}) VALUES (:program_id, 1)"
        f" ON DUPLICATE KEY UPDATE {add}",
    )
    for statement in statements:
        query = text(statement).bindparams(bindparam("program_id", program_id, Uuid()))
        if session.connection().execute(query).rowcount:
            return
