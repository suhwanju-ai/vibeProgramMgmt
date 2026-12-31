"""주기 확인의 실행 (TRD 7.8, 6단계 계약 8장).

확인 종류마다 데몬 스레드가 하나다. 60초마다 `run_due`를 부르고, 무엇을 언제 할지는 각 확인이 DB의
`next_check_at`으로 정한다. 새 종류는 `BackgroundCheck`를 만들어 `main.py`의 목록에 넣는다.
"""

import logging
import threading
import time
from collections.abc import Sequence
from typing import Annotated, Protocol

from fastapi import Depends, Request

POLL_SECONDS: float = 60
SHUTDOWN_WAIT_SECONDS: float = 2  # 모든 스레드를 합친 시간. 서비스의 종료 대기는 30초다.

logger = logging.getLogger(__name__)


class BackgroundCheck(Protocol):
    @property
    def name(self) -> str: ...

    def run_due(self, stopping: threading.Event) -> None:
        """때가 된 것을 모두 처리한다. `stopping`이 켜지면 새 요청을 보내지 않고 결과를 버린다."""


class BackgroundRunner:
    """앱마다 하나다. `checks`가 비어 있으면 아무 스레드도 만들지 않는다."""

    def __init__(self, checks: Sequence[BackgroundCheck]) -> None:
        self._stopping = threading.Event()
        self._threads = [
            threading.Thread(target=self._work, args=(check,), name=check.name, daemon=True)
            for check in checks
        ]
        for thread in self._threads:
            thread.start()

    def _work(self, check: BackgroundCheck) -> None:
        while not self._stopping.is_set():
            try:
                check.run_due(self._stopping)
            except Exception:  # DB 오류 등. 스레드가 끝나면 아무도 확인하지 않는다.
                logger.exception("background check failed", extra={"check": check.name})
            self._stopping.wait(POLL_SECONDS)

    def close(self) -> None:
        self._stopping.set()
        deadline = time.monotonic() + SHUTDOWN_WAIT_SECONDS
        for thread in self._threads:
            thread.join(max(deadline - time.monotonic(), 0))


def _checks_enabled(request: Request) -> bool:
    enabled: bool = request.app.state.settings.background_checks
    return enabled


# 거짓이면 저장한 상태와 관계없이 `off`이고 건수와 목록 조건에서도 빠진다.
ChecksEnabledDep = Annotated[bool, Depends(_checks_enabled)]
