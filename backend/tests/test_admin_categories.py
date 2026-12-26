"""분류 추가, 수정, 삭제 (2단계 API 계약 7.2)."""

import threading
import unicodedata
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

import app.services.categories as service
import app.services.programs as programs_service
from app.errors import AppError, ErrorCode
from app.models import Category, User
from tests.test_app import assert_error
from tests.test_login import SessionFactory, add_user
from tests.test_program_access import PROGRAMS, client_for
from tests.test_programs import (
    LOCAL,
    add_category,
    assert_invalid,
    create,
    patch,
    wait_for_lock,
)

URL = "/api/admin/categories"
BLANK = "분류 이름을 입력해 주세요."
TAKEN = "이미 있는 분류입니다."
NO_CATEGORY = "없는 분류입니다. 다시 골라 주세요."
BAD_ORDER = "0~9999 사이의 정수를 입력해 주세요."
BAD_ORDERS: list[Any] = [-1, 10_000, 10**30, 1.5, "1", "", True, []]


@pytest.fixture
def admin_id(session_factory: SessionFactory) -> uuid.UUID:
    return add_user(session_factory, "admin@example.com", role="admin", name="관리자")


@pytest.fixture
def client(
    app: FastAPI, session_factory: SessionFactory, admin_id: uuid.UUID
) -> Iterator[TestClient]:
    """로그인한 관리자"""
    with client_for(app, session_factory, admin_id) as client:
        yield client


def add(client: TestClient, name: str = "유틸리티", **values: Any) -> Any:
    response = client.post(URL, json={"name": name} | values)
    assert response.status_code == 201, response.text
    return response.json()


def listed(client: TestClient) -> Any:
    return client.get("/api/categories").json()["items"]


# --- 추가, 수정, 삭제 ---


def test_add_edit_delete(client: TestClient) -> None:
    tool = add(client, "  도구 ", sort_order=10)
    assert tool == {"id": tool["id"], "name": "도구", "sort_order": 10}
    assert uuid.UUID(tool["id"]).version == 7
    game = add(client, "게임", sort_order=0)
    assert listed(client) == [game, tool]

    url = f"{URL}/{tool['id']}"
    for body in ({"name": "유틸리티"}, {"sort_order": 9999}, {}, {"name": "앱", "sort_order": 0}):
        response = client.patch(url, json=body)
        tool |= body  # 보내지 않은 항목은 그대로다.
        assert (response.status_code, response.json()) == (200, tool)
    assert listed(client) == [game, tool]

    response = client.delete(url)
    assert (response.status_code, response.content) == (204, b"")
    assert listed(client) == [game]
    assert_error(client.delete(url), 404, "NOT_FOUND", {})


def test_omitted_order_goes_last(client: TestClient) -> None:
    orders = [add(client, "가")["sort_order"], add(client, "나", sort_order=20)["sort_order"]]
    orders.append(add(client, "다")["sort_order"])
    assert orders == [0, 20, 21]
    add(client, "라", sort_order=9999)
    assert add(client, "마")["sort_order"] == 9999


def test_deleted_category_leaves_programs(
    client: TestClient, app: FastAPI, session_factory: SessionFactory
) -> None:
    """완료 조건: 삭제한 분류의 프로그램은 '분류 없음'이 되고 `updated_at`은 그대로다."""
    tool, game = add(client, "도구"), add(client, "게임")
    member = client_for(app, session_factory, add_user(session_factory))
    mine = create(member, category_id=tool["id"], visibility="private")
    other = create(client, category_id=game["id"])

    client.patch(f"{URL}/{tool['id']}", json={"name": "유틸리티"})
    renamed = mine | {"category": {"id": tool["id"], "name": "유틸리티"}}
    assert member.get(f"{PROGRAMS}/{mine['id']}").json() == renamed

    assert client.delete(f"{URL}/{tool['id']}").status_code == 204
    assert member.get(f"{PROGRAMS}/{mine['id']}").json() == mine | {"category": None}
    assert client.get(f"{PROGRAMS}/{other['id']}").json() == other
    # 수정 화면을 열어 둔 사이에 분류가 지워져도 다른 항목은 충돌 없이 저장된다.
    assert patch(member, mine, summary="바꿈").status_code == 200
    assert_invalid(
        member.post(PROGRAMS, json=LOCAL | {"category_id": tool["id"]}), category_id=NO_CATEGORY
    )


# --- 입력값 ---


@pytest.mark.parametrize(
    ("body", "fields"),
    [
        ({"name": None}, {"name": BLANK}),
        ({"name": "  "}, {"name": BLANK}),
        ({"name": "\u3164"}, {"name": BLANK}),
        ({"name": "도\u200b구"}, {"name": BLANK}),
        ({"name": "가" * 51}, {"name": "50자까지 입력할 수 있습니다."}),
        ({"name": 1}, {"name": "입력값이 올바르지 않습니다."}),
        ({"sort_order": None}, {"sort_order": "순서를 입력해 주세요."}),
        *(({"sort_order": value}, {"sort_order": BAD_ORDER}) for value in BAD_ORDERS),
        ({"name": "", "sort_order": -1}, {"name": BLANK, "sort_order": BAD_ORDER}),
        ({"id": "x"}, {"id": "허용되지 않는 항목입니다."}),
    ],
)
def test_invalid_input(client: TestClient, body: Any, fields: dict[str, str]) -> None:
    before = add(client)
    assert_invalid(client.post(URL, json={"name": "새 분류"} | body), **fields)
    assert_invalid(client.patch(f"{URL}/{before['id']}", json=body), **fields)
    assert listed(client) == [before]


