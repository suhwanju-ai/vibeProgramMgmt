"""비밀번호 재설정 (API 계약 2.5, 3.6~3.8)."""

import hashlib
import threading
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import Mock

import pytest
from argon2 import PasswordHasher
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, select
from starlette.types import Message, Scope

import app.services.password_reset as reset_service
import app.services.sessions as sessions_service
from app import security
from app.config import Settings
from app.db import make_session_factory
from app.logs import configure_logging
from app.main import create_app
from app.models import PasswordResetToken, User, utcnow
from app.services import mailer
from tests.conftest import ORIGIN, make_settings
from tests.fake_smtp import FakeSmtp, make_certificate, run_fake_smtp
from tests.test_app import assert_error, read_logs
from tests.test_login import (
    EMAIL,
    ME,
    PASSWORD,
    SessionFactory,
    add_user,
    all_sessions,
    client_at,
    log_in,
    set_values,
)
from tests.test_security import full_slots

REQUEST = "/api/auth/password-reset"
CONFIRM = "/api/auth/password-reset/confirm"
NEW_PASSWORD = "new-correct-horse"
ADMIN_EMAIL = "admin@example.com"
SENT = {
    "delivery": "email",
    "message": "가입된 이메일이면 재설정 링크를 보냈습니다. 30분 안에 사용해 주세요.",
}
ASK_ADMIN = {
    "delivery": "admin",
    "message": "메일을 보낼 수 없습니다. 관리자에게 재설정 링크를 요청해 주세요.",
}
LINK_INVALID = "링크가 만료되었거나 이미 사용되었습니다. 다시 요청해 주세요."


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app, base_url="https://testserver", headers=ORIGIN) as client:
        yield client


@pytest.fixture
def smtp(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeSmtp]:
    certificate = make_certificate(tmp_path)
    monkeypatch.setenv("SSL_CERT_FILE", str(certificate))
    with run_fake_smtp(FakeSmtp(), certificate) as server:
        yield server


@pytest.fixture
def mail_app(database: str, session_factory: SessionFactory, smtp: FakeSmtp) -> FastAPI:
    """메일 서버가 설정된 앱."""
    settings = make_settings(
        db_name=database,
        smtp_host="127.0.0.1",
        smtp_port=smtp.port,
        smtp_from="portal@example.com",
    )
    return create_app(settings)


@pytest.fixture
def mail_client(mail_app: FastAPI) -> Iterator[TestClient]:
    with TestClient(mail_app, base_url="https://testserver", headers=ORIGIN) as client:
        yield client


def finish_mail(app: FastAPI) -> None:
    done = threading.Event()
    app.state.mail_queue.submit(done.set)
    assert done.wait(30)


def request_reset(client: TestClient, email: str = EMAIL) -> Any:
    return client.post(REQUEST, json={"email": email})


def confirm(client: TestClient, token: str, password: str = NEW_PASSWORD) -> Any:
    return client.post(CONFIRM, json={"token": token, "password": password})


def make_token(
    session_factory: SessionFactory,
    settings: Settings,
    user_id: uuid.UUID,
    actor_id: uuid.UUID | None = None,
) -> str:
    with session_factory() as session:
        link = reset_service.create_reset_link(session, settings, user_id, actor_id=actor_id)
    return link.url.partition("#token=")[2]


def all_tokens(session_factory: SessionFactory) -> list[PasswordResetToken]:
    with session_factory() as session:
        return list(session.scalars(select(PasswordResetToken)))


def stored_hash(session_factory: SessionFactory, email: str = EMAIL) -> str:
    with session_factory() as session:
        return session.scalars(select(User.password_hash).where(User.email == email)).one()


# --- 요청 ---


