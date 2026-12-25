"""입력 규칙 (API 계약 2.1, 2.7). 오류 문구는 UX 스펙 3.4와 같다."""

import re
import unicodedata
from typing import Annotated

from fastapi import Query
from pydantic import AfterValidator, BaseModel, ConfigDict, SecretStr

from app.errors import FieldError

EMAIL_PATTERN = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")
GITHUB_TOKEN_PATTERN = re.compile(r"[\x21-\x7E]{20,512}")
# 유니코드 분류로는 글자나 기호지만 보이지 않는 문자: 한글 채움 문자, 빈 점자, 변형 선택자 등
BLANK_PATTERN = re.compile(
    "[\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\ufe00-\ufe0f\uffa0\U000e0100-\U000e01ef]"
)


class RequestModel(BaseModel):
    """요청 본문. 정의하지 않은 항목은 받지 않는다."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


def _nfc(value: str, limit: int) -> str:
    """NFC로 맞추고 글자 수를 확인한다. 정규식처럼 느릴 수 있는 처리는 이 뒤에 한다."""
    too_long = FieldError(f"{limit}자까지 입력할 수 있습니다.")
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


def _check_user_name(value: str) -> str:
    value = _nfc(value.strip(), 50)
    # 비어 보이거나 다른 이름처럼 보이게 할 수 있는 이름을 막는다.
    if all(map(_is_invisible, value)) or any(map(_is_control, value)):
        raise FieldError("이름을 입력해 주세요.")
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
UserName = Annotated[str, AfterValidator(_check_user_name)]
ResetToken = Annotated[str, AfterValidator(_check_reset_token)]
GithubTokenText = Annotated[SecretStr, AfterValidator(_check_github_token)]

# 목록의 쿼리 (API 계약 2.6)
PageNumber = Annotated[int, Query(ge=1)]
PageSize = Annotated[int, Query(ge=1, le=100)]
DEFAULT_PAGE_SIZE = 24
