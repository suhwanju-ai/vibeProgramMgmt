"""회원 계정 만들기, 조회, 승인과 정지 (TRD 6.1, 6.2)."""

import uuid
from collections.abc import Sequence
from typing import Literal

from sqlalchemy import delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.access import recheck_admin
from app.db import DUPLICATE_ENTRY, run_transaction
from app.errors import AppError, ErrorCode
from app.models import PasswordResetToken, Role, User, UserSession, UserStatus
from app.security import hash_password
from app.services.importer import cancel_imports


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


def list_users(
    session: Session, *, status: UserStatus | None, q: str, page: int, size: int
) -> tuple[Sequence[User], int]:
    """최근 가입순 회원과 전체 수."""
    conditions = []
    if status:
        conditions.append(User.status == status)
    if q:
        # 이름은 DB의 정렬 규칙이 대소문자를 구분하지 않는다. 이메일은 구분하지만 소문자로 저장한다.
        conditions.append(
            or_(
                User.name.contains(q, autoescape=True),
                User.email.contains(q.lower(), autoescape=True),
            )
        )
    total = session.scalar(select(func.count()).select_from(User).where(*conditions)) or 0
    offset = (page - 1) * size
    if offset >= total:  # DB가 받지 못하는 큰 값도 여기서 걸러진다.
        return [], total
    users = session.scalars(
        select(User)
        .where(*conditions)
        .order_by(User.created_at.desc(), User.id.desc())
        .offset(offset)
        .limit(size)
    ).all()
    return users, total


def change_status(
    session: Session,
    *,
    actor_id: uuid.UUID,
    user_id: uuid.UUID,
    status: Literal["active", "suspended"],
) -> User:
    """승인, 정지, 정지 해제. 이미 그 상태면 그대로 둔다. 없는 회원이면 NOT_FOUND를 던진다.

    회원 행을 ID순으로 먼저 잠근다. 관리자 행을 모두 잠그므로 서로 정지하는 요청이 차례로
    처리되고, 회원 행의 잠금 순서는 로그인, 재설정, 링크 만들기와 엇갈리지 않는다. 회원 행을 잠그지
    않고 세션을 지우는 로그아웃 등과는 세션 행에서 교착 상태가 날 수 있으며, 그때는
    `run_transaction`이 다시 시도한다.
    """

    def change(session: Session) -> User:
        locked = session.scalars(
            select(User)
            .where(or_(User.role == "admin", User.id == user_id))
            .order_by(User.id)
            .with_for_update()
        ).all()
        users = {user.id: user for user in locked}
        # 기다리는 동안 정지된 관리자가 스스로 정지를 풀지 못하게 한다.
        recheck_admin(users.get(actor_id))
        user = users.get(user_id)
        if not user:
            raise AppError(ErrorCode.NOT_FOUND)
        if status == "suspended" and user.status != "suspended":
            active_admins = [
                item.id for item in locked if item.role == "admin" and item.status == "active"
            ]
            if active_admins == [user_id]:
                raise AppError(ErrorCode.LAST_ADMIN)
            # 관리자는 남의 재설정 링크도 만들 수 있고 누가 만들었는지는 저장하지 않는다. 정지된
            # 관리자가 만들어 둔 링크로 다른 계정을 차지하지 못하게 모든 회원의 링크를 지운다.
            links = delete(PasswordResetToken).where(PasswordResetToken.used_at.is_(None))
            if user.role != "admin":
                links = links.where(PasswordResetToken.user_id == user_id)
            session.execute(links)
            session.execute(delete(UserSession).where(UserSession.user_id == user_id))
            cancel_imports(session, user_id)
        user.status = status
        return user

    return run_transaction(session, change)
