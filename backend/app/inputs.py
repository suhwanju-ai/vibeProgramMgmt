"""입력 규칙 (1단계 API 계약 2.1, 2.7과 2단계 3.3~3.5, 3.8)."""

import re
import unicodedata
import uuid
from collections.abc import Callable
from typing import Annotated, Any, Literal, get_args
from urllib.parse import urlsplit

from fastapi import Query
from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, SecretStr

from app.errors import FieldError
from app.models import ProgramStatus, ProgramType

EMAIL_PATTERN = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")
GITHUB_TOKEN_PATTERN = re.compile(r"[\x21-\x7E]{20,512}")
# 유니코드 분류로는 글자나 기호지만 보이지 않는 문자: 한글 채움 문자, 빈 점자, 변형 선택자 등
BLANK_PATTERN = re.compile(
    "[\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\ufe00-\ufe0f\uffa0\U000e0100-\U000e01ef]"
)


class RequestModel(BaseModel):
    """요청 본문. 정의하지 않은 항목은 받지 않는다."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


def not_sent() -> Any:
    """생략한 항목의 `default_factory`. 보낸 `null`은 거절되므로 None이면 생략한 것이다."""
    return None


def _nfc(value: str, limit: int) -> str:
    """NFC로 맞추고 글자 수를 확인한다. 정규식처럼 느릴 수 있는 처리는 이 뒤에 한다."""
    too_long = FieldError(f"{limit:,}자까지 입력할 수 있습니다.")
    # NFC는 길이를 1/4보다 더 줄이지 못하므로, 4배를 넘으면 바꿔 보지 않아도 한도를 넘는다.
    if len(value) > limit * 4:
        raise too_long
    # 짝이 없는 서로게이트(JSON의 "\ud800")는 UTF-8로 바꿀 수 없어 해시와 저장이 실패한다.
    if any("\ud800" <= char <= "\udfff" for char in value):
        raise FieldError("입력값이 올바르지 않습니다.")
    value = unicodedata.normalize("NFC", value)
    if len(value) > limit:
        raise too_long
    return value


def _is_control(char: str) -> bool:
    """제어 문자, 서식 문자(폭 없는 공백, 글자 방향 등), 줄 구분 문자."""
    return unicodedata.category(char) in ("Cc", "Cf", "Zl", "Zp")


def _is_invisible(char: str) -> bool:
    return char.isspace() or _is_control(char) or BLANK_PATTERN.match(char) is not None


def _check_email(value: str) -> str:
    # 소문자로 바꾸면 길이가 달라질 수 있어 먼저 바꾼다.
    value = _nfc(value.strip().lower(), 254)
    if all(map(_is_invisible, value)):
        raise FieldError("이메일을 입력해 주세요.")
    if any(map(_is_invisible, value)) or not EMAIL_PATTERN.fullmatch(value):
        raise FieldError("이메일 형식이 올바르지 않습니다.")
    return value


def _check_new_password(value: str) -> str:
    value = _nfc(value, 128)  # 공백은 비밀번호의 일부라 없애지 않는다 [K-5].
    if not value:
        raise FieldError("비밀번호를 입력해 주세요.")
    if len(value) < 10:
        raise FieldError("10자 이상 입력해 주세요.")
    return value


def _check_login_password(value: str) -> str:
    # 가입 규칙이 바뀌어도 기존 회원이 로그인할 수 있게 10자 규칙은 검사하지 않는다.
    value = _nfc(value, 128)
    if not value:
        raise FieldError("비밀번호를 입력해 주세요.")
    return value


def check_name(value: str, limit: int, message: str = "이름을 입력해 주세요.") -> str:
    value = _nfc(value.strip(), limit)
    # 비어 보이거나 다른 이름처럼 보이게 할 수 있는 이름을 막는다.
    if all(map(_is_invisible, value)) or any(map(_is_control, value)):
        raise FieldError(message)
    return value


def _check_reset_token(value: str) -> str:
    # 모양이 달라도 여기서 거르지 않는다. 틀린 토큰은 모두 RESET_TOKEN_INVALID로 답한다.
    value = _nfc(value.strip(), 512)
    if not value:
        raise FieldError("필수 항목입니다.")
    return value


def _check_github_token(secret: SecretStr) -> SecretStr:
    # ASCII만 받으므로 NFC로 맞출 것이 없다.
    value = secret.get_secret_value().strip()
    if not value:
        raise FieldError("토큰을 입력해 주세요.")
    if not GITHUB_TOKEN_PATTERN.fullmatch(value):
        raise FieldError("토큰 형식이 올바르지 않습니다. 공백 없이 전체를 붙여 넣어 주세요.")
    return SecretStr(value)


Email = Annotated[str, AfterValidator(_check_email)]
NewPassword = Annotated[str, AfterValidator(_check_new_password)]
LoginPassword = Annotated[str, AfterValidator(_check_login_password)]
UserName = Annotated[str, AfterValidator(lambda value: check_name(value, 50))]
ResetToken = Annotated[str, AfterValidator(_check_reset_token)]
GithubTokenText = Annotated[SecretStr, AfterValidator(_check_github_token)]

# --- 프로그램 (2단계 계약 3.3~3.5, 3.8) ---

LINE_BREAK = re.compile("[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]")
# 브라우저가 호스트를 다르게 읽을 수 있는 문자. "@"는 사용자 이름이나 비밀번호가 든 주소다.
BAD_AUTHORITY = re.compile(r"[@\\\"<>^`{|}%]")
URL_MESSAGE = "http:// 또는 https://로 시작하는 주소를 입력해 주세요."
NO_CATEGORY = "없는 분류입니다. 다시 골라 주세요."


def _one_line(value: str, limit: int) -> str:
    value = _nfc(value.strip(), limit)
    if LINE_BREAK.search(value):
        raise FieldError("한 줄로 입력해 주세요.")
    return value


def _check_summary(value: str) -> str:
    value = _one_line(value, 120)
    if all(map(_is_invisible, value)):
        raise FieldError("한 줄 소개를 입력해 주세요.")
    return value


def _null_as_empty(value: Any) -> Any:
    """필수 문자열의 `null`은 빈 값과 같은 문구로 답한다."""
    return "" if value is None else value


def _blank_as_null(value: Any) -> Any:
    """`null`이 될 수 있는 문자열은 빈 값을 `null`로 저장한다."""
    return None if isinstance(value, str) and not value.strip() else value


def _choice(allowed: Any, message: str) -> BeforeValidator:
    def check(value: Any) -> Any:
        if value not in get_args(allowed):
            raise FieldError(message)
        return value

    return BeforeValidator(check)


def _check_url(value: str | None) -> str | None:
    if value is None:
        return None
    try:
        value = _nfc(value.strip(), 2048)
        parts = urlsplit(value)
        _ = parts.port  # 틀린 포트면 ValueError
    except ValueError:
        raise FieldError(URL_MESSAGE) from None
    if (
        parts.scheme not in ("http", "https")
        or not parts.hostname
        or BAD_AUTHORITY.search(parts.netloc)
        or any(map(_is_invisible, value))
    ):
        raise FieldError(URL_MESSAGE)
    return value


def _check_category_id(value: Any) -> Any:
    value = _blank_as_null(value)
    if isinstance(value, str):
        try:
            return uuid.UUID(value.strip())
        except ValueError:
            raise FieldError(NO_CATEGORY) from None
    return value


def _check_items(
    limit: int, max_length: int, too_many: str, *, merge: bool = False
) -> BeforeValidator:
    """문자열 배열. 첫 오류에서 멈춰, 항목이 아주 많은 본문도 끝까지 검사하지 않는다.

    `merge`(태그)는 대소문자만 다른 항목을 먼저 온 표기로 합친 뒤 개수를 센다. 태그는 여러 회원이
    함께 쓰므로, 같아 보이는 다른 표기가 저장되지 않게 제어 문자와 보이지 않는 문자도 거절한다.
    """

    def check(value: Any) -> Any:
        if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
            raise FieldError("입력값이 올바르지 않습니다.")
        items: list[str] = []
        seen: set[str] = set()
        for raw in value:
            item = _one_line(raw, max_length)
            if all(map(_is_invisible, item)):
                raise FieldError("빈 항목은 넣을 수 없습니다.")
            if merge:
                if any(map(_is_control, item)) or BLANK_PATTERN.search(item):
                    raise FieldError("입력값이 올바르지 않습니다.")
                if item.casefold() in seen:
                    continue
                seen.add(item.casefold())
            items.append(item)
            if len(items) > limit:
                raise FieldError(too_many)
        return items

    return BeforeValidator(check)


def _unique[T](values: list[T]) -> list[T]:
    return list(dict.fromkeys(values))


def _text(limit: int) -> Callable[[str], str]:
    return lambda value: _nfc(value.strip(), limit)


ProgramName = Annotated[
    str, BeforeValidator(_null_as_empty), AfterValidator(lambda value: check_name(value, 100))
]
ProgramTypeChoice = Annotated[ProgramType, _choice(ProgramType, "종류를 골라 주세요.")]
ProgramSummary = Annotated[str, BeforeValidator(_null_as_empty), AfterValidator(_check_summary)]
ProgramStatusChoice = Annotated[ProgramStatus, _choice(ProgramStatus, "상태를 골라 주세요.")]
CategoryId = Annotated[uuid.UUID | None, BeforeValidator(_check_category_id)]
Markdown = Annotated[str, AfterValidator(_text(10_000))]
Features = Annotated[list[str], _check_items(20, 200, "20개까지 입력할 수 있습니다.")]
TechStack = Annotated[list[str], _check_items(30, 50, "기술 스택은 30개까지 넣을 수 있습니다.")]
Tags = Annotated[list[str], _check_items(10, 30, "태그는 10개까지 넣을 수 있습니다.", merge=True)]
Version = Annotated[
    Annotated[str, AfterValidator(_text(50))] | None, BeforeValidator(_blank_as_null)
]
WebUrl = Annotated[str | None, BeforeValidator(_blank_as_null), AfterValidator(_check_url)]
SupportedOs = Annotated[
    list[Literal["windows", "macos", "linux", "android", "ios"]], AfterValidator(_unique)
]
# 형식은 다른 입력 오류가 없을 때 서비스가 검사한다. 422가 GITHUB_URL_INVALID보다 먼저다.
GithubUrlText = Annotated[str | None, BeforeValidator(_blank_as_null)]


class StoreUrls(RequestModel):
    google_play: WebUrl = None
    app_store: WebUrl = None
    other: WebUrl = None


def _check_file_name(value: str) -> str:
    """경로를 떼고 마지막 이름만 남긴다. 저장할 때 경로로 쓰지 않고 내려받을 이름으로만 쓴다."""
    value = re.split(r"[/\\]", value)[-1]
    # 확장자를 속이는 글자 방향 문자 등을 없앤다.
    value = _nfc("".join(char for char in value if not _is_control(char)).strip(), 255)
    if all(map(_is_invisible, value)):
        raise FieldError("입력값이 올바르지 않습니다.")
    return value


FileName = Annotated[str, AfterValidator(_check_file_name)]

# --- 분류 (2단계 계약 7.2) ---


def _check_sort_order(value: Any) -> Any:
    if value is None:
        raise FieldError("순서를 입력해 주세요.")
    # 글자로 온 숫자와 참·거짓은 정수로 바꾸지 않고 거절한다.
    if type(value) is not int or not 0 <= value <= MAX_SORT_ORDER:
        raise FieldError(f"0~{MAX_SORT_ORDER} 사이의 정수를 입력해 주세요.")
    return value


MAX_SORT_ORDER = 9999
DUPLICATE_CATEGORY = "이미 있는 분류입니다."
CategoryName = Annotated[
    str,
    BeforeValidator(_null_as_empty),
    AfterValidator(lambda value: check_name(value, 50, "분류 이름을 입력해 주세요.")),
]
SortOrder = Annotated[int, BeforeValidator(_check_sort_order)]

# --- 목록의 쿼리 (API 계약 2.6) ---
PageNumber = Annotated[int, Query(ge=1)]
PageSize = Annotated[int, Query(ge=1, le=100)]
DEFAULT_PAGE_SIZE = 24
SearchText = Annotated[str, AfterValidator(_text(100)), Query()]
TagFilter = Annotated[Tags, Query(default_factory=list)]
