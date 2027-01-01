"""입력 규칙 (1단계 API 계약 2.1, 2.7, 2단계 3.3~3.5, 3.8, 3단계 3.2~3.4, 5단계 4.2, 4.4)."""

import re
import unicodedata
import uuid
from collections.abc import Callable
from ipaddress import IPv4Address, IPv6Address, ip_address, ip_network
from typing import Annotated, Any, Literal, get_args
from urllib.parse import urlsplit

import httpx
from fastapi import Query
from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, SecretStr

from app.config import DEFAULT_PORTS
from app.errors import FieldError
from app.models import FeedbackKind, FeedbackStatus, ProgramStatus, ProgramType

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


def _nfc(value: str, limit: int, message: str = "{limit:,}자까지 입력할 수 있습니다.") -> str:
    """NFC로 맞추고 글자 수를 확인한다. 정규식처럼 느릴 수 있는 처리는 이 뒤에 한다."""
    too_long = FieldError(message.format(limit=limit))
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


def is_blank(value: str) -> bool:
    """비었거나 보이지 않는 문자만 있다."""
    return all(map(_is_invisible, value))


def clean_tag(value: str) -> str:
    """`Tags`가 거절하는 문자를 없앤다."""
    return BLANK_PATTERN.sub("", "".join(char for char in value if not _is_control(char)))


def _check_email(value: str) -> str:
    # 소문자로 바꾸면 길이가 달라질 수 있어 먼저 바꾼다.
    value = _nfc(value.strip().lower(), 254)
    if is_blank(value):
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
    if is_blank(value) or any(map(_is_control, value)):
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
NO_VERSION = "버전을 입력해 주세요."
NO_IMPORT = "자동 정리 결과를 찾을 수 없습니다. 다시 정리해 주세요."


def _one_line(value: str, limit: int) -> str:
    value = _nfc(value.strip(), limit)
    if LINE_BREAK.search(value):
        raise FieldError("한 줄로 입력해 주세요.")
    return value


def _check_summary(value: str) -> str:
    value = _one_line(value, 120)
    if is_blank(value):
        raise FieldError("한 줄 소개를 입력해 주세요.")
    return value


def _check_version_name(value: str) -> str:
    value = _nfc(value.strip(), 50)
    if is_blank(value):
        raise FieldError(NO_VERSION)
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


def _check_ip(value: str) -> str:
    try:
        return str(ip_address(value.strip()))
    except ValueError:
        raise FieldError("입력값이 올바르지 않습니다.") from None


def _optional_id(message: str) -> BeforeValidator:
    """형식이 틀린 ID에는 없는 대상과 같은 문구로 답한다."""

    def check(value: Any) -> Any:
        value = _blank_as_null(value)
        if isinstance(value, str):
            try:
                return uuid.UUID(value.strip())
            except ValueError:
                raise FieldError(message) from None
        return value

    return BeforeValidator(check)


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
            if is_blank(item):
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
CategoryId = Annotated[uuid.UUID | None, _optional_id(NO_CATEGORY)]
ImportJobId = Annotated[uuid.UUID | None, _optional_id(NO_IMPORT)]
Markdown = Annotated[str, AfterValidator(_text(10_000))]
Features = Annotated[list[str], _check_items(20, 200, "20개까지 입력할 수 있습니다.")]
TechStack = Annotated[list[str], _check_items(30, 50, "기술 스택은 30개까지 넣을 수 있습니다.")]
Tags = Annotated[list[str], _check_items(10, 30, "태그는 10개까지 넣을 수 있습니다.", merge=True)]
Version = Annotated[
    Annotated[str, AfterValidator(_text(50))] | None, BeforeValidator(_blank_as_null)
]
# 버전 기록의 이름. 프로그램의 `Version`과 달리 비울 수 없다 (6단계 계약 4.3).
VersionName = Annotated[str, BeforeValidator(_null_as_empty), AfterValidator(_check_version_name)]
WebUrl = Annotated[str | None, BeforeValidator(_blank_as_null), AfterValidator(_check_url)]
RequiredWebUrl = Annotated[str, AfterValidator(_check_url)]
IpText = Annotated[str, AfterValidator(_check_ip)]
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
    if is_blank(value):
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

# --- ModelDock 연결과 한도 (3단계 계약 3장) ---

