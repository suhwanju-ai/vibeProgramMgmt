"""프로그램 권한 표 (2단계 API 계약 2장, TRD 6.5). 표의 모든 칸을 확인한다."""

import uuid
from collections.abc import Iterator
from typing import Any, get_args

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

import app.services.programs as programs_service
from app.access import can_edit, owner_suspended, visible_to
from app.models import Program, User, UserSession, UserStatus, Visibility, utcnow
from app.security import hash_token, new_token
from app.services.sessions import SESSION_LIFETIME
from tests.test_app import assert_error
from tests.test_login import COOKIE, SessionFactory, add_user, client_at, set_values

PROGRAMS = "/api/programs"
VISIBILITIES: tuple[Visibility, ...] = get_args(Visibility)


def add_program(session_factory: SessionFactory, owner_id: uuid.UUID, **values: Any) -> uuid.UUID:
    defaults: dict[str, Any] = {
        "name": "MyTool",
        "type": "local",
        "summary": "사진 정리",
        "description": "",
        "features": [],
        "usage_guide": "",
        "install_guide": "",
        "tech_stack": [],
        "status": "operating",
        "store_urls": {"google_play": None, "app_store": None, "other": None},
        "supported_os": [],
    }
    with session_factory.begin() as session:
        program = Program(owner_id=owner_id, **(defaults | values))
        session.add(program)
        session.flush()
        return program.id


def client_for(
    app: FastAPI, session_factory: SessionFactory, user_id: uuid.UUID | None
) -> TestClient:
    """로그인 과정을 거치지 않고 세션을 만든다. `user_id`가 None이면 방문자다."""
    client = client_at(app, "10.0.0.1")
    if user_id:
        token, now = new_token(), utcnow()
        with session_factory.begin() as session:
            session.add(
                UserSession(
                    user_id=user_id, token_hash=hash_token(token), expires_at=now + SESSION_LIFETIME
                )
            )
        client.cookies.set(COOKIE, token)
    return client


def without_request_id(response: Any) -> Any:
    body = response.json()
    del body["error"]["request_id"]
    return response.status_code, body


class World:
    """소유자, 남, 관리자와 공개 범위별 프로그램."""

    def __init__(self, app: FastAPI, session_factory: SessionFactory) -> None:
        self.app, self.session_factory = app, session_factory
        self.users: dict[str, uuid.UUID | None] = {
            "visitor": None,
            "other": add_user(session_factory, "other@example.com"),
            "owner": add_user(session_factory, "owner@example.com"),
            "admin": add_user(session_factory, "admin@example.com", role="admin"),
        }
        owner_id = self.users["owner"]
        assert owner_id
        self.programs = {
            visibility: add_program(session_factory, owner_id, visibility=visibility)
            for visibility in VISIBILITIES
        }

    def suspend_owner(self) -> None:
        with self.session_factory.begin() as session:
            session.get_one(User, self.users["owner"]).status = "suspended"

    def client(self, who: str) -> TestClient:
        return client_for(self.app, self.session_factory, self.users[who])

    def count(self) -> int:
        with self.session_factory() as session:
            return session.scalar(select(func.count()).select_from(Program)) or 0


@pytest.fixture
def world(app: FastAPI, session_factory: SessionFactory) -> Iterator[World]:
    with TestClient(app):  # lifespan
        yield World(app, session_factory)


# 소유자 상태, 보는 사람, 볼 수 있는 공개 범위 (계약 2.1)
READ_TABLE: list[tuple[UserStatus, str, set[str]]] = [
    ("active", "visitor", {"public"}),
    ("active", "other", {"public", "members"}),
    ("active", "owner", {"public", "members", "private"}),
    ("active", "admin", {"public", "members", "private"}),
    ("suspended", "visitor", set()),
    ("suspended", "other", set()),
    ("suspended", "admin", {"public", "members", "private"}),
]


@pytest.mark.parametrize(("owner_status", "who", "expected"), READ_TABLE)
def test_read_table(world: World, owner_status: UserStatus, who: str, expected: set[str]) -> None:
    if owner_status == "suspended":
        world.suspend_owner()
    client = world.client(who)
    unknown = without_request_id(client.get(f"{PROGRAMS}/{uuid.uuid7()}"))
    assert unknown[0] == 404
    for visibility, program_id in world.programs.items():
        response = client.get(f"{PROGRAMS}/{program_id}")
        if visibility in expected:
            assert response.status_code == 200, visibility
            body = response.json()
            assert body["visibility"] == visibility
            assert body["can_edit"] is (who in ("owner", "admin"))
            assert body["is_owner"] is (who == "owner")
            assert body["owner"]["suspended"] is (owner_status == "suspended")
        else:
            assert_error(response, 404, "NOT_FOUND", {})
            assert without_request_id(response) == unknown

    # 목록(#11)과 파일(#10)이 쓸 조건도 상세와 같아야 한다.
    with world.session_factory() as session:
        user_id = world.users[who]
        viewer = session.get_one(User, user_id) if user_id else None
        found = session.scalars(select(Program).where(visible_to(viewer))).all()
        total = session.scalar(select(func.count()).select_from(Program).where(visible_to(viewer)))
        assert {program.visibility for program in found} == expected
        assert total == len(found) == len(expected)
        assert all(can_edit(viewer, item) is (who in ("owner", "admin")) for item in found)


