"""GitHub 토큰과 비밀 값 암호화 (API 계약 3.11, 3.12, TRD 6.6)."""

import json
import threading
import uuid
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from typing import Any

import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select

import app.services.github_tokens as tokens_service
from app.config import Settings
from app.db import run_transaction
from app.logs import configure_logging
from app.main import create_app
from app.models import GithubToken, utcnow
from app.security import SecretBox, SecretUnreadableError
from app.services.github_tokens import load_requester_token, save_token
from tests.conftest import ORIGIN, make_settings
from tests.test_app import assert_error
from tests.test_login import (
    EMAIL,
    ME,
    SessionFactory,
    add_user,
    client_at,
    log_in,
    set_values,
)

URL = "/api/me/github-token"
TOKEN = "github_pat_sensitive_first_a1B2"
OTHER_TOKEN = "github_pat_sensitive_other_c3D4"
OTHER_EMAIL = "other@example.com"
NOT_REGISTERED = {
    "registered": False,
    "last4": None,
    "updated_at": None,
    "allow_background_check": False,
}
EMPTY = "토큰을 입력해 주세요."
BAD_FORMAT = "토큰 형식이 올바르지 않습니다. 공백 없이 전체를 붙여 넣어 주세요."


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app, base_url="https://testserver", headers=ORIGIN) as client:
        yield client


@pytest.fixture
def user_id(client: TestClient, session_factory: SessionFactory) -> uuid.UUID:
    """`client`를 로그인한 회원으로 만든다."""
    user_id = add_user(session_factory)
    assert log_in(client).status_code == 200
    return user_id


@pytest.fixture
def box(app: FastAPI) -> SecretBox:
    box: SecretBox = app.state.secret_box
    return box


def put(client: TestClient, token: object = TOKEN) -> Any:
    return client.put(URL, json={"token": token})


def rows(session_factory: SessionFactory) -> dict[uuid.UUID, GithubToken]:
    with session_factory() as session:
        return {row.user_id: row for row in session.scalars(select(GithubToken))}


def load(session_factory: SessionFactory, box: SecretBox, user_id: uuid.UUID) -> str | None:
    with session_factory() as session:
        token = load_requester_token(session, box, requested_by=user_id)
        return token.get_secret_value() if token else None


def new_key() -> SecretStr:
    return SecretStr(Fernet.generate_key().decode())


# --- 암호화 ---


def test_first_key_encrypts_and_all_keys_decrypt() -> None:
    old, new = new_key(), new_key()
    value = SecretStr("비밀 값")
    before = SecretBox([old]).encrypt(value)
    assert SecretBox([old]).encrypt(value) != before  # 같은 값도 암호문이 다르다

    rotated = SecretBox([new, old])
    assert rotated.decrypt(before) == value
    after = rotated.encrypt(value)
    assert SecretBox([new]).decrypt(after) == value
    with pytest.raises(SecretUnreadableError):
        SecretBox([old]).decrypt(after)
    with pytest.raises(SecretUnreadableError):
        SecretBox([new]).decrypt(before)


@pytest.mark.parametrize(
    "change", [lambda _: "", lambda _: "평문", lambda s: s[:-8], lambda s: s + "x"]
)
def test_broken_ciphertext(change: Any) -> None:
    box = SecretBox([new_key()])
    with pytest.raises(SecretUnreadableError) as caught:
        box.decrypt(change(box.encrypt(SecretStr(TOKEN))))
    assert str(caught.value) == ""
    assert caught.value.__suppress_context__


# --- 등록, 교체, 삭제 ---


def test_register_replace_delete(
    client: TestClient, user_id: uuid.UUID, session_factory: SessionFactory, box: SecretBox
) -> None:
    assert client.get(ME).json()["github_token"] == NOT_REGISTERED

    before = utcnow()
    response = put(client, f" {TOKEN}\n")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body == NOT_REGISTERED | {
        "registered": True,
        "last4": "a1B2",
        "updated_at": body["updated_at"],
    }
    assert before <= datetime.fromisoformat(body["updated_at"]) <= utcnow()
    assert client.get(ME).json()["github_token"] == body

    [stored] = rows(session_factory).values()
    assert stored.user_id == user_id
    assert TOKEN not in stored.encrypted_token
    assert box.decrypt(stored.encrypted_token).get_secret_value() == TOKEN

    # 교체하면 시각도 바뀐다. 이전 시각을 과거로 돌려 확인한다.
    set_values(session_factory, GithubToken, updated_at=before - timedelta(days=1))
    replaced = put(client, OTHER_TOKEN).json()
    assert replaced["last4"] == "c3D4"
    assert datetime.fromisoformat(replaced["updated_at"]) >= before
    assert client.get(ME).json()["github_token"] == replaced
    assert load(session_factory, box, user_id) == OTHER_TOKEN
    assert len(rows(session_factory)) == 1

    for _ in range(2):  # 없어도 204
        response = client.delete(URL)
        assert (response.status_code, response.content) == (204, b"")
    assert client.get(ME).json()["github_token"] == NOT_REGISTERED
    assert rows(session_factory) == {}
    assert load(session_factory, box, user_id) is None


