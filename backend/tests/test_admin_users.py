"""회원 목록, 승인과 정지 (API 계약 2.6, 3.9, 3.10)."""

import threading
import unicodedata
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor, wait
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event, select

import app.services.password_reset as reset_service
import app.services.sessions as sessions_service
import app.services.users as users_service
from app import security
from app.config import Settings
from app.errors import AppError, ErrorCode
from app.models import PasswordResetToken, User
from app.services.password_reset import create_reset_link
from tests.conftest import ORIGIN
from tests.test_app import assert_error
from tests.test_login import (
    EMAIL,
    ME,
    PASSWORD,
    SIGNUP,
    SessionFactory,
    add_user,
    all_sessions,
    client_at,
    log_in,
)
from tests.test_password_reset import NEW_PASSWORD, all_tokens, confirm, during_hash, make_token

USERS = "/api/admin/users"
ADMIN_EMAIL = "admin@example.com"
SECOND_EMAIL = "second@example.com"


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app, base_url="https://testserver", headers=ORIGIN) as client:
        yield client


@pytest.fixture
def admin_id(client: TestClient, session_factory: SessionFactory) -> uuid.UUID:
    """`client`를 로그인한 관리자로 만든다."""
    user_id = add_user(session_factory, ADMIN_EMAIL, role="admin", name="관리자")
    assert log_in(client, email=ADMIN_EMAIL).status_code == 200
    return user_id


def set_status(client: TestClient, user_id: object, status: str) -> Any:
    return client.patch(f"{USERS}/{user_id}", json={"status": status})


def stored_status(session_factory: SessionFactory, user_id: uuid.UUID) -> str:
    with session_factory() as session:
        return session.scalars(select(User.status).where(User.id == user_id)).one()


def second_admin(app: FastAPI, session_factory: SessionFactory) -> tuple[TestClient, uuid.UUID]:
    user_id = add_user(session_factory, SECOND_EMAIL, role="admin")
    client = client_at(app, "203.0.113.2")
    assert log_in(client, email=SECOND_EMAIL).status_code == 200
    return client, user_id


# --- 목록 ---


def test_list_newest_first(
    client: TestClient, admin_id: uuid.UUID, session_factory: SessionFactory
) -> None:
    # 관리자보다 나중에 가입한 회원들. 만든 순서와 가입 시각의 순서를 다르게 한다.
    base = datetime(2100, 1, 1, tzinfo=UTC)
    ids = {
        day: add_user(
            session_factory,
            f"u{day}@example.com",
            created_at=base + timedelta(days=day),
            status="pending" if day % 2 else "suspended",
        )
        for day in (2, 1, 3)
    }
    response = client.get(USERS)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert (body["total"], body["page"], body["size"]) == (4, 1, 24)
    assert body.keys() == {"items", "total", "page", "size"}
    expected = [str(ids[3]), str(ids[2]), str(ids[1]), str(admin_id)]
    assert [item["id"] for item in body["items"]] == expected
    assert body["items"][0] == {
        "id": str(ids[3]),
        "email": "u3@example.com",
        "name": "홍길동",
        "role": "member",
        "status": "pending",
        "created_at": "2100-01-04T00:00:00.000Z",
    }

    pending = client.get(USERS, params={"status": "pending"}).json()
    assert [item["id"] for item in pending["items"]] == [str(ids[3]), str(ids[1])]
    assert pending["total"] == 2

    second = client.get(USERS, params={"page": 2, "size": 3}).json()
    assert [item["id"] for item in second["items"]] == [str(admin_id)]
    assert (second["total"], second["page"], second["size"]) == (4, 2, 3)

    for page in (3, 10**30):  # 마지막 쪽을 넘으면 비어 있다.
        response = client.get(USERS, params={"page": page, "size": 3})
        assert response.status_code == 200
        assert response.json() == {"items": [], "total": 4, "page": page, "size": 3}