MODELDOCK_URL_MESSAGE = "http:// 또는 https://로 시작하는 ModelDock 서버 주소를 입력해 주세요."
# 이름은 글자, 숫자, "-", "_"로 된 마디다. 국제 도메인은 xn-- 형식으로 받는다.
HOST_NAME = re.compile(r"[a-z0-9_-]+(\.[a-z0-9_-]+)*")
# 마지막 마디가 숫자면 IP로 해석될 수 있다. 예: 134744072, 0x8080808, 127.1
NUMERIC_HOST = re.compile(r"(.*\.)?([0-9]+|0x[0-9a-f]*)")
MODELDOCK_PATH = re.compile(r"[A-Za-z0-9._~!$&'()*+,;=:@%/-]*")
MODELDOCK_KEY_PATTERN = re.compile(r"[\x21-\x7E]{1,512}")
# 끝 32비트에 IPv4를 담는 대역: IPv4 호환 주소, NAT64
IPV4_SUFFIX_NETWORKS = [ip_network("::/96"), ip_network("64:ff9b::/96")]


def _parse_ip(host: str) -> IPv4Address | IPv6Address | None:
    """IPv4를 감싼 IPv6는 안쪽 IPv4로 본다."""
    try:
        address = ip_address(host)
    except ValueError:
        return None
    return (isinstance(address, IPv6Address) and address.ipv4_mapped) or address


def _is_link_local(address: IPv4Address | IPv6Address) -> bool:
    """IPv4를 담은 IPv6(`::a.b.c.d`, NAT64, 6to4, Teredo)는 안쪽 IPv4도 본다."""
    if address.is_link_local or isinstance(address, IPv4Address):
        return address.is_link_local
    inner = [address.sixtofour, *(address.teredo or ())]
    if any(address in network for network in IPV4_SUFFIX_NETWORKS):
        inner.append(IPv4Address(int(address) & 0xFFFFFFFF))
    return any(item is not None and item.is_link_local for item in inner)


def _is_resolvable(host: str) -> bool:
    """마디나 전체가 너무 길거나 `xn--` 마디가 틀린 이름은 연결할 때 예외가 난다."""
    labels = host.split(".")
    if len(host) > 253 or any(len(label) > 63 for label in labels):
        return False
    try:
        for label in labels:
            if label.startswith("xn--"):
                _ = httpx.URL(f"https://{label}").host  # 읽을 때 IDNA를 푼다.
    except httpx.InvalidURL, UnicodeError:
        return False
    return True


def _check_modeldock_url(value: str | None) -> str | None:
    """`http(s)://호스트[:포트][/경로]`로 정리한다. 저장된 주소와 글자 그대로 비교한다.

    이름을 DNS로 찾아보지 않는다. 찾아본 뒤에 가리키는 곳이 바뀔 수 있어 막지 못한다.
    """
    if value is None:
        return None
    bad_url = FieldError(MODELDOCK_URL_MESSAGE)
    value = value.strip()
    if len(value) > 2048 or any(map(_is_invisible, value)) or "?" in value or "#" in value:
        raise bad_url
    try:
        parts = urlsplit(value)
        host, port = parts.hostname, parts.port
    except ValueError:
        raise bad_url from None
    if (
        parts.scheme not in DEFAULT_PORTS
        or not host
        or BAD_AUTHORITY.search(parts.netloc)
        or parts.netloc.endswith(":")
        or port == 0
        or not MODELDOCK_PATH.fullmatch(parts.path)
    ):
        raise bad_url

    address = _parse_ip(host)
    if address:
        if _is_link_local(address) or address.is_unspecified or address.is_multicast:
            raise bad_url
    elif not HOST_NAME.fullmatch(host) or not _is_resolvable(host):
        raise bad_url
    elif NUMERIC_HOST.fullmatch(host):  # 링크 로컬 주소를 숫자로 써서 피할 수 있다.
        raise bad_url

    if ":" in host:
        host = f"[{ip_address(host)}]"
    if port and port != DEFAULT_PORTS[parts.scheme]:
        host = f"{host}:{port}"
    # 정리한 값을 다시 정리해도 같도록 남지 않을 때까지 뗀다.
    path = parts.path.rstrip("/")
    while path.endswith("/v1"):
        path = path.removesuffix("/v1").rstrip("/")
    return f"{parts.scheme}://{host}{path}"


def _check_model_name(value: str | None) -> str | None:
    if value is None:
        return None
    value = _one_line(value, 200)
    if is_blank(value) or any(map(_is_control, value)):
        raise FieldError("입력값이 올바르지 않습니다.")
    return value


def _check_modeldock_key(secret: SecretStr | None) -> SecretStr | None:
    """빈 값은 `null`(키 삭제)과 같다."""
    value = secret.get_secret_value().strip() if secret else ""
    if not value:
        return None
    if not MODELDOCK_KEY_PATTERN.fullmatch(value):
        raise FieldError("API 키 형식이 올바르지 않습니다. 공백 없이 전체를 붙여 넣어 주세요.")
    return SecretStr(value)


def _not_blank(message: str) -> BeforeValidator:
    def check(value: Any) -> Any:
        if _blank_as_null(value) is None:
            raise FieldError(message)
        return value

    return BeforeValidator(check)