@pytest.mark.parametrize("token", ["!" * 20, "~" * 512])
def test_valid_length(client: TestClient, user_id: uuid.UUID, token: str) -> None:
    assert put(client, token).json()["last4"] == token[-4:]


@pytest.mark.parametrize(
    ("token", "message"),
    [
        ("", EMPTY),
        (" \n", EMPTY),
        ("sensitive" + "x" * 10, BAD_FORMAT),
        ("sensitive" + "x" * 504, BAD_FORMAT),
        ("sensitive" + "x" * 50_000, BAD_FORMAT),
        ("sensitive with space in it", BAD_FORMAT),
        ("sensitive-토큰-" + "x" * 20, BAD_FORMAT),
        ("sensitive\u200b" + "x" * 20, BAD_FORMAT),
        ("sensitive\x7f" + "x" * 20, BAD_FORMAT),
        (["sensitive"], "입력값이 올바르지 않습니다."),
        (None, "입력값이 올바르지 않습니다."),
    ],
)
def test_invalid_token(
    client: TestClient,
    user_id: uuid.UUID,
    session_factory: SessionFactory,
    token: object,
    message: str,
) -> None:
    response = put(client, token)
    assert_error(response, 422, "VALIDATION_ERROR", {"token": message})
    assert "sensitive" not in response.text
    assert rows(session_factory) == {}


def test_failed_replacement_keeps_old_token(
    client: TestClient, user_id: uuid.UUID, session_factory: SessionFactory, box: SecretBox
) -> None:
    put(client)
    assert put(client, "short").status_code == 422
    assert load(session_factory, box, user_id) == TOKEN


