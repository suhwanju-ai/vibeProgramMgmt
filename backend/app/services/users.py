"""회원 계정 만들기 (TRD 6.1)."""

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db import run_transaction
from app.models import Role, User, UserStatus
from app.security import hash_password

DUPLICATE_ENTRY = 1062


def create_user(
    session: Session, *, email: str, password: str, name: str, role: Role, status: UserStatus
) -> bool:
    """계정을 만든다. 이미 있는 이메일이면 아무것도 바꾸지 않고 False를 준다.

    먼저 조회하지 않고 고유 색인에 맡긴다. 동시에 같은 이메일로 가입해도 하나만 만들어지고,
    이미 있는 이메일도 해시와 INSERT를 똑같이 거쳐 응답 시간으로 가입 여부를 알기 어렵다.
    """
    password_hash = hash_password(password)

    def insert(session: Session) -> None:
        session.add(
            User(email=email, password_hash=password_hash, name=name, role=role, status=status)
        )

    try:
        run_transaction(session, insert)
    except IntegrityError as exc:
        if exc.orig and exc.orig.args[0] == DUPLICATE_ENTRY:
            return False
        raise
    return True
