"""상태 점검, 오류 형식, 로그, 화면 제공 (API 계약 2.1, 2.4, 2.8, 3.1)."""

import json
import logging
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pydantic import BaseModel, ConfigDict, field_validator
from starlette.types import Message, Receive, Scope, Send

from app.config import Settings
from app.errors import AppError, ErrorCode, FieldError, _validation_error
from app.logs import configure_logging
from app.main import MAX_BODY_BYTES, create_app
from tests.conftest import ORIGIN, make_settings

LogLines = list[dict[str, Any]]


def read_logs(capsys: pytest.CaptureFixture[str]) -> LogLines:
    return [json.loads(line) for line in capsys.readouterr().out.splitlines()]


def assert_error(response: Any, status: int, code: str, fields: dict[str, str]) -> str:
    assert response.status_code == status
    assert response.headers["cache-control"] == "no-store"
    error = response.json()["error"]
    assert response.json().keys() == {"error"}
    assert error.keys() == {"code", "message", "fields", "request_id"}
    assert (error["code"], error["fields"]) == (code, fields)
    assert uuid.UUID(error["request_id"]).version == 7
    message = error["message"]
    assert isinstance(message, str)
    return message


# --- 상태 점검 ---


def test_health_ok(client: TestClient, tmp_path: Path) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert response.headers["cache-control"] == "no-store"
    assert list(tmp_path.iterdir()) == []


