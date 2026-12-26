"""ModelDock 연동과 한도 설정 (3단계 API 계약 3장)."""

import json
import socket
import threading
import time
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import httpx
import pytest
import respx
from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select

from app.logs import configure_logging
from app.models import ProgramFile, Setting, utcnow
from app.security import SecretBox
from app.services import modeldock
from app.services.settings import (
    API_KEY,
    ModelDockSettings,
    ModelDockUpdate,
    read_settings,
    save_settings,
)
from tests.test_app import assert_error
from tests.test_files import upload
from tests.test_login import ME, SessionFactory, add_user, set_values
from tests.test_program_access import add_program, client_for
from tests.test_programs import add_file, assert_invalid, wait_for_lock

URL = "/api/admin/integrations"
TEST_URL = f"{URL}/modeldock/test"
BASE = "https://modeldock.example.com"
OTHER = "https://other.example.com"
KEY = "sensitive-first-key-91c2"
OTHER_KEY = "sensitive-other-key-a7f0"
MODELDOCK = {
    "base_url": BASE,
    "model": "my-model",
    "timeout_seconds": 120,
    "max_input_chars": 24_000,
}
LIMITS = {"import_daily_limit": 20, "storage_user_quota_bytes": 2 * 1024**3}
NO_KEY = {"registered": False, "last4": None, "updated_at": None}
KEY_REQUIRED = "주소를 바꾸려면 API 키를 다시 입력해 주세요."
BAD_URL = "https://로 시작하는 ModelDock 서버 주소를 입력해 주세요."
HTTP_ONLY_INTERNAL = "http는 내부 주소에만 쓸 수 있습니다. https 주소를 입력해 주세요."
BAD_KEY = "API 키 형식이 올바르지 않습니다. 공백 없이 전체를 붙여 넣어 주세요."
GENERIC = "입력값이 올바르지 않습니다."
REPLY = {"choices": [{"message": {"content": "확인"}, "finish_reason": "stop"}]}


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


@pytest.fixture
def box(app: FastAPI) -> SecretBox:
    box: SecretBox = app.state.secret_box
    return box


def save(client: TestClient, **values: Any) -> Any:
    return client.put(URL, json={"modeldock": MODELDOCK | values})


def saved(client: TestClient, **values: Any) -> Any:
    response = save(client, **values)
    assert response.status_code == 200, response.text
    return response.json()["modeldock"]


def probe(client: TestClient, **values: Any) -> Any:
    return client.post(TEST_URL, json={"base_url": BASE, "model": "my-model"} | values)


def stored_key(session_factory: SessionFactory, box: SecretBox) -> tuple[str | None, str | None]:
    """저장된 주소와 키 원문"""
    with session_factory() as session:
        found, _ = read_settings(session)
    key = found.key_for(box, found.base_url)
    return found.base_url, key.get_secret_value() if key else None


def mock_reply(outside: respx.MockRouter, base: str = BASE, **values: Any) -> respx.Route:
    url = f"{base}/v1/chat/completions"
    reply: dict[str, Any] = {"status_code": 200, "json": REPLY}
    return outside.post(url).mock(httpx.Response(**(reply | values)))


# --- 보기와 저장 ---


def test_defaults(client: TestClient) -> None:
    response = client.get(URL)
    assert response.status_code == 200
    assert response.json() == {
        "modeldock": MODELDOCK | {"base_url": None, "model": None, "api_key": NO_KEY},
        "limits": LIMITS,
    }


def test_save_and_read(client: TestClient, session_factory: SessionFactory, box: SecretBox) -> None:
    before = utcnow()
    modeldock = MODELDOCK | {"timeout_seconds": 600, "max_input_chars": 2_000}
    limits = {"import_daily_limit": 0, "storage_user_quota_bytes": 100 * 1024**2}
    body = {"modeldock": modeldock | {"api_key": f" {KEY}\n"}, "limits": limits}
    response = client.put(URL, json=body)
    assert response.status_code == 200
    key = response.json()["modeldock"]["api_key"]
    assert key == {"registered": True, "last4": "91c2", "updated_at": key["updated_at"]}
    assert before <= datetime.fromisoformat(key["updated_at"]) <= utcnow()
    expected = {"modeldock": modeldock | {"api_key": key}, "limits": limits}
    assert response.json() == expected == client.get(URL).json()

    with session_factory() as session:
        rows = {row.setting_key: row for row in session.scalars(select(Setting))}
    assert [name for name, row in rows.items() if row.is_secret] == [API_KEY]
    assert all(KEY not in row.setting_value for row in rows.values())
    assert stored_key(session_factory, box) == (BASE, KEY)
    # 용량 한도는 바로 적용된다.
    assert client.get(ME).json()["storage"]["quota_bytes"] == 100 * 1024**2


