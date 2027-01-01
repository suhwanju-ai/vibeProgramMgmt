"""로그인, 로그아웃, 내 정보, 세션, Origin 검사 (API 계약 2.2~2.5, 3.3~3.5)."""

import hashlib
import threading
import uuid
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import Mock

import pytest
from argon2 import PasswordHasher
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, select, update
from sqlalchemy.orm import Session, sessionmaker

import app.services.sessions as sessions_service
from app import security
from app.access import CurrentAdmin, CurrentMember
from app.db import make_session_factory
from app.logs import configure_logging
from app.main import create_app
from app.models import GithubToken, User, UserSession, utcnow
from app.security import HashBusyError
from tests.conftest import ORIGIN, make_settings
from tests.test_app import assert_error
from tests.test_security import assert_nothing_leaked, full_slots

LOGIN = "/api/auth/login"
LOGOUT = "/api/auth/logout"
SIGNUP = "/api/auth/signup"
ME = "/api/me"
COOKIE = "__Host-session"
EMAIL = "user@example.com"
PASSWORD = "correct-horse-1"
PASSWORD_HASH = PasswordHasher().hash(PASSWORD)
LOGIN_LIMITED = "로그인 시도가 많습니다. 잠시 뒤 다시 시도해 주세요."

SessionFactory = sessionmaker[Session]


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    # Secure 쿠키를 돌려보내려면 https여야 한다. Origin은 PUBLIC_ORIGIN 그대로다.
    with TestClient(app, base_url="https://testserver", headers=ORIGIN) as client:
        yield client


def client_at(app: FastAPI, ip: str) -> TestClient:
    return TestClient(app, base_url="https://testserver", headers=ORIGIN, client=(ip, 1))


def add_user(session_factory: SessionFactory, email: str = EMAIL, **values: Any) -> uuid.UUID:
    defaults = {"password_hash": PASSWORD_HASH, "name": "홍길동", "status": "active"}
    with session_factory.begin() as session:
        user = User(email=email, **(defaults | values))
        session.add(user)
        session.flush()
        return user.id


def all_sessions(session_factory: SessionFactory) -> list[UserSession]:
    with session_factory() as session:
        return list(session.scalars(select(UserSession).order_by(UserSession.id)))


def set_values(session_factory: SessionFactory, model: Any, **values: Any) -> None:
    with session_factory.begin() as session:
        session.execute(update(model).values(**values))


def log_in(client: TestClient, password: str = PASSWORD, email: str = EMAIL) -> Any:
    return client.post(LOGIN, json={"email": email, "password": password})


# --- 로그인 ---


def test_login_returns_me_and_sets_cookie(
    client: TestClient, session_factory: SessionFactory
) -> None:
    created_at = datetime(2026, 12, 25, 9, 15, 30, 120_000, UTC)
    user_id = add_user(session_factory, created_at=created_at)
    response = log_in(client, email=" USER@Example.com ")
    assert response.status_code == 200
    assert response.json() == {
        "id": str(user_id),
        "email": EMAIL,
        "name": "홍길동",
        "role": "member",
        "created_at": "2026-12-25T09:15:30.120Z",
        "github_token": {
            "registered": False,
            "last4": None,
            "updated_at": None,
            "allow_background_check": False,
        },
        "storage": {
            "used_bytes": 0,
            "quota_bytes": 2147483648,
            "max_image_bytes": 10485760,
            "max_installer_bytes": 524288000,
        },
        "imports": {"remaining_today": 20, "daily_limit": 20},
    }
    [header] = response.headers.get_list("set-cookie")
    value, *attributes = header.split("; ")
    assert set(attributes) == {
        "HttpOnly",
        "Secure",
        "SameSite=lax",
        "Path=/",
        "Max-Age=2592000",
    }
    name, token = value.split("=", 1)
    assert name == COOKIE
    assert len(token) == 43  # 32바이트

    [stored] = all_sessions(session_factory)
    assert stored.user_id == user_id
    assert stored.token_hash == hashlib.sha256(token.encode()).digest()
    assert stored.expires_at - stored.created_at == timedelta(days=30)

    me = client.get(ME)
    assert me.json() == response.json()
    assert me.headers["cache-control"] == "no-store"


