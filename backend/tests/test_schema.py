"""TRD 5.2 스키마와 제약 조건을 실제 MariaDB에서 확인한다."""

import uuid
from typing import Any

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import Engine, inspect, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session, sessionmaker

from app.db import make_engine
from app.models import (
    Base,
    Category,
    GithubToken,
    ImportJob,
    Program,
    ProgramFile,
    ProgramTag,
    Tag,
    User,
    UserSession,
    utcnow,
)
from tests.conftest import alembic_config, make_settings

SessionFactory = sessionmaker[Session]


@pytest.fixture
def user(session_factory: SessionFactory) -> User:
    user = User(email="user@example.com", password_hash="hash", name="홍길동")
    with session_factory.begin() as session:
        session.add(user)
    return user


def make_program(owner: User, **overrides: Any) -> Program:
    values: dict[str, Any] = {
        "id": uuid.uuid7(),  # 저장하기 전에 다른 행이 참조할 수 있게 한다
        "owner_id": owner.id,
        "name": "프로그램",
        "type": "local",
        "summary": "요약",
        "description": "",
        "features": ["하나"],
        "usage_guide": "",
        "install_guide": "",
        "tech_stack": [],
        "status": "operating",
        "store_urls": {},
        "supported_os": [],
    }
    return Program(**(values | overrides))


def save(factory: SessionFactory, *items: Base) -> None:
    with factory.begin() as session:
        for item in items:
            session.add(item)
            session.flush()


def error_code(factory: SessionFactory, *items: Base) -> int:
    with pytest.raises(DBAPIError) as caught:
        save(factory, *items)
    assert caught.value.orig is not None
    code = caught.value.orig.args[0]
    assert isinstance(code, int)
    return code


DUPLICATE = 1062
CHECK_FAILED = 4025


def test_models_match_migrations(engine: Engine) -> None:
    with engine.connect() as connection:
        context = MigrationContext.configure(connection, opts={"compare_server_default": True})
        assert compare_metadata(context, Base.metadata) == []


def test_every_table_uses_the_agreed_engine_and_collation(engine: Engine) -> None:
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT table_name, engine, table_collation FROM information_schema.tables"
                " WHERE table_schema = DATABASE() AND table_name <> 'alembic_version'"
            )
        ).all()
    assert {row[0] for row in rows} == set(Base.metadata.tables)
    assert {(row[1], row[2]) for row in rows} == {("InnoDB", "utf8mb4_uca1400_as_ci")}


def test_program_list_index_is_newest_first(engine: Engine) -> None:
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT column_name, collation FROM information_schema.statistics"
                " WHERE table_schema = DATABASE() AND index_name = 'ix_programs_updated'"
                " ORDER BY seq_in_index"
            )
        ).all()
    assert [tuple(row) for row in rows] == [("updated_at", "D"), ("id", "A")]


def test_downgrade_and_upgrade_again() -> None:
    name = f"portal_test_{uuid.uuid4().hex[:12]}"
    admin = make_engine(make_settings(db_name="mysql"))
    engine = make_engine(make_settings(db_name=name))
    with admin.begin() as connection:
        connection.execute(text(f"CREATE DATABASE {name}"))
    try:
        for target, tables in (("head", 17), ("base", 1), ("head", 17)):
            with engine.connect() as connection:
                if target == "base":
                    command.downgrade(alembic_config(connection), target)
                else:
                    command.upgrade(alembic_config(connection), target)
            # 새 연결에서도 보이면 버전 기록까지 커밋된 것이다.
            with engine.connect() as connection:
                assert len(inspect(connection).get_table_names()) == tables
                versions = connection.execute(text("SELECT * FROM alembic_version")).all()
                assert len(versions) == (0 if target == "base" else 1)
    finally:
        engine.dispose()
        with admin.begin() as connection:
            connection.execute(text(f"DROP DATABASE {name}"))
        admin.dispose()


def test_tag_collation(session_factory: SessionFactory) -> None:
    save(session_factory, Tag(name="C"), Tag(name="C++"), Tag(name="C#"), Tag(name="cafe"))
    save(session_factory, Tag(name="café"))  # 악센트는 구분한다
    assert error_code(session_factory, Tag(name="c++")) == DUPLICATE


