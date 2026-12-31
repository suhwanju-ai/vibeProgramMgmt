"""메뉴의 건수, 목록의 `attention` 조건과 `alerts` 항목 (6단계 계약 7장).

세 곳이 `CONDITIONS`의 같은 조건을 쓴다. 새 알림은 `CONDITIONS`, `Alerts`, `AlertCounts`에 더한다.
"""

import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, fields
from typing import Literal

from sqlalchemy import ColumnElement, and_, false, func, select
from sqlalchemy.orm import Session

from app.access import can_see_checks, editable_by
from app.models import Program, User
from app.services.repo_checks import repository_changed
from app.services.site_checks import site_blocked, site_down

Attention = Literal["repository_changed", "site_down", "site_blocked"]
# `Program`의 조건. 저장한 상태만 보지 않고 지금 주소, 상태, 소유자와 함께 계산한다.
CONDITIONS: dict[Attention, Callable[[], ColumnElement[bool]]] = {
    "repository_changed": repository_changed,
    "site_down": site_down,
    "site_blocked": site_blocked,
}


@dataclass(frozen=True)
class Alerts:
    """목록 항목에 주는 것. 이름은 `CONDITIONS`에 있어야 한다. 허용 대기는 장애가 아니라 뺀다."""

    repository_changed: bool
    site_down: bool


ALERT_NAMES: list[Attention] = [
    name for name in CONDITIONS if name in {field.name for field in fields(Alerts)}
]


@dataclass(frozen=True)
class AlertCounts:
    changed_repositories: int
    down_sites: int


def needs_attention(
    viewer: User | None, attention: Attention, *, checks_enabled: bool
) -> ColumnElement[bool]:
    """고칠 수 있는 프로그램으로 먼저 좁힌다. 남의 프로그램의 숨긴 상태를 알아낼 수 없다."""
    if not checks_enabled:
        return false()
    return and_(editable_by(viewer), CONDITIONS[attention]())


def read_alerts(
    session: Session, viewer: User | None, programs: Sequence[Program], *, checks_enabled: bool
) -> dict[uuid.UUID, Alerts]:
    """볼 수 있는 프로그램의 것만 준다. 프로그램 수와 관계없이 한 번만 조회한다."""
    ids = [program.id for program in programs if can_see_checks(viewer, program)]
    if not ids:
        return {}
    if not checks_enabled:
        return {id: Alerts(**dict.fromkeys(ALERT_NAMES, False)) for id in ids}
    flags = [CONDITIONS[name]().label(name) for name in ALERT_NAMES]
    rows = session.execute(select(Program.id, *flags).where(Program.id.in_(ids)))
    return {
        id: Alerts(**dict(zip(ALERT_NAMES, map(bool, values), strict=True))) for id, *values in rows
    }


def count_alerts(session: Session, member: User, *, checks_enabled: bool) -> AlertCounts:
    """저장소 변경은 관리자도 본인 것만 센다. 남의 것은 넘길 수 없기 때문이다.

    접속 장애는 관리자에게 전체를 센다 (W-3).
    """
    changed = needs_attention(member, "repository_changed", checks_enabled=checks_enabled)
    down = needs_attention(member, "site_down", checks_enabled=checks_enabled)
    return AlertCounts(
        changed_repositories=_count(session, and_(Program.owner_id == member.id, changed)),
        down_sites=_count(session, down),
    )


def _count(session: Session, condition: ColumnElement[bool]) -> int:
    return session.scalar(select(func.count()).select_from(Program).where(condition)) or 0
