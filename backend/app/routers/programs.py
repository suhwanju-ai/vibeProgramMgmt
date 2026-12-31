"""프로그램 등록, 상세, 수정, 삭제, 목록 (API 계약 3장, 4장), 즐겨찾기와 조회 (5단계 3장)."""

import uuid
from typing import Any

from fastapi import APIRouter
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.access import (
    ApprovableProgramId,
    CurrentAdmin,
    CurrentMember,
    CurrentViewer,
    DismissibleProgramId,
    EditableProgram,
    can_approve_site,
    can_edit,
    can_see_checks,
    find_visible_program,
    owner_suspended,
)
from app.db import SessionDep
from app.inputs import (
    DEFAULT_PAGE_SIZE,
    CategoryId,
    Features,
    GithubUrlText,
    ImportJobId,
    IpText,
    Markdown,
    PageNumber,
    PageSize,
    ProgramName,
    ProgramStatusChoice,
    ProgramSummary,
    ProgramTypeChoice,
    RequestModel,
    RequiredWebUrl,
    SearchText,
    StoreUrls,
    SupportedOs,
    TagFilter,
    Tags,
    TechStack,
    Version,
    WebUrl,
    not_sent,
)
from app.models import (
    Category,
    FileKind,
    Program,
    ProgramFile,
    ProgramStatus,
    ProgramTag,
    ProgramType,
    Tag,
    User,
    Visibility,
)
from app.outputs import Page, UtcTime
from app.security import ClientIpDep, RateLimiterDep
from app.services import programs, repo_checks, site_checks, usage, versions
from app.services.alerts import Attention
from app.services.background import ChecksEnabledDep
from app.services.programs import ListedProgram, ProgramSort
from app.services.repo_checks import RepositoryState
from app.services.site_checks import SiteState

router = APIRouter(prefix="/api/programs")


# --- 요청 ---


class _ProgramInput(RequestModel):
    """등록과 수정에서 모두 생략할 수 있는 항목."""

    visibility: Visibility = "private"
    category_id: CategoryId = None
    description: Markdown = ""
    features: Features = []
    usage_guide: Markdown = ""
    install_guide: Markdown = ""
    tech_stack: TechStack = []
    tags: Tags = []
    version: Version = None
    website_url: WebUrl = None
    download_url: WebUrl = None
    store_urls: StoreUrls = StoreUrls()
    supported_os: SupportedOs = []
    github_url: GithubUrlText = None
    # 아래는 프로그램에 저장하지 않는다.
    import_job_id: ImportJobId = None
    confirm_duplicate: bool = False
    confirm_private_source: bool = False

    def values(self, names: set[str]) -> dict[str, Any]:
        """`names` 중 `programs`에 저장할 항목."""
        names = names - {
            "tags",
            "import_job_id",
            "confirm_duplicate",
            "confirm_private_source",
            "expected_updated_at",
        }
        values = {name: getattr(self, name) for name in names}
        if "store_urls" in values:
            values["store_urls"] = self.store_urls.model_dump()
        return values


class ProgramCreate(_ProgramInput):
    name: ProgramName
    type: ProgramTypeChoice
    summary: ProgramSummary
    status: ProgramStatusChoice


class ProgramUpdate(_ProgramInput):
    expected_updated_at: AwareDatetime
    name: ProgramName = Field(default_factory=not_sent)
    type: ProgramTypeChoice = Field(default_factory=not_sent)
    summary: ProgramSummary = Field(default_factory=not_sent)
    status: ProgramStatusChoice = Field(default_factory=not_sent)


class RepositoryDismissal(RequestModel):
    changed_at: AwareDatetime  # 화면에 보인 값


class SiteApprovalRequest(RequestModel):
    """관리자가 화면에서 확인한 값"""

    website_url: RequiredWebUrl
    ip: IpText


# --- 응답 ---


class Owner(BaseModel):
    """이름만 준다. 회원 ID와 이메일은 관리자에게도 주지 않는다 [K-14]."""

    name: str
    suspended: bool  # 관리자가 아니면 항상 False


class CategoryRef(BaseModel):
    id: uuid.UUID
    name: str


class StoreLinks(BaseModel):
    google_play: str | None
    app_store: str | None
    other: str | None


class ProgramFileItem(BaseModel):
    id: uuid.UUID
    kind: FileKind
    original_name: str | None
    size: int
    sha256: str
    created_at: UtcTime


