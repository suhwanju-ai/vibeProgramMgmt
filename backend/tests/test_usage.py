"""즐겨찾기, 조회수와 다운로드 통계 (5단계 API 계약 2장, 3장, 이슈 #28)."""

import time
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import delete, event, select
from sqlalchemy.exc import OperationalError

import app.services.usage as service
from app.db import run_transaction
from app.logs import configure_logging
from app.models import Program, ProgramFavorite, ProgramStats, User, UserStatus
from app.security import RateLimiter
from tests.test_app import assert_error, read_logs
from tests.test_files import FILES, ZIP, checked_out, client_raising_off, through, upload
from tests.test_login import client_at, set_values
from tests.test_program_access import (
    PROGRAMS,
    READ_TABLE,
    World,
    add_program,
    without_request_id,
    world,
)
from tests.test_programs import wait_for_lock

__all__ = ["world"]

FAVORITES = "/api/me/favorites"
MY_PROGRAMS = "/api/me/programs"
NOW = datetime(2026, 12, 31, 10, tzinfo=UTC)
NOTHING = {"view_count": 0, "download_count": 0, "favorite_count": 0}


class Clock:
    now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock(app: FastAPI) -> Clock:
    clock = Clock()
    app.state.rate_limiter = RateLimiter(clock)
    return clock


def favorite_url(program_id: Any) -> str:
    return f"{PROGRAMS}/{program_id}/favorite"


def favorite(client: TestClient, program_id: Any) -> None:
    response = client.put(favorite_url(program_id))
    assert (response.status_code, response.content) == (204, b"")


def view(client: TestClient, program_id: Any) -> None:
    response = client.post(f"{PROGRAMS}/{program_id}/views")
    assert (response.status_code, response.content) == (204, b"")


def favorites(client: TestClient, **params: Any) -> Any:
    response = client.get(FAVORITES, params=params)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def stats(world: World, visibility: str = "public") -> Any:
    program_id = world.programs[visibility]  # type: ignore[index]
    return world.client("owner").get(f"{PROGRAMS}/{program_id}").json()["stats"]


def user_id(world: World, who: str) -> uuid.UUID:
    id = world.users[who]
    assert id
    return id


def saved(world: World) -> tuple[int, int]:
    """저장된 즐겨찾기 수와 통계 행의 수"""
    with world.session_factory() as session:
        rows = session.scalars(select(ProgramFavorite)).all()
        return len(rows), len(session.scalars(select(ProgramStats)).all())


def updated_at(world: World) -> list[datetime]:
    with world.session_factory() as session:
        return list(session.scalars(select(Program.updated_at).order_by(Program.id)))


# --- 권한 (계약 2장) ---


@pytest.mark.parametrize(("owner_status", "who", "expected"), READ_TABLE)
def test_access_table(world: World, owner_status: UserStatus, who: str, expected: set[str]) -> None:
    """볼 수 없는 프로그램은 없는 프로그램과 응답이 같고 아무것도 남지 않는다."""
    if owner_status == "suspended":
        world.suspend_owner()
    client = world.client(who)
    unknown = uuid.uuid7()
    for visibility, program_id in world.programs.items():
        before = saved(world)
        added = client.put(favorite_url(program_id))
        viewed = client.post(f"{PROGRAMS}/{program_id}/views")
        removed = client.delete(favorite_url(program_id))
        assert viewed.status_code == (204 if visibility in expected else 404)
        if who == "visitor":
            for response in (added, removed):
                assert_error(response, 401, "UNAUTHENTICATED", {})
        else:
            assert added.status_code == viewed.status_code
            assert (removed.status_code, removed.content) == (204, b"")
            assert client.delete(favorite_url(unknown)).status_code == 204
        if visibility not in expected:
            missing_view = client.post(f"{PROGRAMS}/{unknown}/views")
            assert_error(viewed, 404, "NOT_FOUND", {})
            assert without_request_id(viewed) == without_request_id(missing_view)
            missing = client.put(favorite_url(unknown))
            assert without_request_id(added) == without_request_id(missing)
            assert saved(world) == before


