"""비밀번호 해시와 동시 실행 제한 (TRD 6.1, API 계약 2.5)."""

import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

import pytest

from app import security
from app.security import HashBusyError, hash_password, verify_password


def verify(password: str) -> bool:
    return verify_password("stored-hash", password)


@contextmanager
def full_slots() -> Iterator[None]:
    """다른 요청이 해시 자리를 모두 쓰는 상태."""
    for _ in range(security.MAX_CONCURRENT_HASHES):
        assert security._hash_slots.acquire(timeout=5)
    try:
        yield
    finally:
        for _ in range(security.MAX_CONCURRENT_HASHES):
            security._hash_slots.release()


def assert_nothing_leaked() -> None:
    for semaphore, size in [
        (security._hash_slots, security.MAX_CONCURRENT_HASHES),
        (security._hash_waiters, security.MAX_HASH_WAITERS),
    ]:
        taken = 0
        while semaphore.acquire(blocking=False):
            taken += 1
        for _ in range(taken):
            semaphore.release()
        assert taken == size


@pytest.mark.parametrize("mixed", [False, True])
@pytest.mark.parametrize("operation", [hash_password, verify])
def test_concurrent_hashes_are_limited(
    monkeypatch: pytest.MonkeyPatch, operation: Callable[[str], object], mixed: bool
) -> None:
    """해시와 검증이 각각, 그리고 섞여도 자리 4개를 함께 쓴다."""
    lock = threading.Lock()
    running = peak = 0

    class SlowHasher:
        def hash(self, password: str) -> str:
            nonlocal running, peak
            with lock:
                running += 1
                peak = max(peak, running)
            time.sleep(0.05)
            with lock:
                running -= 1
            if password == "fail":
                raise RuntimeError
            return password

        def verify(self, _: str, password: str) -> None:
            self.hash(password)

    monkeypatch.setattr(security, "_password_hasher", SlowHasher())
    other = (verify if operation is hash_password else hash_password) if mixed else operation
    with ThreadPoolExecutor(20) as pool:
        # 실패한 해시도 자리를 돌려줘야 뒤의 요청이 멈추지 않는다.
        failed = [pool.submit(operation, "fail") for _ in range(4)]
        passed = [pool.submit(other if i % 2 else operation, str(i)) for i in range(16)]
        for future in passed:
            assert future.result(timeout=30)
    assert all(isinstance(future.exception(), RuntimeError) for future in failed)
    assert peak == security.MAX_CONCURRENT_HASHES
    assert_nothing_leaked()


@pytest.mark.parametrize("operation", [hash_password, verify])
def test_too_many_waiters_are_rejected_at_once(
    monkeypatch: pytest.MonkeyPatch, operation: Callable[[str], object]
) -> None:
    class FastHasher:
        def hash(self, password: str) -> str:
            return password

        def verify(self, *_: str) -> None: ...

    monkeypatch.setattr(security, "_password_hasher", FastHasher())
    rejected = threading.Semaphore(0)

    def attempt(_: int) -> bool:
        try:
            operation("x")
        except HashBusyError:
            rejected.release()
            return False
        return True

    with ThreadPoolExecutor(30) as pool:
        with full_slots():
            futures = [pool.submit(attempt, i) for i in range(30)]
            # 자리가 나기 전에, 16개를 뺀 14개가 바로 거절된다.
            for _ in range(14):
                assert rejected.acquire(timeout=3)
        results = [future.result(timeout=30) for future in futures]
    assert results.count(True) == security.MAX_HASH_WAITERS
    assert_nothing_leaked()


@pytest.mark.parametrize("operation", [hash_password, verify])
def test_waiting_has_a_time_limit(
    monkeypatch: pytest.MonkeyPatch, operation: Callable[[str], object]
) -> None:
    assert (security.MAX_HASH_WAITERS, security.HASH_WAIT_SECONDS) == (16, 5)
    monkeypatch.setattr(security, "HASH_WAIT_SECONDS", 0.2)
    with full_slots():
        started = time.monotonic()
        with pytest.raises(HashBusyError):
            operation("x")
        assert 0.15 < time.monotonic() - started < 3
    assert_nothing_leaked()