def test_groups_are_saved_separately(client: TestClient) -> None:
    modeldock = saved(client, api_key=KEY)
    limits = {"import_daily_limit": 1_000, "storage_user_quota_bytes": 1024**4}
    response = client.put(URL, json={"limits": limits})
    assert response.json() == {"modeldock": modeldock, "limits": limits}
    assert saved(client, model="new")["model"] == "new"
    assert client.get(URL).json()["limits"] == limits
    assert_invalid(client.put(URL, json={}))


def test_longest_values(
    client: TestClient, session_factory: SessionFactory, box: SecretBox
) -> None:
    url = f"{BASE}/".ljust(2048, "a")
    key = "k" * 508 + "91c2"
    body = saved(client, base_url=url, model="😀" * 200, api_key=key)
    assert (body["base_url"], body["model"]) == (url, "😀" * 200)
    assert stored_key(session_factory, box) == (url, key)


def test_quota_applies_to_the_next_upload(
    app: FastAPI, client: TestClient, session_factory: SessionFactory
) -> None:
    """화면에서 바꾼 한도로 회원의 업로드를 막고 연다."""
    member_id = add_user(session_factory)
    program_id = add_program(session_factory, member_id)
    add_file(session_factory, str(program_id))
    set_values(session_factory, ProgramFile, size=100 * 1024**2)
    with client_for(app, session_factory, member_id) as member:
        for quota, status in ((100 * 1024**2, 413), (200 * 1024**2, 201)):
            limits = LIMITS | {"storage_user_quota_bytes": quota}
            assert client.put(URL, json={"limits": limits}).status_code == 200
            assert upload(member, program_id).status_code == status


def test_blank_connection(client: TestClient) -> None:
    for blank in (None, "", " "):
        body = saved(client, base_url=blank, model=blank)
        assert (body["base_url"], body["model"]) == (None, None)


@pytest.mark.parametrize(
    ("group", "name", "values", "message"),
    [
        ("modeldock", "model", ["x" * 201], "200자까지 입력할 수 있습니다."),
        ("modeldock", "model", ["a\nb"], "한 줄로 입력해 주세요."),
        ("modeldock", "model", ["a\x00b", "\u200b", "\ud800", 1], GENERIC),
        ("modeldock", "api_key", ["sensitive key", "sensitive\n1", "비밀", "x" * 513], BAD_KEY),
        ("modeldock", "api_key", [1, ["sensitive"]], GENERIC),
        ("modeldock", "base_url", [1, ["sensitive"]], GENERIC),
        (
            "modeldock",
            "timeout_seconds",
            [9, 601, "120", 12.5, True, None],
            "10~600 사이의 정수를 입력해 주세요.",
        ),
        (
            "modeldock",
            "max_input_chars",
            [1_999, 200_001],
            "2,000~200,000 사이의 정수를 입력해 주세요.",
        ),
        ("limits", "import_daily_limit", [-1, 1_001], "0~1,000 사이의 정수를 입력해 주세요."),
        (
            "limits",
            "storage_user_quota_bytes",
            [100 * 1024**2 - 1, 1024**4 + 1, None],
            "100MB부터 1TB까지 입력할 수 있습니다.",
        ),
        ("limits", "other", [1], "허용되지 않는 항목입니다."),
    ],
)
def test_invalid_values(
    client: TestClient, group: str, name: str, values: list[Any], message: str
) -> None:
    """오류의 이름은 묶음 이름을 뺀 항목 이름이다."""
    before = client.get(URL).json()
    valid: dict[str, dict[str, Any]] = {"modeldock": MODELDOCK, "limits": LIMITS}
    for value in values:
        body = valid | {group: valid[group] | {name: value}}
        # httpx는 짝이 없는 서로게이트를 보내지 못하므로 직접 JSON으로 바꾼다.
        response = client.put(
            URL, content=json.dumps(body), headers={"Content-Type": "application/json"}
        )
        assert_invalid(response, **{name: message})
        assert "sensitive" not in response.text
    assert client.get(URL).json() == before  # 다른 묶음도 저장하지 않는다.


