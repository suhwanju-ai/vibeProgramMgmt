"""응답에 함께 쓰는 형식 (API 계약 2.1, 2.6)."""

from datetime import UTC, datetime
from typing import Annotated

from pydantic import BaseModel, PlainSerializer


def _to_iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# 예: 2026-12-25T09:15:30.123Z
UtcTime = Annotated[datetime, PlainSerializer(_to_iso)]


class Page[T](BaseModel):
    items: list[T]
    total: int
    page: int
    size: int