def test_same_signup_time_is_paged_without_overlap(
    client: TestClient, admin_id: uuid.UUID, session_factory: SessionFactory
) -> None:
    now = datetime(2100, 1, 1, tzinfo=UTC)
    ids = {str(add_user(session_factory, f"u{i}@example.com", created_at=now)) for i in range(5)}
    seen = [
        client.get(USERS, params={"page": page, "size": 1}).json()["items"][0]["id"]
        for page in range(1, 6)
    ]
    assert set(seen) == ids


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("page", "0"),
        ("page", "x"),
        ("size", "0"),
        ("size", "101"),
        ("status", "deleted"),
        ("status", ""),
    ],
)
def test_invalid_query(client: TestClient, admin_id: uuid.UUID, name: str, value: str) -> None:
    response = client.get(USERS, params={name: value})
    assert_error(response, 422, "VALIDATION_ERROR", {name: "입력값이 올바르지 않습니다."})


# --- 검색 (4단계 계약 3.1) ---


def found(client: TestClient, **params: Any) -> list[str]:
    """한 쪽에 모두 들어올 때의 이메일. `total`도 함께 확인한다."""
    response = client.get(USERS, params=params)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == len(body["items"])
    return sorted(item["email"] for item in body["items"])


@pytest.mark.parametrize(
    ("q", "expected"),
    [
        ("Kim", ["a_b@example.com", "kim@example.com"]),  # 이름과 이메일
        ("KIM@EXAMPLE", ["kim@example.com"]),
        ("  kim@  ", ["kim@example.com"]),
        ("박지", ["p%q@example.com"]),
        (unicodedata.normalize("NFD", "박지민"), ["p%q@example.com"]),
        ("_", ["a_b@example.com"]),
        ("%", ["p%q@example.com"]),
        ("a_b", ["a_b@example.com"]),
        ("\\", ["axb@example.com"]),
        ("'", []),
        ("%%", []),
        ("active", []),  # 이름과 이메일만 찾는다.
        ("member", []),
    ],
)
def test_search(
    client: TestClient,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    q: str,
    expected: list[str],
) -> None:
    add_user(session_factory, "kim@example.com", name="홍길동")
    add_user(session_factory, "a_b@example.com", name="KIM Minsu")
    add_user(session_factory, "axb@example.com", name="C\\D")
    add_user(session_factory, "p%q@example.com", name="박지민")
    assert found(client, q=q) == expected


def test_search_with_status_and_pages(
    client: TestClient, admin_id: uuid.UUID, session_factory: SessionFactory
) -> None:
    for i in range(3):
        add_user(session_factory, f"kim{i}@example.com", status="pending")
    add_user(session_factory, "kim3@example.com")
    add_user(session_factory, "lee@example.com", status="pending")
    pending = [f"kim{i}@example.com" for i in range(3)]
    assert found(client, q="kim", status="pending") == pending
    assert found(client, q="kim") == [*pending, "kim3@example.com"]
    assert found(client, q="lee", status="active") == []
    assert len(found(client, q="")) == len(found(client, q="   ")) == 6

    pages = [
        client.get(USERS, params={"q": "kim", "page": page, "size": 3}).json() for page in (1, 2, 3)
    ]
    assert [len(page["items"]) for page in pages] == [3, 1, 0]
    assert {page["total"] for page in pages} == {4}


def test_search_length(client: TestClient, admin_id: uuid.UUID) -> None:
    assert found(client, q="가" * 100) == []
    response = client.get(USERS, params={"q": "가" * 101})
    fields = {"q": "100자까지 입력할 수 있습니다."}
    assert_error(response, 422, "VALIDATION_ERROR", fields)


# --- 권한 ---


def test_permission(client: TestClient, session_factory: SessionFactory) -> None:
    user_id = add_user(session_factory)
    pending_id = add_user(session_factory, "pending@example.com", status="pending")
    targets = (user_id, pending_id, uuid.uuid7(), "not-a-uuid")

    def check(status: int, code: str) -> None:
        assert_error(client.get(USERS), status, code, {})
        # 있는 회원을 찾아도, 없는 회원을 찾아도, 입력이 틀려도 같은 답이다.
        for params in ({"page": 0}, {"q": EMAIL}, {"q": "없는 회원"}, {"q": "가" * 101}):
            assert_error(client.get(USERS, params=params), status, code, {})
        for target in targets:
            assert_error(set_status(client, target, "active"), status, code, {})
            assert_error(set_status(client, target, "wrong"), status, code, {})

    check(401, "UNAUTHENTICATED")
    log_in(client)
    check(403, "FORBIDDEN")
    assert stored_status(session_factory, pending_id) == "pending"


