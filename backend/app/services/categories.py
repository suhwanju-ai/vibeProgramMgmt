"""분류 추가, 수정, 삭제 (2단계 API 계약 7.2).

잠금 순서는 관리자, 분류, 프로그램이다. 프로그램 저장(`services/programs.py`)은 회원, 새 분류,
프로그램 순으로 잠근다. 다만 지우는 분류에서 프로그램을 빼내는 저장이나 삭제는 이전 분류를 미리
잠그지 않아 교착할 수 있고, 이때는 `run_transaction`이 다시 시도한다.
"""

import uuid
from collections.abc import Callable, Mapping
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.access import lock_admin
from app.db import DUPLICATE_ENTRY, run_transaction
from app.errors import AppError, ErrorCode
from app.inputs import DUPLICATE_CATEGORY, MAX_SORT_ORDER
from app.models import Category


def create_category(
    session: Session, *, actor_id: uuid.UUID, name: str, sort_order: int | None
) -> Category:
    """`sort_order`가 None이면 가장 뒤에 둔다. 동시에 추가하면 같은 순서가 될 수 있고 이름순이다."""

    def create(session: Session) -> Category:
        lock_admin(session, actor_id)
        order = sort_order
        if order is None:
            last = session.scalar(select(func.max(Category.sort_order)))
            order = 0 if last is None else min(last + 1, MAX_SORT_ORDER)
        category = Category(name=name, sort_order=order)
        session.add(category)
        return category

    return _save(session, create)


def update_category(
    session: Session, *, actor_id: uuid.UUID, category_id: uuid.UUID, values: Mapping[str, Any]
) -> Category:
    """`values`에 있는 항목만 바꾼다. 프로그램의 `updated_at`은 그대로다."""

    def update(session: Session) -> Category:
        lock_admin(session, actor_id)
        category = _lock_category(session, category_id)
        for name, value in values.items():
            setattr(category, name, value)
        return category

    return _save(session, update)


def delete_category(session: Session, *, actor_id: uuid.UUID, category_id: uuid.UUID) -> None:
    """프로그램은 외래 키(`ON DELETE SET NULL`)로 '분류 없음'이 되고 `updated_at`은 그대로다."""

    def remove(session: Session) -> None:
        lock_admin(session, actor_id)
        session.delete(_lock_category(session, category_id))

    run_transaction(session, remove)


def _lock_category(session: Session, category_id: uuid.UUID) -> Category:
    category = session.get(Category, category_id, with_for_update=True)
    if not category:
        raise AppError(ErrorCode.NOT_FOUND)
    return category


def _save(session: Session, work: Callable[[Session], Category]) -> Category:
    """같은 이름인지는 고유 색인이 정한다. 먼저 조회하면 동시에 저장할 때 둘 다 통과한다."""
    try:
        return run_transaction(session, work)
    except IntegrityError as exc:
        if exc.orig and exc.orig.args[0] == DUPLICATE_ENTRY:
            fields = {"name": DUPLICATE_CATEGORY}
            raise AppError(ErrorCode.VALIDATION_ERROR, fields=fields) from None
        raise
