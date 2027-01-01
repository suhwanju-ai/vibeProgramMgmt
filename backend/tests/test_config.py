from pathlib import Path

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError

from app.config import Settings

KEY_1 = Fernet.generate_key().decode()
KEY_2 = Fernet.generate_key().decode()


@pytest.fixture
def env(monkeypatch: pytest.MonkeyPatch) -> pytest.MonkeyPatch:
    for name in Settings.model_fields:
        monkeypatch.delenv(name.upper(), raising=False)
    monkeypatch.setenv("PUBLIC_ORIGIN", "https://portal.example.com")
    monkeypatch.setenv("ENCRYPTION_KEYS", KEY_1)
    monkeypatch.setenv("DB_PASSWORD", "secret-password")
    return monkeypatch


def test_defaults_match_trd(env: pytest.MonkeyPatch) -> None:
    settings = Settings()
    assert (settings.db_host, settings.db_port) == ("127.0.0.1", 3306)
    assert (settings.db_name, settings.db_user) == ("portal", "portal")
    assert settings.data_dir == Path("/data")
    assert settings.cookie_secure is True
    assert settings.max_image_bytes == 10 * 1024 * 1024
    assert settings.max_installer_bytes == 500 * 1024 * 1024
    assert settings.import_workers == 2
    assert settings.background_checks is True
    assert settings.smtp_host is None


@pytest.mark.parametrize("name", ["PUBLIC_ORIGIN", "ENCRYPTION_KEYS", "DB_PASSWORD"])
@pytest.mark.parametrize("empty", [True, False])
def test_required_values(env: pytest.MonkeyPatch, name: str, empty: bool) -> None:
    if empty:
        env.setenv(name, "")
    else:
        env.delenv(name)
    with pytest.raises(ValidationError):
        Settings()


def test_encryption_keys_keep_order(env: pytest.MonkeyPatch) -> None:
    env.setenv("ENCRYPTION_KEYS", f"{KEY_1}, {KEY_2}")
    assert [key.get_secret_value() for key in Settings().encryption_keys] == [KEY_1, KEY_2]


@pytest.mark.parametrize(
    "origin",
    [
        "https://portal.example.com",
        "http://localhost:5173",
        "http://127.0.0.1:8000",
        "http://[::1]:8000",
    ],
)
def test_valid_origin(env: pytest.MonkeyPatch, origin: str) -> None:
    env.setenv("PUBLIC_ORIGIN", origin)
    assert Settings().public_origin == origin


@pytest.mark.parametrize(
    "origin",
    [
        "portal.example.com",
        "https://portal.example.com/",
        "https://portal.example.com/app",
        "https://portal.example.com?x=1",
        "https://Portal.example.com",
        "https://portal.example.com:443",
        "https://portal.example.com:",
        "https://portal.example.com:99999",
        "https://user@portal.example.com",
        "https://한글.example.com",
        "ftp://portal.example.com",
        "https://",
        "null",
        "*",
    ],
)
def test_invalid_origin(env: pytest.MonkeyPatch, origin: str) -> None:
    env.setenv("PUBLIC_ORIGIN", origin)
    with pytest.raises(ValidationError):
        Settings()


@pytest.mark.parametrize("keys", ["sensitive-not-a-key", f"{KEY_1},", f"{KEY_1},sensitive"])
def test_invalid_key_is_not_shown(env: pytest.MonkeyPatch, keys: str) -> None:
    env.setenv("ENCRYPTION_KEYS", keys)
    with pytest.raises(ValidationError) as caught:
        Settings()
    assert "sensitive" not in str(caught.value)
    assert KEY_1 not in str(caught.value)


def test_https_needs_secure_cookie(env: pytest.MonkeyPatch) -> None:
    env.setenv("COOKIE_SECURE", "false")
    with pytest.raises(ValidationError, match="COOKIE_SECURE"):
        Settings()
    env.setenv("PUBLIC_ORIGIN", "http://localhost:5173")
    assert Settings().cookie_secure is False


