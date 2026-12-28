"""메일 보내기 (TRD 6.3, 12.2의 SMTP_*).

본문에 비밀번호 재설정 링크가 들어가므로 TLS가 아니면 보내지 않고, 내용과 주소를 로그에 남기지
않는다. smtplib의 디버그 출력(`set_debuglevel`)도 켜지 않는다.
"""

import io
import logging
import queue
import re
import smtplib
import socket
import ssl
import threading
import time
from collections.abc import Buffer, Callable
from contextlib import suppress
from contextvars import copy_context
from email.headerregistry import Address
from email.message import EmailMessage
from email.utils import localtime, make_msgid
from functools import partial
from typing import Any
from urllib.parse import urlsplit

from app.config import MAIL_ADDRESS, MAIL_FROM, Settings

IMPLICIT_TLS_PORT = 465
# 연결과 응답을 기다리는 시간. 전체가 아니라 소켓 동작 하나마다 적용된다.
SMTP_TIMEOUT_SECONDS = 10
# 메일 한 통에 쓰는 전체 시간
SMTP_DEADLINE_SECONDS = 60
# 종료할 때 보내던 메일을 기다리는 시간. 서비스의 종료 대기 30초 안에 끝나야 한다 (TRD 12.1).
SHUTDOWN_WAIT_SECONDS = 5
MAX_PENDING_JOBS = 100

logger = logging.getLogger(__name__)


def send_mail(settings: Settings, *, to: str, subject: str, body: str) -> None:
    """메일 한 통을 보낸다. 실패하면 예외를 던진다. DB 연결을 잡고 부르지 않는다.

    465 포트는 처음부터 TLS로, 나머지는 STARTTLS로 연결한다. 서버 인증서를 확인하며, 서버가
    STARTTLS를 지원하지 않으면 평문으로 보내지 않고 실패한다.
    """
    if not settings.smtp_host or not settings.smtp_from:
        raise RuntimeError("SMTP가 설정되지 않았습니다.")
    sender = _parse_from(settings.smtp_from)
    message = EmailMessage()
    message["From"] = sender
    message["To"] = _parse_to(to)
    message["Subject"] = subject
    message["Date"] = localtime()
    message["Message-ID"] = make_msgid(domain=sender.domain)
    message["Auto-Submitted"] = "auto-generated"  # 부재중 자동 답장을 막는다.
    message.set_content(body, cte="base64")

    context = ssl.create_default_context()
    # 정하지 않으면 smtplib가 컴퓨터 이름을 쓰는데, 거절하는 메일 서버가 있다.
    hello = urlsplit(settings.public_origin).hostname
    implicit_tls = settings.smtp_port == IMPLICIT_TLS_PORT
    client: smtplib.SMTP
    if implicit_tls:
        client = _SmtpSsl(
            settings.smtp_host,
            settings.smtp_port,
            local_hostname=hello,
            timeout=SMTP_TIMEOUT_SECONDS,
            context=context,
        )
    else:
        client = _Smtp(
            settings.smtp_host,
            settings.smtp_port,
            local_hostname=hello,
            timeout=SMTP_TIMEOUT_SECONDS,
        )
    try:
        if not implicit_tls:
            client.starttls(context=context)
        if settings.smtp_user and settings.smtp_password:
            client.login(settings.smtp_user, settings.smtp_password.get_secret_value())
        client.send_message(message, from_addr=sender.addr_spec, to_addrs=[to])
        # 서버가 메일을 받았으므로 인사하고 끊는 동안의 오류는 실패가 아니다.
        with suppress(OSError):  # SMTPException도 OSError다.
            client.quit()
    finally:
        with suppress(OSError):
            client.close()


class _DeadlineReader(io.RawIOBase):
    """전체 제한 시간이 지나면 더 읽지 않는다."""

    def __init__(self, sock: socket.socket, deadline: float) -> None:
        self._sock = sock
        self._deadline = deadline

    def readable(self) -> bool:
        return True

    def readinto(self, buffer: Buffer) -> int:
        _limit_timeout(self._sock, self._deadline)
        return self._sock.recv_into(buffer)


