"""저장소 변경 확인 (TRD 7.7, 6단계 계약 5장).

알리기만 한다. 초안을 만들거나, ModelDock을 부르거나, `programs`의 행을 바꾸지 않는다(R-3). 잠금
순서는 회원 행 → 프로그램 행 → 확인 기록이다. 저장소 이름, 커밋 글, 토큰은 로그에 남기지 않는다.
"""

import logging
import threading
import uuid
from collections import deque
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from functools import partial
from typing import Literal

from sqlalchemy import ColumnElement, and_, case, func, or_, select, update
from sqlalchemy.orm import Session, sessionmaker

from app.access import allows_owner_token, find_dismissible_program, lock_member
from app.db import run_transaction
from app.models import (
    GithubToken,
    ImportJob,
    Program,
    ProgramRepoCheck,
    User,
    UserStatus,
    utcnow,
)
from app.security import SecretBox, SecretUnreadableError
from app.services import github
from app.services.github import GithubError, Head, read_head
from app.services.github_tokens import TokenInfo, read_background_token, set_allow_background

type RepositoryState = Literal["pending", "unchanged", "changed", "unavailable", "off"]

INTERVAL = timedelta(days=1)
# GitHub는 토큰 없는 요청을 서버 전체에서 시간당 60회 받는다. 나머지는 자동 정리의 몫이다 [K-78].
ANONYMOUS_LIMIT = 20
ANONYMOUS_WINDOW = timedelta(hours=1)
NO_COMMIT = ""  # 커밋이 없는 저장소의 SHA. None은 아직 모르는 것이다.

MESSAGES: dict[str, str] = {
    "TOKEN_NOT_ALLOWED": (
        "비공개 저장소는 소유자가 내 설정에서 토큰 사용을 허용해야 확인할 수 있습니다."
    ),
    "TOKEN_URL_NOT_CONFIRMED": (
        "소유자가 저장한 주소인지 확인되지 않아 소유자의 토큰을 쓰지 않았습니다. "
        "비공개 저장소이면 소유자가 주소를 다시 저장해 주세요. 그러면 소유자의 토큰으로 확인합니다."
    ),
    "GITHUB_REPO_NOT_FOUND": (
        "저장소를 찾을 수 없습니다. "
        "비공개 저장소이면 소유자가 내 설정에서 토큰 사용을 허용해야 합니다."
    ),
    "GITHUB_TOKEN_NO_ACCESS": "저장소가 없거나 소유자가 등록한 토큰에 권한이 없습니다.",
    "GITHUB_TOKEN_INVALID": github.MESSAGES["GITHUB_TOKEN_INVALID"],
    "GITHUB_FORBIDDEN": github.MESSAGES["GITHUB_FORBIDDEN"],
    "GITHUB_UNAVAILABLE": github.MESSAGES["GITHUB_UNAVAILABLE"],
}

logger = logging.getLogger(__name__)


# --- 상태 ---


@dataclass(frozen=True)
class RepositoryCheck:
    state: RepositoryState
    changed_at: datetime | None = None
    checked_at: datetime | None = None
    error_code: str | None = None

    @property
    def message(self) -> str | None:
        return MESSAGES[self.error_code] if self.error_code else None


def _is_checked() -> ColumnElement[bool]:
    """확인하는 `Program`의 조건. `read_check`의 `off`와 같아야 한다."""
    active_owners = select(User.id).where(User.status == "active")
    return and_(
        Program.github_url.is_not(None),
        Program.status != "stopped",
        Program.owner_id.in_(active_owners),
    )


def repository_changed() -> ColumnElement[bool]:
    """변경을 알릴 `Program`의 조건. `read_check`의 `changed`와 같아야 한다."""
    found = select(ProgramRepoCheck.program_id).where(
        ProgramRepoCheck.program_id == Program.id,
        ProgramRepoCheck.github_url == Program.github_url,
        ProgramRepoCheck.changed_at.is_not(None),
    )
    return and_(_is_checked(), found.exists())


