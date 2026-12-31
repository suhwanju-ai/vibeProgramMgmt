"""속이거나 멈춘 사이트와, 점검과 겹치는 변경 (이슈 #26, W-5, 6단계 계약 6.2~6.4).

`test_site_client.py`와 `test_site_checks.py`가 모의로 본 것을 실제 소켓과 여러 스레드로 본다.
소켓은 이 컴퓨터(127.0.0.0/8)에만 쓰고, 이름은 모두 가짜 DNS가 답한다.
"""

import socket
import ssl
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from ipaddress import IPv4Address, IPv6Address, ip_address
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app.services import site_client
from app.services.site_client import AddressKind, check_site, classify
from tests.test_program_access import PROGRAMS
from tests.test_programs import patch
from tests.test_repo_checks import MY_PROGRAMS
from tests.test_site_checks import (  # noqa: F401  (픽스처)
    BLOCKED,
    INTERNAL_IP,
    INTRANET,
    PENDING,
    URL,
    Sites,
    app,
    clock,
    dns,
    error_of,
    intranet,
    portal,
    settings,
    sites,
)
from tests.test_site_client import LOCAL, PUBLIC_IP, Dns

OK = b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"
TRAP = "127.0.0.2"  # 가면 안 되는 곳


def _open_here(outside: respx.MockRouter) -> None:
    """이 컴퓨터로만 실제로 연결한다. 다른 IP는 respx가 막는다."""
    outside.route(host__in=[LOCAL, TRAP]).pass_through()


# --- 주소 분류 ---


def _wrappers(address: IPv4Address) -> dict[str, IPv6Address]:
    """IPv4를 담는 IPv6 형식"""
    raw = int(address)
    return {
        "매핑": IPv6Address((0xFFFF << 32) | raw),
        "SIIT": IPv6Address((0xFFFF << 48) | raw),
        "호환": IPv6Address(raw),
        "NAT64": IPv6Address((0x64FF9B << 96) | raw),
        "지역 NAT64": IPv6Address((0x64FF9B0001 << 80) | raw),
        "6to4": IPv6Address((0x2002 << 112) | (raw << 80) | 1),
        "Teredo": IPv6Address((0x20010000 << 96) | (0x08080808 << 64) | (raw ^ 0xFFFFFFFF)),
        "ISATAP": IPv6Address((0x20010470 << 96) | (0x5EFE << 32) | raw),
        "6to4 안의 ISATAP": IPv6Address((0x200208080808 << 80) | (0x5EFE << 32) | raw),
    }


INSIDE = [
    *("10.0.0.0", "10.255.255.255", "172.16.0.0", "172.31.255.255", "192.168.0.0"),
    *("192.168.255.255", "127.0.0.1", "127.255.255.255", "100.64.0.0", "100.127.255.255"),
]
LINK_LOCAL = ["169.254.0.0", "169.254.169.254", "169.254.255.255"]


@pytest.mark.parametrize("kind", list(_wrappers(IPv4Address("8.8.8.8"))))
def test_every_wrapper_is_opened(kind: str) -> None:
    for raw in INSIDE:
        assert classify(_wrappers(IPv4Address(raw))[kind]) is not AddressKind.PUBLIC, raw
    for raw in LINK_LOCAL:
        assert classify(_wrappers(IPv4Address(raw))[kind]) is AddressKind.FORBIDDEN, raw


@pytest.mark.parametrize(
    "host",
    [
        "[0:0:0:0:0:ffff:7f00:1]",
        "[::FFFF:127.0.0.1]",
        "[::ffff:a9fe:a9fe]",
        "[0064:FF9B:0:0:0:0:7F00:0001]",
        "[2002:7f00:1::]",
        "[fe80::1]",
        "0177.0.0.1",
        "127.000.000.001",
        "①②⑦.0.0.1",
        "169。254。169。254",
        "localhost.",
    ],
)
def test_other_spellings_get_no_request(
    monkeypatch: pytest.MonkeyPatch, outside: respx.MockRouter, host: str
) -> None:
    """이름을 푸는 제품 코드를 그대로 쓴다. 숫자와 localhost라서 밖에 묻지 않는다."""
    monkeypatch.setattr(site_client, "resolve", _resolve_here)
    everything = outside.route().respond(200)
    assert check_site(f"http://{host}/", None).error in (
        "ADDRESS_INTERNAL",
        "ADDRESS_FORBIDDEN",
        "DNS_FAILED",
    )
    assert not everything.called