def _integer(low: int, high: int, message: str | None = None) -> BeforeValidator:
    """글자로 온 숫자, 소수, 참·거짓은 정수로 바꾸지 않고 거절한다."""

    def check(value: Any) -> Any:
        if type(value) is not int or not low <= value <= high:
            raise FieldError(message or f"{low:,}~{high:,} 사이의 정수를 입력해 주세요.")
        return value

    return BeforeValidator(check)


def _check_readme(value: str) -> str:
    value = _nfc(value.strip(), 200_000, "README는 {limit:,}자까지 처리할 수 있습니다.")
    if is_blank(value):
        raise FieldError("README 내용이 비어 있습니다.")
    return value


ReadmeText = Annotated[str, BeforeValidator(_null_as_empty), AfterValidator(_check_readme)]
RequiredGithubUrlText = Annotated[str, _not_blank("GitHub 저장소 주소를 입력해 주세요.")]
ModelDockUrl = Annotated[
    str | None, BeforeValidator(_blank_as_null), AfterValidator(_check_modeldock_url)
]
RequiredModelDockUrl = Annotated[
    str, _not_blank("ModelDock 주소를 입력해 주세요."), AfterValidator(_check_modeldock_url)
]
ModelName = Annotated[
    str | None, BeforeValidator(_blank_as_null), AfterValidator(_check_model_name)
]
RequiredModelName = Annotated[
    str, _not_blank("모델 이름을 입력해 주세요."), AfterValidator(_check_model_name)
]
ModelDockKey = Annotated[SecretStr | None, AfterValidator(_check_modeldock_key)]
TimeoutSeconds = Annotated[int, _integer(10, 600)]
MaxInputChars = Annotated[int, _integer(2_000, 200_000)]
ImportDailyLimit = Annotated[int, _integer(0, 1_000)]
UserQuotaBytes = Annotated[
    int, _integer(100 * 1024**2, 1024**4, "100MB부터 1TB까지 입력할 수 있습니다.")
]

# --- 의견 (5단계 계약 4.2, 4.4) ---


def _plain_text(value: str) -> str:
    """여러 줄의 일반 글. 줄바꿈을 `\\n`으로 맞춘 뒤 글자 수를 센다."""
    value = value.replace("\r\n", "\n").replace("\r", "\n")
    return _nfc(value.strip(), 2000)


def _check_feedback_body(value: str) -> str:
    value = _plain_text(value)
    if is_blank(value):
        raise FieldError("내용을 입력해 주세요.")
    return value


def _check_reply(value: str | None) -> str | None:
    """보이는 글자가 없으면 `null`(답변 지우기)과 같다."""
    value = _plain_text(value or "")
    return None if is_blank(value) else value


FeedbackKindChoice = Annotated[
    FeedbackKind, _choice(FeedbackKind, "의견과 개선 요청 중 하나를 골라 주세요.")
]
FeedbackBody = Annotated[str, BeforeValidator(_null_as_empty), AfterValidator(_check_feedback_body)]
FeedbackStatusChoice = Annotated[FeedbackStatus, _choice(FeedbackStatus, "상태를 골라 주세요.")]
FeedbackReply = Annotated[str | None, AfterValidator(_check_reply)]

# --- AI 도움말 (F26 계약) ---

HELP_ANSWER_CHARS = 4_000  # 서버가 준 답을 그대로 다시 받을 수 있게 답을 자르는 길이와 같다.


def _check_help_question(value: str) -> str:
    value = value.replace("\r\n", "\n").replace("\r", "\n")
    value = _nfc(value.strip(), 1_000, "질문은 {limit:,}자까지 입력할 수 있습니다.")
    if is_blank(value):
        raise FieldError("질문을 입력해 주세요.")
    return value


def _check_help_answer(value: str) -> str:
    """화면이 만든 값이라 회원이 고칠 수 없다. 이유를 나누지 않는다."""
    wrong = "입력값이 올바르지 않습니다."
    value = _nfc(value.strip(), HELP_ANSWER_CHARS, wrong)
    if is_blank(value):
        raise FieldError(wrong)
    return value


HelpQuestion = Annotated[str, BeforeValidator(_null_as_empty), AfterValidator(_check_help_question)]
HelpAnswerText = Annotated[str, AfterValidator(_check_help_answer)]

# --- 목록의 쿼리 (API 계약 2.6) ---
PageNumber = Annotated[int, Query(ge=1)]
PageSize = Annotated[int, Query(ge=1, le=100)]
DEFAULT_PAGE_SIZE = 24
SearchText = Annotated[str, AfterValidator(_text(100)), Query()]
TagFilter = Annotated[Tags, Query(default_factory=list)]
