"""가입 (API 계약 3.2)."""

from fastapi import APIRouter
from pydantic import Field

from app.db import SessionDep
from app.inputs import Email, NewPassword, RequestModel, UserName
from app.services.users import create_user

router = APIRouter(prefix="/api/auth")


class SignupRequest(RequestModel):
    email: Email
    password: NewPassword = Field(repr=False)
    name: UserName


@router.post("/signup", status_code=202)
def signup(body: SignupRequest, session: SessionDep) -> dict[str, str]:
    # 이미 있는 이메일이어도 알리지 않으므로 결과를 보지 않는다.
    create_user(
        session,
        email=body.email,
        password=body.password,
        name=body.name,
        role="member",
        status="pending",
    )
    return {"message": "가입 신청을 받았습니다. 관리자가 승인하면 로그인할 수 있습니다."}
