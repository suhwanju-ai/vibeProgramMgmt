"""오류 코드와 응답 형식 (API 계약 2.4)."""

from collections.abc import Mapping, Sequence
from enum import Enum, unique
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from app.logs import request_id_var


@unique
class ErrorCode(Enum):
    """이름이 응답의 `code`이고, 값은 (HTTP 상태, 기본 문구)다.

    값이 같으면 별칭이 되어 다른 `code`가 나가므로 `@unique`로 막는다.
    """

    GITHUB_URL_INVALID = 400, "GitHub 저장소 주소를 확인해 주세요."
    RESET_TOKEN_INVALID = 400, "링크가 만료되었거나 이미 사용되었습니다. 다시 요청해 주세요."
    UNAUTHENTICATED = 401, "로그인이 필요합니다."
    INVALID_CREDENTIALS = 401, "이메일 또는 비밀번호가 올바르지 않습니다."
    ORIGIN_MISMATCH = 403, "허용되지 않은 주소에서 보낸 요청입니다."
    FORBIDDEN = 403, "이 작업을 할 권한이 없습니다."
    ACCOUNT_PENDING = 403, "관리자 승인을 기다리고 있습니다."
    ACCOUNT_SUSPENDED = 403, "정지된 계정입니다. 관리자에게 문의해 주세요."
    NOT_FOUND = 404, "요청한 내용을 찾을 수 없습니다."
    METHOD_NOT_ALLOWED = 405, "지원하지 않는 요청입니다."
    EDIT_CONFLICT = (
        409,
        "그 사이에 내용이 바뀌었습니다. 새로 불러온 뒤 다시 수정해 주세요.",
    )
    DUPLICATE_GITHUB_URL = 409, "같은 GitHub 주소로 등록한 프로그램이 있습니다."
    IMPORT_IN_PROGRESS = (
        409,
        "이미 진행 중인 자동 정리가 있습니다. 끝난 뒤 다시 시도해 주세요.",
    )
    IMPORT_NOT_AWAITING_CONSENT = (
        409,
        "이 작업은 이미 끝났거나 취소되었습니다. 자동 정리를 다시 시작해 주세요.",
    )
    PRIVATE_SOURCE_CONFIRM_REQUIRED = (
        409,
        "비공개 저장소의 내용으로 만든 프로그램입니다. "
        "공개하면 저장소 주소와 정리한 내용을 다른 사람도 볼 수 있습니다.",
    )
    FILE_COUNT_EXCEEDED = 409, "파일을 더 올릴 수 없습니다."
    LAST_ADMIN = 409, "마지막 관리자는 정지할 수 없습니다."
    MAIL_CONFIGURED = 409, "메일 서버가 있어 재설정 링크를 직접 만들 수 없습니다."
    FILE_TOO_LARGE = 413, "파일이 너무 큽니다."
    QUOTA_EXCEEDED = 413, "저장 공간이 부족합니다. 쓰지 않는 파일을 지운 뒤 다시 올려 주세요."
    FILE_TYPE_NOT_ALLOWED = 415, "올릴 수 없는 파일 형식입니다."
    VALIDATION_ERROR = 422, "입력한 내용을 확인해 주세요."
    IMPORT_DAILY_LIMIT = (
        429,
        "오늘 남은 자동 정리 횟수가 0회입니다. 내일 다시 하거나 직접 입력해 등록해 주세요.",
    )
    RATE_LIMITED = 429, "요청이 많습니다. 잠시 뒤 다시 시도해 주세요."
    INTERNAL_ERROR = 500, "서버에서 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요."
    SERVICE_UNAVAILABLE = 503, "서비스를 잠시 사용할 수 없습니다. 잠시 뒤 다시 시도해 주세요."

    @property
    def status(self) -> int:
        return self.value[0]

    @property
    def message(self) -> str:
        return self.value[1]


