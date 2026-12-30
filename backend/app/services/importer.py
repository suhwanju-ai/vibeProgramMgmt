"""자동 정리 작업의 시작, 취소, 처리 (TRD 7.1, 7.5, 3단계 계약 4장, 5장).

초안은 `import_jobs.draft`에만 저장하고 `programs`는 바꾸지 않는다(G-5). 저장소 이름, 저장소 원문,
모델의 답은 로그에 남기지 않는다.
"""

import logging
import math
import threading
import time
import uuid
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from functools import partial
from typing import Any, Literal

from pydantic import SecretStr
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from app.access import IMPORT_LIFETIME, find_editable_program, find_own_import, lock_member
from app.db import DUPLICATE_ENTRY, run_transaction
from app.errors import AppError, ErrorCode
from app.models import ImportJob, ImportStatus, User, utcnow
from app.security import SecretBox, SecretUnreadableError
from app.services.draft import DraftErrorCode, DraftResult, make_draft, make_readme_draft
from app.services.github import GithubCode, GithubError, Repository, read_contents, read_repository
from app.services.github_tokens import load_requester_token
from app.services.programs import normalize_github_url
from app.services.settings import import_daily_limit, read_settings

type OrphanCode = Literal["INTERRUPTED", "INTERNAL_ERROR"]
type ImportErrorCode = GithubCode | DraftErrorCode | OrphanCode

# 서머 타임이 없으므로 고정 시차로 계산한다. 시간대 데이터가 없는 서버에서도 같다.
KOREA = timezone(timedelta(hours=9))
POLL_SECONDS = 5  # 깨우는 신호를 놓쳤거나 오류가 났을 때 다시 확인하는 간격
SHUTDOWN_WAIT_SECONDS = 5
# README 요청은 답이 올 때까지 요청 스레드(서버 전체 40개)를 하나씩 쓴다. 다 차면 포털이 멈춘다.
README_SLOTS = 4
README_BUSY_SECONDS = 30
WORKING: tuple[ImportStatus, ...] = ("fetching", "summarizing")
ACTIVE: tuple[ImportStatus, ...] = ("queued", "awaiting_consent", *WORKING)

_NO_SERVER = (
    "자동 정리 서버를 쓸 수 없어 GitHub 기본 정보만 채웠습니다. 나머지는 직접 입력해 주세요."
)
# 회원에게 그대로 보여 주는 문구 (계약 5.4)
MESSAGES: dict[ImportErrorCode, str] = {
    "GITHUB_REPO_NOT_FOUND": "저장소가 없거나 볼 권한이 없습니다.",
    "GITHUB_TOKEN_INVALID": (
        "등록한 GitHub 토큰을 쓸 수 없습니다. 내 설정에서 토큰을 다시 등록해 주세요."
    ),
    "GITHUB_RATE_LIMITED": "GitHub 호출 한도를 넘었습니다.",
    "GITHUB_FORBIDDEN": "GitHub가 이 저장소를 읽는 것을 허용하지 않았습니다.",
    "GITHUB_UNAVAILABLE": "GitHub에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.",
    "INTERRUPTED": "서버가 다시 시작되어 중단되었습니다. 다시 시도해 주세요.",
    "INTERNAL_ERROR": "서버에서 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요.",
    "MODELDOCK_NOT_CONFIGURED": (
        "자동 정리 서버가 아직 설정되지 않아 GitHub 기본 정보만 채웠습니다. "
        "나머지는 직접 입력해 주세요."
    ),
    "MODELDOCK_AUTH": _NO_SERVER,
    "MODELDOCK_NOT_FOUND": _NO_SERVER,
    "MODELDOCK_REJECTED": _NO_SERVER,
    "MODELDOCK_UNAVAILABLE": _NO_SERVER,
    "MODELDOCK_TIMEOUT": (
        "정리하는 데 시간이 너무 오래 걸려 GitHub 기본 정보만 채웠습니다. "
        "나머지는 직접 입력해 주세요."
    ),
    "MODELDOCK_BAD_OUTPUT": (
        "정리 결과를 읽을 수 없어 GitHub 기본 정보만 채웠습니다. 나머지는 직접 입력해 주세요."
    ),
}

