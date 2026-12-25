"""횟수 제한과 클라이언트 IP (TRD 6.4)."""

from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from fastapi import Request
from fastapi.testclient import TestClient
from starlette.responses import PlainTextResponse
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app import security
from app.errors import AppError
from app.security import RateHit, RateLimiter, RateRule, client_ip

RULE = RateRule("a", limit=3, window_seconds=60)
WIDE = RateRule("b", limit=5, window_seconds=600)


class Clock:
    now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def limiter(clock: Clock) -> RateLimiter:
    return RateLimiter(clock)


def retry_after(limiter: RateLimiter, *checks: tuple[RateRule, str]) -> int:
    with pytest.raises(AppError) as caught:
        limiter.acquire(*checks)
    assert caught.value.code.name == "RATE_LIMITED"
    assert caught.value.headers
    return int(caught.value.headers["Retry-After"])


def test_window_slides(limiter: RateLimiter, clock: Clock) -> None:
    for _ in range(3):
        limiter.acquire((RULE, "x"))
        clock.now += 10
    assert retry_after(limiter, (RULE, "x")) == 30
    limiter.acquire((RULE, "other"))
    clock.now += 29.5
    assert retry_after(limiter, (RULE, "x")) == 1
    clock.now += 0.5  # 첫 기록만 만료되고, 막힌 요청은 세지 않았다
    limiter.acquire((RULE, "x"))
    assert retry_after(limiter, (RULE, "x")) == 10


def test_all_rules_or_nothing(limiter: RateLimiter, clock: Clock) -> None:
    for _ in range(3):
        limiter.acquire((RULE, "x"))
    for _ in range(5):  # RULE에 막힌 요청은 WIDE에서도 세지 않는다
        assert retry_after(limiter, (WIDE, "ip"), (RULE, "x")) == 60
    for _ in range(5):
        limiter.acquire((WIDE, "ip"))
    # 둘 다 막혔으면 더 긴 쪽을 알린다. 그 뒤에는 실제로 통과한다.
    assert retry_after(limiter, (RULE, "x"), (WIDE, "ip")) == 600
    clock.now += 600
    limiter.acquire((RULE, "x"), (WIDE, "ip"))


def test_expired_target_blocked_by_other_rule(limiter: RateLimiter, clock: Clock) -> None:
    for _ in range(5):
        limiter.acquire((WIDE, "ip"))
    limiter.acquire((RULE, "first"))
    hit = limiter.acquire((RULE, "x"))
    limiter.acquire((RULE, "first"))
    hit.release()
    clock.now += 60
    assert retry_after(limiter, (RULE, "x"), (WIDE, "ip")) == 540
    assert not limiter._hits[RULE]


def test_release_and_reset(limiter: RateLimiter) -> None:
    hits = [limiter.acquire((RULE, "x")) for _ in range(3)]
    hits[1].release()
    hits[1].release()
    limiter.acquire((RULE, "x"))
    assert retry_after(limiter, (RULE, "x")) == 60
    limiter.reset(RULE, "x")
    limiter.reset(WIDE, "never-used")
    for _ in range(3):
        limiter.acquire((RULE, "x"))
    hits[0].release()  # 초기화 전의 자리를 돌려줘도 새 기록은 그대로다
    assert retry_after(limiter, (RULE, "x")) == 60


def test_reset_suffix(limiter: RateLimiter) -> None:
    limiter.reset_suffix(RULE, " x")  # 아직 센 적이 없어도 된다
    for key in ("1 x", "2 x", "1 xx", "1 y x@z"):
        for _ in range(3):
            limiter.acquire((RULE, key))
    limiter.acquire((WIDE, "1 x"))
    limiter.reset_suffix(RULE, " x")
    assert set(limiter._hits[RULE]) == {"1 xx", "1 y x@z"}
    assert set(limiter._hits[WIDE]) == {"1 x"}


def test_release_only_some_rules(limiter: RateLimiter) -> None:
    for _ in range(5):
        limiter.acquire((RULE, "x"), (WIDE, "ip")).release(RULE)
    assert not limiter._hits[RULE]
    assert retry_after(limiter, (WIDE, "ip")) == 600


def test_parallel_requests_do_not_exceed_limit() -> None:
    limiter = RateLimiter()

    def attempt(_: int) -> RateHit | None:
        try:
            return limiter.acquire((RULE, "x"), (WIDE, "ip"))
        except AppError:
            return None

    with ThreadPoolExecutor(32) as pool:
        results = list(pool.map(attempt, range(500)))
    assert sum(result is not None for result in results) == 3


def test_memory_is_bounded(
    limiter: RateLimiter, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(security, "MAX_RATE_KEYS", 100)
    for i in range(1000):
        limiter.acquire((RULE, str(i)))
    assert list(limiter._hits[RULE]) == [str(i) for i in range(900, 1000)]
    clock.now += 60
    limiter.acquire((RULE, "new"))
    assert list(limiter._hits[RULE]) == ["new"]


# --- 클라이언트 IP ---


@pytest.mark.parametrize(
    ("host", "expected"),
    [
        ("203.0.113.7", "203.0.113.7"),
        ("::ffff:203.0.113.7", "203.0.113.7"),
        ("2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"),
        ("2001:db8:1:2:bbbb::9", "2001:db8:1:2::/64"),
        ("testclient", "testclient"),
        (None, "unknown"),
    ],
)
def test_client_ip(host: str | None, expected: str) -> None:
    client = (host, 1) if host else None
    assert client_ip(Request({"type": "http", "client": client})) == expected


CADDY = "172.30.0.2"


@pytest.mark.parametrize(
    ("peer", "forwarded", "expected"),
    [
        (CADDY, ["203.0.113.7"], "203.0.113.7"),
        # Caddy를 거치지 않은 요청의 헤더는 믿지 않는다.
        ("198.51.100.9", ["203.0.113.7"], "198.51.100.9"),
        # 프록시가 덧붙이는 설정이어도 클라이언트가 앞에 쓴 값은 쓰지 않는다.
        (CADDY, ["1.1.1.1, 203.0.113.7"], "203.0.113.7"),
        (CADDY, ["1.1.1.1", "203.0.113.7"], "203.0.113.7"),
        (CADDY, [], CADDY),
    ],
)
def test_only_the_proxy_header_is_trusted(peer: str, forwarded: list[str], expected: str) -> None:
    """Uvicorn이 `FORWARDED_ALLOW_IPS`로 감싸는 것과 같은 구성."""
    seen: list[str] = []

    async def app(scope: Any, receive: Any, send: Any) -> None:
        seen.append(client_ip(Request(scope)))
        await PlainTextResponse("")(scope, receive, send)

    proxied: Any = ProxyHeadersMiddleware(app, trusted_hosts=CADDY)
    headers = [("X-Forwarded-For", value) for value in forwarded]
    TestClient(proxied, client=(peer, 1)).get("/", headers=headers)
    assert seen == [expected]
