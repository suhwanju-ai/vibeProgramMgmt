"""공개 범위와 권한 판단. 라우터에서 따로 비교하지 않고 이 모듈만 쓴다 (TRD 6.5)."""

import uuid
from datetime import timedelta
from typing import Annotated, Literal

from fastapi import Depends, Request
from sqlalchemy import ColumnElement, Select, and_, false, or_, select, true
from sqlalchemy.orm import Session, load_only

from app.db import SessionDep
from app.errors import AppError, ErrorCode
from app.models import (
    Feedback,
    ImportJob,
    Program,
    ProgramFile,
    ProgramVersion,
    User,
    UserStatus,
    utcnow,
)
from app.services.sessions import find_session_user, read_session_cookie

IMPORT_LIFETIME = timedelta(days=30)


def get_viewer(request: Request, session: SessionDep) -> User | None:
    """요청한 활성 회원. 쿠키가 없거나 만료되었거나 틀리면 방문자(None)다."""
    token = read_session_cookie(request)
    user = find_session_user(session, token) if token else None
    if user:
        request.state.user_id = str(user.id)  # 접속 로그에 남는다.
    return user


CurrentViewer = Annotated[User | None, Depends(get_viewer)]


def require_member(viewer: CurrentViewer) -> User:
    """로그인한 활성 회원(관리자 포함). 아니면 401."""
    if not viewer:
        raise AppError(ErrorCode.UNAUTHENTICATED)
    return viewer


CurrentMember = Annotated[User, Depends(require_member)]


def require_admin(user: CurrentMember) -> User:
    """관리자. 로그인하지 않았으면 401, 관리자가 아니면 403."""
    if user.role != "admin":
        raise AppError(ErrorCode.FORBIDDEN)
    return user


CurrentAdmin = Annotated[User, Depends(require_admin)]


def recheck_member(user: User | None) -> User:
    """요청을 확인한 뒤에 정지된 회원을 막는다. 행을 잠그고 다시 읽은 회원을 넘긴다."""
    if not user or user.status != "active":
        raise AppError(ErrorCode.UNAUTHENTICATED)
    return user


def lock_member(session: Session, member_id: uuid.UUID) -> User:
    """쓰기 트랜잭션의 첫 단계. 요청한 회원의 행을 잠그고 아직 활성인지 확인한다."""
    return recheck_member(session.get(User, member_id, with_for_update=True))


def recheck_admin(user: User | None) -> None:
    """`recheck_member`에 더해 관리자인지 확인한다."""
    if recheck_member(user).role != "admin":
        raise AppError(ErrorCode.FORBIDDEN)


def lock_admin(session: Session, admin_id: uuid.UUID) -> None:
    """관리자만 하는 쓰기 트랜잭션의 첫 단계. 행을 잠그고 아직 활성 관리자인지 확인한다."""
    recheck_admin(session.get(User, admin_id, with_for_update=True))


# --- 프로그램 (API 계약 2장) ---


def visible_to(viewer: User | None) -> ColumnElement[bool]:
    """`viewer`가 볼 수 있는 `Program`의 조건. 상세, 목록, 개수, 파일, 같은 주소 확인이 함께 쓴다.

    `Program`이 들어 있는 조회의 `where`에 그대로 넣는다. 파일은 `Program`과 조인해서 쓴다.
    소유자의 상태는 조건 안에서 확인하므로 `User`를 조인하지 않아도 된다.
    """
    if viewer and viewer.role == "admin":
        return true()
    shown = ("public", "members") if viewer else ("public",)
    active_owners = select(User.id).where(User.status == "active")
    condition = and_(Program.visibility.in_(shown), Program.owner_id.in_(active_owners))
    return or_(Program.owner_id == viewer.id, condition) if viewer else condition


def can_edit(viewer: User | None, program: Program) -> bool:
    """볼 수 있는 프로그램을 바꿀 수도 있는지. 소유자와 관리자만 바꾼다."""
    return viewer is not None and (viewer.role == "admin" or viewer.id == program.owner_id)


def can_see_stats(viewer: User | None, program: Program) -> bool:
    """조회수, 다운로드 수, 즐겨찾기 수를 볼 수 있는지 (5단계 계약 K-58)."""
    return can_edit(viewer, program)


