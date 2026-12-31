"""버전 기록과 이전 설치 파일의 보관 (6단계 계약 4장).

`seq`가 가장 큰 기록이 지금 버전이다. 설치 파일은 올릴 때의 지금 버전에 붙고, 기록이 없는 프로그램의
파일은 `version_id`가 NULL이다. 잠금 순서는 회원 행 → 프로그램 행 → 나머지이고, 기록과 파일의
연결은 프로그램 행을 잠근 동안에만 바꾼다.
"""

import uuid
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.access import find_editable_program, find_program_version, lock_member
from app.db import run_transaction
from app.errors import AppError, ErrorCode
from app.inputs import NO_VERSION, is_blank
from app.models import Program, ProgramFile, ProgramVersion, utcnow
from app.services.files import current_version_id, delete_files, has_installer

KEPT_VERSIONS = 5  # 설치 파일을 보관하는 버전 수. 지금 버전을 포함한다 [K-72].
DUPLICATE_VERSION = "이미 있는 버전입니다."


@dataclass(frozen=True)
class RemovedVersion:
    """새 버전을 만들면 설치 파일이 지워질 버전."""

    id: uuid.UUID
    version: str | None
    file_count: int
    size: int


@dataclass(frozen=True)
class VersionSummary:
    count: int
    installers: list[ProgramFile]  # 지금 버전의 것
    previous_installer_count: int
    next_removed: RemovedVersion | None


@dataclass(frozen=True)
class ListedVersion:
    record: ProgramVersion
    is_current: bool
    files: list[ProgramFile]


# --- 읽기 ---


def summarize(
    session: Session, program_id: uuid.UUID, files: Sequence[ProgramFile]
) -> VersionSummary:
    """`files`는 이 프로그램의 모든 파일이다. 받은 순서를 지킨다."""
    records = session.execute(
        select(ProgramVersion.id, ProgramVersion.version)
        .where(ProgramVersion.program_id == program_id)
        .order_by(ProgramVersion.seq.desc())
    ).all()
    current_id = records[0].id if records else None
    installers = [file for file in files if file.kind == "installer"]
    current = [file for file in installers if file.version_id == current_id]

    next_removed = None
    if len(records) >= KEPT_VERSIONS:
        oldest = records[KEPT_VERSIONS - 1]
        if sizes := [file.size for file in installers if file.version_id == oldest.id]:
            next_removed = RemovedVersion(oldest.id, oldest.version, len(sizes), sum(sizes))
    return VersionSummary(len(records), current, len(installers) - len(current), next_removed)


def list_versions(
    session: Session, program: Program, *, page: int, size: int
) -> tuple[list[ListedVersion], int]:
    """최근 버전부터. `program`은 `access`에서 얻은 것이다."""
    mine = ProgramVersion.program_id == program.id
    total = session.scalar(select(func.count()).select_from(ProgramVersion).where(mine)) or 0
    offset = (page - 1) * size
    if offset >= total:  # DB가 받지 못하는 큰 값도 여기서 걸러진다.
        return [], total
    statement = select(ProgramVersion).where(mine).order_by(ProgramVersion.seq.desc())
    records = session.scalars(statement.offset(offset).limit(size)).all()
    return _with_files(session, program.id, records), total


def _with_files(
    session: Session, program_id: uuid.UUID, records: Sequence[ProgramVersion]
) -> list[ListedVersion]:
    files: defaultdict[uuid.UUID | None, list[ProgramFile]] = defaultdict(list)
    for file in session.scalars(
        select(ProgramFile)
        .where(ProgramFile.version_id.in_([record.id for record in records]))
        .order_by(ProgramFile.sort_order, ProgramFile.id)
    ):
        files[file.version_id].append(file)
    current_id = current_version_id(session, program_id)
    return [ListedVersion(item, item.id == current_id, files[item.id]) for item in records]


# --- 쓰기 ---


