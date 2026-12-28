"""파일 백업과 검사 명령 (TRD 12.3). 스크립트 전체의 백업과 복원은 `deploy/windows`에서 확인한다."""

import hashlib
import os
import subprocess
import sys
import uuid
from collections.abc import Iterator
from pathlib import Path
from unittest.mock import patch

import pytest
from sqlalchemy import update
from sqlalchemy.orm import Session, sessionmaker

from app.cli import FILE_PROBLEMS, main
from app.config import Settings
from app.models import ProgramFile, User
from app.services import backup
from tests.conftest import BACKEND_DIR
from tests.test_schema import make_program

SessionFactory = sessionmaker[Session]


@pytest.fixture
def env_file(settings: Settings, session_factory: SessionFactory, tmp_path: Path) -> Iterator[Path]:
    path = tmp_path / "portal.env"
    path.write_text(
        "PUBLIC_ORIGIN=https://portal.example.com\n"
        f"ENCRYPTION_KEYS={settings.encryption_keys[0].get_secret_value()}\n"
        f"DB_PORT={settings.db_port}\nDB_NAME={settings.db_name}\nDB_USER={settings.db_user}\n"
        f"DB_PASSWORD={settings.db_password.get_secret_value()}\n"
        f"DATA_DIR={tmp_path.as_posix()}\n",
        encoding="utf-8",
    )
    with patch.dict(os.environ):  # --env-file이 바꾼 환경 변수를 되돌린다.
        yield path


@pytest.fixture
def stored(session_factory: SessionFactory, tmp_path: Path) -> list[Path]:
    """DB에 기록이 있는 파일 2개. 하나는 한 번에 읽는 크기보다 크다."""
    contents = [b"small", os.urandom(backup.CHUNK_BYTES + 1)]
    paths = [tmp_path / "files" / str(uuid.uuid4()) for _ in contents]
    paths[0].parent.mkdir()
    with session_factory.begin() as session:
        user = User(email="user@example.com", password_hash="hash", name="회원")
        session.add(user)
        session.flush()
        program = make_program(user)
        session.add(program)
        session.flush()
        for path, content in zip(paths, contents, strict=True):
            path.write_bytes(content)
            session.add(
                ProgramFile(
                    program_id=program.id,
                    kind="installer",
                    original_name="setup.zip",
                    stored_name=path.name,
                    size=len(content),
                    sha256=hashlib.sha256(content).digest(),
                )
            )
    return paths


def contents(directory: Path) -> dict[str, bytes]:
    return {path.name: path.read_bytes() for path in directory.iterdir()}


def test_backup_copies_every_file_without_a_terminal(env_file: Path, stored: list[Path]) -> None:
    extra = stored[0].with_name(str(uuid.uuid4()))  # DB를 내려받은 뒤에 올렸거나 지운 파일
    extra.write_bytes(b"extra")
    target = env_file.parent / "backup"
    # 작업 스케줄러처럼 입력이 없는 실제 프로세스로 실행한다.
    result = subprocess.run(
        [sys.executable, "-X", "utf8", "-m", "app.cli", "--env-file", str(env_file)]
        + ["backup-files", str(target)],
        cwd=BACKEND_DIR,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        encoding="utf-8",
        timeout=60,
    )
    assert (result.returncode, result.stderr) == (0, "")
    assert "파일 2개를 확인했습니다. 문제: 0개" in result.stdout
    assert "DB에 없는 파일 1개" in result.stdout
    assert contents(target) == contents(extra.parent)
    listing = (target.parent / "backup.sha256").read_text("ascii").splitlines()
    assert dict(line.split("  ")[::-1] for line in listing) == {
        name: hashlib.sha256(content).hexdigest() for name, content in contents(target).items()
    }


def test_backup_never_writes_into_an_existing_folder(env_file: Path, stored: list[Path]) -> None:
    target = env_file.parent / "backup"
    target.mkdir()
    with pytest.raises(FileExistsError):
        main(["--env-file", str(env_file), "backup-files", str(target)])
    assert contents(target) == {}


