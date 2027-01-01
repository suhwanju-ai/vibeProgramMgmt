import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta, timezone
from typing import Annotated

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, select, text
from sqlalchemy.exc import OperationalError, StatementError
from sqlalchemy.orm import Session, sessionmaker

from app.db import LOCK_WAIT_TIMEOUT, SessionDep, make_session_factory, run_transaction
from app.models import User, utcnow
from tests.conftest import ORIGIN

SessionFactory = sessionmaker[Session]


def make_user(email: str = "user@example.com") -> User:
    return User(email=email, password_hash="hash", name="홍길동")


def test_connection_settings(engine: Engine) -> None:
    with engine.connect() as connection:
        row = connection.execute(
            text(
                "SELECT @@time_zone, @@sql_mode, @@transaction_isolation, @@character_set_client,"
                " VERSION()"
            )
        ).one()
    assert row[0] == "+00:00"
    assert {"STRICT_TRANS_TABLES", "STRICT_ALL_TABLES"} <= set(row[1].split(","))
    assert row[2] == "READ-COMMITTED"
    assert row[3] == "utf8mb4"
    version, product = row[4].split("-")[:2]
    assert product == "MariaDB"
    # 전용 DB는 12.3(tools.psd1), 이미 있는 DB(install.sh --external-db)는 11.4에서 확인했다.
    assert tuple(map(int, version.split("."))) >= (11, 4)


def test_pool_settings(engine: Engine) -> None:
    assert engine.pool.size() == 10  # type: ignore[attr-defined]
    assert engine.pool._pre_ping is True
    assert engine.pool._recycle == 1800


def test_uuid_and_time_round_trip(session_factory: SessionFactory) -> None:
    created = datetime(2026, 12, 25, 18, 15, 30, 123000, timezone(timedelta(hours=9)))
    user = make_user()
    user.created_at = created
    with session_factory.begin() as session:
        session.add(user)
    with session_factory() as session:
        loaded = session.scalars(select(User)).one()
        raw = session.execute(text("SELECT CAST(created_at AS CHAR) FROM users")).scalar_one()
    assert isinstance(loaded.id, uuid.UUID)
    assert loaded.id == user.id
    assert loaded.id.version == 7
    assert (loaded.role, loaded.status) == ("member", "pending")
    assert loaded.created_at == created
    assert loaded.created_at.tzinfo is UTC
    assert raw == "2026-12-25 09:15:30.123"


def test_naive_time_is_rejected(session_factory: SessionFactory) -> None:
    user = make_user()
    user.created_at = datetime(2026, 12, 25)
    with session_factory() as session:
        session.add(user)
        with pytest.raises(StatementError):
            session.flush()


def test_utcnow_has_millisecond_precision() -> None:
    assert utcnow().microsecond % 1000 == 0


def test_errors_do_not_show_values(session_factory: SessionFactory) -> None:
    user = make_user()
    user.name = "x" * 51
    user.password_hash = "sensitive"
    with session_factory() as session:
        session.add(user)
        with pytest.raises(StatementError) as caught:
            session.flush()
    assert "sensitive" not in str(caught.value)


def test_run_transaction_commits_and_rolls_back(session_factory: SessionFactory) -> None:
    with session_factory() as session:
        run_transaction(session, lambda session: session.add(make_user()))

    def fail(session: Session) -> None:
        session.add(make_user("other@example.com"))
        session.flush()
        raise RuntimeError

    with session_factory() as session, pytest.raises(RuntimeError):
        run_transaction(session, fail)
    with session_factory() as session:
        assert session.scalars(select(User.email)).all() == ["user@example.com"]


@pytest.mark.parametrize(("failures", "succeeds"), [(1, True), (2, True), (3, False)])
def test_lock_timeout_is_retried_twice(
    session_factory: SessionFactory, failures: int, succeeds: bool
) -> None:
    calls = 0

    def work(session: Session) -> str:
        nonlocal calls
        calls += 1
        if calls <= failures:
            raise OperationalError("", None, Exception(LOCK_WAIT_TIMEOUT, "timeout"))
        return "done"

    with session_factory() as session:
        if succeeds:
            assert run_transaction(session, work) == "done"
            assert calls == failures + 1
        else:
            with pytest.raises(OperationalError):
                run_transaction(session, work)
            assert calls == 3