def read_check(
    session: Session, program: Program, owner_status: UserStatus, *, checks_enabled: bool
) -> RepositoryCheck | None:
    """GitHub 주소가 없으면 None이다. 볼 수 있는지는 부르는 쪽이 확인한다."""
    if not program.github_url:
        return None
    if not checks_enabled or program.status == "stopped" or owner_status != "active":
        return RepositoryCheck("off")
    row = session.get(ProgramRepoCheck, program.id, populate_existing=True)
    if not row or not _is_same(row.github_url, program.github_url):
        return RepositoryCheck("pending")
    state: RepositoryState = "pending"
    if row.changed_at:
        state = "changed"
    elif row.error_code:
        state = "unavailable"
    elif row.checked_at:
        state = "unchanged"
    return RepositoryCheck(state, row.changed_at, row.checked_at, row.error_code)


def _is_same(first: str, second: str | None) -> bool:
    """GitHub 주소는 대소문자를 구분하지 않는다. DB의 비교와 같다."""
    return second is not None and first.lower() == second.lower()


# --- 회원의 요청 ---


def apply_import(session: Session, program: Program, job: ImportJob) -> None:
    """작업이 읽은 커밋까지 소유자가 확인한 것으로 본다 (계약 5.2).

    프로그램 행을 잠근(또는 방금 만든) 트랜잭션에서, 새 주소까지 적은 뒤에 부른다. 작업을 만든 뒤에
    포털이 다른 커밋을 알아차렸으면 소유자가 보지 못한 변경이므로 그대로 둔다.
    """
    row = session.get(ProgramRepoCheck, program.id, with_for_update=True)
    head = job.head_sha
    if row and _is_same(row.github_url, program.github_url):
        # 저장소 이름이 바뀌면 작업의 주소는 프로그램의 주소와 다르다. 커밋이 같으면 같은 저장소다.
        is_latest = head is not None and head == row.latest_sha
        is_newer = _is_same(job.github_url, program.github_url) and (
            row.checked_at is None or job.created_at > row.checked_at
        )
        if not is_latest and not is_newer:
            return
        if head is None:
            head = row.latest_sha
    elif head is None or not _is_same(job.github_url, program.github_url):
        return  # 기록이 없으면 다음 차례에 확인하고 그때의 커밋을 기준으로 삼는다.
    else:
        row = _start_over(session, row, program, utcnow() + INTERVAL)
    row.baseline_sha = row.latest_sha = head
    row.changed_at = row.etag = None
    if head is None:
        row.next_check_at = utcnow()


def dismiss_change(
    session: Session, *, member_id: uuid.UUID, program_id: uuid.UUID, changed_at: datetime
) -> Program:
    """화면에 보인 변경이 지금의 변경과 같을 때만 넘긴다. 다르면 아무것도 바꾸지 않는다."""

    def dismiss(session: Session) -> Program:
        member = lock_member(session, member_id)
        program = find_dismissible_program(session, member, program_id, for_update=True)
        row = session.get(ProgramRepoCheck, program.id, with_for_update=True)
        if row and row.changed_at == changed_at and _is_same(row.github_url, program.github_url):
            row.baseline_sha, row.changed_at = row.latest_sha, None
        return program

    return run_transaction(session, dismiss)


def allow_background(session: Session, *, user_id: uuid.UUID, allow: bool) -> TokenInfo:
    """확인에 본인의 토큰을 쓰도록 허용하거나 취소한다. 토큰이 없으면 NOT_FOUND를 던진다.

    허용을 켜면 그 회원의 저장소를 바로 다시 확인할 차례로 옮긴다 (계약 5.3).
    """

    def change(session: Session) -> TokenInfo:
        lock_member(session, user_id)
        token, is_changed = set_allow_background(session, user_id=user_id, allow=allow)
        if allow and is_changed:
            ids = session.scalars(select(Program.id).where(Program.owner_id == user_id)).all()
            _check_soon(session, ids)
        return token

    return run_transaction(session, change)