@pytest.mark.parametrize(("owner_status", "who", "expected"), READ_TABLE)
def test_stats_are_for_the_owner_and_admins(
    world: World, owner_status: UserStatus, who: str, expected: set[str]
) -> None:
    for program_id in world.programs.values():
        favorite(world.client("owner"), program_id)
    view(world.client("visitor"), world.programs["public"])
    if who != "visitor":
        for visibility in expected if owner_status == "active" else ():
            favorite(world.client(who), world.programs[visibility])  # type: ignore[index]
    if owner_status == "suspended":
        world.suspend_owner()

    client = world.client(who)
    bodies = client.get(PROGRAMS).json()["items"]
    assert {body["visibility"] for body in bodies} == expected
    bodies += [
        client.get(f"{PROGRAMS}/{program_id}").json()
        for visibility, program_id in world.programs.items()
        if visibility in expected
    ]
    if who != "visitor":
        bodies += favorites(client)["items"]
    if who == "owner":
        bodies += client.get(MY_PROGRAMS).json()["items"]
    for body in bodies:
        assert body["is_favorite"] is (who != "visitor" and owner_status == "active")
        if who in ("owner", "admin"):
            count = 2 if who == "admin" and owner_status == "active" else 1
            views = 1 if body["visibility"] == "public" else 0
            assert body["stats"] == NOTHING | {"favorite_count": count, "view_count": views}
        else:
            assert body["stats"] is None


def test_errors(world: World) -> None:
    visitor, other = world.client("visitor"), world.client("other")
    assert_error(visitor.get(FAVORITES), 401, "UNAUTHENTICATED", {})
    for method, path in (("PUT", "favorite"), ("DELETE", "favorite"), ("POST", "views")):
        url = f"{PROGRAMS}/abc/{path}"
        assert_error(other.request(method, url), 404, "NOT_FOUND", {})
        good = f"{PROGRAMS}/{world.programs['public']}/{path}"
        blocked = other.request(method, good, headers={"Origin": "https://evil.example"})
        assert_error(blocked, 403, "ORIGIN_MISMATCH", {})
    for params in ({"page": 0}, {"size": 101}):
        assert other.get(FAVORITES, params=params).status_code == 422
    assert saved(world) == (0, 0)


# --- 즐겨찾기 ---


def test_favorite_twice_keeps_the_first_time(world: World) -> None:
    client, program_id = world.client("other"), world.programs["public"]
    before = updated_at(world)
    favorite(client, program_id)
    set_values(world.session_factory, ProgramFavorite, created_at=NOW)
    favorite(client, program_id)
    with world.session_factory() as session:
        [row] = session.scalars(select(ProgramFavorite)).all()
        assert (row.user_id, row.created_at) == (user_id(world, "other"), NOW)
    for _ in range(2):
        assert client.delete(favorite_url(program_id)).status_code == 204
        assert favorites(client) == {"items": [], "total": 0, "page": 1, "size": 24}
    assert updated_at(world) == before


def test_favorites_are_listed_latest_first(world: World) -> None:
    owner_id, member_id = user_id(world, "owner"), user_id(world, "other")
    ids = [
        add_program(world.session_factory, owner_id, name=f"{n}", visibility="public")
        for n in range(5)
    ]
    # 3번을 가장 나중에 추가했고 나머지는 같은 때라 ID순이다. 프로그램을 고친 순서와 관계없다.
    with world.session_factory.begin() as session:
        for id in ids:
            at = NOW + timedelta(seconds=id == ids[3])
            session.add(ProgramFavorite(user_id=member_id, program_id=id, created_at=at))
        session.get_one(Program, ids[4]).updated_at = NOW + timedelta(days=1)
    favorite(world.client("admin"), world.programs["private"])

    client = world.client("other")
    pages = [favorites(client, page=page, size=2) for page in range(1, 5)]
    names = [item["name"] for page in pages for item in page["items"]]
    assert names == ["3", "0", "1", "2", "4"]
    assert [(page["total"], page["page"], page["size"]) for page in pages] == [
        (5, page, 2) for page in range(1, 5)
    ]
    listed = {item["id"]: item for item in client.get(PROGRAMS).json()["items"]}
    assert all(item == listed[item["id"]] for page in pages for item in page["items"])
    assert {item["is_favorite"] for item in listed.values()} == {True, False}
    # 관리자는 모든 프로그램을 보지만 본인이 추가한 것만 나온다.
    [mine] = favorites(world.client("admin"))["items"]
    assert mine["id"] == str(world.programs["private"])


