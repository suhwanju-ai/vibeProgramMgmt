import os
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

from app.serve import load_env, main
from tests.conftest import make_settings


def test_load_env_fixes_production_values(tmp_path: Path) -> None:
    path = tmp_path / "portal.env"
    path.write_text(
        "\ufeffPUBLIC_ORIGIN=https://portal.example.com\nSMTP_HOST=\nSMTP_PASSWORD='a$b#c'\n"
        "COOKIE_SECURE=false\nFORWARDED_ALLOW_IPS=0.0.0.0/1\n",
        encoding="utf-8",
    )
    with patch.dict(os.environ, {"COOKIE_SECURE": "false"}, clear=True):
        load_env(path)
        assert dict(os.environ) == {
            "PUBLIC_ORIGIN": "https://portal.example.com",
            "SMTP_HOST": "",
            "SMTP_PASSWORD": "a$b#c",
            "COOKIE_SECURE": "true",
            "FORWARDED_ALLOW_IPS": "127.0.0.1",
        }


@pytest.mark.parametrize(
    ("lines", "message"),
    [
        ("PUBLIC_ORIGIN=http://192.0.2.10:8443\nCADDY_TLS=off\n", ""),
        ("PUBLIC_ORIGIN=http://192.0.2.10:8443\nCADDY_TLS=internal\n", "CADDY_TLS=off"),
        ("PUBLIC_ORIGIN=http://192.0.2.10:8443\nCOOKIE_SECURE=false\n", "CADDY_TLS=off"),
        ("PUBLIC_ORIGIN=https://portal.example.com\nCADDY_TLS=off\n", "COOKIE_SECURE"),
    ],
)
def test_plain_http_needs_both_settings(tmp_path: Path, lines: str, message: str) -> None:
    """주소만 잘못 적어서는 암호화 없이 켜지지 않는다."""
    key = make_settings().encryption_keys[0].get_secret_value()
    path = tmp_path / "portal.env"
    path.write_text(f"{lines}ENCRYPTION_KEYS={key}\nDB_PASSWORD=x\n", encoding="utf-8")
    if not message:
        run_main(str(path), "--check")
        return
    with pytest.raises(SystemExit) as error:
        run_main(str(path), "--check")
    assert message in str(error.value.code)


def run_main(*args: str) -> None:
    with patch.object(sys, "argv", ["serve", *args]), patch.dict(os.environ, clear=True):
        main()


def test_check_reports_names_without_values(tmp_path: Path) -> None:
    path = tmp_path / "portal.env"
    path.write_text(
        "PUBLIC_ORIGIN=https://portal.example.com\nENCRYPTION_KEYS=not-a-key\n", encoding="utf-8"
    )
    with pytest.raises(SystemExit) as error:
        run_main(str(path), "--check")
    message = str(error.value.code)
    assert "ENCRYPTION_KEYS" in message
    assert "DB_PASSWORD" in message
    assert "not-a-key" not in message


def test_always_one_worker_on_loopback(tmp_path: Path) -> None:
    path = tmp_path / "portal.env"
    path.write_text("WEB_CONCURRENCY=2\n", encoding="utf-8")
    with patch("app.serve.command.upgrade"), patch("app.serve.uvicorn.run") as run:
        run_main(str(path), "--port", "8000")
    assert run.call_args.kwargs["workers"] == 1
    assert run.call_args.kwargs["host"] == "127.0.0.1"


@pytest.mark.parametrize("mode", [["--check"], ["--port", "8000"]])
def test_unfinished_restore_never_starts(tmp_path: Path, mode: list[str]) -> None:
    path = tmp_path / "portal.env"
    path.touch()
    (tmp_path / "restore-unfinished").touch()
    with patch("app.serve.command.upgrade") as upgrade, pytest.raises(SystemExit) as error:
        run_main(str(path), *mode)
    assert "restore.ps1" in str(error.value.code)
    upgrade.assert_not_called()


def test_check_needs_help_documents(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """빌드한 앱에 안내 문서가 빠졌으면 실행 중인 앱을 멈추기 전에 알아야 한다."""
    key = make_settings().encryption_keys[0].get_secret_value()
    path = tmp_path / "portal.env"
    path.write_text(
        f"PUBLIC_ORIGIN=https://portal.example.com\nENCRYPTION_KEYS={key}\nDB_PASSWORD=x\n",
        encoding="utf-8",
    )
    run_main(str(path), "--check")
    monkeypatch.setattr("app.serve.DOCUMENTS", tmp_path / "no-documents")
    with pytest.raises(SystemExit) as error:
        run_main(str(path), "--check")
    assert "안내 문서" in str(error.value.code)
    run_main(str(path), "--check", "--skip-documents")
