"""프로그램별 의견과 개선 요청 (5단계 API 계약 4장)."""

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, Field

from app.access import (
    AllowedFeedbackBox,
    CurrentMember,
    FoundFeedback,
    RespondableFeedbackId,
    VisibleProgram,
    can_delete_feedback,
    can_respond_to_feedback,
)
from app.db import SessionDep
from app.inputs import (
    DEFAULT_PAGE_SIZE,
    FeedbackBody,
    FeedbackKindChoice,
    FeedbackReply,
    FeedbackStatusChoice,
    PageNumber,
    PageSize,
    RequestModel,
    not_sent,
)
from app.models import FeedbackKind, FeedbackStatus, User
from app.outputs import Page, UtcTime
from app.security import RateLimiterDep
from app.services import feedback as service

router = APIRouter(prefix="/api")


class FeedbackCreate(RequestModel):
    kind: FeedbackKindChoice
    body: FeedbackBody


class FeedbackUpdate(RequestModel):
    status: FeedbackStatusChoice = Field(default_factory=not_sent)
    reply: FeedbackReply = None


class FeedbackProgram(BaseModel):
    id: uuid.UUID
    name: str


class FeedbackAuthor(BaseModel):
    """이름만 준다. 회원 ID와 이메일은 관리자에게도 주지 않는다 [K-14]."""

    name: str


class FeedbackItem(BaseModel):
    id: uuid.UUID
    program: FeedbackProgram
    kind: FeedbackKind
    body: str
    status: FeedbackStatus
    reply: str | None
    author: FeedbackAuthor
    is_author: bool
    can_respond: bool
    can_delete: bool
    created_at: UtcTime
    updated_at: UtcTime


def describe_feedback(viewer: User, found: FoundFeedback) -> FeedbackItem:
    """볼 수 있는지는 확인하지 않는다. `access`에서 얻은 의견만 넘긴다."""
    feedback, program, author_name = found
    return FeedbackItem(
        id=feedback.id,
        program=FeedbackProgram(id=program.id, name=program.name),
        kind=feedback.kind,
        body=feedback.body,
        status=feedback.status,
        reply=feedback.reply,
        author=FeedbackAuthor(name=author_name),
        is_author=viewer.id == feedback.author_id,
        can_respond=can_respond_to_feedback(viewer, program),
        can_delete=can_delete_feedback(viewer, feedback),
        created_at=feedback.created_at,
        updated_at=feedback.updated_at,
    )


@router.post("/programs/{program_id}/feedback", status_code=201)
def create_feedback(
    body: FeedbackCreate,
    program: VisibleProgram,
    member: CurrentMember,
    session: SessionDep,
    limiter: RateLimiterDep,
) -> FeedbackItem:
    found = service.create_feedback(
        session,
        limiter,
        member_id=member.id,
        program_id=program.id,
        kind=body.kind,
        body=body.body,
    )
    return describe_feedback(member, found)


@router.get("/feedback")
def read_feedback(
    member: CurrentMember,
    session: SessionDep,
    box: AllowedFeedbackBox,
    page: PageNumber = 1,
    size: PageSize = DEFAULT_PAGE_SIZE,
    program_id: uuid.UUID | None = None,
    status: FeedbackStatus | None = None,
    kind: FeedbackKind | None = None,
) -> Page[FeedbackItem]:
    found, total = service.list_feedback(
        session,
        member,
        box=box,
        program_id=program_id,
        status=status,
        kind=kind,
        page=page,
        size=size,
    )
    items = [describe_feedback(member, item) for item in found]
    return Page(items=items, total=total, page=page, size=size)


@router.patch("/feedback/{feedback_id}")
def update_feedback(
    body: FeedbackUpdate,
    target_id: RespondableFeedbackId,
    member: CurrentMember,
    session: SessionDep,
) -> FeedbackItem:
    values = {name: getattr(body, name) for name in body.model_fields_set}
    found = service.respond(session, actor_id=member.id, feedback_id=target_id, values=values)
    return describe_feedback(member, found)


@router.delete("/feedback/{feedback_id}", status_code=204)
def delete_feedback(feedback_id: uuid.UUID, member: CurrentMember, session: SessionDep) -> None:
    service.delete_feedback(session, actor_id=member.id, feedback_id=feedback_id)