def create_version(
    session: Session,
    *,
    actor_id: uuid.UUID,
    program_id: uuid.UUID,
    version: str,
    notes: str,
    expected_updated_at: datetime,
) -> Program:
    """새 버전을 만들고 보관 한도를 넘은 버전의 파일을 지운다. 모두 한 트랜잭션이다.

    디스크의 파일은 건드리지 않는다. 실패하면 기록이 모두 되돌아가므로 파일도 그대로 쓸 수 있다.
    """

    def create(session: Session) -> Program:
        actor = lock_member(session, actor_id)
        program = find_editable_program(session, actor, program_id, for_update=True)
        # 이름보다 먼저 본다. 두 번 누른 요청은 겹친 이름이 아니라 충돌이다.
        if program.updated_at != expected_updated_at:
            raise AppError(ErrorCode.EDIT_CONFLICT)

        now = utcnow()
        last_seq = session.scalar(
            select(func.max(ProgramVersion.seq)).where(ProgramVersion.program_id == program.id)
        )
        if last_seq:
            _check_name(session, program.id, version)
        is_first_record = not last_seq and _is_current_name(session, program, version)
        if is_first_record:  # 새 버전이 아니라 지금 버전의 첫 기록이다.
            _record_existing(session, program, version, notes)
        else:
            if not last_seq and (program.version is not None or has_installer(session, program.id)):
                _record_existing(session, program, program.version, "")
                last_seq = 1
            session.add(
                ProgramVersion(
                    program_id=program.id,
                    seq=(last_seq or 0) + 1,
                    version=version,
                    notes=notes,
                    released_at=now,
                )
            )
            session.flush()
            _remove_old_files(session, program.id, now)
        program.version = version
        _touch(program, now)
        return program

    return run_transaction(session, create)


def update_version(
    session: Session,
    *,
    actor_id: uuid.UUID,
    program_id: uuid.UUID,
    version_id: uuid.UUID,
    values: Mapping[str, Any],
) -> ListedVersion:
    """`values`에 있는 `version`, `notes`만 바꾼다."""

    def change(session: Session) -> ListedVersion:
        actor = lock_member(session, actor_id)
        program = find_editable_program(session, actor, program_id, for_update=True)
        record = find_program_version(session, program, version_id)
        name = values.get("version", record.version)
        if name != record.version:
            _check_name(session, program.id, name, except_id=record.id)
            if record.id == current_version_id(session, program.id):
                program.version = name
                _touch(program, utcnow())
        for key, value in values.items():
            setattr(record, key, value)
        session.flush()
        return _with_files(session, program.id, [record])[0]

    return run_transaction(session, change)


def rename_current(session: Session, program: Program, name: str | None) -> None:
    """프로그램 수정으로 바뀐 이름을 지금 버전의 기록에도 적는다. 프로그램 행을 잠그고 부른다."""
    current_id = current_version_id(session, program.id)
    if not current_id:
        return
    if name is None or is_blank(name):
        raise AppError(ErrorCode.VALIDATION_ERROR, fields={"version": NO_VERSION})
    _check_name(session, program.id, name, except_id=current_id)
    session.execute(
        update(ProgramVersion).where(ProgramVersion.id == current_id).values(version=name)
    )


def _is_current_name(session: Session, program: Program, name: str) -> bool:
    """같은 이름인지는 `ux_versions_name`과 똑같이 DB의 정렬 규칙이 정한다."""
    statement = select(Program.id).where(Program.id == program.id, Program.version == name)
    return session.scalar(statement) is not None


def _check_name(
    session: Session, program_id: uuid.UUID, name: str, except_id: uuid.UUID | None = None
) -> None:
    statement = select(ProgramVersion.id).where(
        ProgramVersion.program_id == program_id, ProgramVersion.version == name
    )
    if session.scalar(statement) not in (None, except_id):
        raise AppError(ErrorCode.VALIDATION_ERROR, fields={"version": DUPLICATE_VERSION})


def _record_existing(session: Session, program: Program, name: str | None, notes: str) -> None:
    """이 기능 전부터 있던 버전을 첫 기록으로 남기고 있던 설치 파일을 붙인다 [K-81]."""
    record = ProgramVersion(program_id=program.id, seq=1, version=name, notes=notes)
    session.add(record)
    session.flush()
    session.execute(
        update(ProgramFile)
        .where(ProgramFile.program_id == program.id, ProgramFile.kind == "installer")
        .values(version_id=record.id)
    )


def _remove_old_files(session: Session, program_id: uuid.UUID, now: datetime) -> None:
    """최근 `KEPT_VERSIONS`개보다 오래된 버전의 설치 파일을 지운다. 글은 남는다."""
    ids = session.scalars(
        select(ProgramVersion.id)
        .where(ProgramVersion.program_id == program_id)
        .order_by(ProgramVersion.seq.desc())
    ).all()
    old = ProgramFile.version_id.in_(ids[KEPT_VERSIONS:])
    with_files = session.scalars(select(ProgramFile.version_id).where(old).distinct()).all()
    if with_files:
        session.execute(
            update(ProgramVersion)
            .where(ProgramVersion.id.in_(with_files))
            .values(files_removed_at=now)
        )
        delete_files(session, old)


def _touch(program: Program, now: datetime) -> None:
    # 같은 밀리초에 두 번 바꿔도 값이 달라져야 충돌을 알 수 있다 [K-18].
    program.updated_at = max(now, program.updated_at + timedelta(milliseconds=1))