def recheck_with_token(session: Session, program: Program) -> None:
    """소유자가 주소를 다시 저장했다. 토큰을 허용했으면 바로 다시 확인할 차례로 옮긴다."""
    if read_background_token(session, owner_id=program.owner_id):
        _check_soon(session, [program.id])


def _check_soon(session: Session, program_ids: Sequence[uuid.UUID]) -> None:
    """확인하지 못하던 것은 결과가 나올 때까지 `pending`이 된다. 알림이 있으면 그대로 둔다."""
    chosen = ProgramRepoCheck.program_id.in_(program_ids)
    failed = and_(
        chosen, ProgramRepoCheck.error_code.is_not(None), ProgramRepoCheck.changed_at.is_(None)
    )
    session.execute(update(ProgramRepoCheck).where(failed).values(error_code=None, checked_at=None))
    session.execute(update(ProgramRepoCheck).where(chosen).values(next_check_at=utcnow()))


def _start_over(
    session: Session, row: ProgramRepoCheck | None, program: Program, next_check_at: datetime
) -> ProgramRepoCheck:
    """지금 주소의 빈 기록. 이전 주소의 기록은 모두 비운다."""
    assert program.github_url
    if not row:
        row = ProgramRepoCheck(program_id=program.id)
        session.add(row)
    row.github_url, row.next_check_at = program.github_url, next_check_at
    row.baseline_sha = row.latest_sha = row.etag = None
    row.changed_at = row.checked_at = row.error_code = None
    return row


# --- 확인 ---


class _StoppedError(Exception):
    """서버를 끄는 중이다. 요청을 보내지 않고 결과를 버린다."""


class _AnonymousBudget:
    """토큰 없는 요청의 시간당 한도. 다시 시도와 리디렉션, `304`도 센다."""

    def __init__(self) -> None:
        self._lock = threading.Lock()  # 요청은 다른 스레드에서 보낸다.
        self._sent: deque[datetime] = deque(maxlen=ANONYMOUS_LIMIT)

    def restore(self, times: Iterable[datetime]) -> None:
        with self._lock:
            self._sent.extend(times)

    def _free_at(self) -> datetime | None:
        full = len(self._sent) == ANONYMOUS_LIMIT
        return self._sent[0] + ANONYMOUS_WINDOW if full else None

    def free_at(self) -> datetime | None:
        """다시 보낼 수 있는 시각. 한도가 차지 않았으면 None이다."""
        with self._lock:
            return self._free_at()

    def take(self) -> None:
        with self._lock:
            now, free_at = utcnow(), self._free_at()
            if free_at and now < free_at:
                raise GithubError("GITHUB_RATE_LIMITED", free_at)
            self._sent.append(now)


# 비공개 저장소는 이름도 정보이므로 repr에 주소를 넣지 않는다.
@dataclass(frozen=True)
class _Claimed:
    program_id: uuid.UUID
    github_url: str = field(repr=False)
    payer: uuid.UUID | None  # 토큰의 주인. 토큰 없이 확인하면 None이다.
    encrypted_token: str | None = field(repr=False)
    is_withheld: bool  # 토큰을 허용했지만 소유자가 저장한 주소가 아니어서 쓰지 않는다.
    baseline_sha: str | None
    latest_sha: str | None
    etag: str | None
    next_check_at: datetime