def test_health_reports_every_failure_only_in_logs(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    settings = make_settings(
        db_port=1, db_password="sensitive-password", data_dir=tmp_path / "missing"
    )
    with TestClient(create_app(settings)) as client:
        response = client.get("/api/health")
    assert_error(response, 503, "SERVICE_UNAVAILABLE", {})
    output = capsys.readouterr().out
    assert "sensitive" not in output
    logs = [json.loads(line) for line in output.splitlines()]
    failures = {line["check"]: line for line in logs if "check" in line}
    assert failures.keys() == {"database", "volume"}
    assert 2003 in [item.get("code") for item in failures["database"]["exception"]]
    assert failures["volume"]["request_id"] == response.json()["error"]["request_id"]


# --- 오류 형식 ---


class Item(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str
    size: int = 0

    @field_validator("name")
    @classmethod
    def check_name(cls, value: str) -> str:
        if not value:
            raise FieldError("이름을 입력해 주세요.")
        if value == "number":
            int("sensitive-input")  # 라이브러리가 입력값을 넣은 문구를 던지는 경우
        if value == "assert":
            raise AssertionError("sensitive-input")
        return value


@pytest.fixture
def error_client(app: FastAPI) -> Iterator[TestClient]:
    @app.post("/api/test/items")
    def create(item: Item, page: int = 1) -> None: ...

    @app.get("/api/test/items/{item_id}")
    def read(item_id: uuid.UUID) -> None: ...

    @app.get("/api/test/limited")
    def limited() -> None:
        raise AppError(ErrorCode.RATE_LIMITED, "직접 쓴 문구", headers={"Retry-After": "30"})

    @app.get("/api/test/crash")
    def crash() -> None:
        try:
            raise OSError(28, "sensitive-cause")
        except OSError as exc:
            raise RuntimeError("sensitive-error") from exc

    with TestClient(app, headers=ORIGIN) as client:
        yield client


def test_field_errors(error_client: TestClient) -> None:
    body = {"name": "", "size": "sensitive", "role": "admin"}
    response = error_client.post("/api/test/items?page=x", json=body)
    message = assert_error(
        response,
        422,
        "VALIDATION_ERROR",
        {
            "page": "입력값이 올바르지 않습니다.",
            "name": "이름을 입력해 주세요.",
            "size": "입력값이 올바르지 않습니다.",
            "role": "허용되지 않는 항목입니다.",
        },
    )
    assert message == "입력한 내용을 확인해 주세요."
    assert "sensitive" not in response.text


@pytest.mark.parametrize("name", ["number", "assert"])
def test_only_our_messages_are_shown(error_client: TestClient, name: str) -> None:
    response = error_client.post("/api/test/items", json={"name": name})
    assert_error(response, 422, "VALIDATION_ERROR", {"name": "입력값이 올바르지 않습니다."})
    assert "sensitive" not in response.text


def test_missing_field(error_client: TestClient) -> None:
    response = error_client.post("/api/test/items", json={})
    assert_error(response, 422, "VALIDATION_ERROR", {"name": "필수 항목입니다."})


@pytest.mark.parametrize("content", [b"{broken", b"", b"\xff\xfe", b"[1]"])
def test_unreadable_body(error_client: TestClient, content: bytes) -> None:
    response = error_client.post(
        "/api/test/items", content=content, headers={"Content-Type": "application/json"}
    )
    assert_error(response, 422, "VALIDATION_ERROR", {})


def test_invalid_id_is_not_found(error_client: TestClient) -> None:
    assert_error(error_client.get("/api/test/items/not-a-uuid"), 404, "NOT_FOUND", {})


def test_app_error_message_and_headers(error_client: TestClient) -> None:
    response = error_client.get("/api/test/limited")
    assert assert_error(response, 429, "RATE_LIMITED", {}) == "직접 쓴 문구"
    assert response.headers["retry-after"] == "30"


def test_unknown_api_path_and_method(client: TestClient) -> None:
    assert_error(client.get("/api/nope"), 404, "NOT_FOUND", {})
    assert_error(client.get("/api/health/"), 404, "NOT_FOUND", {})
    response = client.post("/api/health")
    assert_error(response, 405, "METHOD_NOT_ALLOWED", {})
    assert response.headers["allow"] == "GET"


def test_unhandled_error(error_client: TestClient, capsys: pytest.CaptureFixture[str]) -> None:
    configure_logging()  # capsys가 바꾼 표준 출력에 다시 연결한다
    response = error_client.get("/api/test/crash?token=sensitive-query")
    message = assert_error(response, 500, "INTERNAL_ERROR", {})
    assert message == "서버에서 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요."

    output = capsys.readouterr().out
    assert "sensitive" not in output
    crash, access = [json.loads(line) for line in output.splitlines()][-2:]
    assert crash["level"] == "ERROR"
    assert [item["type"] for item in crash["exception"]] == [
        "builtins.RuntimeError",
        "builtins.OSError",
    ]
    assert crash["exception"][1]["code"] == 28
    assert any(line.endswith(" crash") for line in crash["exception"][0]["stack"])
    assert (access["path"], access["status"]) == ("/api/test/crash", 500)
    request_id = response.json()["error"]["request_id"]
    assert crash["request_id"] == access["request_id"] == request_id


# --- 본문 크기 ---


@pytest.fixture
def upload_client(error_client: TestClient, app: FastAPI) -> TestClient:
    @app.put("/api/test/upload")
    async def upload(request: Request) -> int:
        request.state.max_body_bytes = 2 * MAX_BODY_BYTES
        return sum([len(chunk) async for chunk in request.stream()])

    return error_client


def test_body_size_limit(error_client: TestClient) -> None:
    body = b'{"name": "a"}'
    headers = {"Content-Type": "application/json"}
    exact = body.ljust(MAX_BODY_BYTES)
    assert error_client.post("/api/test/items", content=exact, headers=headers).status_code == 200

    response = error_client.post("/api/test/items", content=exact + b" ", headers=headers)
    assert_error(response, 422, "VALIDATION_ERROR", {})


def test_body_size_limit_stops_reading_without_content_length(error_client: TestClient) -> None:
    sent = 0

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        async def endless() -> Message:
            nonlocal sent
            sent += 1
            return {"type": "http.request", "body": b" " * 1024, "more_body": True}

        await error_client.app(scope, endless, send)

    response = TestClient(app, headers=ORIGIN).post(
        "/api/test/items", content=b"", headers={"Content-Type": "application/json"}
    )
    assert_error(response, 422, "VALIDATION_ERROR", {})
    assert sent == MAX_BODY_BYTES // 1024 + 1


def test_upload_can_raise_body_limit(upload_client: TestClient) -> None:
    size = 2 * MAX_BODY_BYTES
    response = upload_client.put("/api/test/upload", content=b"x" * size)
    assert (response.status_code, response.json()) == (200, size)
    response = upload_client.put("/api/test/upload", content=b"x" * (size + 1))
    assert_error(response, 422, "VALIDATION_ERROR", {})


def test_deeply_nested_body(error_client: TestClient) -> None:
    response = error_client.post(
        "/api/test/items",
        content=b"[" * MAX_BODY_BYTES,
        headers={"Content-Type": "application/json"},
    )
    assert_error(response, 422, "VALIDATION_ERROR", {})


# --- 로그 ---


def test_access_log(client: TestClient, capsys: pytest.CaptureFixture[str]) -> None:
    configure_logging()  # capsys가 바꾼 표준 출력에 다시 연결한다
    client.get("/api/health?token=sensitive", headers={"Cookie": "session=sensitive"})
    lines = [line for line in read_logs(capsys) if line["logger"] == "app.main"]
    assert len(lines) == 1
    line = lines[0]
    assert line["message"] == "request"
    assert (line["method"], line["path"], line["status"]) == ("GET", "/api/health", 200)
    assert line["duration_ms"] >= 0
    assert line["time"].endswith("Z")
    assert "sensitive" not in json.dumps(line)


def test_only_listed_extras_are_logged(capsys: pytest.CaptureFixture[str]) -> None:
    configure_logging()
    logging.getLogger("test").info("작업", extra={"job_id": "j1", "password": "sensitive"})
    line = read_logs(capsys)[0]
    assert (line["message"], line["job_id"]) == ("작업", "j1")
    assert "password" not in line


# --- 화면 제공 ---

# TRD 11장의 값. 코드의 상수를 가져다 비교하면 함께 약해져도 통과한다.
TRD_CSP = (
    "default-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; "
    "form-action 'self'; frame-ancestors 'none'"
)


@pytest.fixture
def spa_client(settings: Settings, tmp_path: Path) -> Iterator[TestClient]:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<p>portal</p>", encoding="utf-8")
    (dist / "assets" / "app.js").write_text("1", encoding="utf-8")
    (tmp_path / "secret.txt").write_text("sensitive", encoding="utf-8")
    with TestClient(create_app(settings, frontend_dist=dist), headers=ORIGIN) as client:
        yield client


@pytest.mark.parametrize(
    "path",
    ["/", "/login", "/my/settings", "/assets", "/assets/none.js", "/docs", "/openapi.json"],
)
def test_unknown_paths_get_index(spa_client: TestClient, path: str) -> None:
    response = spa_client.get(path, headers={"Accept": "*/*"})
    assert response.status_code == 200
    assert response.text == "<p>portal</p>"
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["content-security-policy"] == TRD_CSP
    assert response.headers["cache-control"] == "no-cache"
    assert spa_client.head(path).status_code == 200


@pytest.mark.parametrize(
    "path",
    ["/a%3Cb", "/a%7Cb", "/a%3Ab", "/a%00b", "/%ff", "/NUL", "/" + "a" * 5000, "/a" * 5000],
    ids=["lt", "pipe", "colon", "null", "invalid-utf8", "device", "long-name", "deep"],
)
def test_odd_paths_get_index(spa_client: TestClient, path: str) -> None:
    response = spa_client.get(path)
    assert response.status_code == 200
    assert response.text == "<p>portal</p>"


def test_build_files(spa_client: TestClient) -> None:
    response = spa_client.get("/assets/app.js")
    assert response.text == "1"
    assert "javascript" in response.headers["content-type"]


@pytest.mark.parametrize("path", ["/../secret.txt", "/%2e%2e/secret.txt", "/..%5csecret.txt"])
def test_files_outside_build_are_not_served(spa_client: TestClient, path: str) -> None:
    assert "sensitive" not in spa_client.get(path).text


def test_api_paths_are_not_replaced_by_index(spa_client: TestClient) -> None:
    assert spa_client.get("/api/health").json() == {"status": "ok"}
    assert_error(spa_client.get("/api/nope"), 404, "NOT_FOUND", {})
    assert_error(spa_client.post("/api/nope"), 404, "NOT_FOUND", {})
    assert_error(spa_client.post("/api/health"), 405, "METHOD_NOT_ALLOWED", {})
    response = spa_client.post("/login")
    assert response.status_code == 405
    assert response.json()["error"]["code"] == "METHOD_NOT_ALLOWED"


def test_docs_only_in_development(client: TestClient, tmp_path: Path) -> None:
    assert client.get("/openapi.json").status_code == 404
    # 시험용이 아닌 기본 이름의 DB를 쓰므로 개발용 작업을 건드리지 않게 한다.
    app = create_app(make_settings(cookie_secure=False), frontend_dist=tmp_path, run_imports=False)
    with TestClient(app, headers=ORIGIN) as dev_client:
        assert "/api/health" in dev_client.get("/openapi.json").json()["paths"]
        assert dev_client.get("/docs").status_code == 200


def test_docs_are_closed_over_plain_http(tmp_path: Path) -> None:
    settings = make_settings(
        public_origin="http://192.0.2.10:8443", cookie_secure=False, caddy_tls="off"
    )
    client = TestClient(create_app(settings, frontend_dist=tmp_path, run_imports=False))
    assert client.get("/openapi.json").status_code == 404
    assert client.get("/docs").status_code == 404


def test_long_unknown_field_name_is_not_echoed() -> None:
    errors = [{"type": "extra_forbidden", "loc": ("body", "ghp_" + "a" * 36)}]

    assert _validation_error(errors).fields == {}