def editable_by(viewer: User | None) -> ColumnElement[bool]:
    """`can_edit`와 같은 `Program`의 조건.

    숨긴 상태로 목록을 좁히는 조건(`attention`)과 함께 쓴다. 그러지 않으면 `null`로 숨긴 상태를
    목록의 개수로 알아낼 수 있다.
    """
    if not viewer:
        return false()
    return true() if viewer.role == "admin" else Program.owner_id == viewer.id


def can_see_checks(viewer: User | None, program: Program) -> bool:
    """저장소 확인과 접속 점검의 상태를 볼 수 있는지 (6단계 계약 K-76)."""
    return can_edit(viewer, program)


def can_dismiss_repository_change(viewer: User, program: Program) -> bool:
    """소유자만 넘긴다. 관리자가 넘기면 소유자가 저장소의 변경을 모르게 된다 (R-5)."""
    return viewer.id == program.owner_id


def can_approve_site(viewer: User | None) -> bool:
    """사내 주소의 IP를 보고 점검을 허용할 수 있는지. 관리자만이다 (6단계 계약 K-69)."""
    return viewer is not None and viewer.role == "admin"


def can_read_operator_guide(viewer: User | None) -> bool:
    """AI 도움말이 설치와 운영 안내(`user-guide.md`)까지 근거로 쓸 수 있는지. 관리자만 (F26)"""
    return viewer is not None and viewer.role == "admin"


def allows_owner_token(program: Program) -> bool:
    """저장소 변경 확인에 소유자의 토큰을 써도 되는 주소인지. 토큰을 허용했는지는 따로 확인한다.

    관리자가 바꾼 주소에 쓰면 관리자가 회원의 토큰으로 다른 저장소를 알아볼 수 있다.
    """
    return program.github_url_saved_by == program.owner_id


def owner_suspended(viewer: User | None, owner_status: UserStatus) -> bool:
    """소유자가 정지되었는지. 관리자에게만 알려 주고 다른 사람에게는 항상 False다 (4단계 계약 5.1).

    볼 수 있는지 확인한 뒤에 소유자가 정지될 수 있으므로, 보이는 프로그램이어도 따로 막는다.
    """
    return viewer is not None and viewer.role == "admin" and owner_status == "suspended"


def find_visible_program(
    session: Session, viewer: User | None, program_id: uuid.UUID, *, for_update: bool = False
) -> Program:
    """없거나 볼 수 없으면 똑같이 404."""
    statement = select(Program).where(Program.id == program_id, visible_to(viewer))
    if for_update:
        statement = statement.with_for_update()
    program = session.scalar(statement)
    if not program:
        raise AppError(ErrorCode.NOT_FOUND)
    return program


def find_editable_program(
    session: Session, member: User, program_id: uuid.UUID, *, for_update: bool = False
) -> Program:
    """볼 수 없으면 404, 볼 수만 있으면 403.

    쓰기 트랜잭션에서는 `lock_member`로 회원 행을 먼저 잠근 뒤 `for_update=True`로 부른다.
    """
    program = find_visible_program(session, member, program_id, for_update=for_update)
    if not can_edit(member, program):
        raise AppError(ErrorCode.FORBIDDEN)
    return program


def lock_for_upload(session: Session, actor_id: uuid.UUID, program_id: uuid.UUID) -> Program:
    """올리기 트랜잭션의 첫 단계. 요청한 회원과 소유자(ID순), 프로그램 순으로 잠그고 다시 확인한다.

    소유자의 행을 잠가야 그 회원의 용량을 세는 동안 다른 올리기가 끼어들지 못한다. 소유자는 바뀌지
    않으므로 잠그기 전에 읽어도 된다.
    """
    owner_id = select(Program.owner_id).where(Program.id == program_id)
    ids = [actor_id, session.scalar(owner_id) or actor_id]
    locked = session.scalars(
        select(User).where(User.id.in_(ids)).order_by(User.id).with_for_update()
    ).all()
    actor = recheck_member(next((user for user in locked if user.id == actor_id), None))
    return find_editable_program(session, actor, program_id, for_update=True)