def test_file_removed_during_backup(
    env_file: Path, stored: list[Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """목록을 읽은 뒤 정리된 파일은 건너뛴다. DB에 있는 파일이면 문제로 알린다."""
    gone = str(uuid.uuid4())
    names = [gone, *(path.name for path in stored)]
    monkeypatch.setattr(backup, "_names", lambda directory: names)
    command = ["--env-file", str(env_file), "backup-files"]
    assert main([*command, str(env_file.parent / "first")]) == 0
    stored[0].unlink()
    assert main([*command, str(env_file.parent / "second")]) == FILE_PROBLEMS
    assert set(contents(env_file.parent / "second")) == {stored[1].name}


def test_missing_and_changed_files_are_reported(
    env_file: Path, stored: list[Path], capsys: pytest.CaptureFixture[str]
) -> None:
    verify = ["--env-file", str(env_file), "verify-files"]
    assert main(verify) == 0

    stored[0].write_bytes(b"SMALL")  # 크기는 같다.
    stored[1].unlink()
    target = env_file.parent / "backup"
    capsys.readouterr()
    for command in (verify, [*verify[:2], "backup-files", str(target)]):
        assert main(command) == FILE_PROBLEMS
        assert sorted(capsys.readouterr().err.splitlines()) == sorted(
            [
                f"오류: {stored[0].name}: 내용이 기록과 다릅니다.",
                f"오류: {stored[1].name}: 파일이 없습니다.",
            ]
        )
    assert set(contents(target)) == {stored[0].name}  # 남은 파일은 그래도 복사한다.


def test_missing_folder(env_file: Path, stored: list[Path]) -> None:
    for path in stored:
        path.unlink()
    stored[0].parent.rmdir()
    assert main(["--env-file", str(env_file), "verify-files"]) == FILE_PROBLEMS


def test_nothing_uploaded_yet(env_file: Path) -> None:
    target = env_file.parent / "backup"
    assert main(["--env-file", str(env_file), "verify-files"]) == 0
    assert main(["--env-file", str(env_file), "backup-files", str(target)]) == 0
    assert contents(target) == {}


def test_foreign_items_are_not_copied(env_file: Path, stored: list[Path]) -> None:
    (stored[0].parent / "portal.env").touch()
    (stored[0].parent / str(uuid.uuid4())).mkdir()
    target = env_file.parent / "backup"
    assert main(["--env-file", str(env_file), "backup-files", str(target)]) == 0
    assert set(contents(target)) == {path.name for path in stored}


@pytest.mark.skipif(sys.platform != "win32", reason="정션은 Windows에만 있다")
def test_junction_is_not_followed(env_file: Path, stored: list[Path]) -> None:
    """앱의 계정이 `files`를 다른 폴더로 잇는 정션으로 바꿔도 관리자 권한으로 읽지 않는다."""
    directory = stored[0].parent
    outside = directory.rename(directory.with_name("outside"))
    subprocess.run(["cmd", "/c", "mklink", "/J", directory, outside], check=True)
    target = env_file.parent / "backup"
    assert main(["--env-file", str(env_file), "backup-files", str(target)]) == 1
    assert main(["--env-file", str(env_file), "verify-files"]) == 1


def test_bad_name_in_db_is_not_a_missing_file(
    env_file: Path, stored: list[Path], session_factory: SessionFactory
) -> None:
    """고친 백업을 `-IgnoreFileErrors`로 복원해도 다른 폴더의 파일을 내보내지 않게 한다."""
    with session_factory.begin() as session:
        session.execute(
            update(ProgramFile)
            .where(ProgramFile.stored_name == stored[0].name)
            .values(stored_name="../../config/portal.env")
        )
    assert main(["--env-file", str(env_file), "verify-files"]) == 1