def test_hidden_favorites_disappear_and_come_back(world: World) -> None:
    client, program_id = world.client("other"), world.programs["members"]
    favorite(client, program_id)
    owner_id = user_id(world, "owner")

    def change(model: Any, id: uuid.UUID, **values: Any) -> None:
        with world.session_factory.begin() as session:
            for name, value in values.items():
                setattr(session.get_one(model, id), name, value)

    def total() -> int:
        body = favorites(client)
        assert body["total"] == len(body["items"])
        return int(body["total"])

    assert total() == 1
    change(Program, program_id, visibility="private")
    assert total() == 0
    change(Program, program_id, visibility="public")
    assert total() == 1
    change(User, owner_id, status="suspended")
    assert total() == 0
    change(User, owner_id, status="active")
    assert total() == 1


@pytest.fixture
def meanwhile(monkeypatch: pytest.MonkeyPatch) -> Callable[[Callable[[], None]], None]:
    """쓰기 트랜잭션을 시작하기 바로 전에 다른 일이 끼어들게 한다."""

    def set_change(change: Callable[[], None]) -> None:
        def change_first(session: Any, work: Any) -> Any:
            change()
            return run_transaction(session, work)

        monkeypatch.setattr(service, "run_transaction", change_first)

    return set_change


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
def test_member_suspended_meanwhile(world: World, meanwhile: Any, method: str) -> None:
    client = world.client("other")
    meanwhile(lambda: set_values(world.session_factory, User, status="suspended"))
    response = client.request(method, favorite_url(world.programs["public"]))
    assert_error(response, 401, "UNAUTHENTICATED", {})
    assert saved(world) == (0, 0)


def test_program_deleted_while_adding_a_favorite(world: World) -> None:
    """볼 수 있는지 확인한 뒤에 지워지면 외래 키 오류가 아니라 404다."""
    client, program_id = world.client("other"), world.programs["public"]
    with ThreadPoolExecutor(1) as pool, world.session_factory() as other:
        other.execute(delete(Program).where(Program.id == program_id))
        adding = pool.submit(client.put, favorite_url(program_id))
        wait_for_lock(world.session_factory)
        other.commit()
        assert_error(adding.result(), 404, "NOT_FOUND", {})
    assert saved(world) == (0, 0)


# --- 조회수 ---


def test_views_once_a_day_per_person(world: World, clock: Clock) -> None:
    program_id = world.programs["public"]
    before = updated_at(world)
    assert stats(world) == NOTHING
    people = [world.client("visitor"), world.client("other"), client_at(world.app, "10.0.0.2")]
    for number, client in enumerate(people, 1):
        for _ in range(3):
            view(client, program_id)
        assert stats(world)["view_count"] == number
    view(world.client("other"), program_id)  # 다시 로그인해도 같은 회원이다.
    view(world.client("other"), world.programs["members"])  # 다른 프로그램은 따로 센다.
    for who in ("owner", "admin"):
        view(world.client(who), program_id)
    assert stats(world) == NOTHING | {"view_count": 3}
    assert stats(world, "members") == NOTHING | {"view_count": 1}

    clock.now += 24 * 60 * 60 - 1
    view(people[1], program_id)
    assert stats(world)["view_count"] == 3
    clock.now += 1
    view(people[1], program_id)
    assert stats(world)["view_count"] == 4
    assert updated_at(world) == before