def test_unknown_user(client: TestClient, admin_id: uuid.UUID) -> None:
    for target in (uuid.uuid7(), "not-a-uuid"):
        for status in ("active", "suspended"):
            assert_error(set_status(client, target, status), 404, "NOT_FOUND", {})


# --- 승인, 정지, 정지 해제 ---


@pytest.mark.parametrize("before", ["pending", "active", "suspended"])
@pytest.mark.parametrize("after", ["active", "suspended"])
def test_transitions(
    client: TestClient,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    before: str,
    after: str,
) -> None:
    user_id = add_user(session_factory, status=before)
    other_id = add_user(session_factory, "other@example.com", status="pending")
    response = set_status(client, user_id, after)
    assert response.status_code == 200
    listed = client.get(USERS).json()["items"]
    assert response.json() in listed
    assert response.json()["id"] == str(user_id)
    assert response.json()["status"] == after == stored_status(session_factory, user_id)
    assert stored_status(session_factory, other_id) == "pending"


@pytest.mark.parametrize(
    ("body", "fields"),
    [
        ({}, {"status": "필수 항목입니다."}),
        ({"status": "pending"}, {"status": "입력값이 올바르지 않습니다."}),
        ({"status": None}, {"status": "입력값이 올바르지 않습니다."}),
        ({"status": "active", "role": "admin"}, {"role": "허용되지 않는 항목입니다."}),
    ],
)
def test_invalid_change(
    client: TestClient,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    body: Any,
    fields: dict[str, str],
) -> None:
    user_id = add_user(session_factory, status="pending")
    response = client.patch(f"{USERS}/{user_id}", json=body)
    assert_error(response, 422, "VALIDATION_ERROR", fields)
    assert stored_status(session_factory, user_id) == "pending"


def test_whole_flow(client: TestClient, app: FastAPI, admin_id: uuid.UUID) -> None:
    """가입 → 승인 → 로그인 → 정지 → 막힘 → 정지 해제."""
    member, phone = client_at(app, "203.0.113.1"), client_at(app, "203.0.113.3")
    body = {"email": EMAIL, "password": PASSWORD, "name": "홍길동"}
    assert member.post(SIGNUP, json=body).status_code == 202
    assert_error(log_in(member), 403, "ACCOUNT_PENDING", {})

    [item] = client.get(USERS, params={"status": "pending"}).json()["items"]
    assert item["email"] == EMAIL
    assert set_status(client, item["id"], "active").json() == item | {"status": "active"}
    for device in (member, phone):
        assert log_in(device).status_code == 200
        assert device.get(ME).status_code == 200

    assert set_status(client, item["id"], "suspended").status_code == 200
    for device in (member, phone):
        assert_error(device.get(ME), 401, "UNAUTHENTICATED", {})
    assert_error(log_in(member), 403, "ACCOUNT_SUSPENDED", {})
    assert client.get(ME).status_code == 200  # 다른 회원의 세션은 그대로다.

    assert set_status(client, item["id"], "active").status_code == 200
    # 정지 전의 세션은 되살아나지 않는다.
    assert_error(phone.get(ME), 401, "UNAUTHENTICATED", {})
    assert log_in(member).status_code == 200
    assert member.get(ME).status_code == 200