def test_mailed_link_works(
    mail_client: TestClient, mail_app: FastAPI, smtp: FakeSmtp, session_factory: SessionFactory
) -> None:
    add_user(session_factory)
    before = utcnow()
    # Host를 속여도 링크는 PUBLIC_ORIGIN으로만 만든다.
    headers = {"Host": "evil.example", "X-Forwarded-Host": "evil.example"}
    response = mail_client.post(REQUEST, json={"email": " USER@Example.com "}, headers=headers)
    assert (response.status_code, response.json()) == (202, SENT)
    finish_mail(mail_app)

    [message] = smtp.messages
    assert smtp.sent("RCPT") == [f"RCPT to:<{EMAIL}>"]
    body = message.get_content()
    assert "evil" not in smtp.raw[0].decode() + body
    [url] = [line for line in body.splitlines() if "://" in line]
    prefix, token = url.split("#token=")
    assert prefix == "http://testserver/reset-password"
    assert len(token) == 43

    [stored] = all_tokens(session_factory)
    assert stored.token_hash == hashlib.sha256(token.encode()).digest()
    assert stored.used_at is None
    lifetime = timedelta(minutes=30)
    assert before + lifetime <= stored.expires_at <= utcnow() + lifetime
    assert confirm(mail_client, token).status_code == 204


def test_response_does_not_depend_on_account(
    mail_client: TestClient, mail_app: FastAPI, smtp: FakeSmtp, session_factory: SessionFactory
) -> None:
    for status in ("active", "pending", "suspended"):
        add_user(session_factory, f"{status}@example.com", status=status)
    names = ["active", "pending", "suspended", "nobody"]
    responses = [request_reset(mail_client, f"{name}@example.com") for name in names]
    assert {(r.status_code, r.content, str(r.headers)) for r in responses} == {
        (202, responses[0].content, str(responses[0].headers))
    }
    finish_mail(mail_app)
    assert [message["To"] for message in smtp.messages] == ["active@example.com"]
    assert len(all_tokens(session_factory)) == 1


@pytest.mark.parametrize("status", ["pending", "suspended"])
def test_request_by_inactive_member_changes_nothing(
    mail_client: TestClient,
    mail_app: FastAPI,
    smtp: FakeSmtp,
    session_factory: SessionFactory,
    settings: Settings,
    capsys: pytest.CaptureFixture[str],
    status: str,
) -> None:
    """메일을 보내지 않고, 관리자가 만들어 준 링크도 무효로 하지 않는다."""
    admin_id = add_user(session_factory, ADMIN_EMAIL, role="admin")
    user_id = add_user(session_factory, status=status)
    token = make_token(session_factory, settings, user_id, admin_id)
    configure_logging()
    assert request_reset(mail_client).json() == SENT
    finish_mail(mail_app)
    assert smtp.messages == []
    output = capsys.readouterr().out
    assert "mail" not in output
    assert str(user_id) not in output
    assert confirm(mail_client, token).status_code == 204