def test_group_items_are_required(client: TestClient) -> None:
    required = "필수 항목입니다."
    assert_invalid(client.put(URL, json={"modeldock": {}}), **dict.fromkeys(MODELDOCK, required))
    assert_invalid(client.put(URL, json={"limits": {}}), **dict.fromkeys(LIMITS, required))
    assert_invalid(client.put(URL, json={"modeldock": None}), modeldock=GENERIC)
    response = client.put(URL, json={"limits": LIMITS | {"sensitive" * 5: 1}})
    assert_invalid(response)
    assert "sensitive" not in response.text


# --- 주소 ---


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (" HTTPS://ModelDock.Example.com:443/ ", BASE),
        (f"{BASE}/v1", BASE),
        (f"{BASE}/v1/", BASE),
        (f"{BASE}/v1//v1/", BASE),
        (f"{BASE}:8443/Api/v1/", f"{BASE}:8443/Api"),
        (f"{BASE}/apiv1", f"{BASE}/apiv1"),
        ("https://8.8.8.8", "https://8.8.8.8"),
        ("https://xn--hg3bi4f.example.com", "https://xn--hg3bi4f.example.com"),
        (f"https://{'a' * 63}.example.com", f"https://{'a' * 63}.example.com"),
        ("https://[64:ff9b::808:808]", "https://[64:ff9b::808:808]"),
        ("https://[2001:DB8:0::1]", "https://[2001:db8::1]"),
        ("http://localhost:80", "http://localhost"),
        ("http://host.docker.internal:8000", "http://host.docker.internal:8000"),
        ("http://model_dock", "http://model_dock"),
        ("http://0xcafe-server", "http://0xcafe-server"),
        ("http://127.1.2.3", "http://127.1.2.3"),
        ("http://10.0.0.1", "http://10.0.0.1"),
        ("http://172.31.255.255", "http://172.31.255.255"),
        ("http://192.168.0.1", "http://192.168.0.1"),
        ("http://[::1]:8000", "http://[::1]:8000"),
        ("http://[fd00::1]", "http://[fd00::1]"),
        ("http://[::ffff:10.0.0.1]", "http://[::ffff:10.0.0.1]"),
    ],
)
def test_allowed_urls(client: TestClient, raw: str, expected: str) -> None:
    assert saved(client, base_url=raw, api_key=KEY)["base_url"] == expected
    # 정리한 값을 그대로 다시 저장하면 같은 주소이므로 키를 묻지 않는다.
    assert saved(client, base_url=expected)["base_url"] == expected


@pytest.mark.parametrize(
    "url",
    [
        "modeldock.example.com",
        "ftp://modeldock.example.com",
        "https://",
        "https://user:pw@modeldock.example.com",
        f"{BASE}?a=1",
        f"{BASE}?",
        f"{BASE}#a",
        f"{BASE}:99999",
        f"{BASE}:0",
        f"{BASE}:",
        f"{BASE}/a b",
        f"{BASE}/\u200b",
        f"{BASE}\\@evil.example.com",
        f"{BASE}/{'a' * 2048}",
        "https://modeldock..example.com",
        "https://모델.example.com",
        "https://１0.0.0.1",
        "https://[::1",
        "https://169.254.169.254",
        "http://169.254.169.254",
        "http://[fe80::1]",
        "http://[::ffff:169.254.169.254]",
        "https://[::169.254.169.254]",
        "https://[64:ff9b::a9fe:a9fe]",
        "https://[2002:a9fe:a9fe::1]",
        f"https://{'a' * 64}.example.com",
        f"http://{'a' * 64}",
        f"https://{'a.' * 127}com",
        "https://xn--a.invalid",
        "https://www.xn--a.invalid",
        "https://xn--.invalid",
        "http://xn--a",
        "https://2852039166",
        "https://0xa9fea9fe",
        "https://169.254.43518",
        "http://0.0.0.0",
        "https://[::]",
        "https://224.0.0.1",
        "https://[ff02::1]",
    ],
)
def test_rejected_urls(client: TestClient, url: str) -> None:
    assert_invalid(save(client, base_url=url), base_url=BAD_URL)
    assert_invalid(probe(client, base_url=url), base_url=BAD_URL)


