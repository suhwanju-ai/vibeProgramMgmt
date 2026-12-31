"""프로그램 등록, 수정, 삭제, 목록 (API 계약 3.3, 4장, TRD 8.2).

잠금 순서는 회원 행 → (새 분류를 고른 저장이면) 분류 행 → 프로그램 행 → 나머지다.
"""

import uuid
from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

from sqlalchemy import ColumnElement, SQLColumnExpression, and_, delete, func, or_, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session, load_only

from app.access import (
    find_editable_program,
    find_import_to_save,
    lock_member,
    visible_to,
)
from app.db import run_transaction
from app.errors import AppError, ErrorCode
from app.inputs import NO_CATEGORY, NO_IMPORT
from app.models import (
    Category,
    DeletedFile,
    ImportJob,
    Program,
    ProgramFavorite,
    ProgramFile,
    ProgramStatus,
    ProgramTag,
    ProgramType,
    Tag,
    User,
    UserStatus,
    Visibility,
    utcnow,
)
from app.services.alerts import Alerts, Attention, needs_attention, read_alerts
from app.services.files import has_installer
from app.services.github import parse_github_url
from app.services.repo_checks import apply_import, recheck_with_token
from app.services.site_checks import forget_site
from app.services.usage import Usage, read_usage
from app.services.versions import rename_current

ProgramSort = Literal["updated", "name"]

MAX_DUPLICATES_SHOWN = 5
VISIBILITY_ORDER: tuple[Visibility, ...] = ("private", "members", "public")  # 좁은 순서
NO_STORE_URLS = {"google_play": None, "app_store": None, "other": None}
# 종류에 맞지 않아 저장할 때 비우는 항목 [K-15]
CLEARED_BY_TYPE: dict[str, dict[str, Any]] = {
    "website": {
        "supported_os": [],
        "download_url": None,
        "install_guide": "",
        "store_urls": NO_STORE_URLS,
    },
    "local": {"website_url": None, "store_urls": NO_STORE_URLS},
    "app": {"website_url": None, "download_url": None, "install_guide": ""},
}


@dataclass(frozen=True)
class ListedProgram:
    """목록 항목. `program`에는 목록에 쓰는 열만 있고 나머지를 읽으면 오류다."""

    program: Program
    owner_name: str
    owner_status: UserStatus
    category_name: str | None
    icon_id: uuid.UUID | None
    tags: list[str]
    usage: Usage
    alerts: Alerts | None  # 볼 수 없는 사람에게는 None


def list_programs(
    session: Session,
    viewer: User | None,
    *,
    q: str,
    type: ProgramType | None,
    status: ProgramStatus | None,
    category_id: uuid.UUID | None,
    tags: list[str],
    owner_id: uuid.UUID | None,
    visibility: Visibility | None,
    attention: Attention | None,
    checks_enabled: bool,
    sort: ProgramSort,
    page: int,
    size: int,
) -> tuple[list[ListedProgram], int]:
    """`viewer`가 볼 수 있는 프로그램 중 조건에 모두 맞는 것과 전체 수."""
    conditions = [visible_to(viewer)]
    if q:
        # 대소문자는 DB의 정렬 규칙이 구분하지 않는다. autoescape가 %와 _를 일반 문자로 바꾼다.
        conditions.append(
            or_(
                Program.name.contains(q, autoescape=True),
                Program.summary.contains(q, autoescape=True),
            )
        )
    if type:
        conditions.append(Program.type == type)
    if status:
        conditions.append(Program.status == status)
    if category_id:
        conditions.append(Program.category_id == category_id)
    if owner_id:
        conditions.append(Program.owner_id == owner_id)
    if visibility:
        conditions.append(Program.visibility == visibility)
    if attention:
        conditions.append(needs_attention(viewer, attention, checks_enabled=checks_enabled))
    # 태그마다 따로 확인한다. 맞는 태그의 수를 세면 DB가 같다고 보는 두 이름에서 틀린다.
    for name in tags:
        tagged = select(ProgramTag.program_id).join(Tag, Tag.id == ProgramTag.tag_id)
        conditions.append(Program.id.in_(tagged.where(Tag.name == name)))
    order = Program.name if sort == "name" else Program.updated_at.desc()
    return _read_page(
        session, viewer, conditions, order, checks_enabled=checks_enabled, page=page, size=size
    )


def list_favorites(
    session: Session, member: User, *, checks_enabled: bool, page: int, size: int
) -> tuple[list[ListedProgram], int]:
    """`member`가 즐겨찾기한 것 중 지금 볼 수 있는 것. 최근에 추가한 순서다."""
    mine = ProgramFavorite.user_id == member.id
    conditions = [
        visible_to(member),
        Program.id.in_(select(ProgramFavorite.program_id).where(mine)),
    ]
    added_at = (
        select(ProgramFavorite.created_at)
        .where(mine, ProgramFavorite.program_id == Program.id)
        .scalar_subquery()
    )
    order = added_at.desc()
    return _read_page(
        session, member, conditions, order, checks_enabled=checks_enabled, page=page, size=size
    )


