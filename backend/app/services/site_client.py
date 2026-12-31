"""회원이 넣은 주소로 보내는 요청 (TRD 8.6, 6단계 계약 6.3).

이름을 한 번만 찾고, 나온 IP를 모두 검사한 뒤, 검사한 IP로 직접 연결한다. 연결할 때 이름을 다시
찾으면 그사이 사내 주소로 바꿀 수 있다(DNS 리바인딩). 주소, IP, 응답 헤더는 로그에 남기지 않는다.
"""

import socket
import ssl
import time
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from enum import IntEnum
from functools import cache
from ipaddress import IPv4Address, IPv6Address, IPv6Network, ip_address
from typing import Any, Literal

import httpx

from app.config import DEFAULT_PORTS
from app.services.outbound import OvertimeError, Trace, run_within

type IpAddress = IPv4Address | IPv6Address
SiteError = Literal[
    "DNS_FAILED",
    "CONNECT_FAILED",
    "TLS_FAILED",
    "TIMEOUT",
    "HTTP_ERROR",
    "ADDRESS_INTERNAL",
    "ADDRESS_FORBIDDEN",
]

TOTAL_SECONDS: float = 10  # DNS 조회부터 응답 헤더까지
MAX_ATTEMPTS = 3  # 이름의 IP가 여럿일 때 연결해 볼 수
MIN_HIGH_PORT = 1024

BROADCAST = IPv4Address("255.255.255.255")
# 끝 32비트의 IPv4가 곧 목적지인 대역: IPv4 매핑, IPv4 변환(SIIT), IPv4 호환, NAT64
IPV4_WRAPPERS = [
    IPv6Network(network)
    for network in ("::ffff:0:0/96", "::ffff:0:0:0/96", "::/96", "64:ff9b::/96")
]
LOCAL_NAT64 = IPv6Network("64:ff9b:1::/48")
ISATAP_MARK = 0x5EFE  # 뒤 64비트의 앞쪽 32비트. 0200:5efe도 같다.


# --- 주소 분류 ---


class AddressKind(IntEnum):
    """큰 값이 더 위험하다."""

    PUBLIC = 0
    INTERNAL = 1  # 관리자가 허용한 것만
    FORBIDDEN = 2  # 관리자도 허용할 수 없다


def classify(address: IpAddress) -> AddressKind:
    """`is_global`은 NAT64나 IPv4 호환 주소에 든 루프백과 멀티캐스트를 공인으로 답한다."""
    if (
        address.is_link_local
        or address.is_multicast
        or address.is_unspecified
        or address == BROADCAST
    ):
        return AddressKind.FORBIDDEN
    if address.is_loopback:
        return AddressKind.INTERNAL
    if isinstance(address, IPv6Address):
        last = IPv4Address(int(address) & 0xFFFFFFFF)
        if any(address in network for network in IPV4_WRAPPERS):
            return classify(last)
        # 6to4나 Teredo 안의 ISATAP처럼 겹칠 수 있다. 담긴 것을 모두 보고 가장 위험한 것을 따른다.
        inner = [*(address.teredo or ())]
        if address in LOCAL_NAT64 or (int(address) >> 32) & 0xFDFFFFFF == ISATAP_MARK:
            inner.append(last)
        # `is_global`은 6to4를 모두 공인이 아니라고 답하므로 담긴 IPv4로 판단한다.
        outer = classify(address.sixtofour) if address.sixtofour else _classify_plain(address)
        return max([outer, *map(classify, inner)])
    return _classify_plain(address)


def _classify_plain(address: IpAddress) -> AddressKind:
    is_site_local = isinstance(address, IPv6Address) and address.is_site_local
    is_public = address.is_global and not address.is_reserved and not is_site_local
    return AddressKind.PUBLIC if is_public else AddressKind.INTERNAL


# --- 점검 ---