def test_reading_does_not_count(world: World) -> None:
    client = world.client("other")
    assert client.get(f"{PROGRAMS}/{world.programs['public']}").status_code == 200
    assert client.get(PROGRAMS).status_code == 200
    assert saved(world) == (0, 0)


def test_concurrent_views_are_all_counted(world: World) -> None:
    clients = [client_at(world.app, f"10.1.0.{number}") for number in range(20)]
    with ThreadPoolExecutor(len(clients)) as pool:
        list(pool.map(lambda client: view(client, world.programs["public"]), clients * 2))
    assert stats(world)["view_count"] == len(clients)


# --- 다운로드 수 ---


@pytest.fixture
def installer(world: World) -> Any:
    return upload(world.client("owner"), world.programs["public"]).json()


def test_downloads_once_a_day_per_file(world: World, clock: Clock, installer: Any) -> None:
    url, before = f"{FILES}/{installer['id']}", updated_at(world)
    client = world.client("other")
    assert client.get(url, headers={"If-None-Match": f'"{installer["sha256"]}"'}).status_code == 304
    assert stats(world) == NOTHING
    for start in (0, 2, 50):  # 이어받기
        assert client.get(url, headers={"Range": f"bytes={start}-"}).status_code == 206
    assert client.get(url).content == ZIP
    assert stats(world) == NOTHING | {"download_count": 1}
    for who in ("owner", "admin"):
        assert world.client(who).get(url).status_code == 200
    assert stats(world)["download_count"] == 1
    assert world.client("visitor").get(url).status_code == 200
    assert stats(world)["download_count"] == 2

    second = upload(world.client("owner"), world.programs["public"]).json()
    assert client.get(f"{FILES}/{second['id']}").status_code == 200
    assert stats(world)["download_count"] == 3
    clock.now += 24 * 60 * 60
    assert client.get(url).status_code == 200
    assert stats(world)["download_count"] == 4
    # 파일을 지워도 줄지 않는다.
    assert world.client("owner").delete(url).status_code == 204
    assert stats(world)["download_count"] == 4
    assert updated_at(world) == before


def test_images_and_hidden_files_are_not_counted(world: World) -> None:
    owner = world.client("owner")
    for kind in ("icon", "screenshot"):
        image = upload(owner, world.programs["public"], kind).json()
        assert world.client("other").get(f"{FILES}/{image['id']}").status_code == 200
    hidden = upload(owner, world.programs["private"]).json()
    assert world.client("other").get(f"{FILES}/{hidden['id']}").status_code == 404
    assert saved(world) == (0, 0)


def test_no_connection_is_held_while_sending(world: World, installer: Any) -> None:
    seen: list[int] = []
    watching = through(world.client("other"), on_send=lambda _: seen.append(checked_out(world.app)))
    for _ in range(2):  # 센 요청과 세지 않은 요청
        assert watching.get(f"{FILES}/{installer['id']}").content == ZIP
    assert stats(world)["download_count"] == 1
    assert seen and set(seen) == {0}


# --- 세기 실패와 잠금 ---