def test_name_is_required_only_when_adding(client: TestClient) -> None:
    assert_invalid(client.post(URL, json={"sort_order": 1}), name="필수 항목입니다.")
    assert add(client, "가" * 50)["name"] == "가" * 50


def test_duplicate_name(client: TestClient) -> None:
    tool, cafe = add(client, "Tool"), add(client, "카페")
    for name in ("Tool", " tOOL ", unicodedata.normalize("NFD", "카페")):
        assert_invalid(client.post(URL, json={"name": name}), name=TAKEN)
    response = client.patch(f"{URL}/{cafe['id']}", json={"name": "TOOL", "sort_order": 5})
    assert_invalid(response, name=TAKEN)
    assert listed(client) == [tool, cafe]  # 순서도 바뀌지 않는다.

    # 자기 이름은 그대로 보내거나 대소문자만 바꿀 수 있다.
    for name in ("Tool", "TOOL"):
        response = client.patch(f"{URL}/{tool['id']}", json={"name": name})
        assert (response.status_code, response.json()["name"]) == (200, name)


# --- 권한 ---


def test_permission(app: FastAPI, session_factory: SessionFactory) -> None:
    category_id = add_category(session_factory)

    def check(client: TestClient, status: int, code: str) -> None:
        for body in ({"name": "새 분류"}, {"name": ""}):
            assert_error(client.post(URL, json=body), status, code, {})
            for target in (category_id, uuid.uuid7(), "not-a-uuid"):
                assert_error(client.patch(f"{URL}/{target}", json=body), status, code, {})
                assert_error(client.delete(f"{URL}/{target}"), status, code, {})

    check(client_for(app, session_factory, None), 401, "UNAUTHENTICATED")
    member = client_for(app, session_factory, add_user(session_factory))
    check(member, 403, "FORBIDDEN")
    assert [item["name"] for item in listed(member)] == ["유틸리티"]


def test_unknown_category(client: TestClient) -> None:
    for target in (uuid.uuid7(), "not-a-uuid"):
        for body in ({"name": "가"}, {"name": ""}):  # 대상을 입력값보다 먼저 확인한다.
            assert_error(client.patch(f"{URL}/{target}", json=body), 404, "NOT_FOUND", {})
        assert_error(client.delete(f"{URL}/{target}"), 404, "NOT_FOUND", {})


@pytest.mark.parametrize(
    ("change", "code"),
    [({"status": "suspended"}, "UNAUTHENTICATED"), ({"role": "member"}, "FORBIDDEN")],
)
def test_admin_who_lost_the_right_meanwhile(
    session_factory: SessionFactory, admin_id: uuid.UUID, change: dict[str, str], code: str
) -> None:
    """권한 확인을 통과한 뒤에 정지되거나 강등되어도 트랜잭션 안에서 막는다."""
    category_id = add_category(session_factory)
    with session_factory.begin() as session:
        for name, value in change.items():
            setattr(session.get_one(User, admin_id), name, value)
    calls: list[Callable[[Any], object]] = [
        lambda s: service.create_category(s, actor_id=admin_id, name="가", sort_order=None),
        lambda s: service.update_category(
            s, actor_id=admin_id, category_id=category_id, values={"name": "가"}
        ),
        lambda s: service.delete_category(s, actor_id=admin_id, category_id=category_id),
    ]
    for call in calls:
        with session_factory() as session, pytest.raises(AppError) as caught:
            call(session)
        assert caught.value.code is ErrorCode[code]
    with session_factory() as session:
        assert session.scalars(select(Category.name)).all() == ["유틸리티"]


@pytest.mark.parametrize(
    ("change", "status", "code"),
    [
        ({"role": "member"}, 403, "FORBIDDEN"),
        ({"status": "suspended"}, 401, "UNAUTHENTICATED"),
    ],
)
def test_right_is_checked_on_every_request(
    client: TestClient,
    session_factory: SessionFactory,
    admin_id: uuid.UUID,
    change: dict[str, str],
    status: int,
    code: str,
) -> None:
    """화면을 연 뒤에 권한을 잃으면 같은 쿠키의 다음 요청부터 거절한다."""
    category = add(client)
    with session_factory.begin() as session:
        for name, value in change.items():
            setattr(session.get_one(User, admin_id), name, value)
    url = f"{URL}/{category['id']}"
    assert_error(client.post(URL, json={"name": "가"}), status, code, {})
    assert_error(client.patch(url, json={"name": "가"}), status, code, {})
    assert_error(client.delete(url), status, code, {})
    assert listed(client) == [category]