def _resolve_here(host: str, port: int) -> list[str]:
    """`site_client.resolve`와 같다. `conftest.py`가 막아 둔 것을 되돌린다."""
    return [str(info[4][0]) for info in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)]


# --- 실제 소켓: 검사한 IP로만 간다 ---


@contextmanager
def listen(
    answer: Callable[[socket.socket], None], ip: str = LOCAL, port: int = 0
) -> Iterator[tuple[int, list[bytes]]]:
    """연결마다 `answer`를 부르는 서버. 연결한 수와 받은 것을 준다."""
    listener = socket.create_server((ip, port))
    received: list[bytes] = []

    def handle(connection: socket.socket) -> None:
        with connection:
            index = len(received)
            received.append(b"")
            try:
                connection.settimeout(20)
                received[index] = connection.recv(65536)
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


def test_name_changed_after_the_check(
    monkeypatch: pytest.MonkeyPatch, outside: respx.MockRouter
) -> None:
    """운영체제의 이름 찾기까지 속인다. 두 번째로 물으면 함정을 답한다."""
    _open_here(outside)
    real = socket.getaddrinfo
    asked: list[str] = []

    def lookup(host: Any, port: Any, *args: Any, **kwargs: Any) -> Any:
        name = host.decode() if isinstance(host, bytes) else host
        if name == "site.example":
            asked.append(name)
            host = LOCAL if len(asked) == 1 else TRAP
        return real(host, port, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    monkeypatch.setattr(site_client, "resolve", _resolve_here)
    with (
        listen(lambda s: s.sendall(OK)) as (port, received),
        listen(lambda s: s.sendall(OK), TRAP, port) as (_, trapped),
    ):
        assert check_site(f"http://site.example:{port}/", LOCAL).http_status == 200
        assert (len(asked), len(received), len(trapped)) == (1, 1, 0)
        # 다음 점검에는 함정이 나온다. 허용한 IP가 아니므로 연결도 하지 않는다.
        assert check_site(f"http://site.example:{port}/", LOCAL).error == "ADDRESS_INTERNAL"
        time.sleep(0.1)
        assert (len(asked), len(received), len(trapped)) == (2, 1, 0)


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_real_redirect_is_not_followed(dns: Dns, outside: respx.MockRouter, status: int) -> None:  # noqa: F811
    _open_here(outside)
    dns.set("site.example", [LOCAL])
    with listen(lambda s: s.sendall(OK), TRAP) as (trap_port, trapped):
        answer = (
            f"HTTP/1.1 {status} Moved\r\nLocation: http://{TRAP}:{trap_port}/\r\n"
            f"Refresh: 0;url=http://{TRAP}:{trap_port}/\r\nContent-Length: 0\r\n\r\n"
        ).encode()
        with listen(lambda s: s.sendall(answer)) as (port, received):
            result = check_site(f"http://site.example:{port}/", LOCAL)
        time.sleep(0.1)
    assert (result.error, result.http_status) == (None, status)
    assert (len(received), len(trapped)) == (1, 0)


def test_real_proxy_setting_is_ignored(
    dns: Dns,  # noqa: F811
    outside: respx.MockRouter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _open_here(outside)
    dns.set("site.example", [LOCAL])
    with (
        listen(lambda s: s.sendall(OK), TRAP) as (proxy_port, trapped),
        listen(lambda s: s.sendall(OK)) as (port, received),
    ):
        for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
            monkeypatch.setenv(name, f"http://{TRAP}:{proxy_port}")
        monkeypatch.delenv("NO_PROXY", raising=False)
        assert check_site(f"http://site.example:{port}/", LOCAL).error is None
    assert (len(received), len(trapped)) == (1, 0)


# --- 멈춘 사이트 ---


def test_silent_tls_handshake_is_cut(
    dns: Dns,  # noqa: F811
    outside: respx.MockRouter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """연결은 받고 TLS 인사에 답하지 않는다."""
    monkeypatch.setattr(site_client, "TOTAL_SECONDS", 0.8)
    _open_here(outside)
    dns.set("site.example", [LOCAL])
    with listen(lambda s: time.sleep(5)) as (port, _):
        started = time.monotonic()
        result = check_site(f"https://site.example:{port}/", LOCAL)
        assert time.monotonic() - started < 3
    # TCP는 연결됐으므로 포털의 인터넷이 끊긴 근거가 아니다.
    assert (result.error, result.is_connected) == ("TIMEOUT", True)


def test_hanging_sites_share_the_total_time(
    dns: Dns,  # noqa: F811
    outside: respx.MockRouter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """IP가 여럿인 이름이 모두 멈춰도 IP마다 새로 세지 않는다."""
    monkeypatch.setattr(site_client, "TOTAL_SECONDS", 0.9)
    dns.set("site.example", ["9.9.9.1", "9.9.9.2", "9.9.9.3"])
    waits: list[float] = []

    def hang(request: httpx.Request) -> httpx.Response:
        seconds = request.extensions["timeout"]["connect"]
        waits.append(seconds)
        time.sleep(seconds)
        raise httpx.ConnectTimeout("x")

    outside.route().mock(side_effect=hang)
    started = time.monotonic()
    result = check_site("http://site.example/", None)
    assert time.monotonic() - started < 2
    assert (result.error, result.is_connected) == ("TIMEOUT", False)
    assert len(waits) >= 2 and sum(waits) < 1.1


def test_hanging_and_endless_sites_do_not_stop_the_others(
    sites: Sites,  # noqa: F811
    outside: respx.MockRouter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """점검하는 스레드 4개보다 많은 사이트가 멈춰도 나머지의 결과가 저장된다."""
    monkeypatch.setattr(site_client, "TOTAL_SECONDS", 1)
    outside.reset()
    outside.clear()
    _open_here(outside)
    monkeypatch.setattr(
        site_client, "classify", lambda address: AddressKind.PUBLIC
    )  # 이 컴퓨터의 서버를 공인 사이트로 여기게 한다.

    def drip(connection: socket.socket) -> None:
        connection.sendall(b"HTTP/1.1 200 OK\r\n")
        while True:
            connection.sendall(b"X-A: b\r\n")
            time.sleep(0.05)

    def flood(connection: socket.socket) -> None:
        connection.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
        while True:
            connection.sendall(b"x" * 65536)

    sites.set_program(status="stopped")  # 공인 IP를 가리키는 처음 사이트는 점검하지 않는다.
    before = threading.active_count()
    with (
        listen(drip) as (slow, _),
        listen(flood) as (endless, _),
        listen(lambda s: s.sendall(OK)) as (good, _),
    ):
        names = [f"n{number}" for number in range(12)]
        for name in names:
            sites.dns.set(f"{name}.example", [LOCAL])
        ports = [slow] * 6 + [endless] * 2 + [good] * 4
        ids = [
            sites.add(f"http://{name}.example:{port}/")
            for name, port in zip(names, ports, strict=True)
        ]
        started = time.monotonic()
        sites.run()
        assert time.monotonic() - started < 8  # 멈춘 6개를 4개씩: 2초쯤
        assert sites.states(ids) == ["pending"] * 6 + ["up"] * 6
        for _ in range(2):
            sites.run(minutes=2, seconds=1)
        assert sites.states(ids) == ["down"] * 6 + ["up"] * 6
        assert sites.state(id=ids[0])["error_code"] == "TIMEOUT"
    # 끊은 요청의 스레드가 쌓이지 않는다.
    deadline = time.monotonic() + 10
    while threading.active_count() > before + 2 and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not [t for t in threading.enumerate() if t.name in ("site-request", "site-worker")]


def test_certificate_error_becomes_down(
    sites: Sites,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse(*_: object) -> int:
        raise httpx.ConnectError("x") from ssl.SSLCertVerificationError("만료")

    monkeypatch.setattr(site_client, "read_status", refuse)
    sites.run()
    for _ in range(2):
        sites.run(minutes=2, seconds=1)
    state = sites.state()
    assert error_of(state) == ("down", "TLS_FAILED")
    assert state["message"] == "사이트의 인증서에 문제가 있습니다."


# --- 점검과 겹치는 변경 ---


def _set_address(sites: Sites, *urls: str) -> Callable[[], None]:  # noqa: F811
    """소유자가 화면에서 주소를 차례로 바꾼다."""

    def change() -> None:
        for url in urls:
            assert patch(sites.portal.member, sites.program(), website_url=url).status_code == 200

    return change


def test_address_changed_there_and_back_while_checking(sites: Sites) -> None:  # noqa: F811
    """같은 주소로 돌아왔어도 바꾸기 전에 시작한 점검의 결과는 버린다."""
    sites.answers["site.example"] = _set_address(sites, "http://other.example/", URL)
    sites.run()
    assert sites.state() == PENDING
    assert sites.row() is None


def test_approval_does_not_survive_a_change_while_checking(intranet: Sites) -> None:  # noqa: F811
    assert intranet.approve().status_code == 200
    intranet.answers["intranet.example"] = _set_address(intranet, f"{INTRANET}reboot", INTRANET)
    intranet.run()
    assert intranet.state(intranet.portal.admin) == PENDING
    intranet.run()
    state = intranet.state(intranet.portal.admin)
    assert error_of(state) == ("blocked", "ADDRESS_INTERNAL")
    assert state["approval"]["approved"] is False
    assert len(intranet.requests) == 1


@pytest.mark.parametrize("change", ["status", "suspend"])
def test_site_turned_off_while_checking(sites: Sites, change: str) -> None:  # noqa: F811
    """점검하는 사이에 대상에서 빠지면 세 번째 실패여도 장애로 세지 않는다."""
    sites.answers["site.example"] = 502
    sites.run()
    sites.run(minutes=2, seconds=1)

    def turn_off() -> None:
        if change == "status":
            sites.set_program(status="stopped")
        else:
            sites.suspend()
        raise httpx.ConnectError("x")

    sites.answers["site.example"] = turn_off
    sites.run(minutes=2, seconds=1)
    assert len(sites.requests) == 3
    assert sites.state(sites.portal.admin)["state"] == "off"
    assert sites.down_sites(sites.portal.admin) == 0
    row = sites.row()
    assert row and (row.state, row.fail_count) == ("pending", 2)


def test_approved_while_the_name_is_being_looked_up(
    intranet: Sites,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """허용하기 전에 시작한 점검이 '막힘'으로 되돌리지 않는다."""
    answers: list[int] = []

    def resolve(host: str, port: int) -> list[str]:
        if not answers:
            answers.append(intranet.approve().status_code)
        return [INTERNAL_IP]

    monkeypatch.setattr(site_client, "resolve", resolve)
    intranet.run(minutes=10, seconds=1)
    assert answers == [200]
    state = intranet.state(intranet.portal.admin)
    assert (state["state"], state["approval"]["approved"]) == ("pending", True)
    assert not intranet.requests
    intranet.run()
    assert intranet.state()["state"] == "up"


def test_approval_and_edit_at_the_same_time(intranet: Sites) -> None:  # noqa: F811
    """어느 쪽이 먼저여도 바뀐 주소에는 허용이 없고, 요청도 나가지 않는다."""
    for number in range(8):
        url = f"{INTRANET}{number}"
        before = intranet.program()["website_url"]
        program = intranet.program()
        start = threading.Barrier(2)
        codes: dict[str, int] = {}

        def approve(
            url: str = before, start: threading.Barrier = start, codes: dict[str, int] = codes
        ) -> None:
            start.wait(10)
            codes["approve"] = intranet.approve(url=url).status_code

        def edit(
            program: Any = program,
            url: str = url,
            start: threading.Barrier = start,
            codes: dict[str, int] = codes,
        ) -> None:
            start.wait(10)
            codes["edit"] = patch(intranet.portal.member, program, website_url=url).status_code

        threads = [threading.Thread(target=work) for work in (approve, edit)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        assert codes["edit"] == 200 and codes["approve"] in (200, 409)
        assert intranet.state(intranet.portal.admin) == PENDING
        intranet.run()
        state = intranet.state(intranet.portal.admin)
        assert error_of(state) == ("blocked", "ADDRESS_INTERNAL")
        assert state["approval"] == {"approved": False, "website_url": url, "ip": INTERNAL_IP}
    assert not intranet.requests


# --- IP만 바뀐 때의 허용 ---


def test_ip_changed_between_approval_and_the_next_check(intranet: Sites) -> None:  # noqa: F811
    intranet.dns.set("intranet.example", ["192.168.0.99"])
    assert intranet.approve().status_code == 200  # 관리자가 본 것은 이전 IP다.
    intranet.run()
    state = intranet.state(intranet.portal.admin)
    assert error_of(state) == ("blocked", "ADDRESS_INTERNAL")
    assert state["approval"] == {"approved": False, "website_url": INTRANET, "ip": "192.168.0.99"}
    assert not intranet.requests


@pytest.mark.parametrize("moved", [PUBLIC_IP, "169.254.169.254", "::ffff:192.168.0.10"])
def test_approval_ends_on_any_other_ip(intranet: Sites, moved: str) -> None:  # noqa: F811
    """공인 주소, 허용할 수 없는 주소, 같은 IP를 담은 IPv6으로 옮겨도 사라지고 돌아와도 없다."""
    intranet.approve()
    intranet.run()
    intranet.dns.set("intranet.example", [moved])
    intranet.run(minutes=10, seconds=1)
    approval = intranet.state(intranet.portal.admin)["approval"]
    assert not (approval and approval["approved"])
    assert set(intranet.ips) <= {INTERNAL_IP, PUBLIC_IP}
    count = len(intranet.requests)
    intranet.dns.set("intranet.example", [INTERNAL_IP])
    intranet.run(minutes=10, seconds=1)
    assert error_of(intranet.state()) == ("blocked", "ADDRESS_INTERNAL")
    assert len(intranet.requests) == count


def test_ip_changed_while_the_approved_site_is_down(intranet: Sites) -> None:  # noqa: F811
    """장애인 채로 IP가 바뀌면 장애가 아니라 허용을 기다리는 것이 된다."""
    intranet.approve()
    intranet.fail_until_down(host="intranet.example")
    assert intranet.down_sites(intranet.portal.admin) == 1
    intranet.dns.set("intranet.example", ["192.168.0.11"])
    intranet.run(minutes=10, seconds=1)
    assert intranet.down_sites(intranet.portal.admin) == 0
    assert intranet.portal.admin.get(PROGRAMS, params=BLOCKED).json()["total"] == 1
    assert intranet.state(intranet.portal.admin)["approval"]["approved"] is False


def test_internal_ip_is_in_no_answer_to_the_owner(intranet: Sites) -> None:  # noqa: F811
    """막힌 때, 허용한 때, 고친 직후의 상세와 목록"""

    def answers(client: TestClient) -> str:
        paths = (f"{PROGRAMS}/{intranet.program_id}", PROGRAMS, MY_PROGRAMS)
        return "".join(client.get(path).text for path in paths) + (
            client.get(MY_PROGRAMS, params=BLOCKED).text
        )

    member, admin = intranet.portal.member, intranet.portal.admin
    for approve in (False, True):
        if approve:
            assert intranet.approve().status_code == 200
            intranet.run()
        edited = patch(member, intranet.program(), summary=f"소개 {approve}")
        assert edited.status_code == 200
        assert INTERNAL_IP not in edited.text + answers(member)
        assert INTERNAL_IP in answers(admin)
    refused = intranet.approve(member)
    assert refused.status_code == 403 and INTERNAL_IP not in refused.text


# --- 포털의 인터넷 ---


@pytest.mark.parametrize("known_down", [0, 1])
def test_outage_with_three_public_sites(sites: Sites, known_down: int) -> None:  # noqa: F811
    """공인 사이트가 3개다. 하나가 이미 장애여도 나머지를 장애로 바꾸지 않는다."""
    ids = [sites.program_id, *sites.add_public("a", "b")]
    if known_down:
        sites.answers["b.example"] = 502
    sites.run()
    for _ in range(2):
        sites.run(minutes=2, seconds=1)
    expected = ["up", "up", "down" if known_down else "up"]
    assert sites.states(ids) == expected
    sites.dns.answers.clear()
    for _ in range(15):
        sites.run(minutes=2, seconds=1)
        assert sites.states(ids) == expected


def test_wrapped_public_address_is_used_as_is(dns: Dns, outside: respx.MockRouter) -> None:  # noqa: F811
    """담긴 IPv4가 공인이면 막지 않는다. 연결은 검사한 그 IP로 한다."""
    route = outside.route().respond(200)
    dns.set("site.example", ["::ffff:8.8.8.8"])
    assert check_site("http://site.example/", None).error is None
    assert ip_address(route.calls.last.request.url.host) == ip_address("::ffff:8.8.8.8")
