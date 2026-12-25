"""해시, 토큰, 비밀 값 암호화, Origin 검사, 횟수 제한 (TRD 6장)."""

import hashlib
import ipaddress
import itertools
import math
import secrets
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Annotated

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from fastapi import Depends, Request
from pydantic import SecretStr
from starlette.types import ASGIApp, Receive, Scope, Send

from app.errors import AppError, ErrorCode, error_response

# --- 비밀번호 ---

# 해시와 검증은 한 번에 메모리를 64MiB 쓰므로 함께 실행하는 수를 제한한다. 넘는 요청은 기다린다.
# 기다리는 요청은 다른 API와 함께 쓰는 스레드(40개)를 차지하므로 그 수와 시간도 제한한다.
MAX_CONCURRENT_HASHES = 4
MAX_HASH_WAITERS = 16
HASH_WAIT_SECONDS = 5
_hash_slots = threading.BoundedSemaphore(MAX_CONCURRENT_HASHES)
_hash_waiters = threading.BoundedSemaphore(MAX_HASH_WAITERS)

_password_hasher = PasswordHasher()  # 기본값은 Argon2id
# 없는 이메일도 같은 시간이 걸리게 검증하는 가짜 해시. 지금 설정으로 만들어야 시간이 같다.
_DUMMY_HASH = _password_hasher.hash(secrets.token_urlsafe())


class HashBusyError(AppError):
    """해시 자리를 얻지 못했다. 처리하지 않으면 그대로 429가 된다."""

    def __init__(self) -> None:
        super().__init__(
            ErrorCode.RATE_LIMITED, headers={"Retry-After": str(math.ceil(HASH_WAIT_SECONDS))}
        )


@contextmanager
def _hash_slot() -> Iterator[None]:
    if not _hash_slots.acquire(blocking=False):
        if not _hash_waiters.acquire(blocking=False):
            raise HashBusyError
        try:
            acquired = _hash_slots.acquire(timeout=HASH_WAIT_SECONDS)
        finally:
            _hash_waiters.release()
        if not acquired:
            raise HashBusyError
    try:
        yield
    finally:
        _hash_slots.release()


def hash_password(password: str) -> str:
    """일부러 느리고, 자리가 날 때까지 기다린다. DB 연결을 잡기 전에 부른다.

    기다리는 요청이 많거나 오래 걸리면 `HashBusyError`를 던진다.
    """
    with _hash_slot():
        return _password_hasher.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    """회원이 없으면 `None`을 넘긴다. 가짜 해시를 검증한 뒤 False를 준다.

    `hash_password`처럼 기다리므로 DB 연결을 잡기 전에 부른다.
    """
    with _hash_slot():
        try:
            _password_hasher.verify(password_hash or _DUMMY_HASH, password)
        except VerifyMismatchError:
            return False
    return password_hash is not None


def needs_rehash(password_hash: str) -> bool:
    return _password_hasher.check_needs_rehash(password_hash)


# --- 토큰 ---


def new_token() -> str:
    """256비트 무작위 토큰. DB에는 `hash_token`의 값만 저장한다."""
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


# --- 비밀 값 암호화 (TRD 6.6) ---


class SecretUnreadableError(Exception):
    """저장된 암호문을 지금의 `ENCRYPTION_KEYS`로 읽을 수 없다. 값을 다시 등록해야 한다."""


class SecretBox:
    """GitHub 토큰과 ModelDock 키를 DB에 넣고 꺼낼 때 쓴다. 앱마다 하나다.

    첫 키로 암호화하고, 복호화는 모든 키로 해 본다. 원문은 로그나 `repr`에 드러나지 않게
    `SecretStr`로만 주고받는다. `get_secret_value()`는 외부 요청의 헤더를 만들 때만 부른다.
    """

    def __init__(self, keys: Iterable[SecretStr]) -> None:
        self._fernet = MultiFernet([Fernet(key.get_secret_value()) for key in keys])

    def encrypt(self, value: SecretStr) -> str:
        return self._fernet.encrypt(value.get_secret_value().encode()).decode("ascii")

    def decrypt(self, encrypted: str) -> SecretStr:
        """키가 없거나 암호문이 깨졌으면 `SecretUnreadableError`를 던진다."""
        try:
            return SecretStr(self._fernet.decrypt(encrypted.encode()).decode())
        except InvalidToken:
            raise SecretUnreadableError from None


async def _get_secret_box(request: Request) -> SecretBox:
    box: SecretBox = request.app.state.secret_box
    return box


SecretBoxDep = Annotated[SecretBox, Depends(_get_secret_box)]


# --- Origin 검사 (API 계약 2.3) ---


class OriginMiddleware:
    """`GET`, `HEAD`가 아닌 모든 요청은 `Origin`이 `PUBLIC_ORIGIN`과 정확히 같아야 한다.

    라우터마다 넣지 않으므로 새 엔드포인트도 빠지지 않는다. 본문을 읽기 전에 막는다.
    """

    def __init__(self, app: ASGIApp, public_origin: str) -> None:
        self.app = app
        self.expected = [public_origin.encode("ascii")]

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["method"] not in ("GET", "HEAD"):
            origins = [value for name, value in scope["headers"] if name == b"origin"]
            if origins != self.expected:
                await error_response(AppError(ErrorCode.ORIGIN_MISMATCH))(scope, receive, send)
                return
        await self.app(scope, receive, send)


