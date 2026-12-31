"""변경 이력, 새 버전, 버전 고치기 (6단계 계약 4장)."""

import uuid

from fastapi import APIRouter
from pydantic import AwareDatetime, BaseModel, Field

from app.access import (
    CurrentMember,
    CurrentViewer,
    EditableProgram,
    EditableVersionId,
    find_visible_program,
)
from app.db import SessionDep
from app.inputs import (
    DEFAULT_PAGE_SIZE,
    Markdown,
    PageNumber,
    PageSize,
    RequestModel,
    VersionName,
    not_sent,
)
from app.outputs import Page, UtcTime
from app.routers.programs import (
    ProgramDetail,
    ProgramFileItem,
    describe_file,
    describe_program,
)
from app.services import versions
from app.services.background import ChecksEnabledDep
from app.services.versions import ListedVersion

router = APIRouter(prefix="/api/programs/{program_id}/versions")


class VersionCreate(RequestModel):
    version: VersionName
    notes: Markdown = ""
    expected_updated_at: AwareDatetime


class VersionUpdate(RequestModel):
    version: VersionName = Field(default_factory=not_sent)
    notes: Markdown = Field(default_factory=not_sent)


class ProgramVersionItem(BaseModel):
    id: uuid.UUID
    version: str | None
    notes: str
    is_current: bool
    released_at: UtcTime | None
    files: list[ProgramFileItem]
    files_removed: bool


def describe_version(item: ListedVersion) -> ProgramVersionItem:
    record = item.record
    return ProgramVersionItem(
        id=record.id,
        version=record.version,
        notes=record.notes,
        is_current=item.is_current,
        released_at=record.released_at,
        files=[describe_file(file) for file in item.files],
        files_removed=record.files_removed_at is not None,
    )


@router.get("")
def read_versions(
    program_id: uuid.UUID,
    viewer: CurrentViewer,
    session: SessionDep,
    page: PageNumber = 1,
    size: PageSize = DEFAULT_PAGE_SIZE,
) -> Page[ProgramVersionItem]:
    program = find_visible_program(session, viewer, program_id)
    found, total = versions.list_versions(session, program, page=page, size=size)
    items = [describe_version(item) for item in found]
    return Page(items=items, total=total, page=page, size=size)


@router.post("", status_code=201)
def create_version(
    body: VersionCreate,
    target: EditableProgram,
    member: CurrentMember,
    session: SessionDep,
    checks_enabled: ChecksEnabledDep,
) -> ProgramDetail:
    program = versions.create_version(
        session,
        actor_id=member.id,
        program_id=target.id,
        version=body.version,
        notes=body.notes,
        expected_updated_at=body.expected_updated_at,
    )
    return describe_program(session, member, program, checks_enabled=checks_enabled)


@router.patch("/{version_id}")
def update_version(
    body: VersionUpdate,
    target_id: EditableVersionId,
    program: EditableProgram,
    member: CurrentMember,
    session: SessionDep,
) -> ProgramVersionItem:
    changed = versions.update_version(
        session,
        actor_id=member.id,
        program_id=program.id,
        version_id=target_id,
        values={name: getattr(body, name) for name in body.model_fields_set},
    )
    return describe_version(changed)
