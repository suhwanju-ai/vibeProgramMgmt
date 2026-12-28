import os
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

from app.serve import load_env, main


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