def test_other_db_errors_are_not_retried(session_factory: SessionFactory) -> None:
    calls = 0

    def work(session: Session) -> None:
        nonlocal calls
        calls += 1
        session.execute(text("SELECT * FROM no_such_table"))

    with session_factory() as session, pytest.raises(Exception, match="no_such_table"):
        run_transaction(session, work)
    assert calls == 1


def test_real_deadlock_is_retried(session_factory: SessionFactory) -> None:
    """두 트랜잭션이 서로의 행을 기다리게 만들어, 진 쪽이 다시 실행되는지 본다."""
    first, second = make_user("a@example.com"), make_user("b@example.com")
    with session_factory.begin() as session:
        session.add_all([first, second])

    barrier = threading.Barrier(2)
    attempts: list[str] = []
    errors: list[BaseException] = []

    def lock_both(name: str, ids: list[uuid.UUID]) -> None:
        tried = False

        def work(session: Session) -> None:
            nonlocal tried
            attempts.append(name)
            session.execute(select(User.id).where(User.id == ids[0]).with_for_update())
            if not tried:
                tried = True
                barrier.wait(timeout=10)
            session.execute(select(User.id).where(User.id == ids[1]).with_for_update())

        try:
            with session_factory() as session:
                run_transaction(session, work)
        except BaseException as exc:
            errors.append(exc)

    threads = [
        threading.Thread(target=lock_both, args=("t1", [first.id, second.id])),
        threading.Thread(target=lock_both, args=("t2", [second.id, first.id])),
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)
    assert errors == []
    assert len(attempts) == 3


def test_request_uses_one_connection(app: FastAPI, engine: Engine) -> None:
    """로그인을 확인하고 쓰는 요청(#3의 방식)이 연결을 동시에 2개 잡지 않는다.

    풀에 연결이 1개뿐이라 두 번째 연결을 기다리면 바로 시간 초과가 된다.
    """
    small = create_engine(engine.url, pool_size=1, max_overflow=0, pool_timeout=0.5)
    factory = make_session_factory(small)
    app.state.session_factory = factory
    with factory.begin() as session:
        session.add(make_user())

    def current_user(session: SessionDep) -> User:
        return session.scalars(select(User)).one()

    @app.post("/api/test/rename")
    def rename(session: SessionDep, user: Annotated[User, Depends(current_user)]) -> str:
        def work(session: Session) -> None:
            locked = session.get_one(User, user.id, with_for_update=True)
            locked.name += "!"

        run_transaction(session, work)
        return user.name

    try:
        with TestClient(app, headers=ORIGIN) as client:
            assert client.post("/api/test/rename").json() == "홍길동!"
            assert client.post("/api/test/rename").json() == "홍길동!!"
        assert small.pool.checkedout() == 0  # type: ignore[attr-defined]
    finally:
        small.dispose()


def test_many_requests_do_not_block_the_pool(app: FastAPI, engine: Engine) -> None:
    small = create_engine(engine.url, pool_size=2, max_overflow=0, pool_timeout=10)
    app.state.session_factory = make_session_factory(small)
    start = threading.Barrier(2)

    @app.post("/api/test/write")
    def write(session: SessionDep) -> None:
        session.execute(text("SELECT 1"))
        try:
            start.wait(timeout=1)  # 두 요청이 읽기 연결을 함께 잡게 한다
        except threading.BrokenBarrierError:
            pass
        run_transaction(session, lambda session: session.execute(text("SELECT 1")).close())

    try:
        with TestClient(app, headers=ORIGIN) as client, ThreadPoolExecutor(12) as pool:
            responses = pool.map(lambda _: client.post("/api/test/write"), range(12))
            assert [response.status_code for response in responses] == [200] * 12
    finally:
        small.dispose()


def test_transaction_sees_changes_made_after_the_read(session_factory: SessionFactory) -> None:
    """앞에서 읽은 회원이 그사이 정지되면 트랜잭션 안에서는 바뀐 상태가 보인다."""
    with session_factory.begin() as session:
        session.add(make_user())
    with session_factory() as session:
        user = session.scalars(select(User)).one()
        with session_factory.begin() as other:
            other.scalars(select(User)).one().status = "suspended"
        assert user.status == "pending"
        assert run_transaction(session, lambda _: user.status) == "suspended"
