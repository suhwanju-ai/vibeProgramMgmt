"""Alembic 실행 환경. 연결 규칙은 앱과 같다."""

from alembic import context
from sqlalchemy import Connection

from app.config import Settings
from app.db import make_engine
from app.models import Base


def run_migrations(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=Base.metadata)
    with context.begin_transaction():
        context.run_migrations()


if context.is_offline_mode():
    raise SystemExit("--sql 모드는 지원하지 않습니다.")

# 시험은 연결을 직접 넘긴다.
shared: Connection | None = context.config.attributes.get("connection")
if shared is not None:
    run_migrations(shared)
else:
    engine = make_engine(Settings())
    with engine.connect() as connection:
        run_migrations(connection)
    engine.dispose()
