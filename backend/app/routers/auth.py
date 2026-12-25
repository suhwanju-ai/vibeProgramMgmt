"""가입, 로그인, 로그아웃 (API 계약 3.2~3.4)."""

from fastapi import APIRouter, Request, Response
from pydantic import Field

from app.db import SessionDep
from app.errors import AppError, ErrorCode
from app.inputs import Email, LoginPassword, NewPassword, RequestModel, UserName
from app.routers.me import Me, describe_me
from app.security import ClientIpDep, HashBusyError, RateLimiterDep, RateRule
from app.services.sessions import (
    delete_session_cookie,
    log_in,
    log_out,
    read_session_cookie,
    set_session_cookie,
)
from app.services.users import create_user

router = APIRouter(prefix="/api/auth")

SIGNUP_IP = RateRule("signup-ip", limit=5, window_seconds=3600)
# 비밀번호가 맞아도 센다. 승인 대기 계정으로 비싼 검증을 끝없이 시키지 못하게 한다.
LOGIN_ATTEMPT_IP = RateRule("login-attempt-ip", limit=100, window_seconds=900)
LOGIN_IP = RateRule("login-ip", limit=50, window_seconds=900)
LOGIN_IP_EMAIL = RateRule("login-ip-email", limit=5, window_seconds=900)
LOGIN_LIMITED = "로그인 시도가 많습니다. 잠시 뒤 다시 시도해 주세요."


class SignupRequest(RequestModel):
    email: Email
    password: NewPassword = Field(repr=False)
    name: UserName


class LoginRequest(RequestModel):
    email: Email
    password: LoginPassword = Field(repr=False)


@router.post("/signup", status_code=202)
def signup(
    body: SignupRequest, session: SessionDep, limiter: RateLimiterDep, ip: ClientIpDep
) -> dict[str, str]:
    attempt = limiter.acquire((SIGNUP_IP, ip))
    # 이미 있는 이메일이어도 알리지 않으므로 결과를 보지 않는다.
    try:
        create_user(
            session,
            email=body.email,
            password=body.password,
            name=body.name,
            role="member",
            status="pending",
        )
    except HashBusyError:
        attempt.release()
        raise
    return {"message": "가입 신청을 받았습니다. 관리자가 승인하면 로그인할 수 있습니다."}


@router.post("/login")
def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    session: SessionDep,
    limiter: RateLimiterDep,
    ip: ClientIpDep,
) -> Me:
    # 먼저 실패로도 세고, 비밀번호가 틀린 것이 아니면 실패만 되돌린다. 끝난 뒤에 세면 동시에 보낸
    # 요청이 모두 한도를 통과한다.
    ip_email = f"{ip} {body.email}"
    attempt = limiter.acquire(
        (LOGIN_ATTEMPT_IP, ip),
        (LOGIN_IP, ip),
        (LOGIN_IP_EMAIL, ip_email),
        message=LOGIN_LIMITED,
    )
    try:
        user, token = log_in(
            session,
            email=body.email,
            password=body.password,
            old_token=read_session_cookie(request),
        )
    except HashBusyError as exc:  # 확인하지 못했으므로 어디에도 세지 않는다.
        attempt.release()
        raise AppError(exc.code, LOGIN_LIMITED, headers=exc.headers) from None
    except AppError as exc:
        if exc.code is not ErrorCode.INVALID_CREDENTIALS:  # 비밀번호는 맞았다.
            attempt.release(LOGIN_IP)
            limiter.reset(LOGIN_IP_EMAIL, ip_email)
        raise
    except Exception:
        attempt.release(LOGIN_IP, LOGIN_IP_EMAIL)
        raise
    attempt.release(LOGIN_IP)
    limiter.reset(LOGIN_IP_EMAIL, ip_email)

    request.state.user_id = str(user.id)
    set_session_cookie(response, request.app.state.settings, token)
    return describe_me(session, user)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, session: SessionDep) -> None:
    if token := read_session_cookie(request):
        log_out(session, token)
    delete_session_cookie(response, request.app.state.settings)