_NO_README_SERVER = "자동 정리 서버를 쓸 수 없어 README를 정리하지 못했습니다. 직접 입력해 주세요."
# README로 만든 초안의 문구 (F25 계약). GitHub 정보가 없으므로 위와 다르다.
README_MESSAGES: dict[DraftErrorCode, str] = {
    "MODELDOCK_NOT_CONFIGURED": (
        "자동 정리 서버가 아직 설정되지 않아 README를 정리하지 못했습니다. 직접 입력해 주세요."
    ),
    "MODELDOCK_AUTH": _NO_README_SERVER,
    "MODELDOCK_NOT_FOUND": _NO_README_SERVER,
    "MODELDOCK_REJECTED": _NO_README_SERVER,
    "MODELDOCK_UNAVAILABLE": _NO_README_SERVER,
    "MODELDOCK_TIMEOUT": (
        "정리하는 데 시간이 너무 오래 걸려 README를 정리하지 못했습니다. 직접 입력해 주세요."
    ),
    "MODELDOCK_BAD_OUTPUT": (
        "정리 결과를 읽을 수 없어 README를 정리하지 못했습니다. 직접 입력해 주세요."
    ),
}

README_SOURCE = ""  # README로 만든 작업의 `github_url`
OTHER_URL = "저장된 GitHub 주소와 다릅니다. 프로그램을 먼저 저장해 주세요."

logger = logging.getLogger(__name__)


# --- 하루 횟수 (G-12, 계약 2.2) ---


@dataclass(frozen=True)
class ImportQuota:
    """관리자는 제한이 없어 둘 다 None이다."""

    remaining_today: int | None = None
    daily_limit: int | None = None


def read_import_quota(session: Session, user: User, now: datetime) -> ImportQuota:
    """`now`가 속한 한국 시간 하루의 남은 횟수. 끝난 상태와 관계없이 만든 작업을 모두 센다."""
    if user.role == "admin":
        return ImportQuota()
    used = session.scalar(
        select(func.count())
        .select_from(ImportJob)
        .where(ImportJob.requested_by == user.id, ImportJob.created_at >= _day_start(now))
    )
    limit = import_daily_limit(session)
    return ImportQuota(remaining_today=max(limit - (used or 0), 0), daily_limit=limit)


def _day_start(now: datetime) -> datetime:
    return now.astimezone(KOREA).replace(hour=0, minute=0, second=0, microsecond=0)


def _daily_limit_error(now: datetime) -> AppError:
    wait = _day_start(now) + timedelta(days=1) - now
    headers = {"Retry-After": str(math.ceil(wait.total_seconds()))}
    return AppError(ErrorCode.IMPORT_DAILY_LIMIT, headers=headers)


# --- API와 정지가 쓰는 것. 회원 행을 먼저 잠그고 작업을 바꾼다 (계약 9.2) ---


def start_import(
    session: Session, *, member_id: uuid.UUID, github_url: str, program_id: uuid.UUID | None
) -> tuple[ImportJob, int | None]:
    """`queued` 작업을 만들고, 그 뒤에 오늘 남은 횟수를 함께 준다.

    '동의 필요'에서 멈춘 이전 작업은 취소한다. `program_id`가 있으면 다시 정리이고, 그 프로그램에
    저장된 주소만 받는다. 볼 수 없는 프로그램인지를 주소의 오류보다 먼저 답한다 (계약 4.2).
    """

    def create(session: Session) -> tuple[ImportJob, int | None]:
        member = lock_member(session, member_id)
        # 작업을 저장할 때까지 프로그램이 지워지거나 주소가 바뀌지 않게 잠근다.
        program = (
            find_editable_program(session, member, program_id, for_update=True)
            if program_id
            else None
        )
        url = normalize_github_url(github_url)
        if program and url.lower() != (program.github_url or "").lower():
            raise AppError(ErrorCode.VALIDATION_ERROR, fields={"github_url": OTHER_URL})
        job = ImportJob(program_id=program_id, github_url=url, status="queued")
        return job, _add_job(session, member, job)

    return _run_start(session, member_id, create)