def test_suspending_member_revokes_own_link(
    client: TestClient,
    app: FastAPI,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    settings: Settings,
) -> None:
    user_id = add_user(session_factory)
    other_id = add_user(session_factory, "other@example.com")
    member = client_at(app, "203.0.113.1")
    old = make_token(session_factory, settings, user_id)
    other = make_token(session_factory, settings, other_id)
    assert set_status(client, user_id, "suspended").status_code == 200
    assert_error(confirm(member, old), 400, "RESET_TOKEN_INVALID", {})
    assert confirm(member, other).status_code == 204  # 다른 회원의 링크는 그대로다.

    # 정지된 뒤에도 관리자는 링크를 만들 수 있지만 비밀번호만 바뀐다 [K-9].
    new = make_token(session_factory, settings, user_id, admin_id)
    assert set_status(client, user_id, "suspended").status_code == 200  # 변화 없음
    assert confirm(member, new).status_code == 204
    assert_error(log_in(member, NEW_PASSWORD), 403, "ACCOUNT_SUSPENDED", {})
    assert {item.user_id for item in all_sessions(session_factory)} == {admin_id}


def make_link(client: TestClient, user_id: uuid.UUID) -> Any:
    return client.post(f"{USERS}/{user_id}/reset-link")


def test_suspending_admin_revokes_every_link(
    client: TestClient, app: FastAPI, admin_id: uuid.UUID, session_factory: SessionFactory
) -> None:
    """정지된 관리자가 만들어 둔 링크로 다른 계정을 차지할 수 없다."""
    other, other_id = second_admin(app, session_factory)
    targets = [admin_id, other_id, add_user(session_factory)]
    urls = [make_link(other, target).json()["url"] for target in targets]
    assert set_status(client, other_id, "suspended").status_code == 200
    for url in urls:
        response = confirm(other, url.partition("#token=")[2])
        assert_error(response, 400, "RESET_TOKEN_INVALID", {})
    assert all_tokens(session_factory) == []
    assert log_in(client, email=ADMIN_EMAIL).status_code == 200


# --- 마지막 관리자 ---


def test_last_active_admin(
    client: TestClient, app: FastAPI, admin_id: uuid.UUID, session_factory: SessionFactory
) -> None:
    add_user(session_factory)  # 활성 회원은 관리자로 세지 않는다.
    add_user(session_factory, "off@example.com", role="admin", status="suspended")
    add_user(session_factory, "wait@example.com", role="admin", status="pending")
    response = set_status(client, admin_id, "suspended")
    message = assert_error(response, 409, "LAST_ADMIN", {})
    assert message == "마지막 관리자는 정지할 수 없습니다."
    assert client.get(ME).status_code == 200

    # 다른 활성 관리자가 있으면 본인도 정지할 수 있고, 다음 요청부터 막힌다.
    other, other_id = second_admin(app, session_factory)
    assert set_status(client, admin_id, "suspended").json()["status"] == "suspended"
    assert_error(client.get(ME), 401, "UNAUTHENTICATED", {})
    assert_error(set_status(other, other_id, "suspended"), 409, "LAST_ADMIN", {})
    # 이미 정지된 관리자를 다시 정지하는 것은 변화가 없다.
    assert set_status(other, admin_id, "suspended").status_code == 200


# --- 동시 요청 ---


def hold_changes(monkeypatch: pytest.MonkeyPatch, wait: Callable[[uuid.UUID], object]) -> None:
    """권한 확인을 통과한 뒤, 상태를 바꾸기 직전에 `wait(관리자 ID)`를 부른다."""
    change_status = users_service.change_status

    def held(*args: Any, actor_id: uuid.UUID, **kwargs: Any) -> User:
        wait(actor_id)
        return change_status(*args, actor_id=actor_id, **kwargs)

    monkeypatch.setattr(users_service, "change_status", held)


