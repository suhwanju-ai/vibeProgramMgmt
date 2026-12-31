"""웹사이트 접속 점검의 상태, 건수, 허용 (이슈 #26, PRD W-1~W-5, 6단계 계약 6장, 7장).

DNS는 바꿔 끼우고 사이트는 respx로 모의한다. 점검은 스레드 없이 `Sites.run()`으로 직접 한다.
"""

import threading
import time
import uuid
from collections.abc import Callable, Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.config import Settings
from app.logs import configure_logging
from app.main import create_app
from app.models import Program, ProgramSiteCheck, User, utcnow
from app.services import mailer, site_checks, site_client
from tests.conftest import make_settings
from tests.test_app import assert_error
from tests.test_imports import Portal
from tests.test_login import SessionFactory
from tests.test_program_access import PROGRAMS, World, add_program
from tests.test_programs import patch, wait_for_lock
from tests.test_repo_checks import ALERTS, MY_PROGRAMS, Clock
from tests.test_site_client import PUBLIC_IP, Dns

URL = "http://site.example/Path"
INTRANET = "http://intranet.example/"
INTERNAL_IP = "192.168.0.10"
DOWN = {"attention": "site_down"}
BLOCKED = {"attention": "site_blocked"}
EMPTY = {
    "since": None,
    "checked_at": None,
    "http_status": None,
    "error_code": None,
    "message": None,
    "approval": None,
}
PENDING = {"state": "pending"} | EMPTY
OFF = {"state": "off"} | EMPTY


@pytest.fixture
def settings(database: str, tmp_path: Path) -> Settings:
    return make_settings(db_name=database, data_dir=tmp_path, background_checks=True)


@pytest.fixture
def app(settings: Settings, session_factory: SessionFactory, tmp_path: Path) -> FastAPI:
    return create_app(
        settings, frontend_dist=tmp_path / "no-frontend", run_imports=False, run_checks=False
    )


@pytest.fixture
def portal(app: FastAPI, session_factory: SessionFactory) -> Iterator[Portal]:
    with TestClient(app):  # lifespan
        yield Portal(app, session_factory)


@pytest.fixture
def world(app: FastAPI, session_factory: SessionFactory) -> Iterator[World]:
    with TestClient(app):
        yield World(app, session_factory)


@pytest.fixture
def dns(monkeypatch: pytest.MonkeyPatch) -> Dns:
    dns = Dns()
    dns.set("site.example", [PUBLIC_IP])
    dns.set("intranet.example", [INTERNAL_IP])
    monkeypatch.setattr(site_client, "resolve", dns)
    return dns


class Sites:
    """회원의 웹사이트 하나. 사이트마다 공인 IP가 다르고 응답을 이름으로 정한다."""

    def __init__(self, portal: Portal, clock: Clock, outside: respx.MockRouter, dns: Dns) -> None:
        self.portal, self.clock, self.dns = portal, clock, dns
        self.answers: dict[str, int | type[Exception] | Callable[[], object]] = {}
        self.requests: list[str] = []
        self.ips: list[str] = []
        outside.route().mock(side_effect=self._answer)
        self.program_id = self.add()

    def _answer(self, request: httpx.Request) -> httpx.Response:
        host = request.headers["host"]
        self.requests.append(host)
        self.ips.append(request.url.host)
        answer = self.answers.get(host, 200)
        if isinstance(answer, type):
            raise answer("x")
        if callable(answer):
            answer()
            answer = 200
        return httpx.Response(answer)

    def add(self, url: str = URL, owner_id: uuid.UUID | None = None, **values: Any) -> uuid.UUID:
        defaults = {"type": "website", "website_url": url}
        return add_program(
            self.portal.factory, owner_id or self.portal.member_id, **(defaults | values)
        )

    def add_public(self, *names: str) -> list[uuid.UUID]:
        for name in names:
            self.dns.set(f"{name}.example", [PUBLIC_IP])
        return [self.add(f"http://{name}.example/") for name in names]

    def run(self, **delta: float) -> None:
        """`delta`만큼 지난 뒤에 때가 된 것을 점검한다."""
        self.clock.advance(**delta)
        self.portal.app.state.site_checker.run_due(threading.Event())

    def fail_until_down(
        self, answer: int | type[Exception] = 502, host: str = "site.example"
    ) -> None:
        self.answers[host] = answer
        self.run()
        for _ in range(2):
            self.run(minutes=2, seconds=1)

    def state(self, client: TestClient | None = None, id: uuid.UUID | None = None) -> Any:
        response = (client or self.portal.member).get(f"{PROGRAMS}/{id or self.program_id}")
        assert response.status_code == 200
        return response.json()["site_check"]

    def states(self, ids: list[uuid.UUID]) -> list[str]:
        return [self.state(id=id)["state"] for id in ids]

    def program(self, client: TestClient | None = None) -> Any:
        return (client or self.portal.member).get(f"{PROGRAMS}/{self.program_id}").json()

    def row(self) -> ProgramSiteCheck | None:
        with self.portal.factory() as session:
            return session.get(ProgramSiteCheck, self.program_id)

    def set_program(self, **values: Any) -> None:
        with self.portal.factory.begin() as session:
            program = session.get_one(Program, self.program_id)
            for name, value in values.items():
                setattr(program, name, value)

    def suspend(self) -> None:
        with self.portal.factory.begin() as session:
            session.get_one(User, self.portal.member_id).status = "suspended"

    def down_sites(self, client: TestClient) -> int:
        """메뉴의 건수. 여는 목록의 `total`, `alerts` 항목과 같은지도 확인한다."""
        path = PROGRAMS if client is self.portal.admin else MY_PROGRAMS
        listed = client.get(path, params=DOWN).json()
        assert all(item["alerts"]["site_down"] for item in listed["items"])
        everything = client.get(path, params={"size": "100"}).json()["items"]
        assert sum(item["alerts"]["site_down"] for item in everything) == listed["total"]
        count = client.get(ALERTS).json()["down_sites"]
        assert count == listed["total"] == len(listed["items"])
        return int(count)

    def approve(
        self, client: TestClient | None = None, url: str = INTRANET, ip: str = INTERNAL_IP
    ) -> Any:
        return (client or self.portal.admin).put(
            f"{PROGRAMS}/{self.program_id}/site-check/approval",
            json={"website_url": url, "ip": ip},
        )

    def revoke(self, client: TestClient | None = None) -> Any:
        return (client or self.portal.admin).delete(
            f"{PROGRAMS}/{self.program_id}/site-check/approval"
        )


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    clock = Clock()
    monkeypatch.setattr(site_checks, "utcnow", clock)
    return clock


