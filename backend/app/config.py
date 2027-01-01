"""환경 변수 (TRD 12.2). 필수 값이 없거나 형식이 틀리면 서버가 시작되지 않는다."""

import re
from ipaddress import ip_address, ip_network
from pathlib import Path
from typing import Annotated, Self
from urllib.parse import urlsplit

from cryptography.fernet import Fernet
from pydantic import AfterValidator, BeforeValidator, Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

DEFAULT_PORTS = {"http": 80, "https": 443}
# 메일 헤더에서 다른 뜻이 있는 문자(괄호, 쉼표, 따옴표 등)가 없는 주소
_ATOM = r"""[^\s\x00-\x1f\x7f@<>()\[\],;:\\"]+"""
MAIL_ADDRESS = f"{_ATOM}@{_ATOM}"
MAIL_FROM = re.compile(
    rf"""(?P<bare>{MAIL_ADDRESS})|(?P<name>[^\x00-\x1f\x7f@<>"]*?) *<(?P<address>{MAIL_ADDRESS})>"""
)


def _check_origin(value: str) -> str:
    """브라우저의 Origin 헤더와 글자 그대로 비교하므로 같은 모양만 받는다."""
    message = "https://portal.example.com 처럼 경로와 끝의 / 없이 소문자로 써야 합니다."
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        raise ValueError(message) from None
    if (
        parts.scheme not in DEFAULT_PORTS
        or not parts.hostname
        or "@" in parts.netloc
        or parts.netloc.endswith(":")
        or port == DEFAULT_PORTS[parts.scheme]
        or value != f"{parts.scheme}://{parts.netloc}".lower()
        or not value.isascii()
        or any(char.isspace() for char in value)
    ):
        raise ValueError(message)
    return value


def _is_loopback(origin: str) -> bool:
    host = urlsplit(origin).hostname or ""
    try:
        return ip_address(host).is_loopback
    except ValueError:
        return host == "localhost"


def _split_commas(value: object) -> object:
    return [item.strip() for item in value.split(",")] if isinstance(value, str) else value


def _check_fernet_key(value: SecretStr) -> SecretStr:
    try:
        Fernet(value.get_secret_value())
    except ValueError:
        raise ValueError("올바른 Fernet 키가 아닙니다.") from None
    return value


def _check_proxies(value: str) -> str:
    """이름(`caddy`)은 Uvicorn이 조용히 무시하고, 전체 허용은 클라이언트가 IP를 속일 수 있다."""
    for item in value.split(","):
        try:
            network = ip_network(item.strip())
        except ValueError:
            raise ValueError("프록시의 IP나 CIDR을 쉼표로 구분해 써야 합니다.") from None
        if network.prefixlen == 0:
            raise ValueError("모든 주소를 프록시로 믿을 수 없습니다.")
    return value


def _check_mail_from(value: str) -> str:
    match = MAIL_FROM.fullmatch(value)
    if not match or not (match["address"] or match["bare"]).isascii():
        raise ValueError("portal@example.com 또는 포털 <portal@example.com>처럼 써야 합니다.")
    return value


FernetKey = Annotated[SecretStr, AfterValidator(_check_fernet_key)]
Port = Annotated[int, Field(ge=1, le=65535)]


class Settings(BaseSettings):
    # 빈 값은 없는 값으로 본다. 오류 문구에 입력값(비밀 값)을 넣지 않는다.
    model_config = SettingsConfigDict(env_ignore_empty=True, hide_input_in_errors=True)

    public_origin: Annotated[str, AfterValidator(_check_origin)]
    encryption_keys: Annotated[
        list[FernetKey], NoDecode, BeforeValidator(_split_commas), Field(min_length=1)
    ]

    db_password: SecretStr
    db_host: str = "127.0.0.1"
    db_port: Port = 3306
    db_name: str = "portal"
    db_user: str = "portal"

    data_dir: Path = Path("/data")
    cookie_secure: bool = True
    caddy_tls: str = "internal"  # 운영의 Caddy가 쓰는 값. 앱은 `off`인지만 본다.
    # 값은 Uvicorn이 환경 변수에서 직접 읽어 쓴다. 여기서는 잘못된 값이면 시작하지 않게만 한다.
    forwarded_allow_ips: Annotated[str, AfterValidator(_check_proxies)] = "127.0.0.1,::1"
    max_image_bytes: int = Field(default=10 * 1024 * 1024, gt=0)
    max_installer_bytes: int = Field(default=500 * 1024 * 1024, gt=0)
    import_workers: int = Field(default=2, ge=1)
    background_checks: bool = True  # 거짓이면 주기 확인을 하지 않고 상태는 `off`다 (TRD 7.8).

    smtp_host: str | None = None
    smtp_port: Port = 587
    smtp_user: str | None = None
    smtp_password: SecretStr | None = None
    smtp_from: Annotated[str, AfterValidator(_check_mail_from)] | None = None

    @model_validator(mode="after")
    def _check_cookie(self) -> Self:
        # 운영에서 쿠키의 Secure가 빠지고 API 문서가 열리는 설정을 막는다.
        if self.public_origin.startswith("https://") and not self.cookie_secure:
            raise ValueError("PUBLIC_ORIGIN이 https이면 COOKIE_SECURE=false를 쓸 수 없습니다.")
        # 브라우저는 localhost가 아닌 http 주소의 Secure 쿠키를 버리므로 로그인이 되지 않는다.
        if (
            self.public_origin.startswith("http://")
            and self.cookie_secure
            and not _is_loopback(self.public_origin)
        ):
            raise ValueError(
                "PUBLIC_ORIGIN이 http이면 로그인할 수 없습니다. https 주소를 써야 합니다. "
                "암호화하지 않고 쓰려면 CADDY_TLS=off도 적습니다(Ubuntu)."
            )
        return self

    @property
    def plain_http(self) -> bool:
        """운영을 암호화하지 않는 http로 쓰는가(install.sh --plain-http). 개발 환경과 구분한다."""
        return not self.cookie_secure and self.caddy_tls == "off"

    @model_validator(mode="after")
    def _check_smtp(self) -> Self:
        if self.smtp_host and not self.smtp_from:
            raise ValueError("SMTP_HOST를 쓰려면 SMTP_FROM이 필요합니다.")
        if bool(self.smtp_user) != bool(self.smtp_password):
            raise ValueError("SMTP_USER와 SMTP_PASSWORD는 함께 써야 합니다.")
        return self