@dataclass(frozen=True)
class SiteResult:
    """`error`가 None이면 정상이다. 사내 IP가 로그에 남지 않게 repr에 넣지 않는다."""

    error: SiteError | None = None
    http_status: int | None = None
    is_connected: bool = False  # 거짓이면 DNS나 TCP 연결에서 실패했다.
    internal_ip: str | None = field(default=None, repr=False)  # ADDRESS_INTERNAL에만 있다.
    addresses: frozenset[str] = field(default=frozenset(), repr=False)  # 찾은 IP. 모르면 비어 있다.


@dataclass(frozen=True, repr=False)
class SiteTarget:
    """이름과 나머지를 나눈 주소. 사용자 이름과 `#` 뒤는 버린다."""

    scheme: str
    host: str  # ASCII. IPv6이면 괄호가 없다.
    port: int
    host_header: bytes
    path: bytes


class _Progress:
    """어디까지 갔는지. 제한 시간이 지나 끊은 점검도 찾은 IP와 연결 여부를 알 수 있다."""

    def __init__(self) -> None:
        self.is_connected = False
        self.addresses: frozenset[str] = frozenset()

    def follow(self, trace: Trace) -> Trace:
        def follow(event: str, info: dict[str, Any]) -> None:
            if event == "connection.connect_tcp.complete":
                self.is_connected = True
            trace(event, info)

        return follow


def host_of(url: str) -> str:
    """같은 사이트인지 비교할 이름. 연결할 수 없는 주소면 그대로 준다."""
    target = _parse(url)
    return target.host if target else url


def check_site(url: str, approved_ip: str | None) -> SiteResult:
    """한 번 점검한다. `approved_ip`는 관리자가 바로 이 주소에 허용한 사내 IP다."""

    progress = _Progress()

    def check(trace: Trace) -> SiteResult:
        deadline = time.monotonic() + TOTAL_SECONDS
        return _check(url, approved_ip, deadline, progress.follow(trace), progress)

    try:
        return run_within(TOTAL_SECONDS, check, name="site-request")
    except OvertimeError:
        return SiteResult(
            "TIMEOUT", is_connected=progress.is_connected, addresses=progress.addresses
        )


def _parse(url: str) -> SiteTarget | None:
    try:
        parsed = httpx.URL(url)
        host = parsed.raw_host.decode("ascii")
    except httpx.InvalidURL, UnicodeError:
        return None
    if not host or parsed.scheme not in DEFAULT_PORTS:
        return None
    port = DEFAULT_PORTS[parsed.scheme] if parsed.port is None else parsed.port
    return SiteTarget(parsed.scheme, host, port, parsed.netloc, parsed.raw_path)


def resolve(host: str, port: int) -> list[str]:
    """이름의 모든 IP. 시험에서 바꿔 끼운다."""
    return [str(info[4][0]) for info in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)]


def _find_addresses(target: SiteTarget) -> list[IpAddress]:
    """IPv4가 먼저다. IPv6으로 나갈 수 없는 서버에서 기다리지 않게 한다."""
    # `%` 뒤의 인터페이스 이름은 링크 로컬에만 뜻이 있고, 링크 로컬에는 연결하지 않는다.
    found = [ip_address(raw.partition("%")[0]) for raw in resolve(target.host, target.port)]
    return sorted(dict.fromkeys(found), key=lambda address: address.version)