@pytest.mark.parametrize("target", ["each other", "self"])
def test_parallel_suspensions_leave_one_admin(
    client: TestClient,
    app: FastAPI,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
    target: str,
) -> None:
    other, other_id = second_admin(app, session_factory)
    barrier = threading.Barrier(2, timeout=30)
    hold_changes(monkeypatch, lambda _: barrier.wait())
    pairs = [(client, admin_id, ADMIN_EMAIL), (other, other_id, SECOND_EMAIL)]
    targets = [admin_id, other_id] if target == "self" else [other_id, admin_id]
    # 진 쪽: 서로 정지하면 이미 정지되어 401, 본인을 정지하면 마지막 관리자라 409.
    lost = 409 if target == "self" else 401

    for _ in range(20):
        with ThreadPoolExecutor(2) as pool:
            responses = list(
                pool.map(
                    lambda item: set_status(item[0][0], item[1], "suspended"),
                    zip(pairs, targets, strict=True),
                )
            )
        assert sorted(response.status_code for response in responses) == [200, lost]
        statuses = [stored_status(session_factory, user_id) for _, user_id, _ in pairs]
        assert sorted(statuses) == ["active", "suspended"]
        owners = {item.user_id for item in all_sessions(session_factory)}
        assert owners == {pairs[statuses.index("active")][1]}

        # 다음 회를 위해 되돌린다.
        with session_factory.begin() as session:
            for user in session.scalars(select(User)):
                user.status = "active"
        loser, _, email = pairs[statuses.index("suspended")]
        assert log_in(loser, email=email).status_code == 200


