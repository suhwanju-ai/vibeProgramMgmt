"""회원이 넣은 주소로 보내는 요청의 SSRF 방어 (이슈 #26, W-5, 6단계 계약 6.3).

DNS는 바꿔 끼우고 외부 사이트는 respx로 모의한다. 실제 소켓은 이 컴퓨터(127.0.0.1)에만 쓴다.
"""

import socket
import ssl
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from ipaddress import ip_address
from pathlib import Path

import httpx
import pytest
import respx
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from app.services import site_client
from app.services.site_client import AddressKind, check_site, classify

PUBLIC_IP = "8.8.8.8"
OTHER_IP = "9.9.9.9"
LOCAL = "127.0.0.1"


class Dns:
    """이름표. 물을 때마다 센다. 답이 여러 번이면 차례로 주고 마지막 답을 되풀이한다."""

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.answers: dict[str, list[list[str]]] = {}

    def set(self, host: str, *answers: list[str]) -> None:
        self.answers[host] = list(answers)

    def __call__(self, host: str, port: int) -> list[str]:
        self.asked.append(host)
        try:
            return [str(ip_address(host))]
        except ValueError:
            pass
        found = self.answers.get(host)
        if not found:
            raise socket.gaierror(11001, "없는 이름")
        return found.pop(0) if len(found) > 1 else found[0]


@pytest.fixture
def dns(monkeypatch: pytest.MonkeyPatch) -> Dns:
    dns = Dns()
    dns.set("site.example", [PUBLIC_IP])
    monkeypatch.setattr(site_client, "resolve", dns)
    return dns


# --- 주소 분류 ---

FORBIDDEN = [
    *("169.254.0.1", "169.254.169.254", "fe80::1", "fe80::1%3", "224.0.0.1", "239.255.255.250"),
    *("ff02::1", "0.0.0.0", "::", "255.255.255.255"),
    # IPv6 안에 든 링크 로컬: 매핑, NAT64, 지역 NAT64, 6to4, 호환, SIIT, Teredo, ISATAP
    *("::ffff:169.254.169.254", "64:ff9b::a9fe:a9fe", "64:ff9b:1::a9fe:a9fe"),
    *("2002:a9fe:a9fe::1", "::169.254.169.254", "::ffff:0:169.254.169.254"),
    *("2001:0:808:808:0:0:5601:5601", "2001:470::5efe:a9fe:a9fe", "2001:470::200:5efe:a9fe:a9fe"),
    "::ffff:0.0.0.0",
    # 겹친 형식: 6to4 안의 ISATAP(앞은 공인, 사내), 6to4의 앞이 링크 로컬, Teredo 안의 ISATAP
    *("2002:808:808::5efe:a9fe:a9fe", "2002:a00:1::200:5efe:a9fe:a9fe"),
    *("2002:a9fe:a9fe::5efe:808:808", "2001:0:808:808:0:5efe:a9fe:a9fe"),
]
INTERNAL = [
    *("10.0.0.1", "172.16.0.1", "192.168.0.10", "127.0.0.1", "127.9.9.9", "100.64.0.1", "::1"),
    *("fc00::1", "fd00:ec2::254", "fec0::1", "0.1.2.3", "192.0.2.1", "240.0.0.1", "198.18.0.1"),
    *("2001:db8::1", "5f00::1", "2001:0:808:808::1"),
    *("::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "64:ff9b::a00:1"),
    *("64:ff9b:1::808:808", "2002:7f00:1::", "2002:c0a8:a::1", "::127.0.0.1", "::10.0.0.1"),
    *("2002:808:808::5efe:a00:1", "2002:808:808:1:200:5efe:7f00:1", "2002:a00:1::5efe:808:808"),
    "2001:0:808:808:0:5efe:a00:1",
    *("::ffff:0:127.0.0.1", "2001:470::5efe:127.0.0.1", "2001:470::200:5efe:10.0.0.1"),
]
PUBLIC = [
    *("8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.0.1", "100.128.0.1"),
    *("2001:4860:4860::8888", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1"),
    *("2002:808:808::5efe:909:909", "2001:470::5efe:808:808"),
]


@pytest.mark.parametrize(
    ("raw", "kind"),
    [
        *((raw, AddressKind.FORBIDDEN) for raw in FORBIDDEN),
        *((raw, AddressKind.INTERNAL) for raw in INTERNAL),
        *((raw, AddressKind.PUBLIC) for raw in PUBLIC),
    ],
)
def test_classify(raw: str, kind: AddressKind) -> None:
    assert classify(ip_address(raw)) is kind


# --- 막을 주소에는 요청이 나가지 않는다 ---


@pytest.mark.parametrize("raw", [*FORBIDDEN, *INTERNAL])
def test_name_pointing_inside_gets_no_request(
    dns: Dns, outside: respx.MockRouter, raw: str
) -> None:
    everything = outside.route().respond(200)
    dns.set("site.example", [raw])
    result = check_site("http://site.example/", None)
    is_internal = raw in INTERNAL
    assert result.error == ("ADDRESS_INTERNAL" if is_internal else "ADDRESS_FORBIDDEN")
    assert result.internal_ip == (str(ip_address(raw)) if is_internal else None)
    # 공인 IP와 섞여 있어도 마찬가지다.
    dns.set("site.example", [PUBLIC_IP, raw])
    assert check_site("https://site.example/", None).error == result.error
    assert not everything.called


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/",
        "http://[::1]:8000/",
        "http://[::ffff:10.0.0.1]/",
        "http://[64:ff9b::7f00:1]/",
        "http://169.254.169.254/latest/meta-data/",
    ],
)
def test_ip_in_the_address(dns: Dns, outside: respx.MockRouter, url: str) -> None:
    everything = outside.route().respond(200)
    assert check_site(url, None).error in ("ADDRESS_INTERNAL", "ADDRESS_FORBIDDEN")
    assert not everything.called