@pytest.fixture
def sites(portal: Portal, clock: Clock, outside: respx.MockRouter, dns: Dns) -> Sites:
    return Sites(portal, clock, outside, dns)


@pytest.fixture
def intranet(sites: Sites) -> Sites:
    """사내 주소라 막힌 프로그램"""
    sites.set_program(website_url=INTRANET)
    sites.run()
    assert sites.state()["error_code"] == "ADDRESS_INTERNAL"
    return sites


def error_of(state: Any) -> tuple[str, str | None]:
    return state["state"], state["error_code"]


# --- 장애 판단 (W-1, W-4) ---


def test_up(sites: Sites) -> None:
    assert sites.state() == PENDING
    sites.run()
    state = sites.state()
    assert state == EMPTY | {
        "state": "up",
        "since": state["since"],
        "checked_at": state["checked_at"],
        "http_status": 200,
    }
    assert state["since"] and state["checked_at"]
    sites.run()  # 때가 되지 않았으면 점검하지 않는다.
    sites.run(minutes=9, seconds=50)
    assert len(sites.requests) == 1
    sites.answers["site.example"] = 302
    sites.run(seconds=20)
    later = sites.state()
    assert (later["http_status"], later["since"]) == (302, state["since"])
    assert later["checked_at"] > state["checked_at"]


def test_down_after_three_failures_and_up_after_one_success(sites: Sites) -> None:
    sites.run()
    since = sites.state()["since"]
    sites.answers["site.example"] = 502
    for _ in range(2):
        sites.run(minutes=10, seconds=1)
        state = sites.state()
        assert error_of(state) == ("up", None)
        assert (state["http_status"], state["since"]) == (200, since)
        assert sites.down_sites(sites.portal.member) == 0
        sites.run(minutes=1, seconds=50)  # 실패한 뒤에는 2분 간격이다.
    assert len(sites.requests) == 3
    sites.run(seconds=11)
    state = sites.state()
    assert error_of(state) == ("down", "HTTP_ERROR")
    assert (state["http_status"], state["message"]) == (502, "사이트가 오류(502)로 답했습니다.")
    assert state["since"] == state["checked_at"] > since
    assert state["approval"] is None
    assert sites.down_sites(sites.portal.member) == 1

    # 장애가 된 뒤에는 10분마다 점검하고 장애가 된 시각은 그대로다.
    count = len(sites.requests)
    sites.run(minutes=9)
    assert len(sites.requests) == count
    sites.answers["site.example"] = 404
    sites.run(minutes=1, seconds=1)
    later = sites.state()
    assert (later["http_status"], later["since"]) == (404, state["since"])
    assert later["checked_at"] > state["checked_at"]

    sites.answers["site.example"] = 403
    sites.run(minutes=10, seconds=1)
    assert (sites.state()["state"], sites.state()["http_status"]) == ("up", 403)
    assert sites.down_sites(sites.portal.member) == 0