def _start_readme(session: Session, *, member_id: uuid.UUID, job_id: uuid.UUID) -> int | None:
    """작업자를 거치지 않으므로 처음부터 `summarizing`이다. 남은 횟수를 준다."""

    def create(session: Session) -> int | None:
        member = lock_member(session, member_id)
        job = ImportJob(id=job_id, github_url=README_SOURCE, status="summarizing")
        return _add_job(session, member, job)

    return _run_start(session, member_id, create)


def _add_job(session: Session, member: User, job: ImportJob) -> int | None:
    """회원 행을 잠근 트랜잭션 안에서 부른다. 진행 중인 작업과 횟수를 확인하고 저장한다."""
    if current := _active_job_id(session, member.id, ("queued", *WORKING)):
        raise _in_progress(session, current)
    now = utcnow()  # 잠금을 기다리는 사이에 날이 바뀔 수 있다. 센 날과 만든 날이 같아야 한다.
    remaining = read_import_quota(session, member, now).remaining_today
    if remaining == 0:
        raise _daily_limit_error(now)
    cancel_imports(session, member.id, ("awaiting_consent",))
    job.requested_by, job.created_at = member.id, now
    session.add(job)
    return None if remaining is None else remaining - 1


def _run_start[T](session: Session, member_id: uuid.UUID, create: Callable[[Session], T]) -> T:
    try:
        return run_transaction(session, create)
    except IntegrityError as exc:  # 잠금을 빠뜨린 코드가 생겨도 고유 색인이 막는다.
        if not exc.orig or exc.orig.args[0] != DUPLICATE_ENTRY:
            raise
        session.rollback()
        raise _in_progress(session, _active_job_id(session, member_id, ACTIVE)) from None


def consent_import(
    session: Session, *, member_id: uuid.UUID, import_id: uuid.UUID
) -> tuple[ImportJob, int | None]:
    """'동의 필요'에서 멈춘 작업을 처음부터 다시 읽게 한다. 횟수는 다시 세지 않는다 (계약 4.4).

    회원 행을 잠가 정지, 새 작업 시작, 두 번 누른 동의를 차례로 처리한다.
    """

    def consent(session: Session) -> tuple[ImportJob, int | None]:
        member = lock_member(session, member_id)
        job = find_own_import(session, member, import_id, for_update=True)
        now = utcnow()
        if job.status == "awaiting_consent":
            job.status, job.consented_at = "queued", now
        elif not job.consented_at or job.status == "cancelled":
            raise AppError(ErrorCode.IMPORT_NOT_AWAITING_CONSENT)
        return job, read_import_quota(session, member, now).remaining_today

    return run_transaction(session, consent)


def _active_job_id(
    session: Session, member_id: uuid.UUID, statuses: Sequence[ImportStatus]
) -> uuid.UUID | None:
    return session.scalar(
        select(ImportJob.id).where(
            ImportJob.requested_by == member_id, ImportJob.status.in_(statuses)
        )
    )


def _in_progress(session: Session, job_id: uuid.UUID | None) -> AppError:
    """README 작업은 이어서 볼 화면도 저장된 초안도 없으므로 ID를 알리지 않는다."""
    job = session.get(ImportJob, job_id) if job_id else None
    details = {"import_id": str(job.id)} if job and job.github_url != README_SOURCE else None
    return AppError(ErrorCode.IMPORT_IN_PROGRESS, details=details)