def test_development_cookie(database: str, session_factory: SessionFactory) -> None:
    add_user(session_factory)
    app = create_app(make_settings(db_name=database, cookie_secure=False))
    with TestClient(app, headers=ORIGIN) as client:
        header = log_in(client).headers["set-cookie"]
        assert header.startswith("session=")
        assert "Secure" not in header
        assert client.get(ME).status_code == 200


def test_plain_http_cookie(database: str, session_factory: SessionFactory) -> None:
    """같은 주소의 다른 포트에 있는 서비스의 `session` 쿠키와 겹치지 않는다."""
    add_user(session_factory)
    origin = "http://192.0.2.10:8443"
    settings = make_settings(
        db_name=database, public_origin=origin, cookie_secure=False, caddy_tls="off"
    )
    with TestClient(create_app(settings), base_url=origin, headers={"Origin": origin}) as client:
        header = log_in(client).headers["set-cookie"]
        assert header.startswith("portal-session=")
        assert "Secure" not in header
        assert client.get(ME, headers={"Cookie": "session=other"}).status_code == 401
        assert client.get(ME).status_code == 200


def test_github_token_status(client: TestClient, session_factory: SessionFactory) -> None:
    user_id = add_user(session_factory)
    with session_factory.begin() as session:
        updated_at = datetime(2026, 12, 25, 10, tzinfo=UTC)
        session.add(
            GithubToken(
                user_id=user_id, encrypted_token="sensitive", last4="a1B2", updated_at=updated_at
            )
        )
    response = log_in(client)
    assert response.json()["github_token"] == {
        "registered": True,
        "last4": "a1B2",
        "updated_at": "2026-12-25T10:00:00.000Z",
        "allow_background_check": False,
    }
    assert "sensitive" not in response.text


@pytest.mark.parametrize("status", ["pending", "active", "suspended"])
def test_wrong_password_and_unknown_email_look_the_same(
    client: TestClient,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
    status: str,
) -> None:
    add_user(session_factory, status=status)
    hasher = Mock(wraps=PasswordHasher())
    monkeypatch.setattr(security, "_password_hasher", hasher)
    responses = [log_in(client, "wrong"), log_in(client, email="nobody@example.com")]
    for response in responses:
        message = assert_error(response, 401, "INVALID_CREDENTIALS", {})
        assert message == "이메일 또는 비밀번호가 올바르지 않습니다."
        assert "set-cookie" not in response.headers
    assert responses[0].headers == responses[1].headers
    # 없는 이메일도 같은 설정의 해시를 한 번 검증한다.
    known, unknown = [call.args[0] for call in hasher.verify.call_args_list]
    assert known.split("$")[:4] == unknown.split("$")[:4]


@pytest.mark.parametrize(
    ("status", "code", "message"),
    [
        ("pending", "ACCOUNT_PENDING", "관리자 승인을 기다리고 있습니다."),
        ("suspended", "ACCOUNT_SUSPENDED", "정지된 계정입니다. 관리자에게 문의해 주세요."),
    ],
)
def test_inactive_account(
    client: TestClient, session_factory: SessionFactory, status: str, code: str, message: str
) -> None:
    add_user(session_factory, status=status)
    response = log_in(client)
    assert assert_error(response, 403, code, {}) == message
    assert "set-cookie" not in response.headers
    assert all_sessions(session_factory) == []


@pytest.mark.parametrize(
    ("body", "fields"),
    [
        (
            {"email": "", "password": ""},
            {"email": "이메일을 입력해 주세요.", "password": "비밀번호를 입력해 주세요."},
        ),
        ({"email": EMAIL, "password": "x" * 129}, {"password": "128자까지 입력할 수 있습니다."}),
        (
            {"email": EMAIL, "password": "x", "remember": True},
            {"remember": "허용되지 않는 항목입니다."},
        ),
    ],
)
def test_invalid_login_input(client: TestClient, body: Any, fields: dict[str, str]) -> None:
    assert_error(client.post(LOGIN, json=body), 422, "VALIDATION_ERROR", fields)


