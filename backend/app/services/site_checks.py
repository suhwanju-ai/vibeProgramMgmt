"""웹사이트 접속 점검 (TRD 8.6, 6단계 계약 6장).

`programs`의 행과 `updated_at`은 바꾸지 않는다. 잠금 순서는 회원 행 → 프로그램 행 → 점검 기록이다.
주소와 IP는 로그에 남기지 않는다.
"""

import logging
import threading
import uuid
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from functools import partial
from ipaddress import ip_address
from itertools import batched
from typing import Literal

from sqlalchemy import ColumnElement, and_, case, or_, select
from sqlalchemy.orm import Session, sessionmaker

from app.access import find_visible_program, lock_admin
from app.db import run_transaction
from app.errors import AppError, ErrorCode
from app.models import Program, ProgramSiteCheck, User, UserStatus, utcnow
from app.services.site_client import SiteResult, check_site, host_of

type SiteState = Literal["pending", "up", "down", "blocked", "off"]

INTERVAL = timedelta(minutes=10)
RETRY_INTERVAL = timedelta(minutes=2)
# 이보다 오래 점검하지 못했으면(서버를 껐거나 '운영 중'이 아니었음) 앞의 실패와 이어진 것이 아니다.
STALE_AFTER = timedelta(hours=1)
MAX_FAILURES = 3  # 이만큼 이어서 실패하면 장애다 [K-74].
WORKERS = 4
# 한 차례에 함께 판단하는 수. 결과는 한 차례가 끝나야 저장한다
# (보통 100초쯤, 다른 사이트를 앞당겨 점검하면 최악 4분쯤).
BATCH_SIZE = 40
# 이름이 다른 공인 사이트가 이만큼 모두 연결되지 않으면 포털의 인터넷이 끊긴 것으로 본다.
OFFLINE_PLACES = 3

BLOCKED_ERRORS = ("ADDRESS_INTERNAL", "ADDRESS_FORBIDDEN")
MESSAGES: dict[str, str] = {
    "DNS_FAILED": "주소를 찾을 수 없습니다.",
    "CONNECT_FAILED": "사이트에 연결하지 못했습니다.",
    "TLS_FAILED": "사이트의 인증서에 문제가 있습니다.",
    "TIMEOUT": "사이트가 10초 안에 답하지 않았습니다.",
    "HTTP_ERROR": "사이트가 오류({status})로 답했습니다.",
    "ADDRESS_INTERNAL": ("사내 주소라 점검하지 않습니다. 관리자에게 허용을 요청해 주세요."),
    "ADDRESS_FORBIDDEN": "점검할 수 없는 주소입니다.",
}

logger = logging.getLogger(__name__)


# --- 상태 ---


@dataclass(frozen=True)
class SiteApproval:
    """사내 주소의 허용. 관리자에게만 준다."""

    approved: bool
    website_url: str
    ip: str


@dataclass(frozen=True)
class SiteCheck:
    state: SiteState
    since: datetime | None = None
    checked_at: datetime | None = None
    http_status: int | None = None
    error_code: str | None = None
    approval: SiteApproval | None = None

    @property
    def message(self) -> str | None:
        if not self.error_code:
            return None
        return MESSAGES[self.error_code].format(status=self.http_status)


def _is_checked() -> ColumnElement[bool]:
    """점검하는 `Program`의 조건. `read_check`의 `off`와 같아야 한다."""
    active_owners = select(User.id).where(User.status == "active")
    return and_(
        Program.type == "website",
        Program.website_url.is_not(None),
        Program.status == "operating",
        Program.owner_id.in_(active_owners),
    )


def _is_current() -> ColumnElement[bool]:
    """기록이 지금 주소의 것인지. 경로는 대소문자를 구분하므로 DB의 기본 정렬 규칙을 쓰지 않는다."""
    return ProgramSiteCheck.website_url == Program.website_url.collate("utf8mb4_bin")


def _has_record(*conditions: ColumnElement[bool]) -> ColumnElement[bool]:
    found = select(ProgramSiteCheck.program_id).where(
        ProgramSiteCheck.program_id == Program.id, _is_current(), *conditions
    )
    return and_(_is_checked(), found.exists())


def site_down() -> ColumnElement[bool]:
    """장애인 `Program`의 조건. `read_check`의 `down`과 같아야 한다."""
    return _has_record(ProgramSiteCheck.state == "down")


def site_blocked() -> ColumnElement[bool]:
    """관리자의 허용을 기다리는 `Program`의 조건. 허용할 수 없는 주소는 빠진다."""
    return _has_record(
        ProgramSiteCheck.state == "blocked", ProgramSiteCheck.error_code == "ADDRESS_INTERNAL"
    )


