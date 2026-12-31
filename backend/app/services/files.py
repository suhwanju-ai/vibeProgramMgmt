"""파일 기록, 개수와 용량 한도 (API 계약 5장, TRD 9장).

잠금 순서는 회원 행(ID순) → 프로그램 행 → 나머지다. 소유자의 행을 잠그고 합계를 세므로 동시에
올려도 한도를 넘지 않는다.
"""

import logging
import os
import uuid
from pathlib import Path

from sqlalchemy import ColumnElement, delete, func, select
from sqlalchemy.orm import Session

from app.access import find_editable_program, lock_for_upload, lock_member
from app.config import Settings
from app.db import run_transaction
from app.errors import AppError, ErrorCode
from app.models import DeletedFile, FileKind, Program, ProgramFile, ProgramVersion, utcnow
from app.services import storage
from app.services.settings import quota_bytes

# 아이콘은 새 것이 이전 것을 대신한다 [K-23]. 설치 파일은 버전마다 센다.
MAX_FILES = 10
COUNT_MESSAGES: dict[FileKind, str] = {
    "screenshot": "스크린샷은 10장까지 올릴 수 있습니다.",
    "installer": "설치 파일은 10개까지 올릴 수 있습니다.",
}

logger = logging.getLogger(__name__)


# --- 한도 ---


def used_bytes(session: Session, owner_id: uuid.UUID) -> int:
    """이전 버전의 파일도 센다 [K-73]."""
    statement = (
        select(func.sum(ProgramFile.size))
        .join(Program, Program.id == ProgramFile.program_id)
        .where(Program.owner_id == owner_id)
    )
    return int(session.scalar(statement) or 0)


def max_bytes(settings: Settings, kind: FileKind) -> int:
    return settings.max_installer_bytes if kind == "installer" else settings.max_image_bytes


def _check_type(program: Program, kind: FileKind) -> None:
    if kind == "installer" and program.type == "website":
        message = "웹사이트에는 설치 파일을 올릴 수 없습니다."
        raise AppError(ErrorCode.VALIDATION_ERROR, fields={"kind": message})


def current_version_id(session: Session, program_id: uuid.UUID) -> uuid.UUID | None:
    """지금 버전의 기록. 새 버전을 만든 적이 없으면 None이고, 그때는 파일의 값도 None이다."""
    return session.scalar(
        select(ProgramVersion.id)
        .where(ProgramVersion.program_id == program_id)
        .order_by(ProgramVersion.seq.desc())
        .limit(1)
    )


def has_installer(session: Session, program_id: uuid.UUID) -> bool:
    """이전 버전의 것까지 본다."""
    statement = select(ProgramFile.id).where(
        ProgramFile.program_id == program_id, ProgramFile.kind == "installer"
    )
    return session.scalar(statement.limit(1)) is not None


def _version_for(session: Session, program_id: uuid.UUID, kind: FileKind) -> uuid.UUID | None:
    """올리는 파일이 붙을 버전. 이미지는 버전과 관계없이 프로그램에 하나씩이다."""
    return current_version_id(session, program_id) if kind == "installer" else None


def _check_count(
    session: Session, program_id: uuid.UUID, kind: FileKind, version_id: uuid.UUID | None
) -> None:
    if kind not in COUNT_MESSAGES:
        return
    count = session.scalar(
        select(func.count())
        .select_from(ProgramFile)
        .where(
            ProgramFile.program_id == program_id,
            ProgramFile.kind == kind,
            ProgramFile.version_id == version_id,
        )
    )
    if (count or 0) >= MAX_FILES:
        raise AppError(ErrorCode.FILE_COUNT_EXCEEDED, COUNT_MESSAGES[kind])


def _check_quota(session: Session, owner_id: uuid.UUID, added: int) -> None:
    if used_bytes(session, owner_id) + added > quota_bytes(session):
        raise AppError(ErrorCode.QUOTA_EXCEEDED)


# --- 올리기 ---


def check_upload(
    session: Session,
    settings: Settings,
    *,
    program: Program,
    kind: FileKind,
    name: str,
    content_length: int | None,
) -> None:
    """본문을 읽기 전에 거를 수 있는 것을 거른다. 잠그지 않으므로 저장할 때 다시 확인한다.

    끝나면 DB 연결을 돌려준다. 오래 걸리는 올리기 몇 개로 연결 풀이 막히지 않게 한다.
    """
    _check_type(program, kind)
    storage.check_extension(kind, name)
    if content_length == 0:
        raise storage.empty_file()
    limit = max_bytes(settings, kind)
    if content_length and content_length > limit:
        raise storage.file_too_large(limit)
    _check_count(session, program.id, kind, _version_for(session, program.id, kind))
    # 이미지는 다시 저장하면 크기가 달라져 미리 알 수 없다.
    if kind == "installer" and content_length:
        _check_quota(session, program.owner_id, content_length)
    session.rollback()


