"""JSON 로그 (TRD 12.4).

예외 문구에는 입력값이나 비밀 값이 섞일 수 있어 남기지 않는다. 예외의 종류, 숫자 오류 번호
(MariaDB 오류 번호, errno), 코드 위치만 남긴다.
"""

import json
import logging
import sys
import traceback
from contextvars import ContextVar
from datetime import UTC, datetime
from types import TracebackType
from typing import Any

request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)

# extra로 넘긴 값 중 여기 있는 이름만 남긴다.
EXTRA_FIELDS = (
    "method",
    "path",
    "status",
    "duration_ms",
    "user_id",
    "job_id",
    "program_id",
    "error_code",
    "check",
)


def _describe_exception(exc: BaseException | None) -> list[dict[str, Any]]:
    """바깥 예외부터 원인 예외까지 차례로 적는다."""
    chain: list[dict[str, Any]] = []
    while exc is not None and len(chain) < 5:
        item: dict[str, Any] = {"type": f"{type(exc).__module__}.{type(exc).__qualname__}"}
        if exc.args and type(exc.args[0]) is int:
            item["code"] = exc.args[0]
        item["stack"] = _describe_stack(exc.__traceback__)
        chain.append(item)
        exc = exc.__cause__ or (None if exc.__suppress_context__ else exc.__context__)
    return chain


def _describe_stack(tb: TracebackType | None) -> list[str]:
    return [f"{f.filename}:{f.lineno} {f.name}" for f in traceback.extract_tb(tb)]


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        time = datetime.fromtimestamp(record.created, UTC)
        entry: dict[str, Any] = {
            "time": time.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        if request_id := request_id_var.get():
            entry["request_id"] = request_id
        for name in EXTRA_FIELDS:
            if (value := getattr(record, name, None)) is not None:
                entry[name] = value
        if record.exc_info:
            entry["exception"] = _describe_exception(record.exc_info[1])
        return json.dumps(entry, default=str)


def configure_logging() -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(logging.INFO)

    # Uvicorn이 붙인 처리기를 떼고 같은 형식으로 모은다. 접속 기록은 미들웨어가 직접 남긴다.
    for name in ("uvicorn", "uvicorn.error"):
        logger = logging.getLogger(name)
        logger.handlers = []
        logger.propagate = True
    logging.getLogger("uvicorn.access").disabled = True
    # HTTP 클라이언트는 INFO에서 전체 주소를 남긴다. 비공개 저장소 이름이 섞이지 않게 끈다.
    for name in ("httpx", "httpx2"):
        logging.getLogger(name).setLevel(logging.WARNING)