def _read_page(
    session: Session,
    viewer: User | None,
    conditions: list[ColumnElement[bool]],
    order: SQLColumnExpression[Any],
    *,
    checks_enabled: bool,
    page: int,
    size: int,
) -> tuple[list[ListedProgram], int]:
    """`conditions`에는 `visible_to`가 들어 있어야 한다. 순서가 같으면 ID순이다."""
    total = session.scalar(select(func.count()).select_from(Program).where(*conditions)) or 0
    offset = (page - 1) * size
    if offset >= total:  # DB가 받지 못하는 큰 값도 여기서 걸러진다.
        return [], total

    listed_columns = load_only(
        Program.name,
        Program.type,
        Program.summary,
        Program.status,
        Program.visibility,
        Program.owner_id,
        Program.category_id,
        Program.updated_at,
        raiseload=True,
    )
    rows = session.execute(
        select(Program, User.name, User.status, Category.name, ProgramFile.id)
        .join(User, User.id == Program.owner_id)
        .outerjoin(Category, Category.id == Program.category_id)
        # 아이콘은 프로그램마다 하나뿐이라 행이 늘어나지 않는다.
        .outerjoin(
            ProgramFile, and_(ProgramFile.program_id == Program.id, ProgramFile.kind == "icon")
        )
        .where(*conditions)
        .order_by(order, Program.id)
        .offset(offset)
        .limit(size)
        .options(listed_columns)
    ).all()

    names: defaultdict[uuid.UUID, list[str]] = defaultdict(list)
    for program_id, name in session.execute(
        select(ProgramTag.program_id, Tag.name)
        .join(Tag, Tag.id == ProgramTag.tag_id)
        .where(ProgramTag.program_id.in_([program.id for program, *_ in rows]))
        .order_by(Tag.name)
    ):
        names[program_id].append(name)
    programs = [program for program, *_ in rows]
    usage = read_usage(session, viewer, programs)
    alerts = read_alerts(session, viewer, programs, checks_enabled=checks_enabled)
    items = [
        ListedProgram(
            program,
            owner_name,
            owner_status,
            category_name,
            icon_id,
            names[program.id],
            usage[program.id],
            alerts.get(program.id),
        )
        for program, owner_name, owner_status, category_name, icon_id in rows
    ]
    return items, total


def create_program(
    session: Session,
    *,
    owner_id: uuid.UUID,
    values: Mapping[str, Any],
    tags: list[str],
    import_job_id: uuid.UUID | None,
    confirm_duplicate: bool,
    confirm_private_source: bool,
) -> Program:
    """`values`에는 등록할 때 받는 항목이 모두 있어야 한다."""

    def create(session: Session) -> Program:
        owner = lock_member(session, owner_id)
        job = _find_import(session, owner, import_job_id, None)
        from_private = _is_from_private(job)
        resolved = _resolve(session, values, None)
        resolved["source_private"] = from_private
        resolved["github_url_saved_by"] = owner_id if resolved.get("github_url") else None
        if not confirm_duplicate:
            _check_duplicate(session, owner, resolved.get("github_url"), None)
        if not confirm_private_source:
            _check_private_source(owner, resolved["visibility"], None, from_private)
        now = utcnow()
        program = Program(owner_id=owner_id, created_at=now, updated_at=now, **resolved)
        session.add(program)
        session.flush()
        _save_tags(session, program.id, tags)
        if job:
            apply_import(session, program, job)
        return program

    return run_transaction(session, create)