def _limit_timeout(sock: socket.socket, deadline: float) -> None:
    left = deadline - time.monotonic()
    if left <= 0:
        raise TimeoutError
    sock.settimeout(min(left, SMTP_TIMEOUT_SECONDS))


class _Smtp(smtplib.SMTP):
    """연결부터 끝까지의 전체 시간을 제한한다.

    소켓의 제한 시간은 읽을 때마다 새로 시작하므로, 응답을 조금씩 보내는 서버는 끝없이 붙잡을 수
    있다. TLS 연결은 파이썬이 한 동작으로 보고 시간을 재므로 따로 다루지 않는다.
    """

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        self._deadline = time.monotonic() + SMTP_DEADLINE_SECONDS
        super().__init__(*args, **kwargs)  # 여기서 연결하고 첫 응답을 읽는다.

    def getreply(self) -> tuple[int, bytes]:
        if self.file is None and self.sock:
            self.file = io.BufferedReader(_DeadlineReader(self.sock, self._deadline))
        return super().getreply()

    def send(self, s: Buffer | str) -> None:
        if self.sock:
            _limit_timeout(self.sock, self._deadline)
        super().send(s)


class _SmtpSsl(_Smtp, smtplib.SMTP_SSL):
    pass


def _parse_from(value: str) -> Address:
    match = MAIL_FROM.fullmatch(value)
    assert match  # Settings가 시작할 때 확인했다.
    username, domain = (match["address"] or match["bare"]).split("@")
    return Address(match["name"] or "", username, domain)


def _parse_to(value: str) -> Address:
    # 가입 규칙은 `a,b@x.com`이나 `a(b)@x.com`도 받는다. smtplib가 이런 값을 다른 주소로 해석해
    # 남에게 링크를 보낼 수 있으므로 막는다.
    if not re.fullmatch(MAIL_ADDRESS, value):
        raise ValueError("메일을 보낼 수 없는 주소입니다.")
    username, domain = value.split("@")
    return Address(username=username, domain=domain)


class MailQueue:
    """메일 작업을 스레드 하나에서 차례로 실행한다. 앱마다 하나다.

    느린 메일 서버가 API와 함께 쓰는 스레드를 차지하지 않게 하고, 한 회원이 여러 번 요청해도
    마지막에 보낸 링크가 유효하게 순서를 지킨다. 메모리에만 있으므로 서버가 멈추면 사라진다.
    """

    def __init__(self) -> None:
        self._jobs: queue.SimpleQueue[Callable[[], None] | None] = queue.SimpleQueue()
        self._slots = threading.BoundedSemaphore(MAX_PENDING_JOBS)
        self._closed = threading.Event()
        # ThreadPoolExecutor의 스레드는 프로세스가 끝날 때 무조건 기다리므로 쓰지 않는다.
        self._thread = threading.Thread(target=self._work, name="mail", daemon=True)
        self._thread.start()

    def submit(self, job: Callable[[], None]) -> None:
        """바로 돌아온다. 밀린 작업이 너무 많으면 버리고 로그에 남긴다."""
        if not self._slots.acquire(blocking=False):
            logger.error("mail queue is full")
            return
        # 로그에 요청 ID가 남도록 문맥을 함께 넘긴다.
        self._jobs.put(partial(copy_context().run, self._run, job))

    def _work(self) -> None:
        while (job := self._jobs.get()) and not self._closed.is_set():
            job()

    def _run(self, job: Callable[[], None]) -> None:
        try:
            job()
        except Exception:
            logger.exception("mail job failed")
        finally:
            self._slots.release()

    def close(self) -> None:
        """실행 중인 작업만 잠시 기다린다. 기다리던 작업은 버린다."""
        self._closed.set()
        self._jobs.put(None)
        self._thread.join(SHUTDOWN_WAIT_SECONDS)
        if self._thread.is_alive():
            logger.warning("mail job abandoned at shutdown")
