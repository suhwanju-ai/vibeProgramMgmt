"""메일 보내기 (TRD 6.3). 모두 이 컴퓨터의 가짜 서버로 보낸다."""

import json
import smtplib
import socket
import ssl
import threading
import time
from pathlib import Path

import pytest

from app.config import Settings
from app.logs import configure_logging, request_id_var
from app.services import mailer
from app.services.mailer import MailQueue, send_mail
from tests.conftest import make_settings
from tests.fake_smtp import FakeSmtp, make_certificate, plain_credentials, run_fake_smtp

TO = "user@example.com"
BODY = "링크: https://portal.example.com/reset-password#token=sensitive-token\n"


@pytest.fixture
def certificate(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """가짜 서버의 인증서를 믿게 한다."""
    path = make_certificate(tmp_path)
    monkeypatch.setenv("SSL_CERT_FILE", str(path))
    return path


def smtp_settings(server: FakeSmtp, **overrides: object) -> Settings:
    values: dict[str, object] = {
        "public_origin": "https://portal.example.com",
        "smtp_host": "127.0.0.1",
        "smtp_port": server.port,
        "smtp_user": "mail-user",
        "smtp_password": "sensitive-password",
        "smtp_from": "프로그램 포털 <portal@example.com>",
    }
    return make_settings(**(values | overrides))


def send(settings: Settings, to: str = TO) -> None:
    send_mail(settings, to=to, subject="비밀번호 재설정", body=BODY)


def test_starttls(certificate: Path) -> None:
    with run_fake_smtp(FakeSmtp(), certificate) as server:
        send(smtp_settings(server))
    [message] = server.messages
    assert message["From"] == "프로그램 포털 <portal@example.com>"
    assert message["To"] == TO
    assert message["Subject"] == "비밀번호 재설정"
    assert message["Message-ID"].endswith("@example.com>")
    assert message["Auto-Submitted"] == "auto-generated"
    assert message["Date"]
    assert message.get_content() == BODY
    server.raw[0].decode("ascii")  # 8비트를 지원하지 않는 서버도 받을 수 있다.

    # 로그인과 메일은 TLS로 바꾼 뒤에만 보낸다.
    plain = [command.split(" ")[0] for command, secure in server.commands if not secure]
    assert plain == ["EHLO", "STARTTLS"]
    [auth] = server.sent("AUTH")
    assert plain_credentials(auth) == ["mail-user", "sensitive-password"]
    assert server.sent("EHLO")[0] == "EHLO portal.example.com"
    assert server.sent("RCPT") == [f"RCPT to:<{TO}>"]
    assert server.sent("MAIL")[0].startswith("MAIL from:<portal@example.com>")


def test_implicit_tls_without_login(certificate: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with run_fake_smtp(FakeSmtp(implicit_tls=True), certificate) as server:
        monkeypatch.setattr(mailer, "IMPLICIT_TLS_PORT", server.port)
        send(smtp_settings(server, smtp_user=None, smtp_password=None))
    assert len(server.messages) == 1
    assert server.sent("AUTH") == server.sent("STARTTLS") == []


def test_never_sends_without_tls(certificate: Path) -> None:
    with run_fake_smtp(FakeSmtp(offer_starttls=False), certificate) as server:
        with pytest.raises(smtplib.SMTPNotSupportedError):
            send(smtp_settings(server))
    assert server.sent("AUTH") == server.sent("MAIL") == []
    assert not server.messages


@pytest.mark.parametrize("host_ip", ["127.0.0.1", "192.0.2.1"], ids=["untrusted", "other-host"])
def test_wrong_certificate(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, host_ip: str) -> None:
    certificate = make_certificate(tmp_path, host_ip)
    if host_ip != "127.0.0.1":  # 믿는 인증서지만 다른 서버의 것이다.
        monkeypatch.setenv("SSL_CERT_FILE", str(certificate))
    with run_fake_smtp(FakeSmtp(), certificate) as server:
        with pytest.raises(ssl.SSLCertVerificationError):
            send(smtp_settings(server))
    assert server.sent("AUTH") == []
    assert not server.messages


@pytest.mark.parametrize(
    "to",
    [
        "user@example.com\r\nBcc: other@example.com",
        "user@example.com\nRCPT TO:<other@example.com>",
        "other@example.com,user@example.com",
        "other,user@example.com",
        "user(x)@example.com",
        "<user@example.com>",
        '"user"@example.com',
        "user",
    ],
)
def test_unsafe_recipient_is_refused(to: str) -> None:
    # 연결하기 전에 거절하므로 포트가 닫혀 있어도 ValueError다.
    with pytest.raises(ValueError):
        send(smtp_settings(FakeSmtp(port=1)), to)


def test_non_ascii_recipient(certificate: Path) -> None:
    with run_fake_smtp(FakeSmtp(), certificate) as server:
        send(smtp_settings(server), "사용자@example.com")
    assert server.sent("RCPT") == ["RCPT to:<사용자@example.com>"]
    assert server.messages[0].get_content() == BODY


def test_silent_server_times_out(monkeypatch: pytest.MonkeyPatch) -> None:
    assert mailer.SMTP_TIMEOUT_SECONDS == 10
    monkeypatch.setattr(mailer, "SMTP_TIMEOUT_SECONDS", 0.2)
    with socket.create_server(("127.0.0.1", 0)) as listener:
        settings = smtp_settings(FakeSmtp(port=listener.getsockname()[1]))
        started = time.monotonic()
        with pytest.raises(smtplib.SMTPServerDisconnected):
            send(settings)
        assert time.monotonic() - started < 5


@pytest.mark.parametrize("drip", [b"250-x\r\n", b"2"], ids=["lines", "bytes"])
@pytest.mark.parametrize(
    ("drip_at", "implicit_tls"),
    [("CONNECT", False), ("CONNECT", True), ("EHLO", False), ("MAIL", False), ("RCPT", True)],
)
def test_dripping_server_hits_total_deadline(
    certificate: Path,
    monkeypatch: pytest.MonkeyPatch,
    drip_at: str,
    implicit_tls: bool,
    drip: bytes,
) -> None:
    """계속 조금씩 답해 소켓 제한 시간에는 걸리지 않는 서버."""
    assert mailer.SMTP_DEADLINE_SECONDS == 60
    monkeypatch.setattr(mailer, "SMTP_DEADLINE_SECONDS", 0.5)
    state = FakeSmtp(implicit_tls=implicit_tls, drip_at=drip_at, drip=drip)
    with run_fake_smtp(state, certificate) as server:
        if implicit_tls:
            monkeypatch.setattr(mailer, "IMPLICIT_TLS_PORT", server.port)
        started = time.monotonic()
        with pytest.raises(smtplib.SMTPServerDisconnected):
            send(smtp_settings(server))
        assert 0.4 < time.monotonic() - started < 3
    assert not server.messages


@pytest.mark.parametrize("ending", ["421", "garbage", "drip"])
def test_error_after_delivery_is_not_a_failure(
    certificate: Path, monkeypatch: pytest.MonkeyPatch, ending: str
) -> None:
    state = FakeSmtp()
    if ending == "drip":
        monkeypatch.setattr(mailer, "SMTP_DEADLINE_SECONDS", 1)
        state.drip_at = "QUIT"
    else:
        state.replies["QUIT"] = "421 closing" if ending == "421" else "x" * 10_000
    with run_fake_smtp(state, certificate) as server:
        send(smtp_settings(server))
    assert len(server.messages) == 1
    assert server.sent("QUIT") == ["QUIT"]


def test_connection_closed_after_delivery(
    certificate: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def disconnected(_: object) -> None:
        raise smtplib.SMTPServerDisconnected

    monkeypatch.setattr(smtplib.SMTP, "quit", disconnected)
    with run_fake_smtp(FakeSmtp(), certificate) as server:
        send(smtp_settings(server))
    assert len(server.messages) == 1


# --- 줄 세우기 ---


def test_dripping_server_does_not_block_next_job(
    certificate: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(mailer, "SMTP_DEADLINE_SECONDS", 0.3)
    queue = MailQueue()
    finished = threading.Event()
    with run_fake_smtp(FakeSmtp(drip_at="CONNECT"), certificate) as server:
        settings = smtp_settings(server)
        queue.submit(lambda: send(settings))
        queue.submit(finished.set)
        assert finished.wait(3)
    queue.close()


def test_close_has_a_time_limit(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    assert mailer.SHUTDOWN_WAIT_SECONDS == 5
    monkeypatch.setattr(mailer, "SHUTDOWN_WAIT_SECONDS", 0.2)
    configure_logging()
    queue = MailQueue()
    started, release = threading.Event(), threading.Event()

    def stuck() -> None:
        started.set()
        release.wait(10)

    queue.submit(stuck)
    assert started.wait(5)
    before = time.monotonic()
    queue.close()
    assert time.monotonic() - before < 3
    assert "mail job abandoned at shutdown" in capsys.readouterr().out
    # 프로세스가 끝날 때도 이 스레드를 기다리지 않는다.
    [thread] = [item for item in threading.enumerate() if item is queue._thread]
    assert thread.daemon
    release.set()
    thread.join(5)


def test_queue_runs_in_order_and_survives_failures(capsys: pytest.CaptureFixture[str]) -> None:
    configure_logging()
    queue = MailQueue()
    done: list[int] = []

    def fail() -> None:
        raise RuntimeError("sensitive-error")

    token = request_id_var.set("request-1")
    queue.submit(fail)
    request_id_var.reset(token)
    finished = threading.Event()
    for i in range(20):
        queue.submit(lambda i=i: done.append(i))  # type: ignore[misc]
    queue.submit(finished.set)
    assert finished.wait(5)
    queue.close()
    assert done == list(range(20))
    output = capsys.readouterr().out
    assert "sensitive" not in output
    [line] = [json.loads(line) for line in output.splitlines()]
    assert (line["message"], line["request_id"]) == ("mail job failed", "request-1")


def test_queue_is_bounded(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    configure_logging()
    monkeypatch.setattr(mailer, "MAX_PENDING_JOBS", 3)
    queue = MailQueue()
    release, finished = threading.Event(), threading.Event()
    done: list[int] = []
    queue.submit(lambda: _wait(release))
    for i in range(5):
        queue.submit(lambda i=i: done.append(i))  # type: ignore[misc]
    assert capsys.readouterr().out.count("mail queue is full") == 3
    release.set()
    deadline = time.monotonic() + 5
    while len(done) < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    queue.submit(finished.set)  # 자리가 나면 다시 받는다.
    assert finished.wait(5)
    queue.close()
    assert done == [0, 1]


def _wait(event: threading.Event) -> None:
    event.wait(5)


def test_close_does_not_wait_for_pending_jobs() -> None:
    queue = MailQueue()
    started, done = threading.Event(), []

    def slow() -> None:
        started.set()
        time.sleep(0.2)
        done.append("running")

    queue.submit(slow)
    queue.submit(lambda: done.append("pending"))
    assert started.wait(5)
    queue.close()
    assert done == ["running"]
