"""비밀번호 해시 (TRD 6.1)."""

import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from app import security


def test_concurrent_hashes_are_limited(monkeypatch: pytest.MonkeyPatch) -> None:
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

    monkeypatch.setattr(security, "_password_hasher", SlowHasher())
    with ThreadPoolExecutor(20) as pool:
        # 실패한 해시도 자리를 돌려줘야 뒤의 요청이 멈추지 않는다.
        failed = [pool.submit(security.hash_password, "fail") for _ in range(4)]
        passed = [pool.submit(security.hash_password, str(i)) for i in range(16)]
        assert [future.result(timeout=30) for future in passed] == [str(i) for i in range(16)]
    assert all(isinstance(future.exception(), RuntimeError) for future in failed)
    assert peak == security.MAX_CONCURRENT_HASHES