@pytest.mark.parametrize(
    "host",
    [
        "modeldock.example.com",
        "8.8.8.8",
        "172.32.0.1",
        "192.0.2.1",
        "[2001:db8::1]",
        "[::ffff:8.8.8.8]",
        "134744072",
        "0x8080808",
        "8.525320",
        "localhost.example.com",
    ],
)
def test_http_is_only_for_internal_hosts(client: TestClient, host: str) -> None:
    assert_invalid(save(client, base_url=f"http://{host}"), base_url=HTTP_ONLY_INTERNAL)


# --- 키와 주소 ---


def test_key_is_kept_replaced_and_deleted(
    client: TestClient, session_factory: SessionFactory, box: SecretBox
) -> None:
    assert saved(client)["api_key"] == NO_KEY  # 키는 없어도 된다.
    assert saved(client, base_url=OTHER)["base_url"] == OTHER  # 저장된 키가 없으면 묻지 않는다.

    saved(client, api_key=KEY)
    before = utcnow() - timedelta(days=1)
    set_values(session_factory, Setting, updated_at=before)
    kept = saved(client, model="new")["api_key"]
    assert (kept["last4"], datetime.fromisoformat(kept["updated_at"])) == ("91c2", before)
    assert stored_key(session_factory, box) == (BASE, KEY)

    replaced = saved(client, base_url=OTHER, api_key=OTHER_KEY)["api_key"]
    assert replaced["last4"] == "a7f0"
    assert datetime.fromisoformat(replaced["updated_at"]) > before
    assert stored_key(session_factory, box) == (OTHER, OTHER_KEY)

    for blank in (None, "", " "):
        saved(client, base_url=OTHER, api_key=OTHER_KEY)
        assert saved(client, api_key=blank)["api_key"] == NO_KEY  # 주소가 달라도 지울 수 있다.
        assert stored_key(session_factory, box) == (BASE, None)


@pytest.mark.parametrize(
    "url", [OTHER, f"{BASE}:8443", f"{BASE}/api", "http://modeldock", None, ""]
)
def test_new_address_needs_the_key_again(
    client: TestClient,
    session_factory: SessionFactory,
    box: SecretBox,
    outside: respx.MockRouter,
    url: str | None,
) -> None:
    before = saved(client, api_key=KEY)
    assert_invalid(save(client, base_url=url, model="new"), api_key=KEY_REQUIRED)
    if url:
        assert_invalid(probe(client, base_url=url), api_key=KEY_REQUIRED)
    assert client.get(URL).json()["modeldock"] == before
    assert stored_key(session_factory, box) == (BASE, KEY)
    assert not outside.calls


def test_short_key_hides_its_end(client: TestClient) -> None:
    assert saved(client, api_key="x" * 11)["api_key"]["last4"] is None
    assert client.get(URL).json()["modeldock"]["api_key"]["registered"]
    assert saved(client, api_key="x" * 8 + "1234")["api_key"]["last4"] == "1234"


@pytest.mark.parametrize("exists", [False, True])
def test_concurrent_saves_never_mix_key_and_address(
    client: TestClient,
    admin_id: uuid.UUID,
    session_factory: SessionFactory,
    box: SecretBox,
    exists: bool,
) -> None:
    """다른 관리자가 주소와 키를 바꾸는 중에 온 저장은 기다렸다가 새 주소와 비교한다."""
    if exists:
        saved(client)
    other = add_user(session_factory, "other@example.com", role="admin")
    paused, resume = threading.Event(), threading.Event()

    class SlowBox(SecretBox):
        def __init__(self) -> None: ...

        def encrypt(self, value: SecretStr) -> str:
            paused.set()
            assert resume.wait(10)
            return box.encrypt(value)

    def save_other() -> ModelDockSettings:
        update = ModelDockUpdate(OTHER, "other", 120, 24_000, False, SecretStr(OTHER_KEY))
        with session_factory() as session:
            return save_settings(session, SlowBox(), actor_id=other, modeldock=update, limits=None)[
                0
            ]

    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(save_other)
        assert paused.wait(10)
        second = pool.submit(save, client)
        try:
            wait_for_lock(session_factory)
        finally:
            resume.set()
        assert first.result().base_url == OTHER
        assert_invalid(second.result(), api_key=KEY_REQUIRED)
    assert stored_key(session_factory, box) == (OTHER, OTHER_KEY)