@pytest.mark.parametrize(
    "origin",
    [
        "http://portal.example.com",
        "http://portal.example.com:8080",
        "http://192.168.0.10",
        "http://localhost.example.com",
        "http://127.0.0.1.example.com",
    ],
)
def test_http_origin_needs_loopback(env: pytest.MonkeyPatch, origin: str) -> None:
    env.setenv("PUBLIC_ORIGIN", origin)
    with pytest.raises(ValidationError, match="https 주소를 써야 합니다"):
        Settings()
    env.setenv("COOKIE_SECURE", "false")
    assert Settings().public_origin == origin


def test_plain_http_is_not_development(env: pytest.MonkeyPatch) -> None:
    env.setenv("CADDY_TLS", "off")
    with pytest.raises(ValidationError, match="COOKIE_SECURE"):  # https 주소
        env.setenv("COOKIE_SECURE", "false")
        Settings()
    env.setenv("PUBLIC_ORIGIN", "http://192.0.2.10:8443")
    assert Settings().plain_http is True
    env.setenv("CADDY_TLS", "internal")
    assert Settings().plain_http is False


@pytest.mark.parametrize("value", ["172.30.0.2", "127.0.0.1, ::1", "172.30.0.0/24"])
def test_valid_proxies(env: pytest.MonkeyPatch, value: str) -> None:
    env.setenv("FORWARDED_ALLOW_IPS", value)
    assert Settings().forwarded_allow_ips == value


@pytest.mark.parametrize(
    "value", ["*", "caddy", "0.0.0.0/0", "::/0", "127.0.0.1,", "172.30.0.2/24"]
)
def test_invalid_proxies(env: pytest.MonkeyPatch, value: str) -> None:
    env.setenv("FORWARDED_ALLOW_IPS", value)
    with pytest.raises(ValidationError):
        Settings()


def test_smtp_needs_from(env: pytest.MonkeyPatch) -> None:
    env.setenv("SMTP_HOST", "smtp.example.com")
    env.setenv("SMTP_PASSWORD", "sensitive-password")
    with pytest.raises(ValidationError) as caught:
        Settings()
    assert "SMTP_FROM" in str(caught.value)
    assert "sensitive" not in str(caught.value)
    env.setenv("SMTP_FROM", "portal@example.com")
    with pytest.raises(ValidationError, match="SMTP_USER"):
        Settings()
    env.setenv("SMTP_USER", "portal")
    assert Settings().smtp_host == "smtp.example.com"


@pytest.mark.parametrize("value", ["portal@example.com", "프로그램 포털 <portal@example.com>"])
def test_valid_mail_from(env: pytest.MonkeyPatch, value: str) -> None:
    env.setenv("SMTP_FROM", value)
    assert Settings().smtp_from == value


@pytest.mark.parametrize(
    "value",
    [
        "portal",
        "포털@example.com",
        "a@example.com, b@example.com",
        "a@example.com\r\nBcc: b@example.com",
        "포털\r\nBcc: b <a@example.com>",
        "포털 <a@example.com> x",
    ],
)
def test_invalid_mail_from(env: pytest.MonkeyPatch, value: str) -> None:
    env.setenv("SMTP_FROM", value)
    with pytest.raises(ValidationError):
        Settings()


def test_secrets_are_hidden_in_repr(env: pytest.MonkeyPatch) -> None:
    shown = repr(Settings())
    assert "secret-password" not in shown
    assert KEY_1 not in shown


# 앱이 아니라 deploy의 스크립트만 쓰는 값(Caddy에 넘기는 둘, DB를 누가 관리하는지)
DEPLOY_ONLY = {"CADDY_HTTP", "HSTS_MAX_AGE", "DB_EXTERNAL"}


def test_env_example_lists_every_setting() -> None:
    example = Path(__file__).resolve().parents[2] / ".env.example"
    lines = example.read_text(encoding="utf-8").splitlines()
    names = {line.split("=")[0] for line in lines if line and not line.startswith("#")}
    assert names == {name.upper() for name in Settings.model_fields} | DEPLOY_ONLY