def update_program(
    session: Session,
    *,
    actor_id: uuid.UUID,
    program_id: uuid.UUID,
    expected_updated_at: datetime,
    values: Mapping[str, Any],
    tags: list[str] | None,
    import_job_id: uuid.UUID | None,
    confirm_duplicate: bool,
    confirm_private_source: bool,
) -> Program:
    """`values`에 있는 항목만 바꾼다. `tags`가 None이면 태그는 그대로 둔다."""

    def update(session: Session) -> Program:
        actor = lock_member(session, actor_id)
        if category_id := values.get("category_id"):
            # 분류 삭제는 분류, 그 분류의 프로그램 순으로 잠근다. 프로그램을 먼저 잠그면 엇갈린다.
            _lock_category(session, category_id)
        program = find_editable_program(session, actor, program_id, for_update=True)
        job = _find_import(session, actor, import_job_id, program)
        from_private = _is_from_private(job)
        resolved = _resolve(session, values, program)
        if from_private:
            # 공개 저장소를 다시 정리해도 되돌리지 않는다. 앞서 넣은 비공개 내용이 남을 수 있다.
            resolved["source_private"] = True
        if program.updated_at != expected_updated_at:
            raise AppError(ErrorCode.EDIT_CONFLICT)
        if "version" in resolved and resolved["version"] != program.version:
            # 그사이 생긴 버전 때문이면 충돌로 답해야 하므로 위의 확인보다 뒤에 한다.
            rename_current(session, program, resolved["version"])
        if not confirm_duplicate:
            _check_duplicate(session, actor, resolved.get("github_url"), program.github_url)
        if not confirm_private_source:
            visibility = resolved.get("visibility", program.visibility)
            _check_private_source(actor, visibility, program, from_private)

        saved_by = _url_saver(actor, program, resolved)
        website_url = program.website_url
        changed = tags is not None and _save_tags(session, program.id, tags)
        for name, value in resolved.items():
            if getattr(program, name) != value:
                setattr(program, name, value)
                changed = True
        if program.website_url != website_url:
            forget_site(session, program)
        is_confirmed = saved_by == program.owner_id != program.github_url_saved_by
        program.github_url_saved_by = saved_by  # 내용이 아니므로 `updated_at`은 그대로 둔다.
        if changed:
            # 같은 밀리초에 두 번 고치거나 시계가 뒤로 가도 값이 달라져야 충돌을 알 수 있다 [K-18].
            program.updated_at = max(utcnow(), program.updated_at + timedelta(milliseconds=1))
        if job:  # 바뀐 항목이 없어도 저장소의 변경을 확인한 것이다.
            apply_import(session, program, job)
        if is_confirmed:
            recheck_with_token(session, program)
        return program

    return run_transaction(session, update)


def _url_saver(actor: User, program: Program, values: Mapping[str, Any]) -> uuid.UUID | None:
    """저장한 뒤의 `github_url_saved_by`. `values`를 `program`에 적기 전에 부른다 (계약 5.4).

    소유자는 같은 주소를 보내도 확인한 것이다. 관리자는 다른 저장소로 바꿀 때만 기록한다.
    """
    if "github_url" not in values:
        return program.github_url_saved_by
    url = values["github_url"]
    if not url:
        return None
    is_same = url.lower() == (program.github_url or "").lower()
    if is_same and actor.id != program.owner_id:
        return program.github_url_saved_by
    return actor.id


def delete_program(session: Session, *, actor_id: uuid.UUID, program_id: uuid.UUID) -> None:
    def remove(session: Session) -> None:
        actor = lock_member(session, actor_id)
        program = find_editable_program(session, actor, program_id, for_update=True)
        # program_files는 외래 키로 함께 지워진다. 먼저 옮겨 적어야 실제 파일을 지울 수 있다.
        stored_names = session.scalars(
            select(ProgramFile.stored_name).where(ProgramFile.program_id == program.id)
        )
        now = utcnow()
        session.add_all([DeletedFile(stored_name=name, deleted_at=now) for name in stored_names])
        session.execute(delete(Program).where(Program.id == program.id))

    run_transaction(session, remove)


def _resolve(
    session: Session, values: Mapping[str, Any], current: Program | None
) -> dict[str, Any]:
    """저장된 값과 합친 결과를 검사하고, 저장할 열의 값을 준다."""
    result = dict(values)

    def merged(name: str) -> Any:
        return result[name] if name in result or not current else getattr(current, name)

    program_type = merged("type")
    errors: dict[str, str] = {}
    if program_type == "website":
        if not merged("website_url"):
            errors["website_url"] = "웹사이트는 접속 주소가 필요합니다."
        if current and current.type != "website" and has_installer(session, current.id):
            errors["type"] = "이전 버전을 포함해 설치 파일을 먼저 삭제해 주세요."
    category_id = result.get("category_id")
    if category_id and not _lock_category(session, category_id):
        errors["category_id"] = NO_CATEGORY
    if errors:
        raise AppError(ErrorCode.VALIDATION_ERROR, fields=errors)

    if result.get("github_url"):
        result["github_url"] = normalize_github_url(result["github_url"])
    return result | CLEARED_BY_TYPE[program_type]


def _find_import(
    session: Session, member: User, import_job_id: uuid.UUID | None, program: Program | None
) -> ImportJob | None:
    """이 저장에 쓴 자동 정리 작업. 쓸 수 없는 작업이면 422다."""
    if not import_job_id:
        return None
    job = find_import_to_save(session, member, import_job_id, program)
    if not job:
        raise AppError(ErrorCode.VALIDATION_ERROR, fields={"import_job_id": NO_IMPORT})
    return job