def test_failed_count_does_not_fail_the_request(
    world: World,
    installer: Any,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def fail(*args: Any) -> None:
        raise OperationalError("UPDATE secret", {}, Exception(1234, "secret"))

    client = client_raising_off(world.client("other"))
    program_id, url = world.programs["public"], f"{FILES}/{installer['id']}"
    configure_logging()  # 로그가 지금의 표준 출력으로 나가게 한다.
    with monkeypatch.context() as patched:
        patched.setattr(service, "_increase", fail)
        view(client, program_id)
        assert client.get(url).content == ZIP
    logs = [line for line in read_logs(capsys) if line["message"] == "usage count failed"]
    assert len(logs) == 2
    assert logs[0]["exception"][0]["type"] == "sqlalchemy.exc.OperationalError"
    assert "secret" not in str(logs)
    # 차지한 자리를 돌려줘서 다음에 셀 수 있다.
    view(client, program_id)
    assert client.get(url).status_code == 200
    assert stats(world) == NOTHING | {"view_count": 1, "download_count": 1}


@pytest.fixture
def locked(world: World) -> Iterator[None]:
    """프로그램을 고치는 트랜잭션이 끝나지 않은 상태"""
    with world.session_factory() as session:
        session.scalars(select(Program).with_for_update()).all()
        yield


def test_counting_does_not_wait_for_an_edit(
    world: World, installer: Any, request: pytest.FixtureRequest
) -> None:
    url = f"{FILES}/{installer['id']}"
    view(world.client("visitor"), world.programs["public"])  # 통계 행을 만들어 둔다.
    request.getfixturevalue("locked")
    started = time.perf_counter()
    assert world.client("other").get(url).content == ZIP
    assert time.perf_counter() - started < 1
    with world.session_factory() as session:
        assert session.scalars(select(ProgramStats.download_count)).one() == 1


def test_first_count_gives_up_on_a_long_lock(world: World, installer: Any, locked: None) -> None:
    """처음에는 행을 만들어야 해서 잠금을 기다린다. 그래도 몇 초 안에 받는다."""
    started = time.perf_counter()
    assert world.client("other").get(f"{FILES}/{installer['id']}").content == ZIP
    assert time.perf_counter() - started < 6  # 1초씩 3번


def test_program_deleted_before_counting(world: World, meanwhile: Any) -> None:
    def remove() -> None:
        with world.session_factory.begin() as session:
            session.execute(delete(Program))

    meanwhile(remove)
    view(world.client("other"), world.programs["public"])
    assert saved(world) == (0, 0)


def test_deleting_a_program_removes_its_records(world: World) -> None:
    program_id, client = world.programs["public"], world.client("other")
    favorite(client, program_id)
    favorite(client, world.programs["members"])
    view(client, program_id)
    assert saved(world) == (2, 1)
    assert world.client("owner").delete(f"{PROGRAMS}/{program_id}").status_code == 204
    assert saved(world) == (1, 0)
    assert favorites(client)["total"] == 1


# --- 조회 수 ---


@pytest.mark.parametrize("who", ["visitor", "other", "owner", "admin"])
def test_query_count_does_not_grow(world: World, who: str) -> None:
    client = world.client(who)
    paths = [PROGRAMS] + ([] if who == "visitor" else [FAVORITES, MY_PROGRAMS])
    statements: list[str] = []

    def record(*args: Any) -> None:
        statements.append(args[2])

    def add(count: int) -> None:
        for who_owns in ("owner", "other", "admin"):
            owner_id = user_id(world, who_owns)
            for _ in range(count):
                id = add_program(world.session_factory, owner_id, visibility="public")
                with world.session_factory.begin() as session:
                    session.add(ProgramStats(program_id=id, view_count=3))
                    for user in ("other", "owner", "admin"):
                        session.add(ProgramFavorite(user_id=user_id(world, user), program_id=id))

    def count() -> list[int]:
        counts = []
        for path in paths:
            statements.clear()
            assert client.get(path).json()["items"]
            counts.append(len(statements))
        return counts

    add(1)
    engine = world.app.state.session_factory.kw["bind"]
    client.get(PROGRAMS)  # 첫 연결에서만 나가는 조회를 뺀다.
    event.listen(engine, "before_cursor_execute", record)
    try:
        before = count()
        text = "".join(statements)
        event.remove(engine, "before_cursor_execute", record)
        add(4)
        event.listen(engine, "before_cursor_execute", record)
        assert count() == before
    finally:
        event.remove(engine, "before_cursor_execute", record)
    if who == "visitor":
        assert "program_favorites" not in text and "program_stats" not in text