@pytest.mark.parametrize("host", ["2130706433", "0x7f000001", "127.1", "localhost"])
def test_loopback_in_disguise(
    monkeypatch: pytest.MonkeyPatch, outside: respx.MockRouter, host: str
) -> None:
    """숫자로 쓴 IP는 운영체제가 푼 결과로 판단한다. 이름을 묻지 않으므로 실제 함수를 쓴다."""
    monkeypatch.setattr(
        site_client,
        "resolve",
        lambda host, port: [str(info[4][0]) for info in socket.getaddrinfo(host, port)],
    )
    everything = outside.route().respond(200)
    result = check_site(f"http://{host}/", None)
    assert result.error in ("ADDRESS_INTERNAL", "DNS_FAILED")
    assert not everything.called


def test_internal_ip_is_the_smallest_ipv4(dns: Dns) -> None:
    dns.set("site.example", ["fd00::1", "192.168.0.20", PUBLIC_IP, "192.168.0.3"])
    assert check_site("http://site.example/", None).internal_ip == "192.168.0.3"
    dns.set("site.example", ["fd00::2", "fd00::1"])
    assert check_site("http://site.example/", None).internal_ip == "fd00::1"


@pytest.mark.parametrize(
    ("port", "allowed"),
    [(0, 0), (22, 0), (25, 0), (81, 0), (1023, 0), (80, 1), (443, 1), (1024, 1), (65535, 1)],
)
def test_ports(dns: Dns, outside: respx.MockRouter, port: int, allowed: int) -> None:
    everything = outside.route().respond(200)
    result = check_site(f"http://site.example:{port}/", None)
    assert result.error == (None if allowed else "ADDRESS_FORBIDDEN")
    assert everything.call_count == len(dns.asked) == allowed


# --- 검사한 IP로만 연결한다 ---


def test_connects_to_the_checked_ip_only(dns: Dns, outside: respx.MockRouter) -> None:
    """이름은 한 번만 찾는다. 그 뒤에 사내 주소로 바뀌어도 검사한 IP로 간다."""
    dns.set("site.example", [PUBLIC_IP], [LOCAL])
    everything = outside.route().respond(200)
    result = check_site("https://site.example:8443/a%20b?q=1#secret", None)
    assert (result.error, result.http_status) == (None, 200)
    [call] = everything.calls
    assert str(call.request.url) == f"https://{PUBLIC_IP}:8443/a%20b?q=1"
    assert call.request.headers["host"] == "site.example:8443"
    assert call.request.extensions["sni_hostname"] == "site.example"
    assert dns.asked == ["site.example"]
    assert check_site("https://site.example:8443/", None).error == "ADDRESS_INTERNAL"
    assert everything.call_count == 1