def cancel_imports(
    session: Session, member_id: uuid.UUID, statuses: Sequence[ImportStatus] = ACTIVE
) -> None:
    """회원 행을 잠근 트랜잭션 안에서 부른다. 작업자는 다음 단계로 넘어갈 때 알고 멈춘다."""
    session.execute(
        update(ImportJob)
        .where(ImportJob.requested_by == member_id, ImportJob.status.in_(statuses))
        .values(status="cancelled", finished_at=utcnow())
    )


def delete_old_imports(session: Session) -> None:
    """만든 지 30일이 지난 작업을 초안과 함께 지운다."""
    statement = delete(ImportJob).where(ImportJob.created_at <= utcnow() - IMPORT_LIFETIME)
    run_transaction(session, lambda session: session.execute(statement).close())


# --- 작업자 ---


class _CancelledError(Exception):
    """처리하는 사이에 작업이 취소되었거나 지워졌다. 결과를 버린다."""


class _ConsentNeededError(Exception):
    """다시 보내기 전에 저장소가 비공개로 바뀌었다. 작업은 이미 '동의 필요'에서 멈췄다."""


# 비공개 저장소는 이름도 정보이므로 repr에 주소를 넣지 않는다.
@dataclass(frozen=True)
class _Claimed:
    id: uuid.UUID
    requested_by: uuid.UUID
    github_url: str = field(repr=False)
    consented: bool
    started: float