# 소유자 상태, 요청한 사람, 공개 범위별 결과 (계약 2.2)
WRITE_TABLE: list[tuple[UserStatus, str, dict[str, int]]] = [
    ("active", "visitor", {"public": 401, "members": 401, "private": 401}),
    ("active", "other", {"public": 403, "members": 403, "private": 404}),
    ("active", "owner", {"public": 200, "members": 200, "private": 200}),
    ("active", "admin", {"public": 200, "members": 200, "private": 200}),
    ("suspended", "visitor", {"public": 401, "members": 401, "private": 401}),
    ("suspended", "other", {"public": 404, "members": 404, "private": 404}),
    ("suspended", "admin", {"public": 200, "members": 200, "private": 200}),
]
CODES = {401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND"}


@pytest.mark.parametrize(("owner_status", "who", "expected"), WRITE_TABLE)
def test_write_table(
    world: World, owner_status: UserStatus, who: str, expected: dict[str, int]
) -> None:
    if owner_status == "suspended":
        world.suspend_owner()
    client = world.client(who)
    unknown = client.delete(f"{PROGRAMS}/{uuid.uuid7()}")
    for visibility, program_id in world.programs.items():
        url, status = f"{PROGRAMS}/{program_id}", expected[visibility]
        with world.session_factory() as session:
            before = session.get_one(Program, program_id)
        body = {"expected_updated_at": before.updated_at.isoformat(), "summary": "바꿈"}
        patched = client.patch(url, json=body)
        # 권한이 없으면 입력 오류보다 먼저 답한다.
        invalid = client.patch(url, json={"name": ""})
        deleted = client.delete(url)
        if status == 200:
            assert (patched.status_code, patched.json()["summary"]) == (200, "바꿈")
            assert invalid.status_code == 422
            assert (deleted.status_code, deleted.content) == (204, b"")
            assert_error(client.delete(url), 404, "NOT_FOUND", {})
            continue
        for response in (patched, invalid, deleted):
            assert_error(response, status, CODES[status], {})
            if status == 404:
                assert without_request_id(response) == without_request_id(unknown)
        with world.session_factory() as session:
            after = session.get_one(Program, program_id)
        assert (after.summary, after.updated_at) == (before.summary, before.updated_at)
    assert world.count() == (0 if who in ("owner", "admin") else 3)


def test_tables_cover_every_row() -> None:
    # 정지된 소유자는 로그인할 수 없어 방문자와 같다.
    rows = {
        (status, who)
        for status in ("active", "suspended")
        for who in ("visitor", "other", "owner", "admin")
    } - {("suspended", "owner")}
    assert {row[:2] for row in READ_TABLE} == rows
    assert {row[:2] for row in WRITE_TABLE} == rows


@pytest.mark.parametrize("who", ["visitor", "other", "owner", "admin"])
def test_who_can_create(world: World, who: str) -> None:
    values = {"name": "MyTool", "type": "local", "summary": "사진 정리", "status": "operating"}
    response = world.client(who).post(PROGRAMS, json=values)
    if who == "visitor":
        assert_error(response, 401, "UNAUTHENTICATED", {})
        assert world.count() == 3
    else:
        assert (response.status_code, response.json()["is_owner"]) == (201, True)


def test_changing_visibility_changes_who_can_read(world: World) -> None:
    """등록과 수정으로 보낸 공개 범위가 저장되고, 다음 요청부터 볼 수 있는 사람이 달라진다."""
    owner = world.client("owner")
    readers = {who: world.client(who) for who in world.users}
    active_rows = [(who, seen) for status, who, seen in READ_TABLE if status == "active"]

    def assert_readers(program: Any, visibility: Visibility) -> None:
        assert program["visibility"] == visibility
        for who, seen in active_rows:
            response = readers[who].get(f"{PROGRAMS}/{program['id']}")
            if visibility in seen:
                assert response.status_code == 200, (visibility, who)
                assert response.json()["visibility"] == visibility
            else:
                assert_error(response, 404, "NOT_FOUND", {})

    values = {"name": "MyTool", "type": "local", "summary": "사진 정리", "status": "operating"}
    for visibility in VISIBILITIES:
        created = owner.post(PROGRAMS, json=values | {"visibility": visibility})
        assert created.status_code == 201
        assert_readers(created.json(), visibility)

    program = owner.post(PROGRAMS, json=values).json()
    assert_readers(program, "private")
    # 넓히기와 좁히기를 모두 거친다.
    steps: tuple[Visibility, ...] = ("members", "public", "members", "private", "public", "private")
    for visibility in steps:
        body = {"expected_updated_at": program["updated_at"], "visibility": visibility}
        response = owner.patch(f"{PROGRAMS}/{program['id']}", json=body)
        assert response.status_code == 200
        program = response.json()
        assert_readers(program, visibility)


def test_suspended_owner_is_a_visitor_until_restored(world: World) -> None:
    client = world.client("owner")
    url = f"{PROGRAMS}/{world.programs['private']}"
    assert client.get(url).status_code == 200
    world.suspend_owner()
    assert_error(client.get(url), 404, "NOT_FOUND", {})
    assert_error(client.delete(url), 401, "UNAUTHENTICATED", {})

    set_values(world.session_factory, User, status="active")
    assert client.get(url).status_code == 200
    public = f"{PROGRAMS}/{world.programs['public']}"
    assert world.client("visitor").get(public).status_code == 200


def test_bad_cookie_reads_as_visitor(world: World) -> None:
    client = world.client("visitor")
    client.cookies.set(COOKIE, "wrong")
    assert client.get(f"{PROGRAMS}/{world.programs['public']}").status_code == 200
    assert_error(client.get(f"{PROGRAMS}/{world.programs['members']}"), 404, "NOT_FOUND", {})


def test_visitor_never_learns_whether_target_exists(world: World) -> None:
    client = world.client("visitor")
    for target in (world.programs["public"], uuid.uuid7(), "not-a-uuid"):
        assert_error(client.patch(f"{PROGRAMS}/{target}", json={}), 401, "UNAUTHENTICATED", {})
        assert_error(client.delete(f"{PROGRAMS}/{target}"), 401, "UNAUTHENTICATED", {})
    assert_error(client.post(PROGRAMS, json={}), 401, "UNAUTHENTICATED", {})


def test_malformed_id_is_not_found(world: World) -> None:
    client = world.client("owner")
    for response in (
        client.get(f"{PROGRAMS}/not-a-uuid"),
        client.patch(f"{PROGRAMS}/not-a-uuid", json={"name": ""}),
        client.delete(f"{PROGRAMS}/not-a-uuid"),
    ):
        assert_error(response, 404, "NOT_FOUND", {})


# --- 소유자의 정지 여부 (4단계 계약 5.1) ---


def test_only_admin_sees_that_the_owner_is_suspended(world: World) -> None:
    clients = {who: world.client(who) for who in world.users}

    def flags(who: str) -> set[bool]:
        """목록과 상세에서 `who`에게 보이는 모든 `owner.suspended`."""
        items = clients[who].get(PROGRAMS).json()["items"]
        details = [clients[who].get(f"{PROGRAMS}/{item['id']}").json() for item in items]
        assert all(item["owner"].keys() == {"name", "suspended"} for item in items + details)
        return {item["owner"]["suspended"] for item in items + details}

    assert {who: flags(who) for who in clients} == dict.fromkeys(clients, {False})
    world.suspend_owner()
    # 관리자가 아니면 값은커녕 프로그램도 보이지 않는다.
    hidden: set[bool] = set()
    expected = {"visitor": hidden, "other": hidden, "owner": hidden, "admin": {True}}
    assert {who: flags(who) for who in clients} == expected
    url = f"{PROGRAMS}/{world.programs['public']}"
    before = clients["admin"].get(url).json()
    body = {"expected_updated_at": before["updated_at"], "summary": "바꿈"}
    assert clients["admin"].patch(url, json=body).json()["owner"]["suspended"] is True

    set_values(world.session_factory, User, status="active")
    assert {who: flags(who) for who in clients} == dict.fromkeys(clients, {False})


def test_admins_own_programs_are_not_suspended(world: World) -> None:
    admin_id = world.users["admin"]
    assert admin_id
    program_id = add_program(world.session_factory, admin_id)
    world.suspend_owner()
    admin = world.client("admin")
    [mine] = admin.get("/api/me/programs").json()["items"]
    assert (mine["id"], mine["owner"]["suspended"]) == (str(program_id), False)
    found = {item["id"]: item["owner"]["suspended"] for item in admin.get(PROGRAMS).json()["items"]}
    assert found == {str(program_id): False} | {str(id): True for id in world.programs.values()}


def test_suspension_during_a_request_is_not_revealed(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    """수정을 저장한 뒤 응답을 만들기 전에 정지되어도 소유자에게 드러나지 않는다."""
    owner = world.client("owner")
    url = f"{PROGRAMS}/{world.programs['public']}"
    before = owner.get(url).json()
    update_program = programs_service.update_program

    def then_suspend(*args: Any, **kwargs: Any) -> Program:
        program = update_program(*args, **kwargs)
        world.suspend_owner()
        return program

    monkeypatch.setattr(programs_service, "update_program", then_suspend)
    body = {"expected_updated_at": before["updated_at"], "summary": "바꿈"}
    response = owner.patch(url, json=body)
    assert (response.status_code, response.json()["owner"]["suspended"]) == (200, False)
    with world.session_factory() as session:
        assert session.get_one(User, world.users["owner"]).status == "suspended"


@pytest.mark.parametrize("status", get_args(UserStatus))
def test_owner_suspended_rule(status: UserStatus) -> None:
    assert owner_suspended(User(role="admin"), status) is (status == "suspended")
    assert owner_suspended(User(role="member"), status) is False
    assert owner_suspended(None, status) is False
