"""가입 (API 계약 3.2, 2.7)."""

import threading
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from unittest.mock import Mock

import pytest
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

import app.services.users as users_service
from app.logs import configure_logging
from app.models import User, UserSession
from app.routers import auth
from app.security import RateRule, hash_password
from tests.test_app import assert_error

SIGNUP = "/api/auth/signup"
ACCEPTED = {"message": "가입 신청을 받았습니다. 관리자가 승인하면 로그인할 수 있습니다."}
PASSWORD = "correct-horse-1"

SessionFactory = sessionmaker[Session]


def body(**overrides: Any) -> dict[str, Any]:
    return {"email": "user@example.com", "password": PASSWORD, "name": "홍길동"} | overrides


def all_users(session_factory: SessionFactory) -> list[User]:
    with session_factory() as session:
        return list(session.scalars(select(User)))


def test_signup_creates_pending_member(client: TestClient, session_factory: SessionFactory) -> None:
    response = client.post(SIGNUP, json=body())
    assert response.status_code == 202
    assert response.json() == ACCEPTED
    assert response.headers["cache-control"] == "no-store"
    assert "set-cookie" not in response.headers

    [user] = all_users(session_factory)
    assert (user.email, user.name) == ("user@example.com", "홍길동")
    assert (user.role, user.status) == ("member", "pending")
    assert user.password_hash.startswith("$argon2id$")
    assert PasswordHasher().verify(user.password_hash, PASSWORD)
    assert not PasswordHasher().check_needs_rehash(user.password_hash)
    with session_factory() as session:
        assert session.scalars(select(UserSession)).all() == []


@pytest.mark.parametrize("status", ["pending", "active", "suspended"])
def test_existing_email_gets_same_response_and_is_unchanged(
    client: TestClient,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
    status: Any,
) -> None:
    new_email = client.post(SIGNUP, json=body(email="new@example.com"))
    with session_factory.begin() as session:
        session.add(
            User(
                email="user@example.com",
                password_hash="old-hash",
                name="기존",
                role="admin",
                status=status,
            )
        )
    before = [vars(user) | {"_sa_instance_state": None} for user in all_users(session_factory)]

    hasher = Mock(side_effect=hash_password)
    monkeypatch.setattr(users_service, "hash_password", hasher)
    response = client.post(SIGNUP, json=body(email=" USER@Example.com "))

    assert response.status_code == new_email.status_code == 202
    assert response.content == new_email.content
    assert response.headers == new_email.headers
    hasher.assert_called_once()  # 없는 이메일과 같은 시간이 걸리게 한다
    after = [vars(user) | {"_sa_instance_state": None} for user in all_users(session_factory)]
    assert after == before


