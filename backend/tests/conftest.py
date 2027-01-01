"""시험용 DB와 앱.

시험은 SQLite로 대신하지 않고 MariaDB에서 실행한다.
준비: `deploy/dev-db.ps1 start`(Ubuntu는 `deploy/dev-db.sh start`)
실행마다 임의 이름의 데이터베이스를 만들고 끝나면 지우므로 개발용 데이터는 건드리지 않는다.
"""

import os
import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest
import respx
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.config import Settings
from app.db import make_engine, make_session_factory
from app.main import create_app
from app.models import Base
from app.services import site_client

ORIGIN = {"Origin": "http://localhost"}
BACKEND_DIR = Path(__file__).resolve().parents[1]


def make_settings(**overrides: object) -> Settings:
    values: dict[str, object] = {
        "public_origin": "http://localhost",
        "encryption_keys": Fernet.generate_key().decode(),
        "db_host": os.environ.get("TEST_DB_HOST", "127.0.0.1"),
        "db_port": os.environ.get("TEST_DB_PORT", "3399"),
        "db_user": "root",
        "db_password": os.environ.get("TEST_DB_ROOT_PASSWORD", "portal-dev-root"),
        "cookie_secure": True,
        # 주기 확인은 때를 정할 수 없어 모든 시험에서 끈다. 확인하는 시험만 켜고 직접 부른다.
        "background_checks": False,
    }
    return Settings.model_validate(values | overrides)


@pytest.fixture(autouse=True)
def outside() -> Iterator[respx.MockRouter]:
    """GitHub와 ModelDock. 모의하지 않은 외부 요청은 실패하므로 실제 서버를 부르지 않는다."""
    with respx.mock(assert_all_called=False) as router:
        yield router


@pytest.fixture(autouse=True)
def no_dns(monkeypatch: pytest.MonkeyPatch) -> None:
    """접속 점검이 실제 DNS에 묻지 않게 한다. 점검하는 시험은 이름표로 바꿔 끼운다."""

    def fail(host: str, port: int) -> list[str]:
        raise OSError("시험에서는 이름을 찾지 않습니다.")

    monkeypatch.setattr(site_client, "resolve", fail)


@pytest.fixture(scope="session")
def database() -> Iterator[str]:
    """빈 데이터베이스를 만든다. 스키마 적용은 `engine`이 한다."""
    name = f"portal_test_{uuid.uuid4().hex[:12]}"
    admin = make_engine(make_settings(db_name="mysql"))
    with admin.begin() as connection:
        # 마이그레이션이 서버와 DB의 기본값에 기대지 않는지 보려고 다른 정렬 규칙으로 만든다.
        connection.execute(text(f"CREATE DATABASE {name} CHARACTER SET latin1"))
    try:
        yield name
    finally:
        with admin.begin() as connection:
            connection.execute(text(f"DROP DATABASE {name}"))
        admin.dispose()


@pytest.fixture(scope="session")
def engine(database: str) -> Iterator[Engine]:
    """마이그레이션을 끝까지 적용한 DB의 엔진."""
    engine = make_engine(make_settings(db_name=database))
    with engine.connect() as connection:
        command.upgrade(alembic_config(connection), "head")
    yield engine
    engine.dispose()


def alembic_config(connection: object) -> Config:
    config = Config(BACKEND_DIR / "alembic.ini")
    config.attributes["connection"] = connection
    return config


@pytest.fixture
def session_factory(engine: Engine) -> Iterator[sessionmaker[Session]]:
    """시험이 끝나면 모든 테이블을 비운다."""
    yield make_session_factory(engine)
    with engine.begin() as connection:
        for table in reversed(Base.metadata.sorted_tables):
            connection.execute(table.delete())


@pytest.fixture
def settings(database: str, tmp_path: Path) -> Settings:
    return make_settings(db_name=database, data_dir=tmp_path)


@pytest.fixture
def app(settings: Settings, session_factory: sessionmaker[Session], tmp_path: Path) -> FastAPI:
    """자동 정리는 스레드 없이 `app.state.import_worker.run_next()`로 한 건씩 처리한다."""
    return create_app(settings, frontend_dist=tmp_path / "no-frontend", run_imports=False)


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app, headers=ORIGIN) as client:
        yield client
