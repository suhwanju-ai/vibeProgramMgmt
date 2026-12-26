"""가입, 로그인, 로그아웃, 비밀번호 재설정 (API 계약 3.2~3.4, 3.6, 3.7)."""

from functools import partial

from fastapi import APIRouter, BackgroundTasks, Request, Response
from pydantic import Field

from app.db import SessionDep
from app.errors import AppError, ErrorCode
from app.inputs import Email, LoginPassword, NewPassword, RequestModel, ResetToken, UserName
from app.routers.me import Me, describe_me
from app.security import ClientIpDep, HashBusyError, RateLimiterDep, RateRule
from app.services.password_reset import mail_reset_link, reset_password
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
RESET_EMAIL = RateRule("reset-email", limit=3, window_seconds=3600)
RESET_IP = RateRule("reset-ip", limit=10, window_seconds=3600)
LOGIN_LIMITED = "로그인 시도가 많습니다. 잠시 뒤 다시 시도해 주세요."


class SignupRequest(RequestModel):
    email: Email
    password: NewPassword = Field(repr=False)
    name: UserName


class LoginRequest(RequestModel):
    email: Email
    password: LoginPassword = Field(repr=False)


class ResetRequest(RequestModel):
    email: Email


class ResetConfirmRequest(RequestModel):
    token: ResetToken = Field(repr=False)
    password: NewPassword = Field(repr=False)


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
    return describe_me(session, user, request.app.state.settings)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, session: SessionDep) -> None:
    if token := read_session_cookie(request):
        log_out(session, token)
    delete_session_cookie(response, request.app.state.settings)


@router.post("/password-reset", status_code=202)
def request_password_reset(
    body: ResetRequest,
    request: Request,
    background: BackgroundTasks,
    limiter: RateLimiterDep,
    ip: ClientIpDep,
) -> dict[str, str]:
    # 가입 여부와 관계없이 세고, 여기서는 회원을 조회하지 않는다.
    limiter.acquire((RESET_EMAIL, body.email), (RESET_IP, ip))
    state = request.app.state
    if not state.settings.smtp_host:
        return {
            "delivery": "admin",
            "message": "메일을 보낼 수 없습니다. 관리자에게 재설정 링크를 요청해 주세요.",
        }
    job = partial(mail_reset_link, state.session_factory, state.settings, body.email)
    background.add_task(state.mail_queue.submit, job)  # 응답을 보낸 뒤에 줄을 세운다.
    return {
        "delivery": "email",
        "message": "가입된 이메일이면 재설정 링크를 보냈습니다. 30분 안에 사용해 주세요.",
    }


@router.post("/password-reset/confirm", status_code=204)
def confirm_password_reset(
    body: ResetConfirmRequest, request: Request, session: SessionDep, limiter: RateLimiterDep
) -> None:
    user = reset_password(session, token=body.token, password=body.password)
    request.state.user_id = str(user.id)
    # 링크를 연 곳과 로그인이 막힌 곳의 IP가 다를 수 있어 모든 IP에서 지운다. 이메일에는 공백이
    # 없으므로 다른 계정의 횟수는 지워지지 않는다. IP만으로 세는 한도는 그대로 둔다.
    limiter.reset_suffix(LOGIN_IP_EMAIL, f" {user.email}")
