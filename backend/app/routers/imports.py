"""GitHub 자동 정리의 시작과 진행 상태 (3단계 API 계약 4장, TRD 8.3), README로 초안 만들기 (F25)."""

import uuid
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field

from app.access import CurrentMember, find_own_import
from app.db import SessionDep
from app.inputs import ReadmeText, RequestModel, RequiredGithubUrlText
from app.models import ImportStatus
from app.outputs import UtcTime
from app.services.draft import Draft, DraftErrorCode
from app.services.importer import (
    MESSAGES,
    README_MESSAGES,
    ImportErrorCode,
    ImportWorker,
    consent_import,
    start_import,
)

router = APIRouter(prefix="/api/imports")


class ImportRequest(RequestModel):
    github_url: RequiredGithubUrlText = Field(default="", validate_default=True)
    program_id: uuid.UUID | None = None  # 있으면 그 프로그램을 다시 정리한다 (G-6).


class StartedImport(BaseModel):
    id: uuid.UUID
    status: ImportStatus
    remaining_today: int | None  # 관리자는 제한이 없어 null이다.


class ImportDetail(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    status: ImportStatus
    github_url: str
    program_id: uuid.UUID | None
    is_private: bool | None
    error_code: ImportErrorCode | None
    message: str | None = None
    retry_at: UtcTime | None
    draft: Draft | None
    created_at: UtcTime
    finished_at: UtcTime | None


class ReadmeRequest(RequestModel):
    readme: ReadmeText = Field(default="", validate_default=True)


class ReadmeDraft(BaseModel):
    status: Literal["succeeded", "partial"]
    error_code: DraftErrorCode | None
    message: str | None
    draft: Draft
    remaining_today: int | None  # 관리자는 제한이 없어 null이다.


@router.post("", status_code=202)
def create_import(
    body: ImportRequest, member: CurrentMember, session: SessionDep, request: Request
) -> StartedImport:
    """작업을 저장하고 바로 답한다. GitHub를 기다리지 않는다."""
    job, remaining = start_import(
        session, member_id=member.id, github_url=body.github_url, program_id=body.program_id
    )
    request.app.state.import_worker.wake()
    return StartedImport(id=job.id, status=job.status, remaining_today=remaining)


@router.post("/readme")
def create_readme_draft(
    body: ReadmeRequest, member: CurrentMember, session: SessionDep, request: Request
) -> ReadmeDraft:
    """ModelDock의 답을 기다렸다가 초안을 바로 준다. README와 초안은 저장하지 않는다."""
    worker: ImportWorker = request.app.state.import_worker
    result, remaining = worker.summarize_readme(session, member_id=member.id, readme=body.readme)
    code = result.error_code
    return ReadmeDraft(
        status="partial" if code else "succeeded",
        error_code=code,
        message=README_MESSAGES[code] if code else None,
        draft=result.draft,
        remaining_today=remaining,
    )


@router.post("/{import_id}/consent", status_code=202)
def create_consent(
    import_id: uuid.UUID, member: CurrentMember, session: SessionDep, request: Request
) -> StartedImport:
    """비공개 저장소의 내용을 읽어 ModelDock으로 보내는 데 동의한다 (G-8)."""
    job, remaining = consent_import(session, member_id=member.id, import_id=import_id)
    request.app.state.import_worker.wake()
    return StartedImport(id=job.id, status=job.status, remaining_today=remaining)


@router.get("/{import_id}")
def read_import(import_id: uuid.UUID, member: CurrentMember, session: SessionDep) -> ImportDetail:
    detail = ImportDetail.model_validate(find_own_import(session, member, import_id))
    if detail.error_code:
        detail.message = MESSAGES[detail.error_code]
    return detail
