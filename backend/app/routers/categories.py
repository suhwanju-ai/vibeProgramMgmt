"""분류 목록 (API 계약 7.1)."""

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select

from app.db import SessionDep
from app.models import Category

router = APIRouter(prefix="/api/categories")


class CategoryItem(BaseModel):
    """프로그램 수는 넣지 않는다. 볼 수 없는 프로그램이 있는지 드러날 수 있다."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    sort_order: int


class CategoryList(BaseModel):
    items: list[CategoryItem]


@router.get("")
def read_categories(session: SessionDep) -> CategoryList:
    found = session.scalars(select(Category).order_by(Category.sort_order, Category.name))
    return CategoryList(items=[CategoryItem.model_validate(category) for category in found])