# --- 횟수 제한 (TRD 6.4, API 계약 2.5) ---


def client_ip(request: Request) -> str:
    """횟수를 세는 기준이 되는 클라이언트 IP.

    헤더를 직접 읽지 않는다. Uvicorn이 `FORWARDED_ALLOW_IPS`에 있는 프록시의 `X-Forwarded-For`만
    받아들여 `request.client`를 바꾼다. 다른 곳에서 바로 온 요청의 헤더는 무시된다.
    """
    host = request.client.host if request.client else "unknown"
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return host
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped:
            return str(address.ipv4_mapped)
        # 한 사람이 /64 전체를 받으므로 주소 하나씩 세면 주소를 바꿔 피할 수 있다.
        return str(ipaddress.IPv6Network((int(address), 64), strict=False))
    return str(address)


@dataclass(frozen=True)
class RateRule:
    name: str
    limit: int
    window_seconds: int


# 규칙마다 기억하는 대상 수. 넘으면 가장 오래된 대상부터 잊는다.
MAX_RATE_KEYS = 20_000

type RateCheck = tuple[RateRule, str]


class RateLimiter:
    """최근 `window_seconds`의 요청을 세는 메모리 저장소. 앱마다 하나다.

    한도를 확인하면서 바로 자리를 차지하므로 동시에 온 요청도 한도를 넘지 못한다.
    막힌 요청은 세지 않는다.
    """

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._ids = itertools.count()
        # 규칙 → 대상 → {번호: 시각}. 대상은 마지막으로 센 순서라 앞에서부터 만료된다.
        self._hits: dict[RateRule, OrderedDict[str, dict[int, float]]] = {}

    def acquire(self, *checks: RateCheck, message: str | None = None) -> RateHit:
        """모든 한도에 여유가 있을 때만 모두 센다. 하나라도 찼으면 429를 던진다."""
        with self._lock:
            now = self._clock()
            wait = max(self._wait_seconds(rule, key, now) for rule, key in checks)
            if wait > 0:
                raise AppError(
                    ErrorCode.RATE_LIMITED, message, headers={"Retry-After": str(math.ceil(wait))}
                )
            hit_id = next(self._ids)
            for rule, key in checks:
                keys = self._hits[rule]
                keys.setdefault(key, {})[hit_id] = now
                keys.move_to_end(key)
                if len(keys) > MAX_RATE_KEYS:
                    keys.popitem(last=False)
        return RateHit(self, hit_id, checks)

    def reset(self, rule: RateRule, key: str) -> None:
        with self._lock:
            if rule in self._hits:
                self._hits[rule].pop(key, None)

    def reset_suffix(self, rule: RateRule, suffix: str) -> None:
        """이름이 `suffix`로 끝나는 대상을 모두 잊는다. 대상을 모두 훑으므로 드문 일에만 쓴다."""
        with self._lock:
            keys = self._hits.get(rule) or OrderedDict()
            for key in [key for key in keys if key.endswith(suffix)]:
                del keys[key]

    def release(self, hit_id: int, checks: tuple[RateCheck, ...]) -> None:
        with self._lock:
            for rule, key in checks:
                keys = self._hits[rule]
                if hits := keys.get(key):
                    hits.pop(hit_id, None)
                    if not hits:
                        del keys[key]

    def _wait_seconds(self, rule: RateRule, key: str, now: float) -> float:
        """만료된 기록을 지우고, 다시 셀 수 있을 때까지 남은 초를 준다. 여유가 있으면 0이다."""
        keys = self._hits.setdefault(rule, OrderedDict())
        expired = now - rule.window_seconds
        while keys and max(next(iter(keys.values())).values()) <= expired:
            keys.popitem(last=False)
        hits = keys.get(key, {})
        for hit_id in [hit_id for hit_id, at in hits.items() if at <= expired]:
            del hits[hit_id]
        if not hits:
            keys.pop(key, None)
        if len(hits) < rule.limit:
            return 0
        return min(hits.values()) - expired


@dataclass(frozen=True)
class RateHit:
    """차지한 자리. 세지 않을 요청으로 끝나면 `release`로 돌려준다.

    규칙을 넘기면 그 규칙의 자리만, 넘기지 않으면 모두 돌려준다.
    """

    limiter: RateLimiter
    hit_id: int
    checks: tuple[RateCheck, ...]

    def release(self, *rules: RateRule) -> None:
        checks = tuple(check for check in self.checks if not rules or check[0] in rules)
        self.limiter.release(self.hit_id, checks)


async def get_rate_limiter(request: Request) -> RateLimiter:
    limiter: RateLimiter = request.app.state.rate_limiter
    return limiter


async def _get_client_ip(request: Request) -> str:
    return client_ip(request)


RateLimiterDep = Annotated[RateLimiter, Depends(get_rate_limiter)]
ClientIpDep = Annotated[str, Depends(_get_client_ip)]