class ProgramStatsInfo(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    view_count: int
    download_count: int
    favorite_count: int


class RemovedVersionInfo(BaseModel):
    """새 버전을 만들면 설치 파일이 지워질 버전 (6단계 계약 4.5)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    version: str | None
    file_count: int
    size: int


class RepositoryCheckInfo(BaseModel):
    """저장소 변경 확인의 상태 (6단계 계약 5.1)."""

    model_config = ConfigDict(from_attributes=True)

    state: RepositoryState
    changed_at: UtcTime | None
    checked_at: UtcTime | None
    error_code: str | None
    message: str | None


class SiteApprovalInfo(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    approved: bool
    website_url: str
    ip: str


class SiteCheckInfo(BaseModel):
    """웹사이트 접속 점검의 상태 (6단계 계약 6.1)."""

    model_config = ConfigDict(from_attributes=True)

    state: SiteState
    since: UtcTime | None
    checked_at: UtcTime | None
    http_status: int | None
    error_code: str | None
    message: str | None
    approval: SiteApprovalInfo | None  # 관리자가 아니면 null


class ProgramAlerts(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    repository_changed: bool
    site_down: bool


class _UsageFields(BaseModel):
    """상세와 목록에 똑같이 더하는 항목 (5단계 계약 3.3)."""

    is_favorite: bool
    stats: ProgramStatsInfo | None  # 소유자와 관리자가 아니면 null


class ProgramDetail(_UsageFields):
    id: uuid.UUID
    name: str
    type: ProgramType
    summary: str
    status: ProgramStatus
    visibility: Visibility
    owner: Owner
    category: CategoryRef | None
    tags: list[str]
    description: str
    features: list[str]
    usage_guide: str
    install_guide: str
    tech_stack: list[str]
    version: str | None
    website_url: str | None
    download_url: str | None
    store_urls: StoreLinks
    supported_os: list[str]
    github_url: str | None
    icon: ProgramFileItem | None
    screenshots: list[ProgramFileItem]
    installers: list[ProgramFileItem]  # 지금 버전의 것
    version_count: int
    previous_installer_count: int
    next_removed_version: RemovedVersionInfo | None  # 고칠 수 없으면 null
    repository_check: RepositoryCheckInfo | None  # GitHub 주소가 없거나 고칠 수 없으면 null
    site_check: SiteCheckInfo | None  # 웹사이트가 아니거나 고칠 수 없으면 null
    can_edit: bool
    is_owner: bool
    created_at: UtcTime
    updated_at: UtcTime


class ProgramItem(_UsageFields):
    id: uuid.UUID
    name: str
    type: ProgramType
    summary: str
    status: ProgramStatus
    visibility: Visibility
    owner: Owner
    category: CategoryRef | None
    tags: list[str]
    icon_id: uuid.UUID | None
    alerts: ProgramAlerts | None  # 고칠 수 없으면 null
    can_edit: bool
    updated_at: UtcTime


def describe_category(id: uuid.UUID | None, name: str | None) -> CategoryRef | None:
    return CategoryRef(id=id, name=name) if id and name else None


def describe_file(file: ProgramFile) -> ProgramFileItem:
    return ProgramFileItem(
        id=file.id,
        kind=file.kind,
        # 이미지의 이름은 공개하지 않는다 [K-23].
        original_name=file.original_name if file.kind == "installer" else None,
        size=file.size,
        sha256=file.sha256.hex(),
        created_at=file.created_at,
    )


def _describe_stats(stats: usage.StatCounts | None) -> ProgramStatsInfo | None:
    return ProgramStatsInfo.model_validate(stats) if stats else None


def describe_check(check: repo_checks.RepositoryCheck | None) -> RepositoryCheckInfo | None:
    return RepositoryCheckInfo.model_validate(check) if check else None


def describe_site(check: site_checks.SiteCheck | None) -> SiteCheckInfo | None:
    return SiteCheckInfo.model_validate(check) if check else None


def describe_program(
    session: Session, viewer: User | None, program: Program, *, checks_enabled: bool
) -> ProgramDetail:
    """권한은 확인하지 않는다. `access`에서 얻은 프로그램만 넘긴다."""
    owner_name, owner_status = session.execute(
        select(User.name, User.status).where(User.id == program.owner_id)
    ).one()
    category_name = session.scalar(select(Category.name).where(Category.id == program.category_id))
    tags = session.scalars(
        select(Tag.name)
        .join(ProgramTag, ProgramTag.tag_id == Tag.id)
        .where(ProgramTag.program_id == program.id)
        .order_by(Tag.name)
    ).all()
    files = session.scalars(
        select(ProgramFile)
        .where(ProgramFile.program_id == program.id)
        .order_by(ProgramFile.sort_order, ProgramFile.id)
    ).all()
    summary = versions.summarize(session, program.id, files)
    next_removed = summary.next_removed if can_edit(viewer, program) else None
    check = (
        repo_checks.read_check(session, program, owner_status, checks_enabled=checks_enabled)
        if can_see_checks(viewer, program)
        else None
    )
    site = (
        site_checks.read_check(
            session,
            program,
            owner_status,
            checks_enabled=checks_enabled,
            shows_approval=can_approve_site(viewer),
        )
        if can_see_checks(viewer, program)
        else None
    )
    used = usage.read_usage(session, viewer, [program])[program.id]
    return ProgramDetail(
        id=program.id,
        name=program.name,
        type=program.type,
        summary=program.summary,
        status=program.status,
        visibility=program.visibility,
        owner=Owner(name=owner_name, suspended=owner_suspended(viewer, owner_status)),
        category=describe_category(program.category_id, category_name),
        tags=list(tags),
        description=program.description,
        features=program.features,
        usage_guide=program.usage_guide,
        install_guide=program.install_guide,
        tech_stack=program.tech_stack,
        version=program.version,
        website_url=program.website_url,
        download_url=program.download_url,
        store_urls=StoreLinks(**program.store_urls),
        supported_os=program.supported_os,
        github_url=program.github_url,
        icon=next((describe_file(file) for file in files if file.kind == "icon"), None),
        screenshots=[describe_file(file) for file in files if file.kind == "screenshot"],
        installers=[describe_file(file) for file in summary.installers],
        version_count=summary.count,
        previous_installer_count=summary.previous_installer_count,
        next_removed_version=(
            RemovedVersionInfo.model_validate(next_removed) if next_removed else None
        ),
        repository_check=describe_check(check),
        site_check=describe_site(site),
        can_edit=can_edit(viewer, program),
        is_owner=viewer is not None and viewer.id == program.owner_id,
        is_favorite=used.is_favorite,
        stats=_describe_stats(used.stats),
        created_at=program.created_at,
        updated_at=program.updated_at,
    )


def describe_item(viewer: User | None, item: ListedProgram) -> ProgramItem:
    program = item.program
    return ProgramItem(
        id=program.id,
        name=program.name,
        type=program.type,
        summary=program.summary,
        status=program.status,
        visibility=program.visibility,
        owner=Owner(name=item.owner_name, suspended=owner_suspended(viewer, item.owner_status)),
        category=describe_category(program.category_id, item.category_name),
        tags=item.tags,
        icon_id=item.icon_id,
        alerts=ProgramAlerts.model_validate(item.alerts) if item.alerts else None,
        can_edit=can_edit(viewer, program),
        is_favorite=item.usage.is_favorite,
        stats=_describe_stats(item.usage.stats),
        updated_at=program.updated_at,
    )


# --- 엔드포인트 ---


@router.get("")
def read_programs(
    viewer: CurrentViewer,
    session: SessionDep,
    checks_enabled: ChecksEnabledDep,
    tag: TagFilter,
    page: PageNumber = 1,
    size: PageSize = DEFAULT_PAGE_SIZE,
    q: SearchText = "",
    type: ProgramType | None = None,
    status: ProgramStatus | None = None,
    category_id: uuid.UUID | None = None,
    owner_id: uuid.UUID | None = None,
    attention: Attention | None = None,
    sort: ProgramSort = "updated",
) -> Page[ProgramItem]:
    found, total = programs.list_programs(
        session,
        viewer,
        q=q,
        type=type,
        status=status,
        category_id=category_id,
        tags=tag,
        owner_id=owner_id,
        visibility=None,
        attention=attention,
        checks_enabled=checks_enabled,
        sort=sort,
        page=page,
        size=size,
    )
    items = [describe_item(viewer, item) for item in found]
    return Page(items=items, total=total, page=page, size=size)


@router.post("", status_code=201)
def create_program(
    body: ProgramCreate,
    member: CurrentMember,
    session: SessionDep,
    checks_enabled: ChecksEnabledDep,
) -> ProgramDetail:
    program = programs.create_program(
        session,
        owner_id=member.id,
        values=body.values(set(ProgramCreate.model_fields)),
        tags=body.tags,
        import_job_id=body.import_job_id,
        confirm_duplicate=body.confirm_duplicate,
        confirm_private_source=body.confirm_private_source,
    )
    return describe_program(session, member, program, checks_enabled=checks_enabled)


@router.get("/{program_id}")
def read_program(
    program_id: uuid.UUID,
    viewer: CurrentViewer,
    session: SessionDep,
    checks_enabled: ChecksEnabledDep,
) -> ProgramDetail:
    program = find_visible_program(session, viewer, program_id)
    return describe_program(session, viewer, program, checks_enabled=checks_enabled)


@router.patch("/{program_id}")
def update_program(
    body: ProgramUpdate,
    target: EditableProgram,
    member: CurrentMember,
    session: SessionDep,
    checks_enabled: ChecksEnabledDep,
) -> ProgramDetail:
    program = programs.update_program(
        session,
        actor_id=member.id,
        program_id=target.id,
        expected_updated_at=body.expected_updated_at,
        values=body.values(body.model_fields_set),
        tags=body.tags if "tags" in body.model_fields_set else None,
        import_job_id=body.import_job_id,
        confirm_duplicate=body.confirm_duplicate,
        confirm_private_source=body.confirm_private_source,
    )
    return describe_program(session, member, program, checks_enabled=checks_enabled)


@router.delete("/{program_id}", status_code=204)
def delete_program(program_id: uuid.UUID, member: CurrentMember, session: SessionDep) -> None:
    programs.delete_program(session, actor_id=member.id, program_id=program_id)


@router.post("/{program_id}/repository-check/dismiss")
def dismiss_repository_change(
    body: RepositoryDismissal,
    target_id: DismissibleProgramId,
    member: CurrentMember,
    session: SessionDep,
    checks_enabled: ChecksEnabledDep,
) -> RepositoryCheckInfo | None:
    """그사이 다른 커밋을 알아차렸으면 넘기지 않고 지금 상태를 준다. 주소가 없으면 null이다."""
    program = repo_checks.dismiss_change(
        session, member_id=member.id, program_id=target_id, changed_at=body.changed_at
    )
    # 소유자 본인이므로 활성 회원이다.
    return describe_check(
        repo_checks.read_check(session, program, member.status, checks_enabled=checks_enabled)
    )


@router.put("/{program_id}/site-check/approval")
def approve_site(
    body: SiteApprovalRequest,
    target_id: ApprovableProgramId,
    admin: CurrentAdmin,
    session: SessionDep,
    checks_enabled: ChecksEnabledDep,
) -> SiteCheckInfo | None:
    """사내 주소의 점검을 허용한다. 막혀 있지 않거나 그사이 주소나 IP가 바뀌었으면 409다."""
    program = site_checks.approve_site(
        session,
        admin_id=admin.id,
        program_id=target_id,
        website_url=body.website_url,
        ip=body.ip,
        checks_enabled=checks_enabled,
    )
    # 막힌 프로그램은 소유자가 활성이다.
    return describe_site(
        site_checks.read_check(
            session, program, "active", checks_enabled=checks_enabled, shows_approval=True
        )
    )


@router.delete("/{program_id}/site-check/approval", status_code=204)
def revoke_site_approval(
    target_id: ApprovableProgramId, admin: CurrentAdmin, session: SessionDep
) -> None:
    site_checks.revoke_approval(session, admin_id=admin.id, program_id=target_id)


@router.put("/{program_id}/favorite", status_code=204)
def add_favorite(program_id: uuid.UUID, member: CurrentMember, session: SessionDep) -> None:
    usage.add_favorite(session, member_id=member.id, program_id=program_id)


@router.delete("/{program_id}/favorite", status_code=204)
def remove_favorite(program_id: uuid.UUID, member: CurrentMember, session: SessionDep) -> None:
    usage.remove_favorite(session, member_id=member.id, program_id=program_id)


@router.post("/{program_id}/views", status_code=204)
def add_view(
    program_id: uuid.UUID,
    viewer: CurrentViewer,
    session: SessionDep,
    limiter: RateLimiterDep,
    ip: ClientIpDep,
) -> None:
    """세었는지는 알려 주지 않는다."""
    program = find_visible_program(session, viewer, program_id)
    usage.count_view(session, limiter, viewer, ip, program)
