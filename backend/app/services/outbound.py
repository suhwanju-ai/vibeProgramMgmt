"""외부 요청의 전체 시간 제한. GitHub와 ModelDock 호출이 함께 쓴다.

httpx의 제한 시간은 IP와 조각마다 새로 세고 DNS 조회에는 없다. 다른 스레드에서 보내고 정한
시간까지만 기다린다.
"""

import socket
import threading
from collections.abc import Callable
from concurrent.futures import Future
from typing import Any

type Trace = Callable[[str, dict[str, Any]], None]


class OvertimeError(Exception):
    """정한 시간 안에 끝나지 않았다. `connected`는 요청을 보내기 시작했는지다."""

    def __init__(self, connected: bool) -> None:
        super().__init__()
        self.connected = connected


class _Cutoff:
    """제한 시간이 지난 요청의 소켓을 닫는다. 늦게 연결되면 키를 보내기 전에 닫는다."""

    def __init__(self) -> None:
        self.connected = False
        self._cut = False
        self._lock = threading.Lock()
        self._socket: socket.socket | None = None

    def trace(self, event: str, info: dict[str, Any]) -> None:
        """httpx의 `trace` 확장. 연결할 때마다 지금 쓰는 소켓을 기억한다."""
        with self._lock:
            if event in ("connection.connect_tcp.complete", "connection.start_tls.complete"):
                self._socket = info["return_value"].get_extra_info("socket")
                if self._cut:
                    self._shut_down()
            elif event == "http11.send_request_headers.started":
                self.connected = True

    def cut(self) -> None:
        with self._lock:
            self._cut = True
            self._shut_down()

    def _shut_down(self) -> None:
        if self._socket:
            try:
                # 다른 스레드가 읽는 중이므로 SSLSocket의 상태는 건드리지 않는다.
                socket.socket.shutdown(self._socket, socket.SHUT_RDWR)
            except OSError:
                pass  # 이미 닫혔다.


def run_within[T](seconds: float, send: Callable[[Trace], T], *, name: str) -> T:
    """`send`의 결과를 주거나 예외를 그대로 던진다. 시간이 지나면 `OvertimeError`를 던진다.

    `send`는 받은 함수를 모든 요청의 `extensions={"trace": ...}`에 넣어야 한다.
    """
    cutoff = _Cutoff()
    result: Future[T] = Future()

    def work() -> None:
        try:
            result.set_result(send(cutoff.trace))
        except BaseException as exc:  # 기다리는 쪽에서 다시 던진다.
            result.set_exception(exc)

    thread = threading.Thread(target=work, name=name, daemon=True)
    thread.start()
    thread.join(seconds)
    if not result.done():
        cutoff.cut()
        raise OvertimeError(cutoff.connected)
    return result.result()