class ImportWorker:
    """`queued` 작업을 오래된 순서로 처리하는 스레드들. 앱마다 하나다.

    `threads`가 0이면 스레드 없이 `run_next()`로 한 건씩 처리한다. 진행 중인 작업을 메모리로
    구분하므로 서버 프로세스는 하나여야 한다 (TRD 3장).
    """

    def __init__(
        self, session_factory: sessionmaker[Session], box: SecretBox, *, threads: int
    ) -> None:
        self._session_factory = session_factory
        self._box = box
        self._closed = threading.Event()
        self._signal = threading.Semaphore(0)
        self._readme_slots = threading.BoundedSemaphore(README_SLOTS)
        self._lock = threading.Lock()  # 아래 두 값과, 작업을 가져가는 일을 지킨다.
        self._running: set[uuid.UUID] = set()
        # 처리하는 스레드가 없는 작업이 DB에 남았을 수 있으면, 그 작업에 남길 오류 코드
        self._orphan_code: OrphanCode | None = "INTERRUPTED"
        self._threads = [
            threading.Thread(target=self._work, name=f"import-{number}", daemon=True)
            for number in range(threads)
        ]
        for thread in self._threads:
            thread.start()

    def wake(self) -> None:
        """새 작업을 커밋한 뒤에 부른다."""
        self._signal.release()

    def close(self) -> None:
        """새 작업을 가져오지 않고 잠시 기다린다. 남은 작업은 다음 시작 때 `INTERRUPTED`가 된다."""
        self._closed.set()
        self._signal.release(len(self._threads) or 1)
        deadline = time.monotonic() + SHUTDOWN_WAIT_SECONDS
        for thread in self._threads:
            thread.join(max(deadline - time.monotonic(), 0))
        if any(thread.is_alive() for thread in self._threads):
            logger.warning("import jobs abandoned at shutdown")

    def _work(self) -> None:
        while not self._closed.is_set():
            try:
                found = self.run_next()
            except Exception:  # DB 오류. 스레드가 끝나면 아무도 작업을 처리하지 않는다.
                logger.exception("import worker failed")
                found = False
            if not found:
                self._signal.acquire(timeout=POLL_SECONDS)

    def run_next(self) -> bool:
        """작업 하나를 끝이나 '동의 필요'까지 처리한다. 기다리는 작업이 없으면 False다."""
        job = self._claim()
        if not job:
            return False
        crashed = False
        try:
            self._process(job)
        except _CancelledError:
            logger.info("import job dropped", extra={"job_id": job.id})
        except Exception:
            logger.exception("import job crashed", extra={"job_id": job.id})
            crashed = True
        finally:
            self._release(job.id, crashed=crashed)
        return True

    def _release(self, job_id: uuid.UUID, *, crashed: bool) -> None:
        with self._lock:
            self._running.discard(job_id)
            if crashed:
                self._orphan_code = "INTERNAL_ERROR"
                self._fail_orphans()

    @contextmanager
    def _readme_slot(self) -> Iterator[None]:
        """자리가 없으면 기다리지 않고 429로 답한다."""
        if not self._readme_slots.acquire(blocking=False):
            headers = {"Retry-After": str(README_BUSY_SECONDS)}
            raise AppError(ErrorCode.RATE_LIMITED, headers=headers)
        try:
            yield
        finally:
            self._readme_slots.release()

    def summarize_readme(
        self, session: Session, *, member_id: uuid.UUID, readme: str
    ) -> tuple[DraftResult, int | None]:
        """요청한 스레드에서 README를 정리하고, 초안과 오늘 남은 횟수를 준다 (F25).

        초안은 저장하지 않는다. `session`은 요청의 세션이고, 모델을 기다리는 동안에는 연결을 잡지
        않는다. 자리는 작업을 만들기 전에 잡으므로, 자리가 없으면 횟수를 쓰지 않는다.
        """
        with self._readme_slot():
            return self._summarize_readme(session, member_id, readme)

    def _summarize_readme(
        self, session: Session, member_id: uuid.UUID, readme: str
    ) -> tuple[DraftResult, int | None]:
        """다른 작업의 오류를 정리할 때 끝내지 않도록 저장하기 전에 진행 중으로 적어 둔다."""
        job = _Claimed(uuid.uuid7(), member_id, README_SOURCE, False, time.perf_counter())
        with self._lock:
            self._running.add(job.id)
        crashed = True
        try:
            remaining = _start_readme(session, member_id=member_id, job_id=job.id)
            modeldock, _ = read_settings(session)
            session.rollback()  # 연결을 돌려준다.
            check = partial(self._check_running, job)
            result = make_readme_draft(readme, modeldock, self._box, before_retry=check)
            self._finish(job, result)
            crashed = False
        except AppError:  # 시작하지 못했다.
            crashed = False
            raise
        except _CancelledError:  # 기다리는 사이에 정지되었다.
            crashed = False
            raise AppError(ErrorCode.UNAUTHENTICATED) from None
        finally:
            self._release(job.id, crashed=crashed)
        return result, remaining

    def _claim(self) -> _Claimed | None:
        with self._lock:
            self._fail_orphans()
            # 커밋의 답을 받지 못하면 가져간 작업인지 알 수 없다. 다음에 끝난 상태로 바꾼다.
            self._orphan_code = "INTERNAL_ERROR"
            with self._session_factory() as session:
                job = run_transaction(session, _take_oldest)
            if job:
                self._running.add(job.id)
            self._orphan_code = None
        return job

    def _fail_orphans(self) -> None:
        """처리하는 스레드가 없는 작업을 끝낸다. 그대로 두면 그 회원은 새 작업을 만들 수 없다.

        서버를 시작한 뒤의 첫 작업을 가져가기 전에, 그리고 예상하지 못한 오류가 난 뒤에 한다.
        DB 오류로 실패하면 성공할 때까지 새 작업을 가져가지 않는다.
        """
        if not self._orphan_code:
            return
        statement = (
            update(ImportJob)
            .where(ImportJob.status.in_(WORKING), ImportJob.id.not_in(self._running))
            .values(status="failed", error_code=self._orphan_code, finished_at=utcnow())
        )
        with self._session_factory() as session:
            run_transaction(session, lambda session: session.execute(statement).close())
        self._orphan_code = None

    def _process(self, job: _Claimed) -> None:
        """외부 응답을 기다리는 동안 DB 연결을 잡지 않는다."""
        try:
            with self._session_factory() as session:
                token = load_requester_token(session, self._box, requested_by=job.requested_by)
            repository = read_repository(job.github_url, token)
            if not self._record(job, "fetching", repository, "fetching"):
                return
            contents = read_contents(repository, token, consented=job.consented)
            if not job.consented:
                # 읽는 사이에 비공개로 바뀌었으면 읽은 내용을 버리고 동의를 받는다 (G-8).
                repository = read_repository(repository.github_url, token)
            if not self._record(job, "fetching", repository, "summarizing"):
                return
        except SecretUnreadableError:
            self._fail(job, "fetching", "GITHUB_TOKEN_INVALID")
            return
        except GithubError as exc:
            self._fail(job, "fetching", exc.code, exc.retry_at)
            return
        assert contents  # 동의가 필요하면 위에서 멈췄다.

        with self._session_factory() as session:
            modeldock, _ = read_settings(session)
        try:
            result = make_draft(
                repository,
                contents,
                modeldock,
                self._box,
                before_retry=partial(self._check_retry, job, repository, token),
            )
        except _ConsentNeededError:
            return
        except GithubError as exc:
            self._fail(job, "summarizing", exc.code, exc.retry_at)
            return
        self._finish(job, result, draft=result.draft.model_dump())

    def _finish(self, job: _Claimed, result: DraftResult, **values: Any) -> None:
        self._change(
            job,
            "summarizing",
            "partial" if result.error_code else "succeeded",
            error_code=result.error_code,
            finished_at=utcnow(),
            **values,
        )

    def _check_running(self, job: _Claimed) -> None:
        with self._session_factory() as session:
            status = session.scalar(select(ImportJob.status).where(ImportJob.id == job.id))
        if status != "summarizing":
            raise _CancelledError

    def _check_retry(self, job: _Claimed, repository: Repository, token: SecretStr | None) -> None:
        """모델에 다시 보내기 직전의 확인. 첫 요청 직전처럼 취소와 공개 여부를 본다 (계약 7.2)."""
        self._check_running(job)
        if job.consented:
            return
        latest = read_repository(repository.github_url, token)
        if not self._record(job, "summarizing", latest, "summarizing"):
            raise _ConsentNeededError

    def _record(
        self,
        job: _Claimed,
        current: ImportStatus,
        repository: Repository,
        following: ImportStatus,
    ) -> bool:
        """읽은 결과를 적고 `following`으로 넘어간다. 동의가 필요하면 멈추고 False다."""
        needs_consent = repository.is_private and not job.consented
        self._change(
            job,
            current,
            "awaiting_consent" if needs_consent else following,
            github_url=repository.github_url,
            is_private=repository.is_private,
        )
        return not needs_consent

    def _fail(
        self,
        job: _Claimed,
        current: ImportStatus,
        code: GithubCode,
        retry_at: datetime | None = None,
    ) -> None:
        self._change(
            job, current, "failed", error_code=code, retry_at=retry_at, finished_at=utcnow()
        )

    def _change(
        self, job: _Claimed, current: ImportStatus, following: ImportStatus, **values: Any
    ) -> None:
        """`current`일 때만 바꾼다. 아니면 `_CancelledError`를 던진다. 회원 행은 잠그지 않는다."""
        statement = (
            update(ImportJob)
            .where(ImportJob.id == job.id, ImportJob.status == current)
            .values(status=following, **values)
        )
        with self._session_factory() as session:
            changed = run_transaction(
                session, lambda session: session.connection().execute(statement).rowcount
            )
        if not changed:
            raise _CancelledError
        logger.info(
            "import job",
            extra={
                "job_id": job.id,
                "status": following,
                "error_code": values.get("error_code"),
                "duration_ms": round((time.perf_counter() - job.started) * 1000, 1),
            },
        )


def _take_oldest(session: Session) -> _Claimed | None:
    job = session.scalar(
        select(ImportJob)
        .where(ImportJob.status == "queued")
        .order_by(ImportJob.created_at, ImportJob.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if not job:
        return None
    job.status = "fetching"
    return _Claimed(
        id=job.id,
        requested_by=job.requested_by,
        github_url=job.github_url,
        consented=job.consented_at is not None,
        started=time.perf_counter(),
    )