def save_file(
    session: Session,
    *,
    data_dir: Path,
    temp: storage.TempFile,
    actor_id: uuid.UUID,
    program_id: uuid.UUID,
    kind: FileKind,
    name: str,
) -> ProgramFile:
    """검사가 끝난 파일을 `files/`로 옮기고 기록한다. 기록하지 못하면 파일을 지운다."""
    stored_name = str(uuid.uuid4())
    path = storage.files_dir(data_dir) / stored_name
    path.parent.mkdir(exist_ok=True)
    os.replace(temp.path, path)

    def record(session: Session) -> ProgramFile:
        # 올리는 사이에 지워졌거나, 종류가 바뀌었거나, 권한을 잃었을 수 있다.
        program = lock_for_upload(session, actor_id, program_id)
        _check_type(program, kind)
        # 올리는 사이에 새 버전이 생겼으면 그 버전에 붙는다.
        version_id = _version_for(session, program_id, kind)
        _check_count(session, program_id, kind, version_id)
        if kind == "icon":  # 먼저 지워야 이전 아이콘의 크기가 합계에서 빠진다.
            delete_files(session, ProgramFile.program_id == program_id, ProgramFile.kind == kind)
        _check_quota(session, program.owner_id, temp.size)
        last = session.scalar(
            select(func.max(ProgramFile.sort_order)).where(
                ProgramFile.program_id == program_id,
                ProgramFile.kind == kind,
                ProgramFile.version_id == version_id,
            )
        )
        file = ProgramFile(
            program_id=program_id,
            kind=kind,
            # 이미지의 이름은 보여 주지 않으므로 저장하지도 않는다 [K-23].
            original_name=name if kind == "installer" else "",
            stored_name=stored_name,
            size=temp.size,
            sha256=temp.sha256,
            sort_order=0 if last is None else last + 1,
            version_id=version_id,
        )
        session.add(file)
        return file

    try:
        return run_transaction(session, record)
    except Exception as exc:
        _remove_unrecorded(session, path, exc)
        raise


def _remove_unrecorded(session: Session, path: Path, error: Exception) -> None:
    """저장하지 못한 파일을 지운다.

    COMMIT하는 중에 연결이 끊기면 저장됐을 수도 있다. 기록이 있거나 확인할 수 없으면 남긴다.
    기록된 파일의 내용을 잃는 것보다 쓰지 않는 파일이 남는 편이 낫다.
    """
    try:
        if not isinstance(error, AppError):
            session.rollback()
            statement = select(ProgramFile.id).where(ProgramFile.stored_name == path.name)
            if session.scalar(statement):
                return
        path.unlink(missing_ok=True)
    except Exception:
        logger.exception("unrecorded file left: %s", path.name)


# --- 삭제 ---


def delete_file(session: Session, *, actor_id: uuid.UUID, file_id: uuid.UUID) -> None:
    def remove(session: Session) -> None:
        actor = lock_member(session, actor_id)
        program_id = session.scalar(select(ProgramFile.program_id).where(ProgramFile.id == file_id))
        if not program_id:
            raise AppError(ErrorCode.NOT_FOUND)
        find_editable_program(session, actor, program_id, for_update=True)
        if not delete_files(session, ProgramFile.id == file_id):  # 기다리는 사이에 지워졌다.
            raise AppError(ErrorCode.NOT_FOUND)

    run_transaction(session, remove)


def delete_files(session: Session, *conditions: ColumnElement[bool]) -> bool:
    """기록을 지우고 `deleted_files`에 옮겨 적는다. 실제 파일은 24시간 뒤에 `cleanup`이 지운다.

    프로그램 행을 잠근 트랜잭션 안에서 부른다. 되돌리면 파일을 다시 쓸 수 있다.
    """
    names = session.scalars(select(ProgramFile.stored_name).where(*conditions)).all()
    now = utcnow()
    session.add_all([DeletedFile(stored_name=name, deleted_at=now) for name in names])
    session.execute(delete(ProgramFile).where(ProgramFile.stored_name.in_(names)))
    return bool(names)