def test_request_carries_nothing_extra(
    dns: Dns, outside: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name in ("HTTP_PROXY", "ALL_PROXY", "http_proxy"):
        monkeypatch.setenv(name, "http://127.0.0.1:9")
    route = outside.route().respond(200, headers={"Set-Cookie": "a=1"})
    # 입력 검사가 막는 모양이지만, 저장되어 있어도 인증 헤더를 보내지 않는다.
    check_site("http://user:password@site.example/", None)
    check_site("http://site.example/", None)
    for call in route.calls:
        headers = call.request.headers
        assert call.request.method == "GET"
        assert headers["user-agent"] == "program-portal"
        assert headers["host"] == "site.example"
        assert "authorization" not in headers and "cookie" not in headers
        assert call.request.url.host == PUBLIC_IP


def test_international_name(dns: Dns, outside: respx.MockRouter) -> None:
    dns.set("xn--3e0b707e.example", [PUBLIC_IP])
    route = outside.route().respond(200)
    assert check_site("http://한국.example/", None).error is None
    assert route.calls.last.request.headers["host"] == "xn--3e0b707e.example"


@pytest.mark.parametrize(
    "url", ["http://" + "a" * 300 + ".example/", "http://xn--a/", "http://a..b/"]
)
def test_unusable_names(dns: Dns, url: str) -> None:
    assert check_site(url, None).error == "DNS_FAILED"


def test_unknown_name(dns: Dns) -> None:
    result = check_site("http://nowhere.example/", None)
    assert (result.error, result.is_connected) == ("DNS_FAILED", False)


def test_tries_other_addresses_ipv4_first(dns: Dns, outside: respx.MockRouter) -> None:
    dns.set("site.example", ["2001:4860:4860::8888", PUBLIC_IP, OTHER_IP])
    outside.get(f"http://{PUBLIC_IP}/").mock(side_effect=httpx.ConnectError)
    second = outside.get(f"http://{OTHER_IP}/").respond(200)
    assert check_site("http://site.example/", None).error is None
    assert second.called and len(outside.calls) == 2
    outside.route().mock(side_effect=httpx.ConnectError)
    second.mock(side_effect=httpx.ConnectTimeout)
    dns.set("site.example", ["9.9.9.1", "9.9.9.2", "9.9.9.3", "9.9.9.4"])
    before = len(outside.calls)
    result = check_site("http://site.example/", None)
    assert (result.error, result.is_connected) == ("CONNECT_FAILED", False)
    assert len(outside.calls) == before + 3


def test_redirect_is_not_followed(dns: Dns, outside: respx.MockRouter) -> None:
    inside = outside.route(host="169.254.169.254").respond(200)
    outside.get(f"http://{PUBLIC_IP}/").respond(
        302, headers={"Location": "http://169.254.169.254/"}
    )
    result = check_site("http://site.example/", None)
    assert (result.error, result.http_status) == (None, 302)
    assert not inside.called and len(outside.calls) == 1


# --- 허용한 사내 주소 ---


def test_approved_address_is_the_only_one_used(dns: Dns, outside: respx.MockRouter) -> None:
    route = outside.route().respond(200)
    dns.set("site.example", ["192.168.0.3", PUBLIC_IP, "192.168.0.10"])
    assert check_site("http://site.example/", "192.168.0.10").error is None
    assert [call.request.url.host for call in route.calls] == ["192.168.0.10"]
    dns.set("site.example", ["192.168.0.3"])
    assert check_site("http://site.example/", "192.168.0.10").error == "ADDRESS_INTERNAL"
    # 허용할 수 없는 주소가 섞이면 허용한 IP로도 가지 않는다.
    dns.set("site.example", ["192.168.0.10", "169.254.169.254"])
    assert check_site("http://site.example/", "192.168.0.10").error == "ADDRESS_FORBIDDEN"
    dns.set("site.example", ["169.254.169.254"])
    assert check_site("http://site.example/", "169.254.169.254").error == "ADDRESS_FORBIDDEN"
    assert route.call_count == 1


# --- 응답 판단 (W-1) ---


@pytest.mark.parametrize(
    ("status", "is_up"),
    [
        *(
            (status, True)
            for status in (200, 204, 301, 302, 304, 307, 400, 401, 403, 405, 429, 600, 999)
        ),
        *((status, False) for status in (404, 410, 500, 502, 503, 599)),
    ],
)
def test_status(dns: Dns, outside: respx.MockRouter, status: int, is_up: bool) -> None:
    outside.route().respond(status)
    result = check_site("http://site.example/", None)
    assert result.error == (None if is_up else "HTTP_ERROR")
    assert (result.http_status, result.is_connected) == (status, True)


# --- 실제 소켓 (이 컴퓨터 안) ---


@contextmanager
def serve(answer: Callable[[socket.socket], None]) -> Iterator[tuple[int, list[bytes]]]:
    """127.0.0.1에서 연결마다 `answer`를 부르는 서버. 받은 요청도 준다."""
    listener = socket.create_server((LOCAL, 0))
    received: list[bytes] = []

    def handle(connection: socket.socket) -> None:
        with connection:
            try:
                connection.settimeout(20)
                received.append(connection.recv(65536))
                answer(connection)
            except OSError:
                pass  # 점검이 먼저 끊었다.

    def accept() -> None:
        while True:
            try:
                connection, _ = listener.accept()
            except OSError:
                return
            threading.Thread(target=handle, args=(connection,), daemon=True).start()

    threading.Thread(target=accept, daemon=True).start()
    try:
        yield listener.getsockname()[1], received
    finally:
        listener.close()


@pytest.fixture
def local(dns: Dns, outside: respx.MockRouter) -> Dns:
    """`site.example`이 이 컴퓨터를 가리키고, 그곳으로만 실제로 연결한다."""
    outside.route(host=LOCAL).pass_through()
    dns.set("site.example", [LOCAL])
    return dns


def test_real_request(local: Dns) -> None:
    with serve(lambda s: s.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")) as (
        port,
        received,
    ):
        assert check_site(f"http://site.example:{port}/x?y=1#z", LOCAL).http_status == 200
    [request] = received
    assert request.startswith(b"GET /x?y=1 HTTP/1.1\r\n")
    assert f"host: site.example:{port}\r\n".encode() in request.lower()


def test_endless_body_is_not_read(local: Dns) -> None:
    sent = [0]

    def answer(connection: socket.socket) -> None:
        connection.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
        while True:
            sent[0] += connection.send(b"x" * 65536)

    with serve(answer) as (port, _):
        started = time.monotonic()
        assert check_site(f"http://site.example:{port}/", LOCAL).error is None
        assert time.monotonic() - started < 5
        time.sleep(0.3)
        after = sent[0]
        time.sleep(0.3)
        assert sent[0] == after  # 끊었으므로 더 보내지 못한다.


def _drip(connection: socket.socket, data: bytes) -> None:
    while True:
        connection.sendall(data)
        time.sleep(0.05)


@pytest.mark.parametrize("kind", ["silent", "headers", "informational"])
def test_unfinished_answers_are_cut(local: Dns, monkeypatch: pytest.MonkeyPatch, kind: str) -> None:
    """조각마다 새로 세는 제한 시간을 피해 조금씩 보내도 전체 시간에서 끊는다."""
    monkeypatch.setattr(site_client, "TOTAL_SECONDS", 0.8)

    def answer(connection: socket.socket) -> None:
        if kind == "silent":
            connection.recv(1)
        elif kind == "headers":
            connection.sendall(b"HTTP/1.1 200 OK\r\n")
            _drip(connection, b"X-A: b\r\n")
        else:
            _drip(connection, b"HTTP/1.1 100 Continue\r\n\r\n")

    with serve(answer) as (port, _):
        started = time.monotonic()
        result = check_site(f"http://site.example:{port}/", LOCAL)
        assert time.monotonic() - started < 3
    assert (result.error, result.is_connected) == ("TIMEOUT", True)


def test_stalled_tls_counts_as_connected(local: Dns, monkeypatch: pytest.MonkeyPatch) -> None:
    """TCP는 받았으므로 포털의 인터넷은 된다."""
    monkeypatch.setattr(site_client, "TOTAL_SECONDS", 0.8)
    with serve(lambda connection: _drip(connection, b"")) as (port, _):
        result = check_site(f"https://site.example:{port}/", LOCAL)
    assert (result.error, result.is_connected) == ("TIMEOUT", True)
    with serve(lambda connection: None) as (port, _):  # 협상하다 끊는다.
        result = check_site(f"https://site.example:{port}/", LOCAL)
    assert result.error in ("CONNECT_FAILED", "TLS_FAILED") and result.is_connected


def test_overtime_keeps_the_addresses(dns: Dns, monkeypatch: pytest.MonkeyPatch) -> None:
    """답이 없는 서버의 사이트끼리 같은 곳인지 IP로 알 수 있어야 한다."""
    monkeypatch.setattr(site_client, "TOTAL_SECONDS", 0.3)
    monkeypatch.setattr(site_client, "read_status", lambda *_: time.sleep(1))
    result = check_site("http://site.example/", None)
    assert (result.error, result.is_connected) == ("TIMEOUT", False)
    assert result.addresses == {PUBLIC_IP}


def test_huge_headers_and_other_protocols(local: Dns) -> None:
    for data in (b"HTTP/1.1 200 OK\r\nX-A: " + b"a" * 2_000_000, b"SSH-2.0-OpenSSH\r\n\r\n", b""):

        def answer(connection: socket.socket, data: bytes = data) -> None:
            connection.sendall(data)

        with serve(answer) as (port, _):
            result = check_site(f"http://site.example:{port}/", LOCAL)
        assert (result.error, result.is_connected) == ("CONNECT_FAILED", True)


def test_closed_port(local: Dns) -> None:
    with socket.create_server((LOCAL, 0)) as unused:
        port = unused.getsockname()[1]
    result = check_site(f"http://site.example:{port}/", LOCAL)
    assert (result.error, result.is_connected) == ("CONNECT_FAILED", False)


def test_slow_dns_is_cut(monkeypatch: pytest.MonkeyPatch, outside: respx.MockRouter) -> None:
    monkeypatch.setattr(site_client, "TOTAL_SECONDS", 0.3)
    release = threading.Event()
    done = threading.Event()

    def resolve(host: str, port: int) -> list[str]:
        release.wait(20)
        done.set()
        return [PUBLIC_IP]

    monkeypatch.setattr(site_client, "resolve", resolve)
    everything = outside.route().respond(200)
    result = check_site("http://site.example/", None)
    assert (result.error, result.is_connected) == ("TIMEOUT", False)
    release.set()
    assert done.wait(20)
    time.sleep(0.1)
    assert not everything.called  # 늦게 답이 와도 요청을 보내지 않는다.


def _certificate(tmp_path: Path, name: str, *, expired: bool = False) -> Path:
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=10))
        .not_valid_after(now + timedelta(days=-1 if expired else 10))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(name)]), critical=False)
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .sign(key, hashes.SHA256())
    )
    path = tmp_path / f"{name}-{expired}.pem"
    path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        + certificate.public_bytes(serialization.Encoding.PEM)
    )
    return path


