"""ModelDock 연동과 한도 설정 (3단계 API 계약 3장). 모든 엔드포인트는 `CurrentAdmin`을 받는다."""

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from app.access import CurrentAdmin
from app.db import SessionDep
from app.errors import AppError, ErrorCode
from app.inputs import (
    ImportDailyLimit,
    MaxInputChars,
    ModelDockKey,
    ModelDockUrl,
    ModelName,
    RequestModel,
    RequiredModelDockUrl,
    RequiredModelName,
    TimeoutSeconds,
    UserQuotaBytes,
    not_sent,
)
from app.outputs import UtcTime
from app.security import RateLimiterDep, RateRule, SecretBoxDep, SecretUnreadableError
from app.services import modeldock, settings

router = APIRouter(prefix="/api/admin/integrations")

TEST_RULE = RateRule("modeldock_test", limit=10, window_seconds=60)
# 관리자용 문구. 회원에게 보여 줄 작업의 문구와 다르다.
TEST_MESSAGES: dict[modeldock.ModelDockCode | None, str] = {
    None: "연결되었습니다.",
    "MODELDOCK_AUTH": ("ModelDock이 API 키를 받아 주지 않았습니다. 키와 권한을 확인해 주세요."),
    "MODELDOCK_NOT_FOUND": "모델을 찾을 수 없습니다. 모델 이름과 주소를 확인해 주세요.",
    "MODELDOCK_REJECTED": (
        "ModelDock이 요청을 거부했습니다. 모델의 문맥 길이와 입력 길이 상한을 확인해 주세요."
    ),
    "MODELDOCK_TIMEOUT": (
        "제한 시간 안에 답이 오지 않았습니다. 모델을 불러오는 중일 수 있으니 "
        "잠시 뒤 다시 시험해 주세요."
    ),
    "MODELDOCK_UNAVAILABLE": (
        "ModelDock에 연결하지 못했거나 모델이 준비되지 않았습니다. "
        "주소와 서버 상태를 확인해 주세요."
    ),
    "MODELDOCK_BAD_OUTPUT": (
        "서버가 알 수 없는 형식으로 답했습니다. ModelDock 주소가 맞는지 확인해 주세요."
    ),
}


class ApiKeyInfo(BaseModel):
    registered: bool
    last4: str | None
    updated_at: UtcTime | None


class ModelDockInfo(BaseModel):
    base_url: str | None
    model: str | None
    timeout_seconds: int
    max_input_chars: int
    api_key: ApiKeyInfo


class LimitsInfo(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    import_daily_limit: int
    storage_user_quota_bytes: int


class Integrations(BaseModel):
    modeldock: ModelDockInfo
    limits: LimitsInfo


class ApiKeyRequest(RequestModel):
    api_key: ModelDockKey = None  # 생략하면 저장된 키를 쓰고, null이면 키를 지운다.

    @property
    def keeps_key(self) -> bool:
        return "api_key" not in self.model_fields_set


class ModelDockRequest(ApiKeyRequest):
    base_url: ModelDockUrl
    model: ModelName
    timeout_seconds: TimeoutSeconds
    max_input_chars: MaxInputChars


class LimitsRequest(RequestModel):
    import_daily_limit: ImportDailyLimit
    storage_user_quota_bytes: UserQuotaBytes


class IntegrationsRequest(RequestModel):
    modeldock: ModelDockRequest = Field(default_factory=not_sent)
    limits: LimitsRequest = Field(default_factory=not_sent)


class TestRequest(ApiKeyRequest):
    base_url: RequiredModelDockUrl = Field(default="", validate_default=True)
    model: RequiredModelName = Field(default="", validate_default=True)


class TestResponse(BaseModel):
    ok: bool
    duration_ms: int
    error_code: modeldock.ModelDockCode | None
    message: str


def describe(found: tuple[settings.ModelDockSettings, settings.Limits]) -> Integrations:
    stored, limits = found
    return Integrations(
        modeldock=ModelDockInfo(
            base_url=stored.base_url,
            model=stored.model,
            timeout_seconds=stored.timeout_seconds,
            max_input_chars=stored.max_input_chars,
            api_key=ApiKeyInfo(
                registered=stored.encrypted_api_key is not None,
                last4=stored.api_key_last4,
                updated_at=stored.api_key_updated_at,
            ),
        ),
        limits=LimitsInfo.model_validate(limits),
    )


@router.get("")
def read_integrations(admin: CurrentAdmin, session: SessionDep) -> Integrations:
    return describe(settings.read_settings(session))


@router.put("")
def update_integrations(
    body: IntegrationsRequest, admin: CurrentAdmin, session: SessionDep, box: SecretBoxDep
) -> Integrations:
    if not body.model_fields_set:
        raise AppError(ErrorCode.VALIDATION_ERROR)
    new, limits = body.modeldock, body.limits
    saved = settings.save_settings(
        session,
        box,
        actor_id=admin.id,
        modeldock=settings.ModelDockUpdate(
            base_url=new.base_url,
            model=new.model,
            timeout_seconds=new.timeout_seconds,
            max_input_chars=new.max_input_chars,
            keep_api_key=new.keeps_key,
            api_key=new.api_key,
        )
        if new
        else None,
        limits=settings.Limits(**limits.model_dump()) if limits else None,
    )
    return describe(saved)


@router.post("/modeldock/test")
def test_modeldock(
    body: TestRequest,
    admin: CurrentAdmin,
    session: SessionDep,
    box: SecretBoxDep,
    limiter: RateLimiterDep,
) -> TestResponse:
    """저장하지 않은 값으로 시험한다. 연결에 실패해도 200이다."""
    api_key: SecretStr | None = body.api_key
    readable = True
    if body.keeps_key:
        stored, _ = settings.read_settings(session)
        try:
            api_key = stored.key_for(box, body.base_url)
        except SecretUnreadableError:
            readable = False
    admin_key = str(admin.id)
    session.rollback()  # 외부 응답을 기다리는 동안 DB 연결을 잡고 있지 않는다.
    with modeldock.probe_slot():
        limiter.acquire((TEST_RULE, admin_key))
        result = (
            modeldock.probe(modeldock.Connection(body.base_url, body.model, api_key))
            if readable
            else modeldock.ProbeResult(0, "MODELDOCK_AUTH")
        )
    return TestResponse(
        ok=result.error_code is None,
        duration_ms=result.duration_ms,
        error_code=result.error_code,
        message=TEST_MESSAGES[result.error_code],
    )