def find_visible_file(
    session: Session, viewer: User | None, file_id: uuid.UUID
) -> tuple[ProgramFile, Program]:
    """파일은 프로그램의 공개 범위를 따른다. 없거나 볼 수 없으면 똑같이 404.

    함께 주는 프로그램은 `can_edit`에 쓸 열만 읽은 것이다.
    """
    row = session.execute(
        select(ProgramFile, Program)
        .join(Program, Program.id == ProgramFile.program_id)
        .where(ProgramFile.id == file_id, visible_to(viewer))
        .options(load_only(Program.owner_id, raiseload=True))
    ).one_or_none()
    if not row:
        raise AppError(ErrorCode.NOT_FOUND)
    file, program = row
    return file, program


def require_editable_program(
    program_id: uuid.UUID, member: CurrentMember, session: SessionDep
) -> Program:
    """본문을 검사하기 전에 401, 404, 403으로 답한다. 쓰기 전에 트랜잭션 안에서 다시 확인한다."""
    return find_editable_program(session, member, program_id)


EditableProgram = Annotated[Program, Depends(require_editable_program)]


def find_dismissible_program(
    session: Session, member: User, program_id: uuid.UUID, *, for_update: bool = False
) -> Program:
    """볼 수 없으면 404, 소유자가 아니면 403."""
    program = find_visible_program(session, member, program_id, for_update=for_update)
    if not can_dismiss_repository_change(member, program):
        raise AppError(ErrorCode.FORBIDDEN)
    return program


def require_dismissible_program(
    program_id: uuid.UUID, member: CurrentMember, session: SessionDep
) -> uuid.UUID:
    """본문을 검사하기 전에 401, 404, 403으로 답한다. 쓰기 전에 트랜잭션 안에서 다시 확인한다."""
    return find_dismissible_program(session, member, program_id).id


DismissibleProgramId = Annotated[uuid.UUID, Depends(require_dismissible_program)]


def require_approvable_program(
    program_id: uuid.UUID, admin: CurrentAdmin, session: SessionDep
) -> uuid.UUID:
    """본문을 검사하기 전에 401, 403, 404로 답한다. 관리자가 아니면 없는 ID도 403이다."""
    return find_visible_program(session, admin, program_id).id


ApprovableProgramId = Annotated[uuid.UUID, Depends(require_approvable_program)]


def require_visible_program(
    program_id: uuid.UUID, member: CurrentMember, session: SessionDep
) -> Program:
    """회원이 볼 수 있는 프로그램. 본문을 검사하기 전에 401, 404로 답한다."""
    return find_visible_program(session, member, program_id)


VisibleProgram = Annotated[Program, Depends(require_visible_program)]


def find_program_version(
    session: Session, program: Program, version_id: uuid.UUID
) -> ProgramVersion:
    """확인을 마친 `program`의 버전. 다른 프로그램의 버전이면 없는 것과 똑같이 404."""
    record = session.scalar(
        select(ProgramVersion).where(
            ProgramVersion.id == version_id, ProgramVersion.program_id == program.id
        )
    )
    if not record:
        raise AppError(ErrorCode.NOT_FOUND)
    return record


def require_editable_version(
    version_id: uuid.UUID, program: EditableProgram, session: SessionDep
) -> uuid.UUID:
    """본문을 검사하기 전에 401, 404, 403으로 답한다. 쓰기 전에 트랜잭션 안에서 다시 확인한다."""
    return find_program_version(session, program, version_id).id


EditableVersionId = Annotated[uuid.UUID, Depends(require_editable_version)]


# --- 의견 (5단계 계약 2장, 4장) ---

type FoundFeedback = tuple[Feedback, Program, str]


def feedback_visible_to(viewer: User) -> ColumnElement[bool]:
    """`viewer`가 볼 수 있는 `Feedback`의 조건. `Program`과 조인해서 쓴다.

    볼 수 없게 된 프로그램의 의견은 본인이 쓴 것도 빠진다.
    """
    if viewer.role == "admin":
        return true()
    involved = or_(Feedback.author_id == viewer.id, Program.owner_id == viewer.id)
    return and_(visible_to(viewer), involved)


def select_feedback(viewer: User) -> Select[Feedback, Program, str]:
    """볼 수 있는 의견, 그 프로그램, 작성자 이름. 프로그램은 ID, 이름, 소유자만 읽는다."""
    return (
        select(Feedback, Program, User.name)
        .join(Program, Program.id == Feedback.program_id)
        .join(User, User.id == Feedback.author_id)
        .where(feedback_visible_to(viewer))
        .options(load_only(Program.name, Program.owner_id, raiseload=True))
    )


