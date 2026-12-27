"""`settings` 테이블의 ModelDock 연결과 한도 (TRD 5.3, 3단계 계약 3장)."""

import uuid
from dataclasses import dataclass, field
from datetime import datetime

from pydantic import SecretStr
from sqlalchemy import delete, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from app.access import lock_admin
from app.db import run_transaction
from app.errors import AppError, ErrorCode
from app.models import Setting, utcnow
from app.security import SecretBox

BASE_URL = "modeldock.base_url"
MODEL = "modeldock.model"
TIMEOUT_SECONDS = "modeldock.timeout_seconds"
MAX_INPUT_CHARS = "modeldock.max_input_chars"
API_KEY = "modeldock.api_key"
API_KEY_LAST4 = "modeldock.api_key_last4"
IMPORT_DAILY_LIMIT = "import.daily_limit"
USER_QUOTA_BYTES = "storage.user_quota_bytes"

# 저장하지 않은 항목의 값. 빈 값은 '없음'이다.
DEFAULTS = {
    BASE_URL: "",
    MODEL: "",
    TIMEOUT_SECONDS: "120",
    MAX_INPUT_CHARS: "24000",
    API_KEY_LAST4: "",
    IMPORT_DAILY_LIMIT: "20",
    USER_QUOTA_BYTES: str(2 * 1024**3),
}
# 짧은 키는 끝 4자리만으로도 많은 부분이 드러난다 [K-39].
MIN_KEY_LENGTH_FOR_LAST4 = 12
KEY_REQUIRED = "주소를 바꾸려면 API 키를 다시 입력해 주세요."


@dataclass(frozen=True)
class ModelDockSettings:
    base_url: str | None
    model: str | None
    timeout_seconds: int
    max_input_chars: int
    encrypted_api_key: str | None = field(repr=False)
    api_key_last4: str | None
    api_key_updated_at: datetime | None

    def key_for(self, box: SecretBox, base_url: str | None) -> SecretStr | None:
        """저장된 키의 원문. 키를 저장할 때의 주소가 아니면 422를 던진다.

        읽을 수 없는 암호문이면 `SecretUnreadableError`를 던진다.
        """
        self.check_key_kept(base_url)
        return box.decrypt(self.encrypted_api_key) if self.encrypted_api_key else None

    def check_key_kept(self, base_url: str | None) -> None:
        """저장된 키가 다른 서버로 가지 않게, 주소가 다르면 키를 다시 받는다."""
        if self.encrypted_api_key and base_url != self.base_url:
            raise AppError(ErrorCode.VALIDATION_ERROR, fields={"api_key": KEY_REQUIRED})


@dataclass(frozen=True)
class Limits:
    import_daily_limit: int
    storage_user_quota_bytes: int


@dataclass(frozen=True)
class ModelDockUpdate:
    base_url: str | None
    model: str | None
    timeout_seconds: int
    max_input_chars: int
    keep_api_key: bool  # 참이면 `api_key`는 보지 않는다.
    api_key: SecretStr | None  # None이면 지운다.


def read_settings(session: Session) -> tuple[ModelDockSettings, Limits]:
    """주소와 키가 어긋나지 않게 한 번의 조회로 읽는다. 키는 복호화하지 않는다."""
    rows = session.execute(
        select(Setting.setting_key, Setting.setting_value, Setting.updated_at).where(
            Setting.setting_key.in_([*DEFAULTS, API_KEY])
        )
    ).all()
    values = DEFAULTS | {row.setting_key: row.setting_value for row in rows}
    key_updated_at = next((row.updated_at for row in rows if row.setting_key == API_KEY), None)
    modeldock = ModelDockSettings(
        base_url=values[BASE_URL] or None,
        model=values[MODEL] or None,
        timeout_seconds=int(values[TIMEOUT_SECONDS]),
        max_input_chars=int(values[MAX_INPUT_CHARS]),
        encrypted_api_key=values.get(API_KEY),
        api_key_last4=values[API_KEY_LAST4] or None,
        api_key_updated_at=key_updated_at,
    )
    return modeldock, Limits(int(values[IMPORT_DAILY_LIMIT]), int(values[USER_QUOTA_BYTES]))


def quota_bytes(session: Session) -> int:
    """회원별 파일 용량 한도"""
    return _read_number(session, USER_QUOTA_BYTES)


def import_daily_limit(session: Session) -> int:
    """회원 한 명이 한국 시간 하루에 만들 수 있는 자동 정리 작업 수"""
    return _read_number(session, IMPORT_DAILY_LIMIT)


def _read_number(session: Session, key: str) -> int:
    value = session.scalar(select(Setting.setting_value).where(Setting.setting_key == key))
    return int(value or DEFAULTS[key])


def save_settings(
    session: Session,
    box: SecretBox,
    *,
    actor_id: uuid.UUID,
    modeldock: ModelDockUpdate | None,
    limits: Limits | None,
) -> tuple[ModelDockSettings, Limits]:
    """보낸 묶음만 저장하고, 저장한 뒤의 전체 설정을 준다."""

    def save(session: Session) -> tuple[ModelDockSettings, Limits]:
        lock_admin(session, actor_id)
        if modeldock:
            _lock_modeldock(session)
            _save_modeldock(session, box, modeldock)
        if limits:
            _put(
                session,
                {
                    IMPORT_DAILY_LIMIT: str(limits.import_daily_limit),
                    USER_QUOTA_BYTES: str(limits.storage_user_quota_bytes),
                },
            )
        return read_settings(session)

    return run_transaction(session, save)


def _lock_modeldock(session: Session) -> None:
    """관리자마다 잠그는 회원 행이 다르므로 주소 행을 잠가 저장을 차례로 한다. 없으면 만든다."""
    statement = insert(Setting).values(setting_key=BASE_URL, setting_value="")
    session.execute(statement.on_duplicate_key_update(setting_key=BASE_URL))


def _save_modeldock(session: Session, box: SecretBox, new: ModelDockUpdate) -> None:
    if new.keep_api_key:
        stored, _ = read_settings(session)
        stored.check_key_kept(new.base_url)
    elif new.api_key:
        key = new.api_key.get_secret_value()
        _put(session, {API_KEY: box.encrypt(new.api_key)}, is_secret=True)
        _put(session, {API_KEY_LAST4: key[-4:] if len(key) >= MIN_KEY_LENGTH_FOR_LAST4 else ""})
    else:
        session.execute(delete(Setting).where(Setting.setting_key.in_([API_KEY, API_KEY_LAST4])))
    _put(
        session,
        {
            BASE_URL: new.base_url or "",
            MODEL: new.model or "",
            TIMEOUT_SECONDS: str(new.timeout_seconds),
            MAX_INPUT_CHARS: str(new.max_input_chars),
        },
    )


def _put(session: Session, values: dict[str, str], *, is_secret: bool = False) -> None:
    now = utcnow()
    statement = insert(Setting).values(
        [
            {"setting_key": key, "setting_value": value, "is_secret": is_secret, "updated_at": now}
            for key, value in values.items()
        ]
    )
    session.execute(
        statement.on_duplicate_key_update(
            setting_value=statement.inserted.setting_value,
            is_secret=statement.inserted.is_secret,
            updated_at=statement.inserted.updated_at,
        )
    )