def test_login_replaces_current_session_and_cleans_expired(
    client: TestClient, session_factory: SessionFactory
) -> None:
    user_id = add_user(session_factory)
    now = utcnow()
    with session_factory.begin() as session:
        for name, seen, expires in [
            ("other-device", now, now + timedelta(days=1)),
            ("idle", now - timedelta(days=8), now + timedelta(days=1)),
            ("expired", now, now - timedelta(days=1)),
        ]:
            token_hash = hashlib.sha256(name.encode()).digest()
            session.add(
                UserSession(
                    user_id=user_id, token_hash=token_hash, last_seen_at=seen, expires_at=expires
                )
            )
    log_in(client)
    first = client.cookies[COOKIE]
    log_in(client)
    second = client.cookies[COOKIE]
    assert first != second
    assert {item.token_hash for item in all_sessions(session_factory)} == {
        hashlib.sha256(token.encode()).digest() for token in ("other-device", second)
    }


def test_failed_login_keeps_current_session(
    client: TestClient, session_factory: SessionFactory
) -> None:
    add_user(session_factory)
    log_in(client)
    assert log_in(client, "wrong").status_code == 401
    assert client.get(ME).status_code == 200


def test_rehash_when_parameters_changed(
    client: TestClient, session_factory: SessionFactory
) -> None:
    old = PasswordHasher(time_cost=1, memory_cost=8192).hash(PASSWORD)
    add_user(session_factory, password_hash=old)
    assert log_in(client, "wrong").status_code == 401

    def stored() -> str:
        with session_factory() as session:
            return session.scalars(select(User.password_hash)).one()

    assert stored() == old
    assert log_in(client).status_code == 200
    rehashed = stored()
    assert not PasswordHasher().check_needs_rehash(rehashed)
    assert PasswordHasher().verify(rehashed, PASSWORD)
    assert log_in(client).status_code == 200
    assert stored() == rehashed


@pytest.mark.parametrize(
    ("change", "status"),
    [
        ({"status": "suspended"}, 403),
        ({"password_hash": PasswordHasher().hash("changed-password")}, 401),
        ({"password_hash": PasswordHasher().hash(PASSWORD)}, 200),  # 다른 로그인이 다시 해시함
    ],
    ids=["suspended", "password-reset", "rehashed"],
)
def test_change_during_verification(
    client: TestClient,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
    change: dict[str, str],
    status: int,
) -> None:
    add_user(session_factory)
    verify = security.verify_password
    calls = 0

    def verify_then_change(password_hash: str | None, password: str) -> bool:
        nonlocal calls
        calls += 1
        result = verify(password_hash, password)
        if calls == 1:
            set_values(session_factory, User, **change)
        return result

    monkeypatch.setattr(sessions_service, "verify_password", verify_then_change)
    assert log_in(client).status_code == status
    assert len(all_sessions(session_factory)) == (1 if status == 200 else 0)