def test_lost_encryption_key(client: TestClient, app: FastAPI, outside: respx.MockRouter) -> None:
    """화면은 열리고, 시험은 부르지 않고 알리며, 키를 다시 등록할 수 있다."""
    before = saved(client, api_key=KEY)
    app.state.secret_box = SecretBox([SecretStr(Fernet.generate_key().decode())])
    assert client.get(URL).json()["modeldock"] == before
    assert probe(client).json()["error_code"] == "MODELDOCK_AUTH"
    assert not outside.calls
    assert saved(client, model="new")["api_key"] == before["api_key"]
    saved(client, api_key=OTHER_KEY)
    mock_reply(outside)
    assert probe(client).json()["ok"]


# --- 연결 시험 ---


def test_probe(client: TestClient, outside: respx.MockRouter) -> None:
    route = mock_reply(outside)
    response = probe(client, base_url=f"{BASE}/v1/", api_key=KEY)
    assert response.status_code == 200
    body = response.json()
    assert body.pop("duration_ms") >= 0
    assert body == {"ok": True, "error_code": None, "message": "연결되었습니다."}
    assert client.get(URL).json()["modeldock"]["base_url"] is None  # 저장하지 않는다.

    [call] = route.calls
    assert call.request.headers["authorization"] == f"Bearer {KEY}"
    sent = json.loads(call.request.content)
    [message] = sent.pop("messages")
    assert message["role"] == "user"
    assert sent == {"model": "my-model", "temperature": 0.2, "max_tokens": 16, "stream": False}


def test_probe_uses_the_right_key(client: TestClient, outside: respx.MockRouter) -> None:
    routes = {base: mock_reply(outside, base) for base in (BASE, OTHER)}

    def sent(base: str = BASE, **values: Any) -> str | None:
        assert probe(client, base_url=base, **values).json()["ok"]
        header: str | None = routes[base].calls.last.request.headers.get("authorization")
        return header

    assert sent() is None  # 키 없이도 부른다.
    saved(client, api_key=KEY)
    assert sent() == f"Bearer {KEY}"
    assert sent(api_key=None) is None
    assert sent(OTHER, api_key="") is None
    assert sent(OTHER, api_key=OTHER_KEY) == f"Bearer {OTHER_KEY}"
    assert sent() == f"Bearer {KEY}"


def test_probe_needs_address_and_model(client: TestClient) -> None:
    messages = {
        "base_url": "ModelDock 주소를 입력해 주세요.",
        "model": "모델 이름을 입력해 주세요.",
    }
    assert_invalid(client.post(TEST_URL, json={}), **messages)
    for blank in (None, " "):
        assert_invalid(probe(client, base_url=blank, model=blank), **messages)


@pytest.mark.parametrize(
    ("reply", "code"),
    [
        ({"status_code": 401}, "MODELDOCK_AUTH"),
        ({"status_code": 403}, "MODELDOCK_AUTH"),
        ({"status_code": 404}, "MODELDOCK_NOT_FOUND"),
        ({"status_code": 400}, "MODELDOCK_REJECTED"),
        ({"status_code": 413}, "MODELDOCK_REJECTED"),
        ({"status_code": 422}, "MODELDOCK_REJECTED"),
        ({"status_code": 500}, "MODELDOCK_UNAVAILABLE"),
        ({"status_code": 503}, "MODELDOCK_UNAVAILABLE"),
        ({"status_code": 307, "headers": {"Location": OTHER}}, "MODELDOCK_UNAVAILABLE"),
        ({"status_code": 302, "headers": {"Location": ":https://a]/"}}, "MODELDOCK_UNAVAILABLE"),
        ({"content": b"<html>sensitive</html>", "json": None}, "MODELDOCK_BAD_OUTPUT"),
        ({"content": b"\xff", "json": None}, "MODELDOCK_BAD_OUTPUT"),
        ({"content": b"[" * 200_000, "json": None}, "MODELDOCK_BAD_OUTPUT"),
        ({"json": []}, "MODELDOCK_BAD_OUTPUT"),
        ({"json": {"choices": []}}, "MODELDOCK_BAD_OUTPUT"),
        ({"json": {"choices": [{"message": "x"}]}}, "MODELDOCK_BAD_OUTPUT"),
        ({"json": {"choices": [{"message": {"content": 1}}]}}, "MODELDOCK_BAD_OUTPUT"),
        ({"json": REPLY | {"x": "a" * 1024**2}}, "MODELDOCK_BAD_OUTPUT"),
        # 추론형 모델은 생각하다가 16토큰을 다 쓸 수 있다.
        ({"json": {"choices": [{"message": {"content": None}}]}}, None),
    ],
)
def test_probe_replies(
    client: TestClient, outside: respx.MockRouter, reply: dict[str, Any], code: str | None
) -> None:
    route = mock_reply(outside, **reply)
    response = probe(client, api_key=KEY)
    assert response.status_code == 200
    body = response.json()
    assert (body["ok"], body["error_code"]) == (code is None, code)
    assert body["message"] and "sensitive" not in response.text
    assert route.call_count == 1  # 다시 요청하지 않고, 리디렉션도 따라가지 않는다.


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (httpx.ConnectError("sensitive"), "MODELDOCK_UNAVAILABLE"),
        (httpx.ConnectTimeout("sensitive"), "MODELDOCK_UNAVAILABLE"),
        (httpx.RemoteProtocolError("sensitive"), "MODELDOCK_UNAVAILABLE"),
        (httpx.ReadTimeout("sensitive"), "MODELDOCK_TIMEOUT"),
    ],
)
def test_probe_connection_errors(
    client: TestClient, outside: respx.MockRouter, error: Exception, code: str
) -> None:
    outside.post(f"{BASE}/v1/chat/completions").mock(side_effect=error)
    response = probe(client)
    assert response.json()["error_code"] == code
    assert "sensitive" not in response.text