def read_check(
    session: Session,
    program: Program,
    owner_status: UserStatus,
    *,
    checks_enabled: bool,
    shows_approval: bool,
) -> SiteCheck | None:
    """웹사이트가 아니면 None이다. 볼 수 있는지는 부르는 쪽이 확인한다."""
    if program.type != "website" or not program.website_url:
        return None
    row = session.get(ProgramSiteCheck, program.id, populate_existing=True)
    if row and row.website_url != program.website_url:
        row = None
    is_off = not checks_enabled or program.status != "operating" or owner_status != "active"
    approval = _read_approval(row, is_off=is_off) if row and shows_approval else None
    if is_off:
        return SiteCheck("off", approval=approval)
    if not row or row.state == "pending":
        return SiteCheck("pending", approval=approval)
    return SiteCheck(
        row.state, row.state_since, row.checked_at, row.http_status, row.error_code, approval
    )


def _read_approval(row: ProgramSiteCheck, *, is_off: bool) -> SiteApproval | None:
    if approved_ip := _approved_ip(row):
        return SiteApproval(True, row.website_url, approved_ip)
    if row.internal_ip and not is_off:
        return SiteApproval(False, row.website_url, row.internal_ip)
    return None


def _approved_ip(row: ProgramSiteCheck) -> str | None:
    """허용은 허용한 주소와 글자까지 같을 때만 유효하다."""
    return row.approved_ip if row.approved_url == row.website_url else None


# --- 요청 ---


def approve_site(
    session: Session,
    *,
    admin_id: uuid.UUID,
    program_id: uuid.UUID,
    website_url: str,
    ip: str,
    checks_enabled: bool,
) -> Program:
    """화면에서 확인한 주소와 IP가 지금 막힌 것과 같을 때만 허용한다. 다르면 EDIT_CONFLICT다."""

    def approve(session: Session) -> Program:
        program, row = _lock_for_admin(session, admin_id, program_id)
        owner = session.get_one(User, program.owner_id)
        check = read_check(
            session, program, owner.status, checks_enabled=checks_enabled, shows_approval=True
        )
        waiting = SiteApproval(False, website_url, str(ip_address(ip)))
        if not row or not check or check.state != "blocked" or check.approval != waiting:
            raise AppError(ErrorCode.EDIT_CONFLICT)
        row.approved_url, row.approved_ip = row.website_url, row.internal_ip
        _reset(row, utcnow())
        return program

    return run_transaction(session, approve)


def revoke_approval(session: Session, *, admin_id: uuid.UUID, program_id: uuid.UUID) -> None:
    def revoke(session: Session) -> None:
        _, row = _lock_for_admin(session, admin_id, program_id)
        if row and row.approved_ip:
            row.approved_url = row.approved_ip = None
            _reset(row, utcnow())

    run_transaction(session, revoke)


def _lock_for_admin(
    session: Session, admin_id: uuid.UUID, program_id: uuid.UUID
) -> tuple[Program, ProgramSiteCheck | None]:
    lock_admin(session, admin_id)
    admin = session.get_one(User, admin_id)
    program = find_visible_program(session, admin, program_id, for_update=True)
    return program, session.get(ProgramSiteCheck, program_id, with_for_update=True)


def forget_site(session: Session, program: Program) -> None:
    """주소가 바뀌었다. 허용도 지워서, 원래 주소로 되돌려도 살아나지 않게 한다."""
    row = session.get(ProgramSiteCheck, program.id, with_for_update=True)
    if row:
        session.delete(row)


def _reset(row: ProgramSiteCheck, now: datetime) -> None:
    """결과를 비우고 바로 다시 점검할 차례로 옮긴다. 허용은 그대로 둔다."""
    _set_state(row, "pending", now)
    row.checked_at = row.error_code = row.http_status = row.internal_ip = None
    row.fail_count, row.next_check_at = 0, now


def _set_state(
    row: ProgramSiteCheck, state: Literal["pending", "up", "down", "blocked"], now: datetime
) -> None:
    if row.state != state:
        row.state, row.state_since = state, now


# --- 점검 ---


@dataclass(frozen=True)
class _Claimed:
    program_id: uuid.UUID
    website_url: str = field(repr=False)
    approved_ip: str | None = field(repr=False)
    is_down: bool
    next_check_at: datetime


@dataclass(frozen=True)
class _Checked:
    claimed: _Claimed
    result: SiteResult

    @property
    def is_public(self) -> bool:
        """포털의 인터넷이 되는지 알려 주는 점검인지. 사내 주소의 결과로는 알 수 없다."""
        return not self.claimed.approved_ip and self.result.error not in BLOCKED_ERRORS