@pytest.mark.parametrize(
    ("name", "expired", "trusted", "error"),
    [
        ("site.example", False, True, None),
        ("other.example", False, True, "TLS_FAILED"),  # IP로 연결해도 원래 이름으로 확인한다.
        ("site.example", True, True, "TLS_FAILED"),
        ("site.example", False, False, "TLS_FAILED"),
    ],
)
def test_certificate(
    local: Dns,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    name: str,
    expired: bool,
    trusted: bool,
    error: str | None,
) -> None:
    path = _certificate(tmp_path, name, expired=expired)
    if trusted:
        context = ssl.create_default_context(cafile=str(path))
        monkeypatch.setattr(site_client, "_tls_context", lambda: context)
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(path)
    asked: list[str | None] = []
    server.sni_callback = lambda _, host, __: asked.append(host)
    listener = socket.create_server((LOCAL, 0))

    def answer() -> None:
        try:
            connection, _ = listener.accept()
            with server.wrap_socket(connection, server_side=True) as secure:
                secure.recv(65536)
                secure.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
        except OSError:
            pass  # 인증서를 받아들이지 않고 끊었다.

    thread = threading.Thread(target=answer, daemon=True)
    thread.start()
    port = listener.getsockname()[1]
    result = check_site(f"https://site.example:{port}/", LOCAL)
    thread.join(20)
    listener.close()
    assert (result.error, result.is_connected) == (error, True)
    assert asked == ["site.example"]


def test_causes_in_a_circle_end() -> None:
    first, second = ValueError(), OSError()
    first.__cause__, second.__cause__ = second, first
    assert list(site_client._causes(first)) == [first, second]


def test_result_does_not_show_addresses(dns: Dns) -> None:
    dns.set("site.example", ["192.168.0.10"])
    assert "192.168" not in repr(check_site("http://site.example/", None))
