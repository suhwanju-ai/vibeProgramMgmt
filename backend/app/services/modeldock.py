"""ModelDock(OpenAI 호환 서버) 호출 (TRD 7.4, 3단계 계약 3.5, 8장).

외부 응답의 본문과 라이브러리의 오류 문구는 밖으로 내보내지 않는다. 오류의 종류만 알린다.
"""

import json
import threading
import time
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Literal

import httpx
from pydantic import SecretStr

from app.errors import AppError, ErrorCode
from app.services.outbound import OvertimeError, Trace, run_within

type ModelDockCode = Literal[
    "MODELDOCK_AUTH",
    "MODELDOCK_NOT_FOUND",
    "MODELDOCK_REJECTED",
    "MODELDOCK_TIMEOUT",
    "MODELDOCK_UNAVAILABLE",
    "MODELDOCK_BAD_OUTPUT",
]

CONNECT_SECONDS = 10
MAX_RESPONSE_BYTES = 1024 * 1024
PROBE_SECONDS = 30
PROBE_BUSY_SECONDS = 5
_probe_slot = threading.Lock()


class ModelDockError(Exception):
    def __init__(self, code: ModelDockCode) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Connection:
    """함께 읽은 주소, 모델, 키. 따로 읽으면 이전 키가 새 주소로 갈 수 있다."""

    base_url: str
    model: str
    api_key: SecretStr | None = field(repr=False)


def complete(
    connection: Connection,
    messages: Sequence[dict[str, str]],
    *,
    max_tokens: int,
    timeout_seconds: float,
) -> dict[str, Any]:
    """한 번 요청하고 첫 `choices` 항목을 준다. 실패하면 `ModelDockError`를 던진다.

    `message.content`는 문자열이거나 null이다. 오래 걸리므로 DB 연결을 돌려준 뒤에 부른다.
    `timeout_seconds`는 DNS 조회와 연결을 포함한 전체 시간이다.
    """
    body = {
        "model": connection.model,
        "temperature": 0.2,
        "max_tokens": max_tokens,
        "stream": False,
        "messages": list(messages),
    }
    try:
        content = run_within(
            timeout_seconds,
            lambda trace: _send(connection, body, timeout_seconds, trace),
            name="modeldock",
        )
    except OvertimeError as exc:
        raise ModelDockError(
            "MODELDOCK_TIMEOUT" if exc.connected else "MODELDOCK_UNAVAILABLE"
        ) from None
    return _first_choice(content)


def _send(
    connection: Connection, body: dict[str, Any], timeout_seconds: float, trace: Trace
) -> bytes:
    headers = {"Accept-Encoding": "identity", "User-Agent": "program-portal"}
    if connection.api_key:
        headers["Authorization"] = f"Bearer {connection.api_key.get_secret_value()}"
    timeout = httpx.Timeout(timeout_seconds, connect=min(CONNECT_SECONDS, timeout_seconds))
    try:
        # 환경의 프록시와 netrc를 쓰면 키가 다른 곳으로 가거나 바뀔 수 있다.
        with (
            httpx.Client(trust_env=False, follow_redirects=False, timeout=timeout) as client,
            client.stream(
                "POST",
                f"{connection.base_url}/v1/chat/completions",
                headers=headers,
                json=body,
                extensions={"trace": trace},
            ) as response,
        ):
            _check_status(response.status_code)
            return _read(response)
    except httpx.ConnectTimeout:
        raise ModelDockError("MODELDOCK_UNAVAILABLE") from None
    except httpx.TimeoutException:
        raise ModelDockError("MODELDOCK_TIMEOUT") from None
    # 깨진 호스트 이름이나 Location은 httpx와 소켓이 ValueError를 그대로 던진다.
    except httpx.HTTPError, httpx.InvalidURL, ValueError:
        raise ModelDockError("MODELDOCK_UNAVAILABLE") from None


def _check_status(status: int) -> None:
    if status in (401, 403):
        raise ModelDockError("MODELDOCK_AUTH")
    if status == 404:
        raise ModelDockError("MODELDOCK_NOT_FOUND")
    if 400 <= status < 500:
        raise ModelDockError("MODELDOCK_REJECTED")
    if not 200 <= status < 300:
        raise ModelDockError("MODELDOCK_UNAVAILABLE")


def _read(response: httpx.Response) -> bytes:
    """압축을 풀지 않는다. 압축한 응답은 JSON이 아니므로 형식 오류가 된다."""
    content = bytearray()
    for chunk in response.iter_raw():
        content += chunk
        if len(content) > MAX_RESPONSE_BYTES:
            raise ModelDockError("MODELDOCK_BAD_OUTPUT")
    return bytes(content)


def _first_choice(content: bytes) -> dict[str, Any]:
    try:
        choice = json.loads(content)["choices"][0]
        text = choice["message"]["content"]
    except ValueError, LookupError, TypeError, RecursionError:
        raise ModelDockError("MODELDOCK_BAD_OUTPUT") from None
    if not isinstance(choice, dict) or not isinstance(text, str | None):
        raise ModelDockError("MODELDOCK_BAD_OUTPUT")
    return choice


# --- 연결 시험 ---


@contextmanager
def probe_slot() -> Iterator[None]:
    """연결 시험은 서버 전체에서 한 번에 하나만 한다."""
    if not _probe_slot.acquire(blocking=False):
        raise AppError(ErrorCode.RATE_LIMITED, headers={"Retry-After": str(PROBE_BUSY_SECONDS)})
    try:
        yield
    finally:
        _probe_slot.release()


@dataclass(frozen=True)
class ProbeResult:
    duration_ms: int
    error_code: ModelDockCode | None = None


def probe(connection: Connection) -> ProbeResult:
    """짧은 질문을 한 번 보낸다. 답의 형식만 확인하고 내용은 보지 않는다."""
    started = time.perf_counter()
    code: ModelDockCode | None = None
    try:
        complete(
            connection,
            [{"role": "user", "content": "'확인'이라고만 답해 주세요."}],
            max_tokens=16,
            timeout_seconds=PROBE_SECONDS,
        )
    except ModelDockError as exc:
        code = exc.code
    return ProbeResult(round((time.perf_counter() - started) * 1000), code)