class SiteChecker:
    """때가 된 사이트를 한 차례에 `BATCH_SIZE`개까지, 동시에 `WORKERS`개씩 점검한다."""

    name = "site"

    def __init__(self, session_factory: sessionmaker[Session]) -> None:
        self._session_factory = session_factory

    def run_due(self, stopping: threading.Event) -> None:
        with self._session_factory() as session:
            due = _find_due(session)
        for ids in batched(due, BATCH_SIZE, strict=False):
            if stopping.is_set():
                return
            self._check_batch(ids, stopping)

    def _check_batch(self, ids: Sequence[uuid.UUID], stopping: threading.Event) -> None:
        checked = self._check_all(ids, stopping)
        failed = _all_unreachable(checked)
        is_offline = False
        if any(not item.claimed.is_down for item in failed) and not stopping.is_set():
            # 이 사이트들만의 문제인지 알려고 정상이던 다른 사이트를 앞당겨 점검한다 (계약 6.4).
            with self._session_factory() as session:
                others = _find_others(session, {host_of(i.claimed.website_url) for i in failed})
            for some in batched(others, OFFLINE_PLACES, strict=False):
                checked += self._check_all(some, stopping, is_early=True)
                failed = _all_unreachable(checked)
                # 같은 서버의 사이트만 나왔으면 아직 알 수 없으므로 더 찾아본다.
                if not failed or _count_places(failed) >= OFFLINE_PLACES or stopping.is_set():
                    break
            is_offline = _count_places(failed) >= OFFLINE_PLACES
        if is_offline:
            logger.warning("site checks look offline")
        discarded = {item.claimed.program_id for item in failed} if is_offline else set()
        for item in checked:
            if stopping.is_set():
                return  # 중단된 점검의 결과는 버린다.
            program_id = item.claimed.program_id
            with _logged(program_id), self._session_factory() as session:
                is_discarded = program_id in discarded
                run_transaction(session, partial(_save, item=item, is_discarded=is_discarded))

    def _check_all(
        self, ids: Iterable[uuid.UUID], stopping: threading.Event, *, is_early: bool = False
    ) -> list[_Checked]:
        checked: list[_Checked] = []

        def check(program_id: uuid.UUID) -> None:
            with _logged(program_id):
                with self._session_factory() as session:
                    claim = partial(_claim, program_id=program_id, is_early=is_early)
                    claimed = run_transaction(session, claim)
                if claimed:  # 외부 응답을 기다리는 동안 DB 연결을 잡지 않는다.
                    result = check_site(claimed.website_url, claimed.approved_ip)
                    checked.append(_Checked(claimed, result))

        _run_parallel(check, ids, stopping)
        return checked


class _logged:
    """하나가 실패해도 나머지는 한다."""

    def __init__(self, program_id: uuid.UUID) -> None:
        self._program_id = program_id

    def __enter__(self) -> None:
        pass

    def __exit__(self, kind: object, exc: BaseException | None, traceback: object) -> bool:
        if not isinstance(exc, Exception):
            return False
        logger.error("site check failed", exc_info=exc, extra={"program_id": self._program_id})
        return True