def test_admin_suspended_meanwhile_cannot_undo_it(
    client: TestClient,
    app: FastAPI,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """권한 확인을 통과한 요청이 기다리는 사이에 정지되면, 스스로 정지를 풀 수 없다."""
    other, other_id = second_admin(app, session_factory)

    def suspend_first(actor_id: uuid.UUID) -> None:
        if actor_id == other_id:
            assert set_status(client, other_id, "suspended").status_code == 200

    hold_changes(monkeypatch, suspend_first)
    assert_error(set_status(other, other_id, "active"), 401, "UNAUTHENTICATED", {})
    assert stored_status(session_factory, other_id) == "suspended"


def test_parallel_suspension_and_link(
    client: TestClient,
    app: FastAPI,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """어느 쪽이 먼저 끝나도 정지된 관리자가 만든 링크는 남지 않는다."""
    other, other_id = second_admin(app, session_factory)
    barrier = threading.Barrier(2, timeout=30)
    hold_changes(monkeypatch, lambda _: barrier.wait())
    hold_links(monkeypatch, barrier.wait)
    for _ in range(20):
        with ThreadPoolExecutor(2) as pool:
            link = pool.submit(make_link, other, admin_id)
            suspended = pool.submit(set_status, client, other_id, "suspended")
        assert suspended.result().status_code == 200
        assert link.result().status_code in (201, 401)
        assert all_tokens(session_factory) == []
        with session_factory.begin() as session:
            session.get_one(User, other_id).status = "active"
        assert log_in(other, email=SECOND_EMAIL).status_code == 200


def hold_links(monkeypatch: pytest.MonkeyPatch, wait: Callable[[], object]) -> None:
    """권한 확인을 통과한 뒤, 링크를 만들기 직전에 `wait()`를 부른다."""

    def held(*args: Any, **kwargs: Any) -> Any:
        wait()
        return create_reset_link(*args, **kwargs)

    monkeypatch.setattr("app.routers.admin.create_reset_link", held)


def test_admin_suspended_meanwhile_gets_no_link(
    client: TestClient,
    app: FastAPI,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    other, other_id = second_admin(app, session_factory)
    hold_links(monkeypatch, lambda: set_status(client, other_id, "suspended"))
    assert_error(make_link(other, admin_id), 401, "UNAUTHENTICATED", {})
    assert stored_status(session_factory, other_id) == "suspended"
    assert all_tokens(session_factory) == []


def test_suspension_while_link_is_being_used(
    client: TestClient,
    app: FastAPI,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """새 비밀번호를 해시하는 사이에 정지로 링크가 지워지면 비밀번호는 바뀌지 않는다."""
    _, other_id = second_admin(app, session_factory)
    token = make_token(session_factory, settings, admin_id)
    during_hash(monkeypatch, lambda: set_status(client, other_id, "suspended"))
    response = confirm(client_at(app, "203.0.113.1"), token)
    assert_error(response, 400, "RESET_TOKEN_INVALID", {})
    assert log_in(client, email=ADMIN_EMAIL).status_code == 200


def test_suspension_waits_for_link_being_saved(
    client: TestClient,
    app: FastAPI,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """링크를 확인하고 저장하는 사이에는 다른 관리자를 정지해도 그 링크를 지우지 못한다."""
    _, other_id = second_admin(app, session_factory)
    token = make_token(session_factory, settings, add_user(session_factory))
    find_token = reset_service._find_token
    calls: list[None] = []
    suspended: list[Future[Any]] = []

    with ThreadPoolExecutor(1) as pool:

        def find_then_suspend(*args: Any, lock: bool = False) -> PasswordResetToken:
            found = find_token(*args, lock=lock)
            calls.append(None)
            if len(calls) == 2:  # 저장 직전의 확인
                suspended.append(pool.submit(set_status, client, other_id, "suspended"))
                wait(suspended, timeout=1)
            return found

        monkeypatch.setattr(reset_service, "_find_token", find_then_suspend)
        assert confirm(client_at(app, "203.0.113.1"), token).status_code == 204
    assert suspended[0].result().status_code == 200


def test_login_racing_with_suspension_leaves_no_session(
    client: TestClient,
    app: FastAPI,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """비밀번호 확인과 세션 만들기 사이에 정지되면 로그인은 실패한다."""
    user_id = add_user(session_factory)

    def verify_then_suspend(password_hash: str | None, password: str) -> bool:
        result = security.verify_password(password_hash, password)
        assert set_status(client, user_id, "suspended").status_code == 200
        return result

    monkeypatch.setattr(sessions_service, "verify_password", verify_then_suspend)
    assert_error(log_in(client_at(app, "203.0.113.1")), 403, "ACCOUNT_SUSPENDED", {})
    assert {item.user_id for item in all_sessions(session_factory)} == {admin_id}


def test_mixed_load_has_no_deadlock(
    client: TestClient,
    app: FastAPI,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    settings: Settings,
) -> None:
    """정지, 링크 만들기, 로그인, 재설정이 같은 관리자들에게 겹쳐도 교착 상태나 남는 세션이 없다."""
    targets = {
        f"u{i}@example.com": add_user(session_factory, f"u{i}@example.com", role="admin")
        for i in range(3)
    }
    errors: list[object] = []
    engine = app.state.session_factory.kw["bind"]
    event.listen(engine, "handle_error", lambda context: errors.append(context.original_exception))
    start = threading.Barrier(9, timeout=30)

    def toggle(user_id: uuid.UUID) -> set[int]:
        start.wait()
        statuses = set()
        for _ in range(15):
            statuses.add(set_status(client, user_id, "active").status_code)
            assert make_link(client, user_id).status_code == 201
            statuses.add(set_status(client, user_id, "suspended").status_code)
        return statuses

    def keep_logging_in(index: int, email: str) -> set[int]:
        device = client_at(app, f"203.0.113.{index}")
        start.wait()
        return {log_in(device, email=email).status_code for _ in range(15)}

    def keep_resetting(index: int, user_id: uuid.UUID) -> set[int]:
        device = client_at(app, f"203.0.113.{index + 10}")
        start.wait()
        statuses = set()
        for _ in range(15):
            try:
                token = make_token(session_factory, settings, user_id)
            except AppError as exc:  # 정지된 동안에는 메일 링크를 만들지 않는다.
                assert exc.code is ErrorCode.NOT_FOUND
                continue
            statuses.add(confirm(device, token, PASSWORD).status_code)
        return statuses

    with ThreadPoolExecutor(9) as pool:
        toggles = [pool.submit(toggle, user_id) for user_id in targets.values()]
        logins = [pool.submit(keep_logging_in, i, email) for i, email in enumerate(targets)]
        resets = [pool.submit(keep_resetting, i, item) for i, item in enumerate(targets.values())]
    assert errors == []
    assert set().union(*(future.result() for future in toggles)) == {200}
    # 비밀번호 해시가 바뀌는 순간에도 비밀번호는 같으므로 401은 나오지 않는다.
    assert set().union(*(future.result() for future in logins)) <= {200, 403}
    assert set().union(*(future.result() for future in resets)) <= {204, 400}

    for user_id in targets.values():
        assert stored_status(session_factory, user_id) == "suspended"
    assert {item.user_id for item in all_sessions(session_factory)} == {admin_id}
