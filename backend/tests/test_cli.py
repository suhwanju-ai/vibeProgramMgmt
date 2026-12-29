"""첫 관리자 명령 (API 계약 4)."""

import getpass
import subprocess
import sys
import unicodedata
import warnings
from collections.abc import Callable, Iterator
from pathlib import Path
from unittest.mock import Mock

import pytest
from argon2 import PasswordHasher
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from app.cli import main
from app.config import Settings
from app.models import User
from tests.conftest import BACKEND_DIR

PASSWORD = "correct-horse-1"

SessionFactory = sessionmaker[Session]
Answers = Callable[[list[str], list[str]], None]


@pytest.fixture
def answers(
    monkeypatch: pytest.MonkeyPatch, settings: Settings, session_factory: SessionFactory
) -> Iterator[Answers]:
    """입력창의 답을 정한다. 앞은 보이는 입력, 뒤는 숨긴 입력이다."""
    env = {
        "PUBLIC_ORIGIN": settings.public_origin,
        "ENCRYPTION_KEYS": settings.encryption_keys[0].get_secret_value(),
        "DB_HOST": settings.db_host,
        "DB_PORT": str(settings.db_port),
        "DB_NAME": settings.db_name,
        "DB_USER": settings.db_user,
        "DB_PASSWORD": settings.db_password.get_secret_value(),
    }
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    left: list[list[str]] = []

    def set_answers(visible: list[str], hidden: list[str]) -> None:
        left[:] = [visible, hidden]
        monkeypatch.setattr("sys.stdin", Mock(isatty=lambda: True))
        monkeypatch.setattr("builtins.input", lambda prompt: visible.pop(0))
        monkeypatch.setattr(getpass, "getpass", lambda prompt: hidden.pop(0))

    yield set_answers
    assert not any(left)


def all_users(session_factory: SessionFactory) -> list[User]:
    with session_factory() as session:
        return list(session.scalars(select(User).order_by(User.email)))


def test_create_admin(
    answers: Answers, session_factory: SessionFactory, capsys: pytest.CaptureFixture[str]
) -> None:
    answers([" Admin@Example.com ", " 관리자 "], [PASSWORD, PASSWORD])
    assert main(["create-admin"]) == 0
    [user] = all_users(session_factory)
    assert (user.email, user.name) == ("admin@example.com", "관리자")
    assert (user.role, user.status) == ("admin", "active")
    assert PasswordHasher().verify(user.password_hash, PASSWORD)
    output = capsys.readouterr()
    assert PASSWORD not in output.out + output.err

    # 관리자가 있어도 더 만들 수 있다 [K-11]. 한글을 풀어쓴 비밀번호도 같은 값으로 본다.
    password = "비밀번호는열글자이상"
    answers(["b@example.com", "둘째"], [password, unicodedata.normalize("NFD", password)])
    assert main(["create-admin"]) == 0
    assert [user.role for user in all_users(session_factory)] == ["admin", "admin"]


def test_existing_email_is_unchanged(
    answers: Answers, session_factory: SessionFactory, capsys: pytest.CaptureFixture[str]
) -> None:
    with session_factory.begin() as session:
        session.add(User(email="user@example.com", password_hash="old-hash", name="기존"))
    answers(["USER@example.com", "관리자"], [PASSWORD, PASSWORD])
    assert main(["create-admin"]) == 1
    assert "이미 있는 이메일입니다." in capsys.readouterr().err
    [user] = all_users(session_factory)
    assert (user.password_hash, user.name) == ("old-hash", "기존")
    assert (user.role, user.status) == ("member", "pending")


def test_invalid_input_is_asked_again(
    answers: Answers, session_factory: SessionFactory, capsys: pytest.CaptureFixture[str]
) -> None:
    answers(
        ["admin", "admin@example.com", "", "관리자"],
        ["short", PASSWORD, "different-pw", PASSWORD, PASSWORD],
    )
    assert main(["create-admin"]) == 0
    assert capsys.readouterr().err.splitlines() == [
        "오류: 이메일 형식이 올바르지 않습니다.",
        "오류: 이름을 입력해 주세요.",
        "오류: 10자 이상 입력해 주세요.",
        "오류: 비밀번호가 서로 다릅니다.",
    ]
    assert len(all_users(session_factory)) == 1


def test_stops_when_password_cannot_be_hidden(
    answers: Answers, session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    def visible_getpass(prompt: str) -> str:
        warnings.warn("echo", getpass.GetPassWarning, stacklevel=2)
        return PASSWORD

    answers(["admin@example.com", "관리자"], [])
    monkeypatch.setattr(getpass, "getpass", visible_getpass)
    assert main(["create-admin"]) == 1
    assert all_users(session_factory) == []


def test_piped_input_stops_instead_of_waiting(
    answers: Answers, session_factory: SessionFactory
) -> None:
    # 실제 프로세스로 실행한다. Windows에서는 콘솔 입력을 기다리며 멈췄다.
    result = subprocess.run(
        [sys.executable, "-X", "utf8", "-m", "app.cli", "create-admin"],
        cwd=BACKEND_DIR,
        input=f"admin@example.com\n관리자\n{PASSWORD}\n{PASSWORD}\n",
        capture_output=True,
        encoding="utf-8",
        timeout=30,
    )
    assert result.returncode == 1
    assert "터미널에서 직접 실행해 주세요." in result.stderr
    assert all_users(session_factory) == []


@pytest.mark.parametrize("error", [EOFError, KeyboardInterrupt])
def test_cancel(
    answers: Answers,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
    error: type[BaseException],
) -> None:
    def cancel(prompt: str) -> str:
        raise error

    answers([], [])
    monkeypatch.setattr("builtins.input", cancel)
    assert main(["create-admin"]) == 1
    assert all_users(session_factory) == []


@pytest.mark.parametrize("argv", [[], ["create-admin", "--password", PASSWORD]])
def test_password_is_not_an_argument(argv: list[str]) -> None:
    with pytest.raises(SystemExit) as exit_info:
        main(argv)
    assert exit_info.value.code == 2


# 설정 파일을 읽을 수 없으면 Traceback 대신 할 일을 알려 준다.
def test_missing_env_file_explains_what_to_do(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    missing = tmp_path / "portal.env"
    assert main(["--env-file", str(missing), "verify-files"]) == 1
    error = capsys.readouterr().err
    assert str(missing) in error
    assert "uv run --env-file ../.env python -m app.cli" in error


def test_unreadable_env_file_asks_for_admin(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    def deny(path: Path) -> None:
        raise PermissionError(13, "denied", str(path))

    monkeypatch.setattr("app.cli.load_env", deny)
    assert main(["--env-file", str(tmp_path / "portal.env"), "verify-files"]) == 1
    assert "관리자" in capsys.readouterr().err
