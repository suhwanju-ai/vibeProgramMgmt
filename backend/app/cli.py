"""관리 명령. 실행: `python -m app.cli create-admin`"""

import argparse
import getpass
import sys
import unicodedata
import warnings
from collections.abc import Callable, Sequence

from pydantic import TypeAdapter, ValidationError
from sqlalchemy.orm import Session

from app.config import Settings
from app.db import make_engine, make_session_factory
from app.errors import field_message
from app.inputs import Email, NewPassword, UserName
from app.services.users import create_user

NO_TERMINAL = "오류: 비밀번호를 숨길 수 없습니다. 터미널에서 직접 실행해 주세요."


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


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("create-admin", help="관리자 계정을 만든다")
    parser.parse_args(argv)

    # Windows의 getpass는 입력을 파이프로 넣어도 콘솔을 기다리며 멈추므로 먼저 확인한다.
    if sys.stdin is None or not sys.stdin.isatty():
        print(NO_TERMINAL, file=sys.stderr)
        return 1

    engine = make_engine(Settings())
    try:
        with warnings.catch_warnings(), make_session_factory(engine)() as session:
            # 입력을 숨길 수 없는 환경에서는 비밀번호를 화면에 보이는 대신 멈춘다.
            warnings.simplefilter("error", getpass.GetPassWarning)
            return create_admin(session)
    except getpass.GetPassWarning:
        print(NO_TERMINAL, file=sys.stderr)
    except EOFError, KeyboardInterrupt:
        print("\n취소했습니다.", file=sys.stderr)
    finally:
        engine.dispose()
    return 1


if __name__ == "__main__":
    sys.exit(main())