class AppError(Exception):
    """정해진 오류 형식으로 답할 때 던진다."""

    def __init__(
        self,
        code: ErrorCode,
        message: str | None = None,
        *,
        fields: Mapping[str, str] | None = None,
        details: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> None:
        super().__init__(code.name)
        self.code = code
        self.message = message or code.message
        self.fields = dict(fields or {})
        self.details = details  # 있을 때만 응답에 넣는다.
        self.headers = headers


class FieldError(ValueError):
    """입력 모델의 검사 함수가 던지는 예외. 문구가 응답의 `fields`에 그대로 나간다.

    직접 쓴 문구만 넣고 입력값은 넣지 않는다. 다른 `ValueError`는 일반 문구로 바뀐다.
    """


def error_response(error: AppError) -> JSONResponse:
    body: dict[str, Any] = {
        "code": error.code.name,
        "message": error.message,
        "fields": error.fields,
        "request_id": request_id_var.get(),
    }
    if error.details is not None:
        body["details"] = error.details
    return JSONResponse({"error": body}, status_code=error.code.status, headers=error.headers)


def field_message(error: Mapping[str, Any]) -> str:
    # 라이브러리가 던진 오류 문구에는 입력값이 섞일 수 있어 직접 쓴 문구만 내보낸다.
    cause = error.get("ctx", {}).get("error")
    if isinstance(cause, FieldError):
        return str(cause)
    if error["type"] == "missing":
        return "필수 항목입니다."
    if error["type"] == "extra_forbidden":
        return "허용되지 않는 항목입니다."
    return "입력값이 올바르지 않습니다."


# 모르는 항목의 이름은 보낸 사람이 정한다. 토큰(40자 이상)이 이름으로 오면 되돌려 주지 않는다.
MAX_UNKNOWN_FIELD_NAME = 32
# 안쪽 항목의 이름으로 답하는 묶음 (3단계 계약 3.2). 항목 이름은 두 묶음에서 겹치지 않는다.
FIELD_GROUPS = ("modeldock", "limits")


def _validation_error(errors: Sequence[Mapping[str, Any]]) -> AppError:
    # 경로의 ID 형식이 틀리면 없는 대상과 같게 답한다 [K-10].
    if any(error["loc"][0] == "path" for error in errors):
        return AppError(ErrorCode.NOT_FOUND)
    fields: dict[str, str] = {}
    for error in errors:
        loc = error["loc"]
        if len(loc) > 2 and loc[1] in FIELD_GROUPS:
            loc = loc[1:]
        # 깨진 JSON의 loc에는 항목 이름 대신 글자 위치(숫자)가 온다.
        if len(loc) > 1 and isinstance(loc[1], str):
            if error["type"] == "extra_forbidden" and len(loc[1]) > MAX_UNKNOWN_FIELD_NAME:
                continue
            fields.setdefault(loc[1], field_message(error))
    return AppError(ErrorCode.VALIDATION_ERROR, fields=fields)


def _from_http_exception(exc: HTTPException) -> AppError:
    if exc.status_code == 404:
        code = ErrorCode.NOT_FOUND
    elif exc.status_code == 405:
        code = ErrorCode.METHOD_NOT_ALLOWED
    elif exc.status_code < 500:
        code = ErrorCode.VALIDATION_ERROR  # 예: 읽을 수 없는 본문
    else:
        code = ErrorCode.INTERNAL_ERROR
    return AppError(code, headers=exc.headers)


def register_error_handlers(app: FastAPI) -> None:
    """처리하지 못한 예외(500)는 main.RequestMiddleware가 맡는다."""

    @app.exception_handler(AppError)
    async def on_app_error(request: Request, exc: AppError) -> JSONResponse:
        return error_response(exc)

    @app.exception_handler(RequestValidationError)
    async def on_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        return error_response(_validation_error(exc.errors()))

    @app.exception_handler(HTTPException)
    async def on_http_exception(request: Request, exc: HTTPException) -> JSONResponse:
        return error_response(_from_http_exception(exc))