def _is_from_private(job: ImportJob | None) -> bool:
    """이 저장에 비공개 저장소의 초안을 썼는지."""
    return job is not None and job.is_private is not False  # 모르면 공개로 보지 않는다.


SHOWN_TO_OWNER = (
    "비공개 저장소에서 정리한 내용입니다. 저장하면 이 프로그램의 소유자도 볼 수 있습니다."
)


def _check_private_source(
    member: User, visibility: Visibility, current: Program | None, from_private: bool
) -> None:
    """비공개 저장소의 내용을 볼 수 있는 사람이 늘어나면 확인을 받는다 (계약 4.5)."""
    if visibility == "private":
        # 비공개 프로그램도 소유자는 본다. 관리자만 읽을 수 있는 저장소의 내용일 수 있다.
        if from_private and current and member.id != current.owner_id:
            raise AppError(ErrorCode.PRIVATE_SOURCE_CONFIRM_REQUIRED, SHOWN_TO_OWNER)
        return
    is_wider = current is not None and (
        VISIBILITY_ORDER.index(visibility) > VISIBILITY_ORDER.index(current.visibility)
    )
    if from_private or (current and current.source_private and is_wider):
        raise AppError(ErrorCode.PRIVATE_SOURCE_CONFIRM_REQUIRED)


def _lock_category(session: Session, category_id: uuid.UUID) -> bool:
    """있는 분류인지 확인하고, 저장할 때까지 지워지지 않게 한다."""
    statement = select(Category.id).where(Category.id == category_id)
    return session.scalar(statement.with_for_update(read=True)) is not None


def normalize_github_url(raw: str) -> str:
    """저장할 모양으로 바꾼다. GitHub 저장소 주소가 아니면 GITHUB_URL_INVALID를 던진다."""
    try:
        owner, repo = parse_github_url(raw)
    except ValueError:
        message = "https://github.com/소유자/저장소 형식의 주소를 입력해 주세요."
        raise AppError(ErrorCode.GITHUB_URL_INVALID, fields={"github_url": message}) from None
    return f"https://github.com/{owner}/{repo}"


def _check_duplicate(
    session: Session, member: User, github_url: str | None, current_url: str | None
) -> None:
    """`member`가 볼 수 있는 프로그램에 같은 GitHub 주소가 있으면 알린다 (API 계약 4.4).

    대소문자만 바꾼 것은 같은 주소이므로 확인하지 않는다. DB도 정렬 규칙에 따라 대소문자를
    구분하지 않고 비교한다. 행을 잠그지 않아, 볼 수 없는 프로그램 때문에 기다리는 일이 없다.
    """
    if not github_url or github_url.lower() == (current_url or "").lower():
        return
    statement = (
        select(Program.id, Program.name, Program.type, User.name.label("owner_name"))
        .join(User, User.id == Program.owner_id)
        .where(Program.github_url == github_url, visible_to(member))
        .order_by(Program.updated_at.desc(), Program.id)
        .limit(MAX_DUPLICATES_SHOWN)
    )
    programs = [
        {"id": str(row.id), "name": row.name, "type": row.type, "owner": {"name": row.owner_name}}
        for row in session.execute(statement)
    ]
    if programs:
        raise AppError(ErrorCode.DUPLICATE_GITHUB_URL, details={"programs": programs})


def _save_tags(session: Session, program_id: uuid.UUID, names: list[str]) -> bool:
    """프로그램의 태그를 `names`로 바꾼다. 달라진 것이 있으면 True."""
    wanted = _tag_ids(session, names)
    current = set(
        session.scalars(select(ProgramTag.tag_id).where(ProgramTag.program_id == program_id))
    )
    if wanted == current:
        return False
    session.execute(
        delete(ProgramTag).where(
            ProgramTag.program_id == program_id, ProgramTag.tag_id.in_(current - wanted)
        )
    )
    session.add_all([ProgramTag(program_id=program_id, tag_id=id) for id in wanted - current])
    return True


def _tag_ids(session: Session, names: list[str]) -> set[uuid.UUID]:
    """이름에 맞는 태그. 없으면 만든다. 같은 이름인지는 DB의 정렬 규칙이 정한다 (TRD 5.1)."""
    if not names:
        return set()
    find = select(Tag.name, Tag.id).where(Tag.name.in_(names))
    known = {name.casefold() for name, _ in session.execute(find)}
    # 이름순으로 넣어 동시에 저장하는 요청끼리 잠금 순서가 엇갈리지 않게 한다.
    for name in sorted(names, key=str.casefold):
        if name.casefold() not in known:
            statement = insert(Tag).values(id=uuid.uuid7(), name=name)
            # 다른 요청이 먼저 만들었으면 그 태그를 그대로 쓴다.
            session.execute(statement.on_duplicate_key_update(name=Tag.name))
    return {id for _, id in session.execute(find)}
