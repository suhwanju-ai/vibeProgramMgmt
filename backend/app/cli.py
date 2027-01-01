"""관리 명령. 실행: `python -m app.cli [--env-file <설정 파일>] create-admin`

`backup-files`와 `verify-files`는 예약 작업에서도 실행되므로 입력을 받지 않는다.
"""

import argparse
import getpass
import sys
import unicodedata
import warnings
from collections.abc import Callable, Sequence
from pathlib import Path

from pydantic import TypeAdapter, ValidationError
from sqlalchemy.orm import Session

from app.config import Settings
from app.db import make_engine, make_session_factory
from app.errors import field_message
from app.inputs import Email, NewPassword, UserName
from app.serve import load_env
from app.services.backup import BackupError, FileReport, backup_files, verify_files
from app.services.storage import files_dir
from app.services.users import create_user

NO_TERMINAL = "오류: 비밀번호를 숨길 수 없습니다. 터미널에서 직접 실행해 주세요."
# 명령은 끝까지 했지만 파일이 없거나 다르다. 다른 오류(1)와 구분해 백업 스크립트가 백업을 남긴다.
FILE_PROBLEMS = 3
DEV_COMMAND = "uv run --env-file ../.env python -m app.cli"


def _ask(read: Callable[[str], str], prompt: str, rule: TypeAdapter[str]) -> str:
    """규칙에 맞을 때까지 다시 묻는다."""
    while True:
        try:
            return rule.validate_python(read(prompt))
        except ValidationError as exc:
            print(f"오류: {field_message(exc.errors()[0])}", file=sys.stderr)


def _ask_password() -> str:
    rule: TypeAdapter[str] = TypeAdapter(NewPassword)
    while True:
        password = _ask(getpass.getpass, "비밀번호(10~128자, 화면에 보이지 않음): ", rule)
        if unicodedata.normalize("NFC", getpass.getpass("비밀번호 확인: ")) == password:
            return password
        print("오류: 비밀번호가 서로 다릅니다.", file=sys.stderr)


def create_admin(session: Session) -> int:
    email = _ask(input, "이메일: ", TypeAdapter(Email))
    name = _ask(input, "이름: ", TypeAdapter(UserName))
    password = _ask_password()
    if not create_user(
        session, email=email, password=password, name=name, role="admin", status="active"
    ):
        print("오류: 이미 있는 이메일입니다. 아무것도 바꾸지 않았습니다.", file=sys.stderr)
        return 1
    print(f"관리자 계정을 만들었습니다: {email}")
    return 0


def report_files(report: FileReport) -> int:
    print(f"DB에 있는 파일 {report.checked}개를 확인했습니다. 문제: {len(report.problems)}개")
    if report.unrecorded:
        print(f"DB에 없는 파일 {report.unrecorded}개가 있습니다. 올리는 중이거나 지운 파일입니다.")
    for problem in report.problems:
        print(f"오류: {problem}", file=sys.stderr)
    return FILE_PROBLEMS if report.problems else 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    parser.add_argument("--env-file", type=Path, help="환경 변수로 쓸 설정 파일(portal.env)")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("create-admin", help="관리자 계정을 만든다")
    backup = commands.add_parser("backup-files", help="올린 파일을 새 폴더에 복사한다")
    backup.add_argument("target", type=Path, help="아직 없는 폴더")
    commands.add_parser("verify-files", help="올린 파일이 DB의 기록과 맞는지 확인한다")
    args = parser.parse_args(argv)

    # Windows의 getpass는 입력을 파이프로 넣어도 콘솔을 기다리며 멈추므로 먼저 확인한다.
    if args.command == "create-admin" and (sys.stdin is None or not sys.stdin.isatty()):
        print(NO_TERMINAL, file=sys.stderr)
        return 1

    if args.env_file:
        try:
            load_env(args.env_file)
        except FileNotFoundError:
            print(
                f"오류: 설정 파일이 없습니다: {args.env_file}\n"
                "portal.env는 서버에 설치해야 생깁니다. 개발 컴퓨터에서는 backend 폴더에서 "
                f"다음처럼 실행하세요.\n  {DEV_COMMAND} {args.command}",
                file=sys.stderr,
            )
            return 1
        except PermissionError:
            print(
                f"오류: 설정 파일을 읽을 권한이 없습니다: {args.env_file}\n"
                "관리자 권한으로 실행하세요(Ubuntu는 deploy/ubuntu/cli.sh를 sudo로).",
                file=sys.stderr,
            )
            return 1
    settings = Settings()
    engine = make_engine(settings)
    try:
        with warnings.catch_warnings(), make_session_factory(engine)() as session:
            directory = files_dir(settings.data_dir)
            if args.command == "backup-files":
                return report_files(backup_files(session, directory, args.target))
            if args.command == "verify-files":
                return report_files(verify_files(session, directory))
            # 입력을 숨길 수 없는 환경에서는 비밀번호를 화면에 보이는 대신 멈춘다.
            warnings.simplefilter("error", getpass.GetPassWarning)
            return create_admin(session)
    except BackupError as exc:
        print(f"오류: {exc}", file=sys.stderr)
    except getpass.GetPassWarning:
        print(NO_TERMINAL, file=sys.stderr)
    except EOFError, KeyboardInterrupt:
        print("\n취소했습니다.", file=sys.stderr)
    finally:
        engine.dispose()
    return 1


if __name__ == "__main__":
    sys.exit(main())