def test_member_suspended_while_making_link_gets_no_mail(
    settings: Settings, session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """회원을 찾은 뒤 정지되어도 잠근 뒤의 상태로 판단한다."""
    add_user(session_factory)
    sent = Mock()
    monkeypatch.setattr(reset_service, "send_mail", sent)
    create = reset_service.create_reset_link

    def suspend_first(*args: Any, **kwargs: Any) -> Any:
        set_values(session_factory, User, status="suspended")
        return create(*args, **kwargs)

    monkeypatch.setattr(reset_service, "create_reset_link", suspend_first)
    reset_service.mail_reset_link(session_factory, settings, EMAIL)
    sent.assert_not_called()
    assert all_tokens(session_factory) == []


def test_account_is_looked_up_only_after_response(
    mail_client: TestClient, mail_app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    """가입 여부에 따라 달라지는 일은 응답의 마지막 조각을 보낸 뒤에 시작한다."""
    events: list[str] = []
    monkeypatch.setattr("app.routers.auth.mail_reset_link", lambda *_: events.append("job"))

    async def recording(scope: Scope, receive: Any, send: Any) -> None:
        async def record(message: Message) -> None:
            await send(message)
            if message["type"] == "http.response.body" and not message.get("more_body"):
                events.append("response")

        await mail_app(scope, receive, record)

    client = TestClient(recording, headers=ORIGIN)
    assert request_reset(client).status_code == 202
    finish_mail(mail_app)
    assert events == ["response", "job"]


def test_no_connection_is_held_while_sending(
    engine: Engine,
    settings: Settings,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    add_user(session_factory)
    small = create_engine(engine.url, pool_size=1, max_overflow=0)
    held: list[int] = []

    def record(*_: object, **__: object) -> None:
        held.append(small.pool.checkedout())  # type: ignore[attr-defined]

    monkeypatch.setattr(reset_service, "send_mail", record)
    try:
        reset_service.mail_reset_link(make_session_factory(small), settings, EMAIL)
    finally:
        small.dispose()
    assert held == [0]


@pytest.mark.parametrize("failure", ["refused", "down"])
def test_mail_failure_is_only_logged(
    mail_client: TestClient,
    mail_app: FastAPI,
    smtp: FakeSmtp,
    session_factory: SessionFactory,
    capsys: pytest.CaptureFixture[str],
    failure: str,
) -> None:
    user_id = add_user(session_factory)
    configure_logging()
    if failure == "refused":
        smtp.replies["DATA"] = f"554 sensitive {EMAIL}"
    else:
        mail_app.state.settings.smtp_port = 1
    assert request_reset(mail_client).json() == SENT
    finish_mail(mail_app)
    output = capsys.readouterr().out
    assert EMAIL not in output
    assert "sensitive" not in output
    assert output.count("password reset mail failed") == 1
    assert str(user_id) in output

    # 실패가 다음 메일을 막지 않는다.
    smtp.replies.clear()
    mail_app.state.settings.smtp_port = smtp.port
    assert request_reset(mail_client).json() == SENT
    finish_mail(mail_app)
    assert len(smtp.messages) == 1


def test_without_mail_server(client: TestClient, session_factory: SessionFactory) -> None:
    add_user(session_factory)
    for email in (EMAIL, "nobody@example.com"):
        response = request_reset(client, email)
        assert (response.status_code, response.json()) == (202, ASK_ADMIN)
    assert all_tokens(session_factory) == []


@pytest.mark.parametrize(
    ("body", "fields"),
    [
        ({}, {"email": "필수 항목입니다."}),
        ({"email": "user"}, {"email": "이메일 형식이 올바르지 않습니다."}),
        ({"email": EMAIL, "name": "x"}, {"name": "허용되지 않는 항목입니다."}),
    ],
)
def test_invalid_request(client: TestClient, body: Any, fields: dict[str, str]) -> None:
    for _ in range(4):  # 입력 오류는 세지 않는다.
        assert_error(client.post(REQUEST, json=body), 422, "VALIDATION_ERROR", fields)
    assert request_reset(client).status_code == 202


@pytest.mark.parametrize("status", ["active", "pending", "suspended", None])
def test_email_limit(
    client: TestClient, app: FastAPI, session_factory: SessionFactory, status: str | None
) -> None:
    if status:
        add_user(session_factory, status=status)
    for i in range(3):  # IP를 바꿔도 이메일로 센다.
        assert request_reset(client_at(app, f"203.0.113.{i}")).status_code == 202
    response = request_reset(client, "USER@example.com")
    message = assert_error(response, 429, "RATE_LIMITED", {})
    assert message == "요청이 많습니다. 잠시 뒤 다시 시도해 주세요."
    assert 3590 <= int(response.headers["retry-after"]) <= 3600


def test_ip_limit(client: TestClient, app: FastAPI) -> None:
    with ThreadPoolExecutor(12) as pool:
        futures = [pool.submit(request_reset, client, f"u{i}@example.com") for i in range(12)]
        statuses = sorted(future.result().status_code for future in futures)
    assert statuses == [202] * 10 + [429] * 2
    assert request_reset(client_at(app, "203.0.113.1"), "x@example.com").status_code == 202


# --- 새 비밀번호 저장 ---


def test_confirm_changes_password_and_ends_all_sessions(
    client: TestClient, app: FastAPI, session_factory: SessionFactory, settings: Settings
) -> None:
    user_id = add_user(session_factory)
    add_user(session_factory, "other@example.com")
    other = client_at(app, "203.0.113.1")
    for item, email in [(client, EMAIL), (client_at(app, "203.0.113.2"), EMAIL)]:
        assert log_in(item, email=email).status_code == 200
    assert log_in(other, email="other@example.com").status_code == 200
    token = make_token(session_factory, settings, user_id)

    response = confirm(client, token)
    assert (response.status_code, response.content) == (204, b"")
    assert "set-cookie" not in response.headers
    assert_error(client.get(ME), 401, "UNAUTHENTICATED", {})
    assert other.get(ME).status_code == 200
    assert user_id not in [item.user_id for item in all_sessions(session_factory)]

    assert log_in(client).status_code == 401
    assert log_in(client, NEW_PASSWORD).status_code == 200
    # 한 번만 쓸 수 있다.
    response = confirm(client, token, "another-password")
    assert assert_error(response, 400, "RESET_TOKEN_INVALID", {}) == LINK_INVALID
    assert client.get(ME).status_code == 200


@pytest.mark.parametrize("status", ["pending", "suspended"])
def test_confirm_keeps_status(
    client: TestClient, session_factory: SessionFactory, settings: Settings, status: str
) -> None:
    admin_id = add_user(session_factory, ADMIN_EMAIL, role="admin")
    user_id = add_user(session_factory, status=status)
    token = make_token(session_factory, settings, user_id, admin_id)
    assert confirm(client, token).status_code == 204
    code = f"ACCOUNT_{status.upper()}"
    assert_error(log_in(client, NEW_PASSWORD), 403, code, {})


def test_confirm_clears_login_failures_of_the_account(
    client: TestClient, app: FastAPI, session_factory: SessionFactory, settings: Settings
) -> None:
    user_id = add_user(session_factory)
    other = "x" + EMAIL  # 이메일의 끝이 같아도 다른 계정이다.
    add_user(session_factory, other)
    blocked = [client_at(app, "203.0.113.1"), client_at(app, "203.0.113.2")]
    for item in blocked:
        for email in (EMAIL, other):
            for _ in range(5):
                assert log_in(item, "wrong-password", email).status_code == 401
            assert log_in(item, email=email).status_code == 429
    token = make_token(session_factory, settings, user_id)

    # 재설정에 실패하면 지우지 않는다.
    assert confirm(client, "wrong-token").status_code == 400
    assert confirm(client, token, "short").status_code == 422
    assert log_in(blocked[0]).status_code == 429

    assert confirm(client, token).status_code == 204  # 막힌 곳과 다른 IP에서 연다.
    for item in blocked:
        assert log_in(item, NEW_PASSWORD).status_code == 200
        assert log_in(item, email=other).status_code == 429


@pytest.mark.parametrize("rule", ["LOGIN_IP", "LOGIN_ATTEMPT_IP"])
def test_confirm_keeps_ip_limits(
    client: TestClient,
    session_factory: SessionFactory,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    rule: str,
) -> None:
    small = security.RateRule("small", limit=2, window_seconds=900)
    monkeypatch.setattr(f"app.routers.auth.{rule}", small)
    token = make_token(session_factory, settings, add_user(session_factory))
    for _ in range(2):
        assert log_in(client, "wrong-password").status_code == 401
    assert confirm(client, token).status_code == 204
    assert log_in(client, NEW_PASSWORD).status_code == 429


def test_new_link_replaces_old_one(
    client: TestClient, session_factory: SessionFactory, settings: Settings
) -> None:
    user_id = add_user(session_factory)
    other_id = add_user(session_factory, "other@example.com")
    other = make_token(session_factory, settings, other_id)
    old = make_token(session_factory, settings, user_id)
    new = make_token(session_factory, settings, user_id)
    assert len(all_tokens(session_factory)) == 2  # 회원마다 하나만 남는다.
    assert_error(confirm(client, old), 400, "RESET_TOKEN_INVALID", {})
    assert confirm(client, new).status_code == 204
    assert confirm(client, other).status_code == 204


@pytest.mark.parametrize(("left", "status"), [(timedelta(0), 400), (timedelta(seconds=30), 204)])
def test_expiry(
    client: TestClient,
    session_factory: SessionFactory,
    settings: Settings,
    left: timedelta,
    status: int,
) -> None:
    token = make_token(session_factory, settings, add_user(session_factory))
    set_values(session_factory, PasswordResetToken, expires_at=utcnow() + left)
    assert confirm(client, token).status_code == status


def test_wrong_token_is_rejected_without_hashing(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    hasher = Mock()
    monkeypatch.setattr(reset_service, "hash_password", hasher)
    for token in ("x" * 43, "한글", "x" * 512):
        response = confirm(client, token)
        assert assert_error(response, 400, "RESET_TOKEN_INVALID", {}) == LINK_INVALID
    hasher.assert_not_called()


def test_invalid_input_keeps_token(
    client: TestClient, session_factory: SessionFactory, settings: Settings
) -> None:
    token = make_token(session_factory, settings, add_user(session_factory))
    response = confirm(client, token, "short")
    assert_error(response, 422, "VALIDATION_ERROR", {"password": "10자 이상 입력해 주세요."})
    for bad, message in [
        (" ", "필수 항목입니다."),
        ("x" * 513, "512자까지 입력할 수 있습니다."),
    ]:
        assert_error(confirm(client, bad), 422, "VALIDATION_ERROR", {"token": message})
    body = f'{{"token": "\\ud800", "password": "{NEW_PASSWORD}"}}'
    response = client.post(CONFIRM, content=body, headers={"Content-Type": "application/json"})
    assert response.status_code == 422
    assert confirm(client, token).status_code == 204


def test_busy_hashing_keeps_token(
    client: TestClient,
    session_factory: SessionFactory,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    token = make_token(session_factory, settings, add_user(session_factory))
    monkeypatch.setattr(security, "HASH_WAIT_SECONDS", 0.01)
    with full_slots():
        response = confirm(client, token)
    message = assert_error(response, 429, "RATE_LIMITED", {})
    assert message == "요청이 많습니다. 잠시 뒤 다시 시도해 주세요."
    assert response.headers["retry-after"] == "1"
    monkeypatch.undo()
    assert confirm(client, token).status_code == 204


def test_parallel_confirms_use_token_once(
    client: TestClient,
    session_factory: SessionFactory,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    token = make_token(session_factory, settings, add_user(session_factory))
    # 모두 첫 확인을 통과한 뒤에 저장하게 한다.
    barrier = threading.Barrier(8, timeout=30)

    def hash_together(password: str) -> str:
        barrier.wait()
        return PasswordHasher(time_cost=1, memory_cost=8192).hash(password)

    monkeypatch.setattr(reset_service, "hash_password", hash_together)
    with ThreadPoolExecutor(8) as pool:
        passwords = [f"new-password-{i}" for i in range(8)]
        responses = list(pool.map(lambda password: confirm(client, token, password), passwords))
    statuses = [response.status_code for response in responses]
    assert sorted(statuses) == [204] + [400] * 7
    winner = passwords[statuses.index(204)]
    assert PasswordHasher().verify(stored_hash(session_factory), winner)


def during_hash(monkeypatch: pytest.MonkeyPatch, action: Callable[[], object]) -> None:
    """새 비밀번호를 해시하는 동안 `action`이 끼어든다."""

    def hash_then_act(password: str) -> str:
        action()
        return security.hash_password(password)

    monkeypatch.setattr(reset_service, "hash_password", hash_then_act)


def test_link_replaced_while_hashing(
    client: TestClient,
    session_factory: SessionFactory,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user_id = add_user(session_factory)
    token = make_token(session_factory, settings, user_id)
    before = stored_hash(session_factory)
    during_hash(monkeypatch, lambda: make_token(session_factory, settings, user_id))
    assert_error(confirm(client, token), 400, "RESET_TOKEN_INVALID", {})
    assert stored_hash(session_factory) == before


def test_login_racing_with_reset_leaves_no_session(
    client: TestClient,
    session_factory: SessionFactory,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """옛 비밀번호 확인과 세션 만들기 사이에 재설정이 끝나면 로그인은 실패한다."""
    token = make_token(session_factory, settings, add_user(session_factory))
    verify, calls = security.verify_password, 0

    def verify_then_reset(password_hash: str | None, password: str) -> bool:
        nonlocal calls
        calls += 1
        result = verify(password_hash, password)
        if calls == 1:
            assert confirm(client, token).status_code == 204
        return result

    monkeypatch.setattr(sessions_service, "verify_password", verify_then_reset)
    assert log_in(client).status_code == 401
    assert all_sessions(session_factory) == []


# --- 관리자 링크 ---


def link_path(user_id: object) -> str:
    return f"/api/admin/users/{user_id}/reset-link"


def test_admin_link(client: TestClient, session_factory: SessionFactory) -> None:
    user_id = add_user(session_factory)
    add_user(session_factory, ADMIN_EMAIL, role="admin")
    log_in(client, email=ADMIN_EMAIL)
    links = []
    for _ in range(2):
        response = client.post(link_path(user_id), headers={"Host": "evil.example"})
        assert response.status_code == 201
        assert response.headers["cache-control"] == "no-store"
        assert response.json().keys() == {"url", "expires_at"}
        links.append(response.json())
    prefix, token = links[1]["url"].split("#token=")
    assert prefix == "http://testserver/reset-password"
    [stored] = all_tokens(session_factory)
    assert datetime.fromisoformat(links[1]["expires_at"]) == stored.expires_at
    assert links[1]["expires_at"].endswith("Z")
    old = links[0]["url"].partition("#token=")[2]
    assert_error(confirm(client, old), 400, "RESET_TOKEN_INVALID", {})
    assert confirm(client, token).status_code == 204
    assert client.get(ME).status_code == 200  # 관리자의 세션은 그대로다.


def test_admin_link_permission(client: TestClient, session_factory: SessionFactory) -> None:
    user_id = add_user(session_factory)
    for target in (user_id, uuid.uuid7(), "not-a-uuid"):
        assert_error(client.post(link_path(target)), 401, "UNAUTHENTICATED", {})
    log_in(client)
    for target in (user_id, uuid.uuid7(), "not-a-uuid"):
        assert_error(client.post(link_path(target)), 403, "FORBIDDEN", {})
    set_values(session_factory, User, role="admin")
    for target in (uuid.uuid7(), "not-a-uuid"):
        assert_error(client.post(link_path(target)), 404, "NOT_FOUND", {})
    assert all_tokens(session_factory) == []


def test_admin_link_needs_no_mail_server(
    mail_client: TestClient, session_factory: SessionFactory
) -> None:
    user_id = add_user(session_factory)
    assert_error(mail_client.post(link_path(user_id)), 401, "UNAUTHENTICATED", {})
    log_in(mail_client)
    assert_error(mail_client.post(link_path(user_id)), 403, "FORBIDDEN", {})
    set_values(session_factory, User, role="admin")
    assert_error(mail_client.post(link_path(user_id)), 409, "MAIL_CONFIGURED", {})
    assert all_tokens(session_factory) == []


# --- 로그 ---


def test_logs_have_no_links_or_tokens(
    mail_client: TestClient,
    mail_app: FastAPI,
    smtp: FakeSmtp,
    session_factory: SessionFactory,
    capsys: pytest.CaptureFixture[str],
) -> None:
    user_id = add_user(session_factory)
    configure_logging()
    request_reset(mail_client)
    finish_mail(mail_app)
    token = smtp.messages[0].get_content().split("#token=")[1].split()[0]
    confirm(mail_client, "wrong-token")
    confirm(mail_client, token)
    logs = read_logs(capsys)
    [sent] = [line for line in logs if line["message"] == "password reset mail sent"]
    [requested] = [line for line in logs if line.get("path") == REQUEST]
    assert sent["request_id"] == requested["request_id"]
    assert sent["user_id"] == str(user_id)
    assert "user_id" not in requested
    assert logs[-1]["user_id"] == str(user_id)
    for secret in (token, "wrong-token", "token=", EMAIL, NEW_PASSWORD, PASSWORD, "argon2"):
        assert secret not in str(logs)
    assert mailer.MAX_PENDING_JOBS == 100