@pytest.mark.parametrize("host", ["a" * 64, "a" * 64 + ".invalid", "xn--a.invalid", "xn--.invalid"])
def test_unencodable_host_is_unavailable(outside: respx.MockRouter, host: str) -> None:
    """주소 검사를 지나도 정해진 오류로 끝난다. 모의하면 드러나지 않아 실제 연결 코드를 쓴다."""
    outside.route().pass_through()
    result = modeldock.probe(modeldock.Connection(f"https://{host}", "m", None))
    assert result.error_code == "MODELDOCK_UNAVAILABLE"


def test_time_limit_covers_connecting(
    outside: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    """DNS나 응답 없는 IP에서 오래 걸려도 제때 답하고, 늦게 연결되면 아무것도 보내지 않는다."""
    outside.route().pass_through()
    monkeypatch.setattr(modeldock, "PROBE_SECONDS", 0.5)
    connect = socket.create_connection
    with socket.create_server(("127.0.0.1", 0)) as server:
        server.settimeout(10)

        def connect_late(address: tuple[str, int], *args: Any, **kwargs: Any) -> socket.socket:
            if address[0] != "slow":
                return connect(address, *args, **kwargs)
            time.sleep(1.5)
            return connect(server.getsockname(), *args, **kwargs)

        monkeypatch.setattr(socket, "create_connection", connect_late)
        result = modeldock.probe(modeldock.Connection("http://slow", "m", SecretStr(KEY)))
        assert result.error_code == "MODELDOCK_UNAVAILABLE"
        assert 400 <= result.duration_ms < 1_200
        late, _ = server.accept()
        with late:
            late.settimeout(10)
            assert late.recv(1024) == b""


def _trickle_headers(write: Callable[[bytes], Any]) -> None:
    write(b"HTTP/1.1 200 OK\r\n")
    for number in range(100):
        write(b"X-%d: 1\r\n" % number)
        time.sleep(0.1)


def _trickle_body(write: Callable[[bytes], Any]) -> None:
    write(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n" + json.dumps(REPLY).encode())
    for _ in range(100):
        write(b" ")
        time.sleep(0.1)


@pytest.mark.parametrize("answer", [_trickle_headers, _trickle_body])
def test_time_limit_covers_the_whole_request(
    client: TestClient,
    outside: respx.MockRouter,
    monkeypatch: pytest.MonkeyPatch,
    answer: Callable[[Callable[[bytes], Any]], None],
) -> None:
    """조금씩 보내 읽기 제한에 걸리지 않는 서버도 전체 시간이 지나면 끊는다."""

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            self.rfile.read(int(self.headers["Content-Length"]))
            try:
                answer(self.wfile.write)
            except OSError:
                pass  # 앱이 연결을 끊었다.
            self.close_connection = True

        def log_message(self, *_: object) -> None: ...

    monkeypatch.setattr(modeldock, "PROBE_SECONDS", 1)
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"
        outside.post(f"{base}/v1/chat/completions").pass_through()
        try:
            body = probe(client, base_url=base).json()
        finally:
            server.shutdown()
    assert body["error_code"] == "MODELDOCK_TIMEOUT"
    assert 900 <= body["duration_ms"] < 3_000


def test_one_probe_at_a_time(
    client: TestClient, app: FastAPI, session_factory: SessionFactory, outside: respx.MockRouter
) -> None:
    other = add_user(session_factory, "other@example.com", role="admin")
    started, finish = threading.Event(), threading.Event()

    def answer(_: httpx.Request) -> httpx.Response:
        started.set()
        assert finish.wait(10)
        return httpx.Response(200, json=REPLY)

    outside.post(f"{BASE}/v1/chat/completions").mock(side_effect=answer)
    with ThreadPoolExecutor(1) as pool:
        first = pool.submit(probe, client)
        try:
            assert started.wait(10)
            # 기다리는 동안 DB 연결을 잡고 있지 않는다.
            assert app.state.session_factory.kw["bind"].pool.checkedout() == 0
            busy = probe(client_for(app, session_factory, other))
        finally:
            finish.set()
        assert_error(busy, 429, "RATE_LIMITED", {})
        assert busy.headers["retry-after"] == "5"
        assert first.result().json()["ok"]
    assert probe(client).json()["ok"]


def test_probe_rate_limit(
    client: TestClient, app: FastAPI, session_factory: SessionFactory, outside: respx.MockRouter
) -> None:
    route = mock_reply(outside, status_code=503)
    assert probe(client, model="").status_code == 422  # 틀린 입력은 세지 않는다.
    assert [probe(client).status_code for _ in range(10)] == [200] * 10
    limited = probe(client)
    assert_error(limited, 429, "RATE_LIMITED", {})
    assert 0 < int(limited.headers["retry-after"]) <= 60
    assert route.call_count == 10
    other = add_user(session_factory, "other@example.com", role="admin")
    assert probe(client_for(app, session_factory, other)).status_code == 200


# --- 권한과 비밀 값 ---


def test_only_admins(
    app: FastAPI, client: TestClient, session_factory: SessionFactory, outside: respx.MockRouter
) -> None:
    member = client_for(app, session_factory, add_user(session_factory))
    visitor = client_for(app, session_factory, None)
    for viewer, status, code in ((visitor, 401, "UNAUTHENTICATED"), (member, 403, "FORBIDDEN")):
        for response in (
            viewer.get(URL),
            save(viewer, api_key=KEY),
            save(viewer, base_url="x"),  # 입력보다 권한을 먼저 본다.
            probe(viewer, api_key=KEY),
        ):
            assert_error(response, status, code, {})
    assert client.get(URL).json()["modeldock"]["base_url"] is None
    assert not outside.calls


def test_key_never_leaks(
    client: TestClient,
    outside: respx.MockRouter,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    configure_logging()  # capsys가 바꾼 표준 출력에 다시 연결한다.
    mock_reply(outside, json={"error": KEY})
    responses = [
        save(client, api_key=KEY),
        client.get(URL),
        probe(client),
        probe(client, api_key=OTHER_KEY),
        save(client, api_key=f"{KEY} {KEY}"),
        save(client, base_url=f"{BASE}?key={KEY}"),
        client.put(URL, json=KEY),
        client.put(URL, content=json.dumps({"modeldock": {"api_key": KEY}})[:-1]),
    ]
    assert [r.status_code for r in responses] == [200, 200, 200, 200, 422, 422, 422, 422]

    def fail(*_: Any, **__: Any) -> None:
        raise RuntimeError(KEY)

    monkeypatch.setattr(modeldock, "complete", fail)
    responses.append(probe(client))
    monkeypatch.setattr(SecretBox, "encrypt", fail)
    responses.append(save(client, api_key=KEY))
    for response in responses[-2:]:
        assert_error(response, 500, "INTERNAL_ERROR", {})

    captured = capsys.readouterr()
    output = captured.out + captured.err
    assert output.count("RuntimeError") == 2
    assert "modeldock.example.com" not in output
    for text in [output, *(response.text for response in responses)]:
        assert "sensitive" not in text
    assert KEY not in repr(modeldock.Connection(BASE, "m", SecretStr(KEY)))