# --- 동시 요청 ---


@pytest.mark.parametrize("method", ["POST", "PATCH"])
def test_same_name_at_once(app: FastAPI, session_factory: SessionFactory, method: str) -> None:
    # 서로 다른 관리자여야 관리자 행의 잠금이 아니라 고유 색인을 확인한다.
    clients = [
        client_for(
            app, session_factory, add_user(session_factory, f"a{n}@example.com", role="admin")
        )
        for n in range(8)
    ]
    urls = [URL] * 8
    if method == "PATCH":
        urls = [f"{URL}/{add_category(session_factory, f'분류 {n}')}" for n in range(8)]
    barrier = threading.Barrier(8, timeout=30)

    def send(index: int) -> Any:
        barrier.wait()
        name = "Tool" if index % 2 else "tool"
        return clients[index].request(method, urls[index], json={"name": name})

    with ThreadPoolExecutor(8) as pool:
        responses = sorted(pool.map(send, range(8)), key=lambda response: response.status_code)
    assert responses[0].status_code == (201 if method == "POST" else 200)
    for response in responses[1:]:
        assert_invalid(response, name=TAKEN)
    names = [item["name"].lower() for item in listed(clients[0])]
    assert names.count("tool") == 1


def test_delete_waits_for_a_running_save(
    client: TestClient,
    app: FastAPI,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """저장 중에 분류를 지우면 교착 상태 없이 저장이 먼저 끝나고, 분류는 비워진다."""
    category = add(client)
    member = client_for(app, session_factory, add_user(session_factory))
    program = create(member, category_id=category["id"])
    resolve, lock = programs_service._resolve, service._lock_category
    attempts: list[str] = []
    deleted: list[Future[Any]] = []

    with ThreadPoolExecutor(1) as pool:

        def held(*args: Any) -> Any:
            """회원, 분류, 프로그램을 잠근 뒤 삭제를 시작하고, 삭제가 기다리면 이어서 저장한다."""
            attempts.append("save")
            if not deleted:
                deleted.append(pool.submit(client.delete, f"{URL}/{category['id']}"))
                wait_for_lock(session_factory)
            return resolve(*args)

        def counted(*args: Any) -> Any:
            attempts.append("delete")
            return lock(*args)

        monkeypatch.setattr(programs_service, "_resolve", held)
        monkeypatch.setattr(service, "_lock_category", counted)
        saved = patch(member, program, summary="바꿈", category_id=category["id"])
        assert saved.status_code == 200
        assert deleted[0].result().status_code == 204
    # 잠금 순서가 엇갈리면 한쪽이 교착 상태로 다시 실행된다.
    assert sorted(attempts) == ["delete", "save"]
    after = member.get(f"{PROGRAMS}/{program['id']}").json()
    assert (after["summary"], after["category"]) == ("바꿈", None)


@pytest.mark.parametrize("move", [True, False])
def test_program_leaves_a_category_being_deleted(
    client: TestClient,
    app: FastAPI,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
    move: bool,
) -> None:
    """지우는 분류에서 프로그램을 빼는 저장은 그 분류를 잠그지 않는다. 그래도 둘 다 성공한다."""
    old, new = add(client, "도구"), add(client, "게임")
    member = client_for(app, session_factory, add_user(session_factory))
    program = create(member, category_id=old["id"])
    target = new["id"] if move else None
    resolve = programs_service._resolve
    deleted: list[Future[Any]] = []

    with ThreadPoolExecutor(1) as pool:

        def held(*args: Any) -> Any:
            if not deleted:
                deleted.append(pool.submit(client.delete, f"{URL}/{old['id']}"))
                wait_for_lock(session_factory)
            return resolve(*args)

        monkeypatch.setattr(programs_service, "_resolve", held)
        saved = patch(member, program, summary="바꿈", category_id=target)
        assert saved.status_code == 200, saved.text
        assert deleted[0].result().status_code == 204
    after = member.get(f"{PROGRAMS}/{program['id']}").json()
    assert after == saved.json()
    expected = {"id": new["id"], "name": "게임"} if move else None
    assert (after["summary"], after["category"]) == ("바꿈", expected)
    assert listed(client) == [new]


@pytest.mark.parametrize("action", ["create", "patch"])
def test_save_waits_for_a_running_delete(
    client: TestClient, session_factory: SessionFactory, action: str
) -> None:
    category_id = add_category(session_factory)
    program = create(client)
    with ThreadPoolExecutor(1) as pool, session_factory() as deleting:
        deleting.delete(deleting.get_one(Category, category_id))
        deleting.flush()
        if action == "create":
            body = LOCAL | {"category_id": str(category_id)}
            saved = pool.submit(client.post, PROGRAMS, json=body)
        else:
            saved = pool.submit(patch, client, program, category_id=str(category_id))
        wait_for_lock(session_factory)
        deleting.commit()
        assert_invalid(saved.result(), category_id=NO_CATEGORY)
