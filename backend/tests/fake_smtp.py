"""이 컴퓨터 안에서만 도는 가짜 SMTP 서버. 받은 메일을 기억하고 어디로도 보내지 않는다."""

import base64
import socketserver
import ssl
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from email import message_from_bytes, policy
from email.message import EmailMessage
from ipaddress import ip_address
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID


@dataclass
class FakeSmtp:
    port: int = 0
    implicit_tls: bool = False
    offer_starttls: bool = True
    # 명령 이름 → 정상 응답 대신 줄 응답
    replies: dict[str, str] = field(default_factory=dict)
    # 이 명령(처음 연결은 CONNECT)에는 응답을 끝내지 않고 `drip`을 계속 조금씩 보낸다.
    drip_at: str | None = None
    drip: bytes = b"250-x\r\n"
    commands: list[tuple[str, bool]] = field(default_factory=list)  # (명령, TLS 여부)
    messages: list[EmailMessage] = field(default_factory=list)
    raw: list[bytes] = field(default_factory=list)

    def sent(self, name: str) -> list[str]:
        return [command for command, _ in self.commands if command.startswith(name)]


def make_certificate(directory: Path, host_ip: str = "127.0.0.1") -> Path:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "fake smtp")])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.IPAddress(ip_address(host_ip))]), critical=False
        )
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                key_cert_sign=True,
                crl_sign=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .sign(key, hashes.SHA256())
    )
    path = directory / f"smtp-{host_ip}.pem"
    path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        + certificate.public_bytes(serialization.Encoding.PEM)
    )
    return path


@contextmanager
def run_fake_smtp(state: FakeSmtp, certificate: Path) -> Iterator[FakeSmtp]:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certificate)

    class Handler(socketserver.BaseRequestHandler):
        def handle(self) -> None:
            try:
                self.talk()
            except OSError:
                pass  # 인증서를 거절한 클라이언트가 연결을 끊었다.
            finally:
                self.request.close()

        def talk(self) -> None:
            secure = state.implicit_tls
            if secure:
                self.request = context.wrap_socket(self.request, server_side=True)
            reader = self.request.makefile("rb")

            def reply(text: str) -> None:
                self.request.sendall(text.encode() + b"\r\n")

            def drip() -> None:
                while True:  # 클라이언트가 끊으면 OSError로 끝난다.
                    self.request.sendall(state.drip)
                    time.sleep(0.05)

            if state.drip_at == "CONNECT":
                drip()
            reply("220 fake")
            while line := reader.readline():
                command = line.decode().rstrip("\r\n")
                verb, space, rest = command.partition(" ")
                name = verb.upper()
                state.commands.append((name + space + rest, secure))
                if name == state.drip_at:
                    drip()
                elif name in state.replies:
                    reply(state.replies[name])
                elif name == "EHLO":
                    if state.offer_starttls and not secure:
                        reply("250-fake\r\n250 STARTTLS")
                    else:
                        reply("250-fake\r\n250-SMTPUTF8\r\n250 AUTH PLAIN")
                elif name == "STARTTLS":
                    reply("220 go")
                    reader.close()
                    self.request = context.wrap_socket(self.request, server_side=True)
                    reader = self.request.makefile("rb")
                    secure = True
                elif name == "AUTH":
                    reply("235 ok")
                elif name == "DATA":
                    reply("354 go")
                    lines = []
                    while (data := reader.readline()) not in (b".\r\n", b""):
                        lines.append(data)
                    raw = b"".join(lines)
                    state.raw.append(raw)
                    state.messages.append(message_from_bytes(raw, policy=policy.default))
                    reply("250 ok")
                elif name == "QUIT":
                    reply("221 bye")
                    return
                else:
                    reply("250 ok")

    class Server(socketserver.ThreadingTCPServer):
        daemon_threads = True

    with Server(("127.0.0.1", 0), Handler) as server:
        state.port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        try:
            yield state
        finally:
            server.shutdown()
            thread.join()


def plain_credentials(command: str) -> list[str]:
    """`AUTH PLAIN <base64>`의 사용자와 비밀번호."""
    return base64.b64decode(command.split(" ")[2]).decode().split("\0")[1:]