def find_visible_feedback(session: Session, viewer: User, feedback_id: uuid.UUID) -> FoundFeedback:
    """없거나 볼 수 없으면 똑같이 404. 조인한 행을 잠그면 잠금 순서가 엇갈리므로 잠그지 않는다."""
    row = session.execute(select_feedback(viewer).where(Feedback.id == feedback_id)).one_or_none()
    if not row:
        raise AppError(ErrorCode.NOT_FOUND)
    feedback, program, author_name = row
    return feedback, program, author_name


def can_respond_to_feedback(viewer: User, program: Program) -> bool:
    """상태를 바꾸고 답변을 쓸 수 있는지. 소유자와 관리자다."""
    return can_edit(viewer, program)


def can_delete_feedback(viewer: User, feedback: Feedback) -> bool:
    """작성자와 관리자만 지운다. 소유자가 불리한 의견을 지울 수 없다 (K-68)."""
    return viewer.role == "admin" or viewer.id == feedback.author_id


def find_respondable_feedback(
    session: Session, member: User, feedback_id: uuid.UUID
) -> FoundFeedback:
    found = find_visible_feedback(session, member, feedback_id)
    if not can_respond_to_feedback(member, found[1]):
        raise AppError(ErrorCode.FORBIDDEN)
    return found


def find_deletable_feedback(
    session: Session, member: User, feedback_id: uuid.UUID
) -> FoundFeedback:
    found = find_visible_feedback(session, member, feedback_id)
    if not can_delete_feedback(member, found[0]):
        raise AppError(ErrorCode.FORBIDDEN)
    return found


def require_respondable_feedback(
    feedback_id: uuid.UUID, member: CurrentMember, session: SessionDep
) -> uuid.UUID:
    """본문을 검사하기 전에 401, 404, 403으로 답한다. 쓰기 전에 트랜잭션 안에서 다시 확인한다."""
    find_respondable_feedback(session, member, feedback_id)
    return feedback_id


RespondableFeedbackId = Annotated[uuid.UUID, Depends(require_respondable_feedback)]

FeedbackBox = Literal["received", "sent", "all"]


def require_feedback_box(member: CurrentMember, box: FeedbackBox = "received") -> FeedbackBox:
    """전체 의견함은 관리자만 연다. 다른 쿼리를 검사하기 전에 403으로 답한다."""
    if box == "all" and member.role != "admin":
        raise AppError(ErrorCode.FORBIDDEN)
    return box


AllowedFeedbackBox = Annotated[FeedbackBox, Depends(require_feedback_box)]


# --- 자동 정리 작업 (3단계 계약 4.3) ---


def _own_import(member: User, import_id: uuid.UUID) -> Select[ImportJob]:
    return select(ImportJob).where(
        ImportJob.id == import_id,
        ImportJob.requested_by == member.id,
        ImportJob.created_at > utcnow() - IMPORT_LIFETIME,
    )


def find_own_import(
    session: Session, member: User, import_id: uuid.UUID, *, for_update: bool = False
) -> ImportJob:
    """요청한 본인만 본다. 남의 작업은 관리자에게도 없는 작업이나 30일이 지난 작업과 같은 404다.

    바꿀 때는 `lock_member`로 회원 행을 먼저 잠근 뒤 `for_update=True`로 부른다.
    """
    statement = _own_import(member, import_id)
    if for_update:
        statement = statement.with_for_update()
    job = session.scalar(statement)
    if not job:
        raise AppError(ErrorCode.NOT_FOUND)
    return job


def find_import_to_save(
    session: Session, member: User, import_id: uuid.UUID, program: Program | None
) -> ImportJob | None:
    """프로그램 저장에 쓸 수 있는 작업: 초안이 있는 본인의 작업이고, 수정이면 그 프로그램의 것.

    쓸 수 없는 까닭은 구분하지 않는다 (계약 4.5). 끝난 작업은 바뀌지 않으므로 잠그지 않는다.
    """
    statement = _own_import(member, import_id).where(ImportJob.status.in_(("succeeded", "partial")))
    if program:
        statement = statement.where(ImportJob.program_id == program.id)
    return session.scalar(statement)