def _check(
    url: str, approved_ip: str | None, deadline: float, trace: Trace, progress: _Progress
) -> SiteResult:
    target = _parse(url)
    if not target:
        return SiteResult("DNS_FAILED")
    if target.port not in DEFAULT_PORTS.values() and target.port < MIN_HIGH_PORT:
        return SiteResult("ADDRESS_FORBIDDEN")
    try:
        addresses = _find_addresses(target)
    except OSError, UnicodeError:
        return SiteResult("DNS_FAILED")
    if not addresses:
        return SiteResult("DNS_FAILED")

    found = progress.addresses = frozenset(map(str, addresses))
    # 하나라도 막을 주소면 다른 IP로도 연결하지 않는다.
    kinds = {address: classify(address) for address in addresses}
    worst = max(kinds.values())
    if worst is AddressKind.FORBIDDEN:
        return SiteResult("ADDRESS_FORBIDDEN", addresses=found)
    if worst is AddressKind.INTERNAL:
        if approved_ip not in found:
            internal = [item for item, kind in kinds.items() if kind is AddressKind.INTERNAL]
            first = min(internal, key=lambda address: (address.version, int(address)))
            return SiteResult("ADDRESS_INTERNAL", internal_ip=str(first), addresses=found)
        addresses = [ip_address(approved_ip)]
    return _request(target, addresses[:MAX_ATTEMPTS], deadline, trace, progress)


def _request(
    target: SiteTarget,
    addresses: Sequence[IpAddress],
    deadline: float,
    trace: Trace,
    progress: _Progress,
) -> SiteResult:
    """차례로 연결해 보고, 처음 연결한 IP의 결과를 준다."""
    found = progress.addresses
    error: SiteError = "TIMEOUT"
    for index, address in enumerate(addresses):
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            break
        try:
            status = read_status(
                target, address, seconds / (len(addresses) - index), deadline, trace
            )
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            if any(isinstance(cause, ssl.SSLError) for cause in _causes(exc)):
                return SiteResult("TLS_FAILED", is_connected=True, addresses=found)
            error = "TIMEOUT" if isinstance(exc, httpx.ConnectTimeout) else "CONNECT_FAILED"
            continue
        except httpx.TimeoutException:
            return SiteResult("TIMEOUT", is_connected=True, addresses=found)
        except httpx.HTTPError:  # 연결을 끊었거나 HTTP가 아닌 응답
            return SiteResult("CONNECT_FAILED", is_connected=True, addresses=found)
        return SiteResult(
            "HTTP_ERROR" if status in (404, 410) or 500 <= status < 600 else None,
            http_status=status,
            is_connected=True,
            addresses=found,
        )
    # TLS 협상에서 멈추거나 끊겼으면 연결은 된 것이다.
    return SiteResult(error, is_connected=progress.is_connected, addresses=found)


def _causes(exc: BaseException | None) -> Iterator[BaseException]:
    """원인이 서로를 가리키는 예외도 있으므로 한 번씩만 본다."""
    seen: list[BaseException] = []
    while exc and not any(exc is item for item in seen):
        seen.append(exc)
        yield exc
        exc = exc.__cause__ or exc.__context__


@cache
def _tls_context() -> ssl.SSLContext:
    """공용 CA와 이 서버가 믿는 CA. 관리자가 허용한 사내 사이트의 인증서도 확인할 수 있다."""
    context = httpx.create_ssl_context(trust_env=False)
    context.load_default_certs()
    return context


def read_status(
    target: SiteTarget, address: IpAddress, connect_seconds: float, deadline: float, trace: Trace
) -> int:
    """`address`로만 연결해 응답 코드를 읽는다. 본문은 읽지 않고 끊는다. e2e 시험이 바꿔 끼운다.

    주소에 이름이 없으므로 DNS를 다시 찾지 않는다. 이름은 `Host`, SNI, 인증서 확인에만 쓴다.
    """
    url = httpx.URL(scheme=target.scheme, host=str(address), port=target.port, raw_path=target.path)
    timeout = httpx.Timeout(max(deadline - time.monotonic(), 0.001), connect=connect_seconds)
    # 환경의 프록시를 쓰면 검사한 IP로 연결하지 않는다.
    with (
        httpx.Client(
            trust_env=False, follow_redirects=False, timeout=timeout, verify=_tls_context()
        ) as client,
        client.stream(
            "GET",
            url,
            headers={"Host": target.host_header.decode("ascii"), "User-Agent": "program-portal"},
            extensions={"trace": trace, "sni_hostname": target.host.rstrip(".")},
        ) as response,
    ):
        return response.status_code