def test_concurrent_first_registration(
    client: TestClient,
    user_id: uuid.UUID,
    session_factory: SessionFactory,
    box: SecretBox,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    barrier = threading.Barrier(8, timeout=30)
    run = run_transaction

    def run_together(*args: Any) -> Any:
        barrier.wait()
        return run(*args)

    monkeypatch.setattr(tokens_service, "run_transaction", run_together)
    with ThreadPoolExecutor(8) as pool:
        responses = list(pool.map(lambda i: put(client, f"{TOKEN}{i:04}"), range(8)))
    assert [response.status_code for response in responses] == [200] * 8
    [stored] = rows(session_factory).values()
    # 끝 4자리와 암호문이 서로 다른 요청의 값으로 섞이지 않는다.
    assert load(session_factory, box, user_id) == f"{TOKEN}{stored.last4}"


# --- 본인만 ---


def test_login_and_origin_are_required(client: TestClient, session_factory: SessionFactory) -> None:
    assert_error(put(client), 401, "UNAUTHENTICATED", {})
    assert_error(client.delete(URL), 401, "UNAUTHENTICATED", {})
    add_user(session_factory)
    log_in(client)
    for method in ("PUT", "DELETE"):
        response = client.request(
            method, URL, json={"token": TOKEN}, headers={"Origin": "https://evil.example.com"}
        )
        assert_error(response, 403, "ORIGIN_MISMATCH", {})
    assert rows(session_factory) == {}


def test_admin_and_member_tokens_are_separate(
    app: FastAPI,
    client: TestClient,
    user_id: uuid.UUID,
    session_factory: SessionFactory,
    box: SecretBox,
) -> None:
    put(client)
    admin_id = add_user(session_factory, OTHER_EMAIL, role="admin")
    admin = client_at(app, "203.0.113.2")
    log_in(admin, email=OTHER_EMAIL)

    # 관리자도 회원의 토큰을 볼 수 없고, 관리자의 작업은 회원의 토큰을 쓰지 않는다.
    assert admin.get(ME).json()["github_token"] == NOT_REGISTERED
    users = admin.get("/api/admin/users")
    assert users.json()["total"] == 2
    changed = admin.patch(f"/api/admin/users/{user_id}", json={"status": "active"})
    for response in (users, changed):
        assert response.status_code == 200
        assert "a1B2" not in response.text
        assert "token" not in response.text
    assert load(session_factory, box, admin_id) is None

    # 남의 회원 ID를 보내 바꾸거나 지울 수 없다.
    body = {"token": OTHER_TOKEN, "user_id": str(user_id)}
    assert admin.put(URL, json=body).status_code == 422
    assert put(admin, OTHER_TOKEN).status_code == 200
    assert load(session_factory, box, user_id) == TOKEN
    assert load(session_factory, box, admin_id) == OTHER_TOKEN
    assert admin.delete(URL).status_code == 204
    assert rows(session_factory).keys() == {user_id}


# --- 키 교체 ---


def app_with_keys(settings: Settings, *keys: SecretStr) -> FastAPI:
    joined = ",".join(key.get_secret_value() for key in keys)
    return create_app(
        make_settings(db_name=settings.db_name, data_dir=settings.data_dir, encryption_keys=joined)
    )


def test_key_rotation(settings: Settings, session_factory: SessionFactory) -> None:
    old, new = new_key(), new_key()
    user_id = add_user(session_factory)
    with session_factory() as session:
        save_token(session, SecretBox([old]), user_id=user_id, token=SecretStr(TOKEN))

    # 새 키를 앞에 더하면 이전 토큰을 읽을 수 있고, 교체한 토큰은 새 키만으로 읽힌다.
    app = app_with_keys(settings, new, old)
    assert load(session_factory, app.state.secret_box, user_id) == TOKEN
    with client_at(app, "203.0.113.1") as client:
        log_in(client)
        put(client, OTHER_TOKEN)
    assert load(session_factory, SecretBox([new]), user_id) == OTHER_TOKEN


@pytest.mark.parametrize("action", ["replace", "delete"])
def test_unreadable_row_can_be_replaced_or_deleted(
    settings: Settings, session_factory: SessionFactory, action: str
) -> None:
    user_id = add_user(session_factory)
    with session_factory() as session:
        save_token(session, SecretBox([new_key()]), user_id=user_id, token=SecretStr(TOKEN))

    app = app_with_keys(settings, new_key())  # 이전 키를 잃었다
    box = app.state.secret_box
    with pytest.raises(SecretUnreadableError):
        load(session_factory, box, user_id)
    with client_at(app, "203.0.113.1") as client:
        assert log_in(client).json()["github_token"]["last4"] == "a1B2"
        assert client.get(ME).status_code == 200
        if action == "replace":
            assert put(client, OTHER_TOKEN).status_code == 200
            assert load(session_factory, box, user_id) == OTHER_TOKEN
        else:
            assert client.delete(URL).status_code == 204
            assert load(session_factory, box, user_id) is None


# --- 로그 ---


def test_token_is_never_logged(
    app: FastAPI,
    client: TestClient,
    user_id: uuid.UUID,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    configure_logging()  # capsys가 바꾼 표준 출력에 다시 연결한다
    responses = [
        put(client),
        put(client, f"{TOKEN} {TOKEN}"),
        client.put(URL, content=json.dumps({"token": TOKEN})[:-1]),
        client.put(URL, json={"token": TOKEN, "extra": TOKEN}),
        client.put(URL, json=TOKEN),
    ]
    assert [response.status_code for response in responses] == [200, 422, 422, 422, 422]

    # 저장하다 실패하면 예외가 토큰을 담고 있어도 500과 로그에 나오지 않는다.
    def fail(_: SecretBox, value: SecretStr) -> str:
        raise RuntimeError(value.get_secret_value())

    with monkeypatch.context() as patch:
        patch.setattr(SecretBox, "encrypt", fail)
        responses.append(put(client))
    assert_error(responses[-1], 500, "INTERNAL_ERROR", {})

    # DB 오류도 마찬가지다.
    set_values(session_factory, GithubToken, last4="keep")
    with monkeypatch.context() as patch:
        patch.setattr(SecretBox, "encrypt", lambda *_: TOKEN * 10_000)  # TEXT보다 길다
        responses.append(put(client))
    assert_error(responses[-1], 500, "INTERNAL_ERROR", {})
    assert rows(session_factory)[user_id].last4 == "keep"

    captured = capsys.readouterr()
    output = captured.out + captured.err
    assert output.count('"path": "/api/me/github-token"') == len(responses)
    assert "RuntimeError" in output and "DataError" in output
    for text in [output, *(response.text for response in responses)]:
        assert "sensitive" not in text
    assert "a1B2" not in output
    assert EMAIL not in output


def test_secret_is_masked_in_repr(session_factory: SessionFactory, box: SecretBox) -> None:
    user_id = add_user(session_factory)
    with session_factory() as session:
        save_token(session, box, user_id=user_id, token=SecretStr(TOKEN))
        token = load_requester_token(session, box, requested_by=user_id)
    assert "sensitive" not in f"{token} {token!r}"