class RepositoryChecker:
    """때가 된 저장소를 하나씩 확인한다. `run_due`는 한 스레드에서만 부른다.

    한도에 걸린 토큰과 토큰 없는 요청의 수는 메모리에 둔다. 서버를 다시 시작하면 토큰 없는 요청은
    DB의 기록으로 어림하고(실제보다 많게 셈), 걸려 있던 토큰은 한 번 더 요청해 다시 안다.
    """

    name = "repository"

    def __init__(self, session_factory: sessionmaker[Session], box: SecretBox) -> None:
        self._session_factory = session_factory
        self._box = box
        self._paused: dict[uuid.UUID | None, datetime] = {}  # 토큰의 주인(없으면 None)마다
        self._budget = _AnonymousBudget()
        self._is_restored = False

    def run_due(self, stopping: threading.Event) -> None:
        with self._session_factory() as session:
            if not self._is_restored:
                self._budget.restore(_recent_anonymous(session))
                self._is_restored = True
            due = _find_due(session)
        for program_id in due:
            if stopping.is_set():
                return
            try:
                self._check(program_id, stopping)
            except _StoppedError:
                return
            except Exception:  # 하나가 실패해도 나머지는 한다.
                logger.exception("repository check failed", extra={"program_id": program_id})

    def _check(self, program_id: uuid.UUID, stopping: threading.Event) -> None:
        """외부 응답을 기다리는 동안 DB 연결을 잡지 않는다."""
        with self._session_factory() as session:
            claimed = run_transaction(session, partial(self._claim, program_id=program_id))
        if not claimed:
            return
        result = self._read(claimed, stopping)
        if stopping.is_set():
            raise _StoppedError
        if isinstance(result, GithubError) and result.retry_at:
            self._paused[claimed.payer] = result.retry_at
        with self._session_factory() as session:
            run_transaction(session, partial(_save, claimed=claimed, result=result))
        logger.info(
            "repository check",
            extra={
                "program_id": program_id,
                "error_code": result.code if isinstance(result, GithubError) else None,
            },
        )

    def _claim(self, session: Session, *, program_id: uuid.UUID) -> _Claimed | None:
        """요청하기 전에 다음 시각을 미뤄 적는다. 처리하다 멈춰도 되풀이해 부르지 않는다."""
        program = _lock_program(session, program_id)
        if not program or not program.github_url:
            return None
        row = session.get(ProgramRepoCheck, program_id, with_for_update=True)
        is_new = not row or not _is_same(row.github_url, program.github_url)
        now = utcnow()
        if row and not is_new and row.next_check_at > now:
            return None
        encrypted = read_background_token(session, owner_id=program.owner_id)
        is_withheld = encrypted is not None and not allows_owner_token(program)
        if is_withheld:
            encrypted = None
        payer = program.owner_id if encrypted else None
        needs_token = not encrypted and program.source_private
        if not needs_token and self._is_paused(payer, now):
            return None
        if is_new or not row:
            row = _start_over(session, row, program, now)
        row.next_check_at = now + INTERVAL
        if needs_token:  # 볼 수 없는 것이 분명하므로 GitHub에 묻지 않는다.
            row.error_code = "TOKEN_URL_NOT_CONFIRMED" if is_withheld else "TOKEN_NOT_ALLOWED"
            row.checked_at = now
            return None
        return _Claimed(
            program_id=program_id,
            github_url=row.github_url,
            payer=payer,
            encrypted_token=encrypted,
            is_withheld=is_withheld,
            baseline_sha=row.baseline_sha,
            latest_sha=row.latest_sha,
            etag=row.etag,
            next_check_at=row.next_check_at,
        )

    def _is_paused(self, payer: uuid.UUID | None, now: datetime) -> bool:
        until = self._paused.get(payer)
        if payer is None and (free_at := self._budget.free_at()):
            until = max(until or free_at, free_at)
        return until is not None and now < until

    def _read(self, claimed: _Claimed, stopping: threading.Event) -> Head | GithubError | None:
        def before_request() -> None:
            if stopping.is_set():
                raise _StoppedError
            if claimed.payer is None:
                self._budget.take()

        try:
            token = self._box.decrypt(claimed.encrypted_token) if claimed.encrypted_token else None
            return read_head(
                claimed.github_url, token, etag=claimed.etag, before_request=before_request
            )
        except SecretUnreadableError:  # 토큰 없이 다시 시도하지 않는다.
            return GithubError("GITHUB_TOKEN_INVALID")
        except GithubError as exc:
            return exc