def test_korean_sort_order(session_factory: SessionFactory) -> None:
    save(session_factory, *(Category(name=name) for name in ["하", "가", "나", "각"]))
    with session_factory() as session:
        names = session.scalars(text("SELECT name FROM categories ORDER BY name")).all()
    assert names == ["가", "각", "나", "하"]


def test_email_is_unique(session_factory: SessionFactory, user: User) -> None:
    other = User(email=user.email, password_hash="hash", name="다른 사람")
    assert error_code(session_factory, other) == DUPLICATE


def test_empty_names_are_rejected(session_factory: SessionFactory, user: User) -> None:
    nameless = User(email="a@example.com", password_hash="hash", name="")
    assert error_code(session_factory, nameless) == CHECK_FAILED
    assert error_code(session_factory, make_program(user, name="")) == CHECK_FAILED
    assert error_code(session_factory, make_program(user, summary="")) == CHECK_FAILED


def test_website_needs_url(session_factory: SessionFactory, user: User) -> None:
    assert error_code(session_factory, make_program(user, type="website")) == CHECK_FAILED
    save(session_factory, make_program(user, type="website", website_url="https://example.com"))


def test_program_defaults_to_private(session_factory: SessionFactory, user: User) -> None:
    program = make_program(user)
    save(session_factory, program)
    with session_factory() as session:
        loaded = session.get_one(Program, program.id)
        assert loaded.visibility == "private"
        assert loaded.source_private is False
        assert loaded.features == ["하나"]


def make_file(program: Program, kind: str, **overrides: Any) -> ProgramFile:
    values: dict[str, Any] = {
        "program_id": program.id,
        "kind": kind,
        "original_name": "파일",
        "stored_name": str(uuid.uuid4()),
        "size": 1,
        "sha256": bytes(32),
    }
    return ProgramFile(**(values | overrides))


def test_one_icon_per_program(session_factory: SessionFactory, user: User) -> None:
    program = make_program(user)
    save(session_factory, program, make_file(program, "icon"))
    save(session_factory, make_file(program, "screenshot"), make_file(program, "screenshot"))
    assert error_code(session_factory, make_file(program, "icon")) == DUPLICATE
    assert error_code(session_factory, make_file(program, "installer", size=0)) == CHECK_FAILED


def test_one_active_import_per_user(session_factory: SessionFactory, user: User) -> None:
    def job(status: str) -> ImportJob:
        return ImportJob(requested_by=user.id, github_url="https://github.com/a/b", status=status)

    save(session_factory, job("succeeded"), job("failed"), job("queued"))
    for status in ("queued", "fetching", "awaiting_consent", "summarizing"):
        assert error_code(session_factory, job(status)) == DUPLICATE
    save(session_factory, job("partial"), job("cancelled"))
    with session_factory() as session:
        drafts = session.execute(text("SELECT COUNT(*) FROM import_jobs WHERE draft IS NULL"))
        assert drafts.scalar_one() == 5


def test_deleting_a_user_and_a_program(session_factory: SessionFactory, user: User) -> None:
    category, tag = Category(name="업무"), Tag(name="python")
    save(session_factory, category, tag)
    program = make_program(user, category_id=category.id)
    job = ImportJob(requested_by=user.id, github_url="https://github.com/a/b", status="failed")
    save(session_factory, program)
    job.program_id = program.id
    save(
        session_factory,
        job,
        make_file(program, "icon"),
        ProgramTag(program_id=program.id, tag_id=tag.id),
        UserSession(user_id=user.id, token_hash=bytes(32), expires_at=utcnow()),
        GithubToken(user_id=user.id, encrypted_token="x", last4="abcd"),
    )

    def count(table: str) -> int:
        with session_factory() as session:
            return int(session.execute(text(f"SELECT COUNT(*) FROM {table}")).scalar_one())

    def delete(table: str) -> None:
        with session_factory.begin() as session:
            session.execute(text(f"DELETE FROM {table}"))

    delete("categories")
    with session_factory() as session:
        assert session.get_one(Program, program.id).category_id is None
    with pytest.raises(DBAPIError):  # 프로그램이 있는 회원은 지울 수 없다
        delete("users")
    delete("programs")
    assert (count("program_files"), count("program_tags"), count("tags")) == (0, 0, 1)
    with session_factory() as session:
        assert session.get_one(ImportJob, job.id).program_id is None
    delete("users")
    assert (count("sessions"), count("github_tokens"), count("import_jobs")) == (0, 0, 0)