def test_success_between_failures_starts_the_count_again(sites: Sites) -> None:
    for answer in (502, 502, 200, 502, 502):
        sites.answers["site.example"] = answer
        sites.run(minutes=10, seconds=1)
        assert sites.state()["state"] != "down"
    sites.answers["site.example"] = 502
    sites.run(minutes=2, seconds=1)
    assert sites.state()["state"] == "down"


def test_old_failures_do_not_count(sites: Sites) -> None:
    """서버를 껐다 켠 뒤의 실패는 앞의 실패와 이어진 것이 아니다."""
    sites.answers["site.example"] = 502
    sites.run()
    sites.run(minutes=2, seconds=1)
    sites.run(hours=8)
    assert sites.state()["state"] == "pending"


@pytest.mark.parametrize(
    ("error", "code", "message"),
    [
        (httpx.ConnectError, "CONNECT_FAILED", "사이트에 연결하지 못했습니다."),
        (httpx.ConnectTimeout, "TIMEOUT", "사이트가 10초 안에 답하지 않았습니다."),
        (httpx.ReadTimeout, "TIMEOUT", "사이트가 10초 안에 답하지 않았습니다."),
        (None, "DNS_FAILED", "주소를 찾을 수 없습니다."),
    ],
)
def test_connection_errors(
    sites: Sites, error: type[Exception] | None, code: str, message: str
) -> None:
    if error is None:
        sites.dns.answers.clear()
    sites.fail_until_down(error or 200)
    state = sites.state()
    assert error_of(state) == ("down", code)
    assert (state["message"], state["http_status"]) == (message, None)


# --- 대상 (W-1) ---


@pytest.mark.parametrize("reason", ["developing", "stopped", "suspended", "disabled"])
def test_off(sites: Sites, reason: str) -> None:
    sites.fail_until_down()
    admin = sites.portal.admin
    assert sites.down_sites(admin) == 1
    if reason == "suspended":
        sites.suspend()
    elif reason == "disabled":
        sites.portal.app.state.settings.background_checks = False
    else:
        assert patch(sites.portal.member, sites.program(), status=reason).status_code == 200
    assert sites.state(admin) == OFF
    assert sites.down_sites(admin) == 0
    if reason != "disabled":
        count = len(sites.requests)
        sites.run(days=1)
        assert len(sites.requests) == count


def test_only_websites_are_checked(sites: Sites) -> None:
    sites.set_program(type="local", website_url=None)
    sites.run()
    assert sites.state() is None
    assert not sites.requests


def test_changing_the_address_hides_the_old_result(sites: Sites) -> None:
    sites.fail_until_down()
    assert sites.down_sites(sites.portal.member) == 1
    # 대소문자만 달라도 다른 주소다.
    changed = patch(sites.portal.member, sites.program(), website_url=URL.lower())
    assert changed.json()["site_check"] == PENDING
    assert sites.down_sites(sites.portal.member) == 0
    sites.answers["site.example"] = 200
    sites.run()  # 바로 점검한다.
    assert sites.state()["state"] == "up"
    # 다른 항목만 고치면 그대로다.
    same = patch(sites.portal.member, sites.program(), summary="새 소개", website_url=URL.lower())
    assert same.json()["site_check"]["state"] == "up"


def test_record_of_another_address_is_ignored(sites: Sites) -> None:
    """기록이 남아 있어도 상세, 건수, 목록이 똑같이 없는 것으로 본다."""
    sites.fail_until_down()
    sites.set_program(website_url=URL.lower())
    assert sites.state() == PENDING
    assert sites.down_sites(sites.portal.member) == 0
    sites.run()
    row = sites.row()
    assert row and (row.website_url, row.fail_count, row.state) == (URL.lower(), 1, "pending")


# --- 부작용 없음 ---


def test_checking_changes_nothing_else(sites: Sites, monkeypatch: pytest.MonkeyPatch) -> None:
    def no_mail(*args: object, **kwargs: object) -> None:
        raise AssertionError("메일을 보내지 않는다 (W-2)")

    monkeypatch.setattr(mailer.MailQueue, "submit", no_mail)
    sites.add("http://other.example/")
    before = sites.program()
    order = [item["id"] for item in sites.portal.member.get(PROGRAMS).json()["items"]]
    sites.fail_until_down()
    ignored = {"site_check": None}
    assert sites.program() | ignored == before | ignored
    items = sites.portal.member.get(PROGRAMS).json()["items"]
    assert [item["id"] for item in items] == order