def _run_parallel(
    work: Callable[[uuid.UUID], None], ids: Iterable[uuid.UUID], stopping: threading.Event
) -> None:
    """`ThreadPoolExecutor`의 스레드는 끝날 때까지 프로세스를 붙잡으므로 데몬 스레드를 쓴다."""
    waiting = list(reversed(list(ids)))

    def run() -> None:
        while not stopping.is_set():
            try:
                program_id = waiting.pop()
            except IndexError:
                return
            work(program_id)

    threads = [
        threading.Thread(target=run, name="site-worker", daemon=True)
        for _ in range(min(WORKERS, len(waiting)))
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()


def _all_unreachable(checked: list[_Checked]) -> list[_Checked]:
    """공인 사이트가 하나도 연결되지 않았으면 그것들, 하나라도 연결됐으면 빈 목록이다."""
    public = [item for item in checked if item.is_public]
    return [] if any(item.result.is_connected for item in public) else public


def _count_places(items: Iterable[_Checked]) -> int:
    """서로 다른 곳의 수. 이름이 같거나 IP가 하나라도 겹치면 한 곳이다. IP를 모르면 이름만 본다.

    한 서버에 이름을 여러 개 둔 것이 함께 멈춘 때를 인터넷이 끊긴 것으로 보지 않게 한다.
    """
    places: list[set[str]] = []
    for item in items:
        place = {host_of(item.claimed.website_url), *item.result.addresses}
        apart = []
        for other in places:
            if other.isdisjoint(place):
                apart.append(other)
            else:
                place |= other
        places = [*apart, place]
    return len(places)


def _find_due(session: Session) -> list[uuid.UUID]:
    """때가 된 프로그램을 오래 기다린 순서로. 기록이 없거나 주소가 바뀐 것도 들어간다."""
    is_stale = or_(ProgramSiteCheck.program_id.is_(None), ~_is_current())
    waiting_since = case((is_stale, Program.updated_at), else_=ProgramSiteCheck.next_check_at)
    statement = (
        select(Program.id)
        .outerjoin(ProgramSiteCheck, ProgramSiteCheck.program_id == Program.id)
        .where(_is_checked(), or_(is_stale, ProgramSiteCheck.next_check_at <= utcnow()))
        .order_by(waiting_since, Program.id)
    )
    return list(session.scalars(statement))


def _find_others(session: Session, hosts: set[str]) -> list[uuid.UUID]:
    """`hosts`가 아닌 이름의 정상인 공인 사이트. 최근에 점검한 것부터 이름마다 하나다."""
    statement = (
        select(Program.id, ProgramSiteCheck.website_url)
        .join(ProgramSiteCheck, ProgramSiteCheck.program_id == Program.id)
        .where(
            _is_checked(),
            _is_current(),
            ProgramSiteCheck.state == "up",
            ProgramSiteCheck.fail_count == 0,
            ProgramSiteCheck.approved_ip.is_(None),
        )
        .order_by(ProgramSiteCheck.checked_at.desc(), Program.id)
    )
    seen, found = set(hosts), []
    for program_id, url in session.execute(statement):
        if (host := host_of(url)) not in seen:
            seen.add(host)
            found.append(program_id)
        if len(found) == BATCH_SIZE:
            break
    return found


def _lock_program(session: Session, program_id: uuid.UUID) -> Program | None:
    """점검하는 프로그램이면 저장할 때까지 지워지거나 주소가 바뀌지 않게 한다."""
    statement = select(Program).where(Program.id == program_id, _is_checked())
    return session.scalar(statement.with_for_update(read=True))


def _claim(session: Session, *, program_id: uuid.UUID, is_early: bool) -> _Claimed | None:
    """요청하기 전에 다음 시각을 미뤄 적는다. 처리하다 멈춰도 되풀이해 부르지 않는다."""
    program = _lock_program(session, program_id)
    if not program or not program.website_url:
        return None
    row = session.get(ProgramSiteCheck, program_id, with_for_update=True)
    now = utcnow()
    if not row:
        row = ProgramSiteCheck(program_id=program_id, website_url=program.website_url)
        session.add(row)
        _reset(row, now)
    elif row.website_url != program.website_url:
        row.website_url, row.approved_url, row.approved_ip = program.website_url, None, None
        _reset(row, now)
    elif row.next_check_at > now and not is_early:
        return None
    elif row.next_check_at < now - STALE_AFTER:
        row.fail_count = 0
    row.next_check_at = now + INTERVAL
    return _Claimed(
        program_id=program_id,
        website_url=row.website_url,
        approved_ip=_approved_ip(row),
        is_down=row.state == "down",
        next_check_at=row.next_check_at,
    )


def _save(session: Session, *, item: _Checked, is_discarded: bool) -> None:
    claimed, result = item.claimed, item.result
    program = _lock_program(session, claimed.program_id)
    row = session.get(ProgramSiteCheck, claimed.program_id, with_for_update=True)
    if (
        not program
        or not row
        or not claimed.website_url == program.website_url == row.website_url
        or row.next_check_at != claimed.next_check_at  # 그사이 관리자가 허용하거나 취소했다.
    ):
        return
    now = utcnow()
    if is_discarded:
        row.next_check_at = now + RETRY_INTERVAL
        return
    logger.info("site check", extra={"program_id": claimed.program_id, "error_code": result.error})
    if result.addresses and claimed.approved_ip not in result.addresses:
        row.approved_url = row.approved_ip = None  # 이름이 더는 허용한 IP를 가리키지 않는다.
    row.checked_at = now
    row.internal_ip = result.internal_ip
    if result.error is None:
        _set_state(row, "up", now)
        row.fail_count, row.error_code, row.http_status = 0, None, result.http_status
        return
    if result.error in BLOCKED_ERRORS:
        _set_state(row, "blocked", now)
        row.fail_count, row.error_code, row.http_status = 0, result.error, None
        return
    row.fail_count += 1
    if row.state != "down" and row.fail_count < MAX_FAILURES:
        row.next_check_at = now + RETRY_INTERVAL
        if row.state == "blocked":
            _set_state(row, "pending", now)
            row.error_code = None
        return  # 정상이던 사이트는 정상인 채로 둔다.
    _set_state(row, "down", now)
    row.error_code, row.http_status = result.error, result.http_status