def test_no_connection_is_held_while_verifying(
    app: FastAPI,
    engine: Engine,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    add_user(session_factory)
    small = create_engine(engine.url, pool_size=1, max_overflow=0, pool_timeout=0.5)
    app.state.session_factory = make_session_factory(small)
    held: list[int] = []

    def verify(password_hash: str | None, password: str) -> bool:
        held.append(small.pool.checkedout())  # type: ignore[attr-defined]
        return True

    monkeypatch.setattr(sessions_service, "verify_password", verify)
    try:
        with client_at(app, "203.0.113.1") as client:
            assert log_in(client).status_code == 200
            set_values(session_factory, UserSession, last_seen_at=utcnow() - timedelta(days=1))
            assert client.get(ME).status_code == 200
        assert held == [0]
    finally:
        small.dispose()


# --- 세션 ---


@pytest.mark.parametrize("cookie", [None, "", "wrong", "가"])
def test_me_without_valid_session(client: TestClient, cookie: str | None) -> None:
    headers = {} if cookie is None else {b"Cookie": f"{COOKIE}={cookie}".encode()}
    response = client.get(ME, headers=headers)
    assert_error(response, 401, "UNAUTHENTICATED", {})


@pytest.mark.parametrize(
    ("idle", "left", "expected"),
    [
        (timedelta(days=7, seconds=-30), timedelta(days=1), 200),
        (timedelta(days=7), timedelta(days=1), 401),
        (timedelta(0), timedelta(seconds=30), 200),
        (timedelta(0), timedelta(0), 401),
    ],
)
def test_session_expiry(
    client: TestClient,
    session_factory: SessionFactory,
    idle: timedelta,
    left: timedelta,
    expected: int,
) -> None:
    add_user(session_factory)
    log_in(client)
    now = utcnow()
    set_values(session_factory, UserSession, last_seen_at=now - idle, expires_at=now + left)
    assert client.get(ME).status_code == expected
    [stored] = all_sessions(session_factory)
    assert stored.expires_at == now + left  # 쓰더라도 30일은 늘어나지 않는다
    assert (stored.last_seen_at >= now) == (expected == 200 or idle == timedelta(0))


def test_last_seen_is_not_written_every_time(
    client: TestClient, session_factory: SessionFactory
) -> None:
    add_user(session_factory)
    log_in(client)
    recent = utcnow() - timedelta(seconds=30)
    set_values(session_factory, UserSession, last_seen_at=recent)
    assert client.get(ME).status_code == 200
    assert all_sessions(session_factory)[0].last_seen_at == recent


@pytest.mark.parametrize("status", ["pending", "suspended"])
def test_status_is_checked_every_request(
    client: TestClient, session_factory: SessionFactory, status: str
) -> None:
    add_user(session_factory)
    log_in(client)
    set_values(session_factory, User, status=status)
    assert_error(client.get(ME), 401, "UNAUTHENTICATED", {})


def test_logout(client: TestClient, app: FastAPI, session_factory: SessionFactory) -> None:
    add_user(session_factory)
    log_in(client)
    token = client.cookies[COOKIE]
    other = client_at(app, "203.0.113.1")
    log_in(other)

    response = client.post(LOGOUT)
    assert (response.status_code, response.content) == (204, b"")
    header = response.headers["set-cookie"]
    assert header.startswith(f'{COOKIE}=""; ')
    for attribute in ("Max-Age=0", "Secure", "Path=/", "HttpOnly"):
        assert attribute in header
    assert COOKIE not in client.cookies

    # 쿠키를 복사해 두었어도 쓸 수 없고, 다른 기기의 세션은 그대로다.
    assert client.get(ME, headers={"Cookie": f"{COOKIE}={token}"}).status_code == 401
    assert other.get(ME).status_code == 200
    assert client.post(LOGOUT).status_code == 204


def test_member_and_admin_dependencies(
    client: TestClient, app: FastAPI, session_factory: SessionFactory
) -> None:
    @app.get("/api/test/member")
    def member(user: CurrentMember) -> str:
        return user.email

    @app.post("/api/test/admin/{item_id}")
    def admin(user: CurrentAdmin, item_id: uuid.UUID, body: dict[str, int]) -> str:
        return user.email

    # 로그인 → 권한 → 입력값 순서다 (계약 2.4).
    path = "/api/test/admin/not-a-uuid"
    assert_error(client.get("/api/test/member"), 401, "UNAUTHENTICATED", {})
    assert_error(client.post(path, json=[]), 401, "UNAUTHENTICATED", {})
    add_user(session_factory)
    log_in(client)
    assert client.get("/api/test/member").json() == EMAIL
    assert_error(client.post(path, json=[]), 403, "FORBIDDEN", {})
    set_values(session_factory, User, role="admin")
    assert client.get("/api/test/member").json() == EMAIL
    assert client.post(f"/api/test/admin/{uuid.uuid7()}", json={}).json() == EMAIL
    assert client.post(path, json={}).status_code == 404


# --- Origin 검사 ---


@pytest.mark.parametrize(
    "origins",
    [
        [],
        ["null"],
        ["https://localhost"],
        ["http://localhost/"],
        ["http://localhost:80"],
        ["http://LOCALHOST"],
        ["http://localhost.evil.example"],
        ["http://localhost", "http://evil.example"],
    ],
)
def test_origin_mismatch(app: FastAPI, session_factory: SessionFactory, origins: list[str]) -> None:
    @app.api_route("/api/test/any", methods=["PUT", "PATCH", "DELETE", "OPTIONS"])
    def change() -> None:
        raise AssertionError

    add_user(session_factory)
    headers = [("Origin", origin) for origin in origins]
    with TestClient(app) as client:
        for method, path in [
            ("POST", SIGNUP),
            ("POST", LOGIN),
            ("POST", LOGOUT),
            ("PUT", "/api/test/any"),
            ("PATCH", "/api/test/any"),
            ("DELETE", "/api/test/any"),
            ("OPTIONS", "/api/test/any"),
            ("POST", "/api/nope"),
            ("POST", "/login"),
        ]:
            body = {"email": EMAIL, "password": PASSWORD}
            response = client.request(
                method,
                path,
                json=body,
                headers=headers,
            )
            assert response.status_code == 403
            error = response.json()["error"]
            assert error["code"] == "ORIGIN_MISMATCH"
            assert error["message"] == "허용되지 않은 주소에서 보낸 요청입니다."
            assert "set-cookie" not in response.headers
        assert_error(client.post(LOGIN), 403, "ORIGIN_MISMATCH", {})
        assert client.get("/api/health", headers={"Origin": "null"}).status_code == 200
    assert all_sessions(session_factory) == []


# --- 횟수 제한 ---


def test_login_failure_limit(
    client: TestClient, app: FastAPI, session_factory: SessionFactory
) -> None:
    add_user(session_factory)
    add_user(session_factory, "other@example.com")
    for _ in range(5):
        assert log_in(client, "wrong").status_code == 401
    # 비밀번호가 맞아도 막힌다.
    response = log_in(client, email="USER@example.com")
    assert assert_error(response, 429, "RATE_LIMITED", {}) == LOGIN_LIMITED
    assert 890 <= int(response.headers["retry-after"]) <= 900
    assert log_in(client, email="other@example.com").status_code == 200
    assert log_in(client_at(app, "203.0.113.1")).status_code == 200


@pytest.mark.parametrize("status", ["active", "pending", "suspended"])
def test_correct_password_resets_failures(
    client: TestClient, session_factory: SessionFactory, status: str
) -> None:
    add_user(session_factory, status=status)
    for _ in range(3):
        for _ in range(4):
            assert log_in(client, "wrong").status_code == 401
        assert log_in(client).status_code in (200, 403)


def test_unknown_email_and_ip_limit(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sessions_service, "verify_password", lambda *_: False)
    for i in range(50):
        assert log_in(client, email=f"user{i // 5}@example.com").status_code == 401
    assert_error(log_in(client, email="fresh@example.com"), 429, "RATE_LIMITED", {})


def test_success_does_not_restore_or_use_ip_failures(
    client: TestClient, session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_user(session_factory)
    monkeypatch.setattr(sessions_service, "verify_password", lambda _, given: given == PASSWORD)
    for i in range(49):
        assert log_in(client, "wrong", f"user{i}@example.com").status_code == 401
    for _ in range(3):
        assert log_in(client).status_code == 200
    assert log_in(client, "wrong", "last@example.com").status_code == 401
    assert log_in(client).status_code == 429


def test_only_wrong_passwords_are_counted(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    for _ in range(10):
        assert log_in(client, "").status_code == 422
    broken = Mock(side_effect=RuntimeError)
    monkeypatch.setattr("app.routers.auth.log_in", broken)
    for _ in range(10):
        assert log_in(client).status_code == 500
    monkeypatch.undo()
    assert log_in(client).status_code == 401


def test_parallel_failures_do_not_exceed_limit(
    client: TestClient, session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_user(session_factory)
    release = threading.Event()
    calls = []

    def slow_verify(*_: object) -> bool:
        calls.append(1)
        release.wait(timeout=30)
        return False

    monkeypatch.setattr(sessions_service, "verify_password", slow_verify)
    with ThreadPoolExecutor(20) as pool:
        futures = [pool.submit(log_in, client, "wrong") for _ in range(20)]
        # 앞의 5개가 아직 검증 중이어도 나머지는 바로 막혀야 한다.
        done = [future for future in futures if _finished(future)]
        release.set()
        statuses = sorted(future.result().status_code for future in futures)
    assert len(done) == 15
    assert statuses == [401] * 5 + [429] * 15
    assert len(calls) == 5


def _finished(future: Any) -> bool:
    try:
        future.result(timeout=1)
    except TimeoutError:
        return False
    return True


@pytest.mark.parametrize("status", ["active", "pending", "suspended"])
def test_correct_logins_are_limited_too(
    client: TestClient,
    app: FastAPI,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
    status: str,
) -> None:
    for i in range(10):
        add_user(session_factory, f"user{i}@example.com", status=status)
    monkeypatch.setattr(sessions_service, "verify_password", lambda _, given: given == PASSWORD)
    expected = 200 if status == "active" else 403

    for i in range(10):  # 틀린 비밀번호도 같은 한도에서 센다
        assert log_in(client, "wrong", f"nobody{i}@example.com").status_code == 401
    with ThreadPoolExecutor(10) as pool:
        emails = [f"user{i % 10}@example.com" for i in range(100)]
        statuses = [r.status_code for r in pool.map(lambda e: log_in(client, email=e), emails)]
    assert sorted(statuses) == [expected] * 90 + [429] * 10
    response = log_in(client, email="fresh@example.com")
    assert assert_error(response, 429, "RATE_LIMITED", {}) == LOGIN_LIMITED
    assert 800 <= int(response.headers["retry-after"]) <= 900
    assert log_in(client_at(app, "203.0.113.1"), email=emails[0]).status_code == expected


def test_busy_hashing_is_rejected_and_not_counted(
    client: TestClient, session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_user(session_factory)
    monkeypatch.setattr(security, "HASH_WAIT_SECONDS", 0.01)
    sign_up = {"email": "new@example.com", "password": PASSWORD, "name": "홍길동"}
    with full_slots():
        for _ in range(101):  # 모든 한도보다 많다
            response = log_in(client, "wrong")
            assert assert_error(response, 429, "RATE_LIMITED", {}) == LOGIN_LIMITED
            assert response.headers["retry-after"] == "1"
        for _ in range(6):
            response = client.post(SIGNUP, json=sign_up)
            message = assert_error(response, 429, "RATE_LIMITED", {})
            assert message == "요청이 많습니다. 잠시 뒤 다시 시도해 주세요."
            assert response.headers["retry-after"] == "1"
    assert_nothing_leaked()
    monkeypatch.undo()
    with session_factory() as session:
        assert session.scalars(select(User.email)).all() == [EMAIL]
    assert client.post(SIGNUP, json=sign_up).status_code == 202
    for _ in range(5):
        assert log_in(client, "wrong").status_code == 401
    assert log_in(client).status_code == 429


def test_login_succeeds_when_rehash_is_busy(
    client: TestClient, session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = PasswordHasher(time_cost=1, memory_cost=8192).hash(PASSWORD)
    add_user(session_factory, password_hash=old)
    monkeypatch.setattr(sessions_service, "hash_password", Mock(side_effect=HashBusyError))
    assert log_in(client).status_code == 200
    with session_factory() as session:
        assert session.scalars(select(User.password_hash)).one() == old


def test_signup_limit(client: TestClient, app: FastAPI) -> None:
    def sign_up(client: TestClient, number: int, name: str = "홍길동") -> Any:
        body = {"email": f"new{number}@example.com", "password": PASSWORD, "name": name}
        return client.post(SIGNUP, json=body)

    for i in range(7):  # 입력 오류는 세지 않는다
        assert sign_up(client, i, name="").status_code == 422
    with ThreadPoolExecutor(12) as pool:
        statuses = [r.status_code for r in pool.map(lambda i: sign_up(client, i), range(12))]
    assert sorted(statuses) == [202] * 5 + [429] * 7
    response = sign_up(client, 99)
    message = assert_error(response, 429, "RATE_LIMITED", {})
    assert message == "요청이 많습니다. 잠시 뒤 다시 시도해 주세요."
    assert 3590 <= int(response.headers["retry-after"]) <= 3600
    # 헤더로 IP를 속일 수 없다.
    spoofed = client.post(SIGNUP, json={}, headers={"X-Forwarded-For": "1.2.3.4"})
    assert spoofed.status_code == 422
    body = {"email": "new@example.com", "password": PASSWORD, "name": "홍길동"}
    spoofed = client.post(SIGNUP, json=body, headers={"X-Forwarded-For": "1.2.3.4"})
    assert spoofed.status_code == 429
    assert sign_up(client_at(app, "203.0.113.1"), 100).status_code == 202


# --- 로그 ---


def test_logs_show_user_id_but_no_secrets(
    client: TestClient, session_factory: SessionFactory, capsys: pytest.CaptureFixture[str]
) -> None:
    user_id = add_user(session_factory)
    configure_logging()  # capsys가 바꾼 표준 출력에 다시 연결한다
    log_in(client, "sensitive-wrong")
    log_in(client)
    token = client.cookies[COOKIE]
    client.get(ME)
    output = capsys.readouterr().out
    assert output.count(f'"user_id": "{user_id}"') == 2
    for secret in (PASSWORD, "sensitive", EMAIL, token, "argon2"):
        assert secret not in output