def test_no_connection_is_held_while_waiting(sites: Sites) -> None:
    pool = sites.portal.app.state.session_factory.kw["bind"].pool
    held: list[int] = []
    sites.answers["site.example"] = lambda: held.append(pool.checkedout())
    sites.run()
    assert held == [0]


def test_nothing_sensitive_is_logged(intranet: Sites, capsys: pytest.CaptureFixture[str]) -> None:
    configure_logging()
    assert intranet.approve().status_code == 200
    intranet.answers["intranet.example"] = 502
    intranet.run()

    def crash() -> None:
        raise RuntimeError(f"{INTRANET} {INTERNAL_IP}")

    intranet.answers["intranet.example"] = crash
    intranet.run(minutes=3)
    output = capsys.readouterr()
    text = output.out + output.err
    assert "site check failed" in text and str(intranet.program_id) in text
    assert "HTTP_ERROR" in text
    for secret in ("intranet", INTERNAL_IP):
        assert secret not in text


# --- 여러 사이트 ---


def test_sites_are_checked_four_at_a_time(sites: Sites) -> None:
    """멈춘 사이트가 있어도 다른 점검이 계속된다."""
    names = [f"many{number}" for number in range(9)]
    ids = sites.add_public(*names)
    lock, running, most = threading.Lock(), [0], [0]

    def work() -> None:
        with lock:
            running[0] += 1
            most[0] = max(most[0], running[0])
        time.sleep(0.1)
        with lock:
            running[0] -= 1

    for name in names:
        sites.answers[f"{name}.example"] = work
    release = threading.Event()
    sites.answers["site.example"] = lambda: release.wait(20)
    thread = threading.Thread(target=sites.run)
    thread.start()
    deadline = time.monotonic() + 20
    while len(sites.requests) < 10 and time.monotonic() < deadline:
        time.sleep(0.02)
    assert len(sites.requests) == 10  # 하나가 멈춰 있는 동안 나머지가 모두 나갔다.
    release.set()
    thread.join(20)
    assert 2 <= most[0] <= 4
    assert set(sites.states([sites.program_id, *ids])) == {"up"}


def test_one_crash_does_not_stop_the_rest(sites: Sites) -> None:
    [second] = sites.add_public("second")
    sites.answers["site.example"] = RuntimeError
    sites.run()
    assert sites.states([sites.program_id, second]) == ["pending", "up"]
    sites.run()
    assert sites.requests.count("site.example") == 1  # 되풀이하지 않는다.


