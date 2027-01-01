"""안내 문서로 답하는 AI 도움말 (F26). 질문과 답은 저장하지 않는다."""

from typing import Annotated, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.access import CurrentMember, can_read_operator_guide
from app.db import SessionDep
from app.inputs import HelpAnswerText, HelpQuestion, RequestModel
from app.security import RateLimiterDep
from app.services.draft import DraftErrorCode
from app.services.help import HELP_MESSAGES, HelpDesk, Turn

router = APIRouter(prefix="/api/help")


class PastTurn(RequestModel):
    question: HelpQuestion
    answer: HelpAnswerText


class HelpRequest(RequestModel):
    question: HelpQuestion = Field(default="", validate_default=True)
    history: Annotated[list[PastTurn], Field(max_length=3)] = []


class HelpResponse(BaseModel):
    status: Literal["answered", "failed"]
    answer: str | None
    truncated: bool
    error_code: DraftErrorCode | None
    message: str | None


@router.post("")
def ask_help(
    body: HelpRequest,
    member: CurrentMember,
    session: SessionDep,
    limiter: RateLimiterDep,
    request: Request,
) -> HelpResponse:
    """ModelDock의 답을 기다렸다가 준다. ModelDock이 실패해도 200이다."""
    desk: HelpDesk = request.app.state.help_desk
    answer = desk.ask(
        session,
        limiter,
        member_id=member.id,
        operator_guide=can_read_operator_guide(member),
        question=body.question,
        history=[Turn(turn.question, turn.answer) for turn in body.history],
    )
    code = answer.error_code
    return HelpResponse(
        status="failed" if code else "answered",
        answer=None if code else answer.text,
        truncated=answer.truncated,
        error_code=code,
        message=HELP_MESSAGES[code] if code else None,
    )