def test_concurrent_signups_create_one_account(
    client: TestClient, session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 모두 해시를 끝낸 뒤 한꺼번에 INSERT하게 한다.
    barrier = threading.Barrier(8, timeout=30)

    def hash_together(password: str) -> str:
        barrier.wait()
        return password

    monkeypatch.setattr(users_service, "hash_password", hash_together)
    monkeypatch.setattr(auth, "SIGNUP_IP", RateRule("test", limit=8, window_seconds=60))
    with ThreadPoolExecutor(8) as pool:
        responses = list(
            pool.map(lambda i: client.post(SIGNUP, json=body(name=f"이름{i}")), range(8))
        )
    assert [(r.status_code, r.json()) for r in responses] == [(202, ACCEPTED)] * 8
    assert len(all_users(session_factory)) == 1


def test_values_are_normalized(client: TestClient, session_factory: SessionFactory) -> None:
    password = " 비밀번호 여덟글자 "
    sent = body(
        email="\u3000User.Name@Example.COM\n",
        name=f"  {unicodedata.normalize('NFD', '홍 길동')}\t",
        password=unicodedata.normalize("NFD", password),
    )
    assert client.post(SIGNUP, json=sent).status_code == 202
    [user] = all_users(session_factory)
    assert (user.email, user.name) == ("user.name@example.com", "홍 길동")
    assert PasswordHasher().verify(user.password_hash, password)


@pytest.mark.parametrize(
    "overrides",
    [
        {"password": "가" * 10},
        {"password": "😀" * 128},
        {"password": " " * 10},
        {"name": "가"},
        {"name": unicodedata.normalize("NFD", "각" * 50)},
        {"name": "😀" * 50},
        {"name": unicodedata.normalize("NFD", "\u1f82" * 50)},
        {"name": "하트 ❤\ufe0f"},
        {"email": "a" * 242 + "@example.com"},
        {"email": "a@b.c"},
    ],
    ids=[
        "pw-10",
        "pw-128",
        "pw-spaces",
        "name-1",
        "name-50-nfd",
        "name-50",
        "name-nfd4",
        "name-vs",
        "mail-254",
        "mail-5",
    ],
)
def test_accepted_limits(
    client: TestClient, session_factory: SessionFactory, overrides: dict[str, str]
) -> None:
    assert client.post(SIGNUP, json=body(**overrides)).status_code == 202
    assert len(all_users(session_factory)) == 1


EMAIL_FORMAT = "이메일 형식이 올바르지 않습니다."
INVALID = "입력값이 올바르지 않습니다."


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("email", "", "이메일을 입력해 주세요."),
        ("email", " \t", "이메일을 입력해 주세요."),
        ("email", "user", EMAIL_FORMAT),
        ("email", "user@example", EMAIL_FORMAT),
        ("email", "us er@example.com", EMAIL_FORMAT),
        ("email", "a@b@example.com", EMAIL_FORMAT),
        ("email", "a@example.com\nb", EMAIL_FORMAT),
        ("email", "a" * 243 + "@example.com", "254자까지 입력할 수 있습니다."),
        ("password", "", "비밀번호를 입력해 주세요."),
        ("password", "123456789", "10자 이상 입력해 주세요."),
        ("password", unicodedata.normalize("NFD", "각" * 9), "10자 이상 입력해 주세요."),
        ("password", "x" * 129, "128자까지 입력할 수 있습니다."),
        ("name", "", "이름을 입력해 주세요."),
        ("name", " \u3000 ", "이름을 입력해 주세요."),
        ("name", "가" * 51, "50자까지 입력할 수 있습니다."),
        # 길이를 먼저 본다. 전에는 맞지 않는 긴 이메일 하나가 서버를 수십 초 멈췄다.
        ("email", "a@" + "." * 60_000 + "@", "254자까지 입력할 수 있습니다."),
        ("password", "\u0344" * 20_000, "128자까지 입력할 수 있습니다."),
        ("name", "\u0344" * 20_000, "50자까지 입력할 수 있습니다."),
        ("email", "\ufeff", "이메일을 입력해 주세요."),
        ("email", "\ufeffuser@example.com", EMAIL_FORMAT),
        ("email", "user\u200b@example.com", EMAIL_FORMAT),
        ("email", "user\u3164@example.com", EMAIL_FORMAT),
        ("email", "us\x00er@example.com", EMAIL_FORMAT),
        ("name", "\u200b", "이름을 입력해 주세요."),
        ("name", "\ufeff", "이름을 입력해 주세요."),
        ("name", "\x00", "이름을 입력해 주세요."),
        ("name", "\u3164 \u2800\ufe0f", "이름을 입력해 주세요."),
        ("name", "홍\u200b길동", "이름을 입력해 주세요."),
        ("name", "a\u202eb", "이름을 입력해 주세요."),
        ("name", "홍\n길동", "이름을 입력해 주세요."),
        ("name", None, INVALID),
        ("password", 1234567890, INVALID),
        ("role", "admin", "허용되지 않는 항목입니다."),
        ("status", "active", "허용되지 않는 항목입니다."),
    ],
)
def test_rejected_values(
    client: TestClient, session_factory: SessionFactory, field: str, value: Any, message: str
) -> None:
    started = time.perf_counter()
    response = client.post(SIGNUP, json=body(**{field: value}))
    assert time.perf_counter() - started < 2
    assert_error(response, 422, "VALIDATION_ERROR", {field: message})
    assert all_users(session_factory) == []


def test_all_field_errors_are_reported(client: TestClient) -> None:
    response = client.post(SIGNUP, json={"email": "x", "password": "sensitive", "name": ""})
    fields = {
        "email": EMAIL_FORMAT,
        "password": "10자 이상 입력해 주세요.",
        "name": "이름을 입력해 주세요.",
    }
    assert_error(response, 422, "VALIDATION_ERROR", fields)
    assert "sensitive" not in response.text


@pytest.mark.parametrize("field", ["email", "password", "name"])
def test_broken_unicode_is_rejected(client: TestClient, field: str) -> None:
    # 짝이 없는 서로게이트는 UTF-8로 저장할 수 없다.
    values = ", ".join(
        f'"{key}": "{value}{"\\ud800" if key == field else ""}"' for key, value in body().items()
    )
    response = client.post(
        SIGNUP, content=f"{{{values}}}", headers={"Content-Type": "application/json"}
    )
    assert_error(response, 422, "VALIDATION_ERROR", {field: INVALID})


def test_logs_do_not_show_input_or_duplicates(
    client: TestClient, capsys: pytest.CaptureFixture[str]
) -> None:
    configure_logging()  # capsys가 바꾼 표준 출력에 다시 연결한다
    for _ in range(2):
        client.post(SIGNUP, json=body())
    client.post(SIGNUP, json=body(password="short-pw"))
    output = capsys.readouterr().out
    assert output.count(SIGNUP) == 3
    for secret in (PASSWORD, "short-pw", "user@example.com", "홍길동", "argon2", "Duplicate"):
        assert secret not in output
