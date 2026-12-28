"""올린 파일의 백업과 검사 (TRD 12.3). DB는 `deploy/windows/backup.ps1`이 먼저 내려받는다."""

import hashlib
import os
import re
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import ProgramFile

CHUNK_BYTES = 1024 * 1024
STORED_NAME = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")


class BackupError(Exception):
    """파일 몇 개의 문제가 아니라 폴더나 DB를 믿을 수 없다."""


@dataclass
class FileReport:
    checked: int = 0
    unrecorded: int = 0
    problems: list[str] = field(default_factory=list)


def backup_files(session: Session, source: Path, target: Path) -> FileReport:
    """`source`의 파일을 새 폴더 `target`에 모두 복사하고, 읽은 내용을 DB의 SHA-256과 비교한다.

    DB를 먼저 내려받은 뒤에 부른다. 그 뒤에 올린 파일은 더 들어갈 뿐이고, 그 뒤에 지운 파일은
    24시간 남아 있으므로(`cleanup.KEEP`) 내려받은 DB에 있는 파일은 빠지지 않는다.
    복사한 내용의 목록을 `target` 옆의 `.sha256` 파일에 쓴다. 복원하기 전에 이것으로 확인한다.
    """
    recorded = _recorded(session)
    target.mkdir()
    copied: dict[str, bytes] = {}
    for name in _names(source):
        try:
            copied[name] = _read(source / name, target / name)
        except FileNotFoundError:  # 24시간이 지난 삭제 파일을 앱이 방금 정리했다.
            continue
    lines = [f"{sha256.hex()}  {name}\n" for name, sha256 in copied.items()]
    target.with_name(f"{target.name}.sha256").write_text("".join(lines), "ascii", newline="\n")
    return _compare(recorded, copied)


def verify_files(session: Session, directory: Path) -> FileReport:
    """DB에 있는 모든 파일이 있고 내용이 SHA-256과 맞는지 본다. 아무것도 바꾸지 않는다."""
    recorded = _recorded(session)
    names = _names(directory)
    found = {name: _read(directory / name) for name in names if name in recorded}
    report = _compare(recorded, found)
    report.unrecorded = len(names) - len(found)
    return report


def _recorded(session: Session) -> dict[str, bytes]:
    # 복원한 DB는 앱이 시작해 마이그레이션하기 전이므로 필요한 열만 읽는다.
    rows = session.execute(select(ProgramFile.stored_name, ProgramFile.sha256)).all()
    session.rollback()  # 파일을 읽는 동안 DB 연결을 잡고 있지 않는다.
    recorded = {name: sha256 for name, sha256 in rows}
    # 고친 백업의 DB가 다른 폴더의 파일을 가리키면 앱이 그 파일을 내보낸다.
    if not all(STORED_NAME.fullmatch(name) for name in recorded):
        raise BackupError("DB에 올바르지 않은 파일 이름이 있습니다.")
    return recorded


def _names(directory: Path) -> list[str]:
    """앱이 저장한 파일만. 관리자 권한으로 실행하므로 앱의 계정이 만든 링크를 따라가지 않는다."""
    for folder in (directory.parent, directory):
        if folder.is_symlink() or folder.is_junction():
            raise BackupError(f"링크인 폴더는 읽지 않습니다: {folder}")
    if not directory.is_dir():  # 아직 올린 파일이 없다. 있어야 하면 `_compare`가 알린다.
        return []
    with os.scandir(directory) as entries:
        return sorted(
            entry.name
            for entry in entries
            if STORED_NAME.fullmatch(entry.name) and entry.is_file(follow_symlinks=False)
        )


def _read(source: Path, copy_to: Path | None = None) -> bytes:
    """SHA-256을 구하면서, `copy_to`가 있으면 같은 내용을 새 파일에 쓴다."""
    digest = hashlib.sha256()
    with source.open("rb") as file:
        output = copy_to.open("xb") if copy_to else None
        try:
            while chunk := file.read(CHUNK_BYTES):
                digest.update(chunk)
                if output:
                    output.write(chunk)
        finally:
            if output:
                output.close()
    return digest.digest()


def _compare(recorded: dict[str, bytes], found: dict[str, bytes]) -> FileReport:
    report = FileReport(checked=len(recorded), unrecorded=len(found.keys() - recorded.keys()))
    for name, sha256 in sorted(recorded.items()):
        if name not in found:
            report.problems.append(f"{name}: 파일이 없습니다.")
        elif found[name] != sha256:
            report.problems.append(f"{name}: 내용이 기록과 다릅니다.")
    return report