def test_more_than_one_batch(sites: Sites, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(site_checks, "BATCH_SIZE", 2)
    ids = sites.add_public("a", "b", "c", "d")
    sites.run()
    assert set(sites.states([sites.program_id, *ids])) == {"up"}
    assert len(sites.requests) == 5


# --- 포털의 인터넷 (계약 6.4) ---


def cut_internet(sites: Sites) -> None:
    sites.dns.answers.clear()


def test_outage_of_the_portal_is_not_reported(sites: Sites) -> None:
    ids = [sites.program_id, *sites.add_public("a", "b", "c")]
    sites.run()
    assert sites.states(ids) == ["up"] * 4
    before = dict(sites.dns.answers)
    cut_internet(sites)
    for _ in range(10):
        sites.run(minutes=2, seconds=1)
        assert sites.states(ids) == ["up"] * 4
    assert sites.down_sites(sites.portal.admin) == 0
    # 돌아오면 버린 실패가 세어져 있지 않다.
    sites.dns.answers = before
    sites.answers = dict.fromkeys(["site.example", "a.example"], 502)
    for _ in range(2):
        sites.run(minutes=2, seconds=1)
        assert sites.states(ids) == ["up"] * 4


def test_outage_with_scattered_checks(sites: Sites) -> None:
    """점검 시각이 흩어져 한 차례에 하나뿐이어도 다른 사이트를 함께 보고 판단한다."""
    ids = [sites.program_id]
    sites.run()
    for name in ("a", "b", "c", "d"):
        ids += sites.add_public(name)
        sites.run(minutes=2)
    cut_internet(sites)
    for _ in range(40):
        sites.run(minutes=1)
        assert sites.states(ids) == ["up"] * 5


def test_sites_failing_together_are_reported(sites: Sites) -> None:
    """함께 멈춘 사이트끼리만 2분마다 점검되어도 다른 사이트가 되면 장애다."""
    dead = sites.add_public("a", "b", "c")
    sites.run()
    for name in ("a", "b", "c"):
        sites.answers[f"{name}.example"] = httpx.ConnectError
    sites.run(minutes=10, seconds=1)
    for _ in range(2):
        sites.run(minutes=2, seconds=1)
    assert sites.states(dead) == ["down"] * 3
    assert sites.state()["state"] == "up"
    # 이미 장애인 것만 남으면 다른 사이트를 앞당기지 않는다.
    with sites.portal.factory.begin() as session:
        session.get_one(ProgramSiteCheck, sites.program_id).next_check_at = sites.clock() + (
            timedelta(hours=1)
        )
    count = sites.requests.count("site.example")
    sites.run(minutes=10, seconds=1)
    assert sites.requests.count("site.example") == count
    assert sites.states(dead) == ["down"] * 3


def test_one_server_with_many_addresses_is_reported(sites: Sites) -> None:
    ids = [sites.program_id, *(sites.add(f"{URL}/{number}") for number in range(3))]
    sites.fail_until_down(httpx.ConnectError)
    assert sites.states(ids) == ["down"] * 4


@pytest.mark.parametrize("kind", ["refused", "silent"])
def test_one_server_with_many_names_is_reported(
    sites: Sites, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    """이름이 달라도 IP가 같으면 한 곳이다. 정상인 다른 사이트가 없어도 장애로 알린다."""
    ids = [sites.program_id, *sites.add_public("a", "b")]
    sites.run()
    assert sites.states(ids) == ["up"] * 3
    if kind == "refused":
        for name in ("site", "a", "b"):
            sites.answers[f"{name}.example"] = httpx.ConnectError
    else:  # 응답이 없어 전체 제한 시간에서 끊긴다.
        monkeypatch.setattr(site_client, "TOTAL_SECONDS", 0.1)
        monkeypatch.setattr(site_client, "read_status", lambda *_: time.sleep(0.5))
    sites.run(minutes=10, seconds=1)
    for _ in range(2):
        sites.run(minutes=2, seconds=1)
    assert sites.states(ids) == ["down"] * 3
    assert sites.down_sites(sites.portal.member) == 3


@pytest.mark.parametrize("is_internet_up", [True, False])
def test_other_servers_are_looked_for(sites: Sites, is_internet_up: bool) -> None:
    """DNS는 되고 연결만 안 될 때. 같은 서버의 사이트만 보고 정하지 않고 다른 서버를 찾아본다."""
    same = [sites.program_id, *sites.add_public(*(f"same{number}" for number in range(8)))]
    far = sites.add_public("far0", "far1")
    for number in range(2):
        sites.dns.set(f"far{number}.example", [f"9.9.9.{number + 1}"])
    sites.run()
    # 때가 된 것은 하나뿐이고, 먼저 찾는 것은 모두 같은 서버다.
    with sites.portal.factory.begin() as session:
        for index, id in enumerate([*same, *far]):
            row = session.get_one(ProgramSiteCheck, id)
            row.next_check_at = sites.clock() + timedelta(hours=1 if index else 0)
            row.checked_at = sites.clock() - timedelta(minutes=index)
    names = ["site", *(f"same{number}" for number in range(8))]
    for name in names if is_internet_up else [*names, "far0", "far1"]:
        sites.answers[f"{name}.example"] = httpx.ConnectError
    sites.run()
    for _ in range(4):
        sites.run(minutes=2, seconds=1)
    assert sites.states(same) == ["down" if is_internet_up else "up"] * 9
    assert sites.states(far) == ["up"] * 2


def test_places_are_joined_by_any_shared_address() -> None:
    def item(host: str, *addresses: str) -> site_checks._Checked:
        claimed = site_checks._Claimed(uuid.uuid7(), f"http://{host}/", None, False, utcnow())
        result = site_client.SiteResult("CONNECT_FAILED", addresses=frozenset(addresses))
        return site_checks._Checked(claimed, result)

    count = site_checks._count_places
    assert count([]) == 0
    assert count([item("a"), item("b"), item("c")]) == 3  # DNS가 실패해 IP를 모른다.
    assert count([item("a", "1"), item("a"), item("b", "2")]) == 2
    assert count([item("a", "1"), item("b", "2"), item("c", "2", "1"), item("d", "3")]) == 2


def test_error_answers_are_not_an_outage(sites: Sites) -> None:
    ids = [sites.program_id, *sites.add_public("a", "b", "c")]
    for name in ("a", "b", "c"):
        sites.answers[f"{name}.example"] = 500
    sites.fail_until_down()
    assert sites.states(ids) == ["down"] * 4


# --- 점검하는 사이의 변경 ---


def test_changed_or_deleted_while_checking(sites: Sites) -> None:
    def change() -> None:
        sites.set_program(website_url="http://changed.example/")

    sites.answers["site.example"] = change
    sites.run()
    assert sites.state() == PENDING

    def delete() -> None:
        response = sites.portal.member.delete(f"{PROGRAMS}/{sites.program_id}")
        assert response.status_code == 204

    sites.set_program(website_url=URL)
    sites.answers["site.example"] = delete
    sites.run(minutes=11)
    assert len(sites.requests) == 2
    assert sites.row() is None


def test_check_waits_for_a_running_edit(sites: Sites) -> None:
    thread = threading.Thread(target=sites.run)
    with sites.portal.factory() as session:
        program = session.get_one(Program, sites.program_id, with_for_update=True)
        program.status = "stopped"
        session.flush()
        thread.start()
        wait_for_lock(sites.portal.factory)
        session.commit()
    thread.join(20)
    assert not sites.requests


def test_stop_discards_the_result(sites: Sites) -> None:
    stopping = threading.Event()
    sites.add_public(*(f"many{number}" for number in range(10)))
    for name in ("site", *(f"many{number}" for number in range(10))):
        sites.answers[f"{name}.example"] = stopping.set
    sites.portal.app.state.site_checker.run_due(stopping)
    assert 1 <= len(sites.requests) <= 4
    assert sites.state()["state"] == "pending"
    row = sites.row()
    if row:  # 요청하기 전에 다음 시각을 미뤄 적었다.
        assert row.checked_at is None and row.next_check_at > utcnow()


@pytest.mark.parametrize("enabled", [True, False])
def test_threads_follow_the_setting(sites: Sites, settings: Settings, enabled: bool) -> None:
    settings = settings.model_copy(update={"background_checks": enabled})
    with TestClient(create_app(settings, run_imports=False)):
        names = [thread.name for thread in threading.enumerate()]
        assert names.count("site") == enabled
        deadline = time.monotonic() + (20 if enabled else 0.3)
        while time.monotonic() < deadline and not (enabled and sites.state()["checked_at"]):
            time.sleep(0.02)
    assert bool(sites.requests) is enabled
    assert "site" not in [thread.name for thread in threading.enumerate()]


# --- 사내 주소의 허용 (W-5) ---


def test_internal_address_is_blocked(intranet: Sites) -> None:
    state = intranet.state()
    assert error_of(state) == ("blocked", "ADDRESS_INTERNAL")
    assert state["message"] == "사내 주소라 점검하지 않습니다. 관리자에게 허용을 요청해 주세요."
    assert state["approval"] is None and INTERNAL_IP not in str(intranet.program())
    waiting = {"approved": False, "website_url": INTRANET, "ip": INTERNAL_IP}
    assert intranet.state(intranet.portal.admin) == state | {"approval": waiting}
    assert not intranet.requests
    # 장애가 아니므로 건수에 들어가지 않는다.
    assert intranet.down_sites(intranet.portal.admin) == 0


def test_approved_address_is_checked(intranet: Sites) -> None:
    approved = {"approved": True, "website_url": INTRANET, "ip": INTERNAL_IP}
    response = intranet.approve()
    assert response.status_code == 200
    assert response.json() == PENDING | {"approval": approved}
    intranet.run()  # 10분을 기다리지 않는다.
    assert intranet.ips == [INTERNAL_IP]
    state = intranet.state(intranet.portal.admin)
    assert (state["state"], state["approval"]) == ("up", approved)
    owner = intranet.program()
    assert owner["site_check"]["approval"] is None and INTERNAL_IP not in str(owner)
    # 허용한 IP가 결과에 있으면 순서와 수가 바뀌어도 그 IP로만 간다.
    intranet.dns.set("intranet.example", ["192.168.0.1", INTERNAL_IP])
    intranet.run(minutes=10, seconds=1)
    assert set(intranet.ips) == {INTERNAL_IP} and len(intranet.ips) == 2

    # 이름을 잠깐 찾지 못한 것으로는 허용이 사라지지 않는다.
    intranet.dns.answers.clear()
    intranet.run(minutes=10, seconds=1)
    intranet.set_program(status="stopped")
    assert intranet.state(intranet.portal.admin) == OFF | {"approval": approved}


def test_approval_ends_when_the_ip_changes(intranet: Sites) -> None:
    intranet.approve()
    intranet.run()
    intranet.dns.set("intranet.example", ["192.168.0.11"])
    intranet.run(minutes=10, seconds=1)
    state = intranet.state(intranet.portal.admin)
    assert error_of(state) == ("blocked", "ADDRESS_INTERNAL")
    assert state["approval"] == {"approved": False, "website_url": INTRANET, "ip": "192.168.0.11"}
    # 원래 IP로 돌아와도 살아나지 않는다.
    intranet.dns.set("intranet.example", [INTERNAL_IP])
    intranet.run(minutes=10, seconds=1)
    assert intranet.state()["state"] == "blocked"
    assert intranet.ips == [INTERNAL_IP]


def test_approval_ends_when_the_address_changes(intranet: Sites) -> None:
    intranet.approve()
    intranet.run()
    member = intranet.portal.member
    for url in (f"{INTRANET}reboot", INTRANET):  # 원래 주소로 되돌려도 살아나지 않는다.
        assert patch(member, intranet.program(), website_url=url).status_code == 200
        assert intranet.state(intranet.portal.admin) == PENDING
        intranet.run(minutes=1)
        assert error_of(intranet.state()) == ("blocked", "ADDRESS_INTERNAL")
    assert len(intranet.requests) == 1


def test_approval_of_another_address_is_not_used(intranet: Sites) -> None:
    """기록이 남은 채 주소만 바뀌어도(대소문자 포함) 허용은 쓰이지 않는다."""
    intranet.approve()
    intranet.set_program(website_url="http://intranet.example/A")
    intranet.run()
    assert intranet.state()["state"] == "blocked"
    assert not intranet.requests


def test_approval_needs_what_the_admin_saw(intranet: Sites) -> None:
    for url, ip in (
        (INTRANET, "192.168.0.11"),
        (f"{INTRANET}a", INTERNAL_IP),
        ("http://INTRANET.example/", INTERNAL_IP),
    ):
        assert_error(intranet.approve(url=url, ip=ip), 409, "EDIT_CONFLICT", {})
    for ip in ("", "x", "192.168.0.256", "192.168.0.10/32"):
        response = intranet.approve(ip=ip)
        assert_error(response, 422, "VALIDATION_ERROR", {"ip": "입력값이 올바르지 않습니다."})
    assert intranet.state()["state"] == "blocked"
    # 두 번 누르면 이미 막힌 주소가 아니다.
    assert intranet.approve().status_code == 200
    assert_error(intranet.approve(), 409, "EDIT_CONFLICT", {})


def test_public_and_unchecked_sites_cannot_be_approved(sites: Sites) -> None:
    assert_error(sites.approve(url=URL, ip=PUBLIC_IP), 409, "EDIT_CONFLICT", {})
    sites.run()
    assert_error(sites.approve(url=URL, ip=PUBLIC_IP), 409, "EDIT_CONFLICT", {})
    assert_error(sites.approve(url=URL, ip=INTERNAL_IP), 409, "EDIT_CONFLICT", {})


@pytest.mark.parametrize(
    "ip", ["169.254.169.254", "fe80::1", "::ffff:169.254.169.254", "64:ff9b::a9fe:a9fe"]
)
def test_link_local_cannot_be_approved(sites: Sites, ip: str) -> None:
    sites.set_program(website_url=INTRANET)
    sites.dns.set("intranet.example", [ip])
    sites.run()
    admin = sites.portal.admin
    state = sites.state(admin)
    assert error_of(state) == ("blocked", "ADDRESS_FORBIDDEN")
    assert (state["message"], state["approval"]) == ("점검할 수 없는 주소입니다.", None)
    assert_error(sites.approve(ip=ip), 409, "EDIT_CONFLICT", {})
    assert admin.get(PROGRAMS, params=BLOCKED).json()["total"] == 0
    # DB에 허용이 적혀 있어도 요청하지 않는다.
    with sites.portal.factory.begin() as session:
        row = session.get_one(ProgramSiteCheck, sites.program_id)
        row.approved_url, row.approved_ip = INTRANET, ip
    sites.run(minutes=10, seconds=1)
    assert not sites.requests


def test_revoke(intranet: Sites) -> None:
    assert intranet.revoke().status_code == 204  # 허용한 적이 없어도 같다.
    assert intranet.state()["state"] == "blocked"
    intranet.approve()
    intranet.run()
    assert intranet.revoke().status_code == 204
    assert intranet.state(intranet.portal.admin) == PENDING
    intranet.run()
    assert intranet.state()["state"] == "blocked"
    assert len(intranet.requests) == 1


def test_revoked_or_approved_while_checking(intranet: Sites) -> None:
    """먼저 시작한 점검의 결과가 관리자의 결정을 덮어쓰지 않는다."""
    intranet.approve()
    intranet.answers["intranet.example"] = lambda: intranet.revoke()
    intranet.run()
    assert intranet.state(intranet.portal.admin) == PENDING
    intranet.run()
    assert intranet.state()["state"] == "blocked"


def test_only_admins_approve(world: World) -> None:
    """방문자는 401, 회원은 소유자여도 403, 관리자에게 없는 ID는 404다. 본문보다 먼저 답한다."""
    expected = {"visitor": (401, "UNAUTHENTICATED"), "other": (403, "FORBIDDEN")}
    expected["owner"] = expected["other"]
    unknown = uuid.uuid7()
    for who, (status, code) in expected.items():
        client = world.client(who)
        for id in (*world.programs.values(), unknown):
            path = f"{PROGRAMS}/{id}/site-check/approval"
            assert_error(client.put(path, json={}), status, code, {})
            assert_error(client.delete(path), status, code, {})
    admin = world.client("admin")
    path = f"{PROGRAMS}/{unknown}/site-check/approval"
    assert_error(admin.put(path, json={}), 404, "NOT_FOUND", {})
    assert_error(admin.delete(path), 404, "NOT_FOUND", {})


# --- 드러나지 않게 (W-3, 계약 3장) ---


@pytest.fixture
def failing_world(world: World) -> World:
    """소유자의 세 프로그램이 장애이고, 하나는 허용을 기다린다. 관리자의 것도 하나 장애다."""
    owner_id, admin_id = world.users["owner"], world.users["admin"]
    assert owner_id and admin_id
    values: dict[str, Any] = {"type": "website", "website_url": URL, "visibility": "public"}
    waiting = add_program(world.session_factory, owner_id, **values)
    own = add_program(world.session_factory, admin_id, **values)
    with world.session_factory.begin() as session:
        for program_id in (*world.programs.values(), waiting, own):
            program = session.get_one(Program, program_id)
            program.type, program.website_url = "website", URL
            is_waiting = program_id == waiting
            session.add(
                ProgramSiteCheck(
                    program_id=program_id,
                    website_url=URL,
                    state="blocked" if is_waiting else "down",
                    state_since=utcnow(),
                    checked_at=utcnow(),
                    error_code="ADDRESS_INTERNAL" if is_waiting else "TIMEOUT",
                    internal_ip=INTERNAL_IP if is_waiting else None,
                    next_check_at=utcnow() + timedelta(days=1),
                )
            )
    return world


# 보는 사람, 모든 목록의 장애와 허용 대기, 내 프로그램의 장애와 허용 대기, 메뉴의 건수
VISIBLE = [
    ("visitor", 0, 0, None, None, None),
    ("other", 0, 0, 0, 0, 0),
    ("owner", 3, 1, 3, 1, 3),
    ("admin", 4, 1, 1, 0, 4),
]


@pytest.mark.parametrize(("who", "down", "blocked", "my_down", "my_blocked", "count"), VISIBLE)
def test_only_editors_see_the_state(
    failing_world: World,
    who: str,
    down: int,
    blocked: int,
    my_down: int | None,
    my_blocked: int | None,
    count: int | None,
) -> None:
    client = failing_world.client(who)
    items = client.get(PROGRAMS, params={"size": "100"}).json()["items"]
    assert items
    for item in items:
        detail = client.get(f"{PROGRAMS}/{item['id']}").json()
        assert (detail["site_check"] is not None) is detail["can_edit"]
        assert (item["alerts"] is not None) is item["can_edit"]
        assert (INTERNAL_IP in str(detail)) is (
            who == "admin" and detail["site_check"]["state"] == "blocked"
        )
    # 숨긴 상태를 목록의 개수로도 알 수 없다.
    owner = {"owner_id": str(failing_world.users["owner"])}
    assert client.get(PROGRAMS, params=DOWN).json()["total"] == down
    assert client.get(PROGRAMS, params=BLOCKED).json()["total"] == blocked
    assert client.get(PROGRAMS, params=BLOCKED | owner).json()["total"] == blocked
    if who == "visitor":
        assert_error(client.get(ALERTS), 401, "UNAUTHENTICATED", {})
        assert client.get(MY_PROGRAMS, params=DOWN).status_code == 401
        return
    assert client.get(ALERTS).json()["down_sites"] == count
    assert client.get(MY_PROGRAMS, params=DOWN).json()["total"] == my_down
    assert client.get(MY_PROGRAMS, params=BLOCKED).json()["total"] == my_blocked


def test_suspended_owner_leaves_the_count(failing_world: World) -> None:
    failing_world.suspend_owner()
    admin = failing_world.client("admin")
    assert admin.get(ALERTS).json()["down_sites"] == 1
    assert admin.get(PROGRAMS, params=DOWN).json()["total"] == 1
    assert admin.get(PROGRAMS, params=BLOCKED).json()["total"] == 0


def test_deleting_a_program_removes_its_check(failing_world: World) -> None:
    client = failing_world.client("owner")
    for program_id in failing_world.programs.values():
        assert client.delete(f"{PROGRAMS}/{program_id}").status_code == 204
    with failing_world.session_factory() as session:
        assert session.scalar(select(func.count()).select_from(ProgramSiteCheck)) == 2