def _find_due(session: Session) -> list[uuid.UUID]:
    """때가 된 프로그램을 오래 기다린 순서로. 기록이 없거나 주소가 바뀐 것도 들어간다."""
    is_stale = or_(
        ProgramRepoCheck.program_id.is_(None),
        ProgramRepoCheck.github_url != Program.github_url,
    )
    waiting_since = case((is_stale, Program.updated_at), else_=ProgramRepoCheck.next_check_at)
    statement = (
        select(Program.id)
        .outerjoin(ProgramRepoCheck, ProgramRepoCheck.program_id == Program.id)
        .where(_is_checked(), or_(is_stale, ProgramRepoCheck.next_check_at <= utcnow()))
        .order_by(waiting_since, Program.id)
    )
    return list(session.scalars(statement))


def _recent_anonymous(session: Session) -> list[datetime]:
    """지난 한 시간에 토큰 없이 확인했을 시각. 확인하면 다음 시각이 하루 뒤가 되는 것으로 안다."""
    now = utcnow()
    allowed = select(GithubToken.user_id).where(GithubToken.allow_background)
    statement = (
        select(ProgramRepoCheck.next_check_at)
        .join(Program, Program.id == ProgramRepoCheck.program_id)
        .where(
            ProgramRepoCheck.next_check_at > now + INTERVAL - ANONYMOUS_WINDOW,
            or_(
                Program.owner_id.not_in(allowed),
                Program.github_url_saved_by.is_distinct_from(Program.owner_id),
            ),
            func.coalesce(ProgramRepoCheck.error_code, "") != "TOKEN_NOT_ALLOWED",
        )
        .order_by(ProgramRepoCheck.next_check_at)
    )
    return [min(next_check_at - INTERVAL, now) for next_check_at in session.scalars(statement)]


def _lock_program(session: Session, program_id: uuid.UUID) -> Program | None:
    """확인하는 프로그램이면 저장할 때까지 지워지거나 주소가 바뀌지 않게 한다."""
    statement = select(Program).where(Program.id == program_id, _is_checked())
    return session.scalar(statement.with_for_update(read=True))


def _save(session: Session, *, claimed: _Claimed, result: Head | GithubError | None) -> None:
    program = _lock_program(session, claimed.program_id)
    row = session.get(ProgramRepoCheck, claimed.program_id, with_for_update=True)
    if (
        not program
        or not row
        or not _is_same(claimed.github_url, program.github_url)
        or not _is_same(claimed.github_url, row.github_url)
        or row.next_check_at != claimed.next_check_at  # 그사이 토큰을 허용해 다시 확인한다.
    ):
        return
    now = utcnow()
    if isinstance(result, GithubError):
        if result.retry_at:  # 한도 초과는 오류로 보여 주지 않고 풀린 뒤에 다시 확인한다.
            row.next_check_at = result.retry_at
        else:
            row.error_code, row.checked_at = _error_code(claimed, result), now
        return

    commit_sha = claimed.latest_sha if result is None else result.commit_sha
    if commit_sha is None:  # ETag를 보내지 않았는데 304가 왔다.
        row.error_code, row.checked_at = "GITHUB_UNAVAILABLE", now
        return
    if row.baseline_sha != claimed.baseline_sha and commit_sha == claimed.latest_sha:
        return  # 요청하는 사이에 기준이 새 커밋으로 바뀌었다. 이 결과가 더 오래되었다.
    tree_sha = result.tree_sha if result else None
    if row.baseline_sha is None or row.baseline_sha in (commit_sha, tree_sha):
        row.baseline_sha, row.changed_at = commit_sha, None
    elif row.changed_at is None or row.latest_sha != commit_sha:
        previous = row.changed_at or row.checked_at
        row.changed_at = max(now, previous + timedelta(milliseconds=1)) if previous else now
    row.latest_sha = commit_sha
    if result:
        row.etag = result.etag
    row.error_code, row.checked_at = None, now


def _error_code(claimed: _Claimed, error: GithubError) -> str:
    if error.code == "GITHUB_REPO_NOT_FOUND":
        if claimed.payer:
            return "GITHUB_TOKEN_NO_ACCESS"
        if claimed.is_withheld:
            return "TOKEN_URL_NOT_CONFIRMED"
    return error.code
