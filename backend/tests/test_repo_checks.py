"""저장소 변경 알림과 주기 확인의 틀 (이슈 #30, PRD R-1~R-5, 6단계 계약 5장, 7장, 8장).

GitHub는 respx로 모의한다. 확인은 스레드 없이 `Checks.run()`으로 직접 한다.
"""

import threading
import time
import uuid
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import func, select

from app.config import Settings
from app.logs import configure_logging
from app.main import create_app
from app.models import GithubToken, ImportJob, Program, ProgramRepoCheck, User, utcnow
from app.services import background, github, importer, repo_checks
from app.services.background import BackgroundRunner
from app.services.github_tokens import save_token
from app.services.repo_checks import RepositoryChecker
from tests.conftest import make_settings
from tests.test_app import assert_error
from tests.test_draft import ANSWER, mock, reply
from tests.test_github import API, URL
from tests.test_github import BASE as REPO_API
from tests.test_imports import Portal, mock_repo, repo
from tests.test_login import ME, SessionFactory
from tests.test_program_access import PROGRAMS, World, add_program, client_for
from tests.test_programs import patch, wait_for_lock

TOKEN_URL = "/api/me/github-token"
ALERTS = "/api/me/alerts"
MY_PROGRAMS = "/api/me/programs"
CHANGED = {"attention": "repository_changed"}
OWNER_TOKEN = "github_pat_owner_1234567890"
ADMIN_TOKEN = "github_pat_admin_1234567890"
DAY = timedelta(days=1)
ETAG = 'W/"abc"'
A, B, C = "a" * 40, "b" * 40, "c" * 40
TREE = "d" * 40


@pytest.fixture
def settings(database: str, tmp_path: Path) -> Settings:
    return make_settings(db_name=database, data_dir=tmp_path, background_checks=True)


@pytest.fixture
def app(settings: Settings, session_factory: SessionFactory, tmp_path: Path) -> FastAPI:
    return create_app(
        settings, frontend_dist=tmp_path / "no-frontend", run_imports=False, run_checks=False
    )


class Clock:
    """확인과 자동 정리의 시계. 세션의 만료에는 쓰지 않는다."""

    def __init__(self) -> None:
        self.offset = timedelta()

    def __call__(self) -> datetime:
        return utcnow() + self.offset

    def advance(self, **delta: float) -> None:
        self.offset += timedelta(**delta)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    clock = Clock()
    for module in (repo_checks, importer, github):
        monkeypatch.setattr(module, "utcnow", clock)
    monkeypatch.setattr(github, "RETRY_SECONDS", 0)
    return clock


def commit(sha: str, tree: str = TREE, etag: str | None = ETAG) -> httpx.Response:
    body = {
        "sha": sha,
        "commit": {
            "message": "sensitive message",
            "author": {"name": "sensitive", "email": "sensitive@example.com"},
            "tree": {"sha": tree},
        },
    }
    return httpx.Response(200, json=[body], headers={"ETag": etag} if etag else {})


class Checks:
    """회원의 프로그램 하나와 모의한 GitHub"""

    def __init__(self, portal: Portal, clock: Clock, outside: respx.MockRouter) -> None:
        self.portal, self.clock, self.outside = portal, clock, outside
        self.program_id = self.add()

    def add(self, url: str = URL, owner_id: uuid.UUID | None = None, **values: Any) -> uuid.UUID:
        """소유자가 주소를 저장한 프로그램"""
        owner_id = owner_id or self.portal.member_id
        saved = {"github_url": url, "github_url_saved_by": owner_id}
        return add_program(self.portal.factory, owner_id, **(saved | values))

    def route(self, url: str = REPO_API) -> respx.Route:
        return self.outside.get(f"{url}/commits?per_page=1")

    def answer(self, *replies: httpx.Response) -> respx.Route:
        if len(replies) == 1:
            return self.route().mock(return_value=replies[0], side_effect=None)
        return self.route().mock(side_effect=list(replies))

    @property
    def checker(self) -> RepositoryChecker:
        checker: RepositoryChecker = self.portal.app.state.repo_checker
        return checker

    def run(self) -> None:
        self.checker.run_due(threading.Event())

    def tomorrow(self, *replies: httpx.Response) -> Any:
        """하루 뒤에 확인한 상태"""
        self.answer(*replies)
        self.clock.advance(days=1, seconds=1)
        self.run()
        return self.state()

    def state(self, client: TestClient | None = None, id: uuid.UUID | None = None) -> Any:
        response = (client or self.portal.member).get(f"{PROGRAMS}/{id or self.program_id}")
        assert response.status_code == 200
        return response.json()["repository_check"]

    def row(self, id: uuid.UUID | None = None) -> ProgramRepoCheck | None:
        with self.portal.factory() as session:
            return session.get(ProgramRepoCheck, id or self.program_id)

    def set_row(self, **values: Any) -> None:
        with self.portal.factory.begin() as session:
            row = session.get_one(ProgramRepoCheck, self.program_id)
            for name, value in values.items():
                setattr(row, name, value)

    def set_program(self, **values: Any) -> None:
        with self.portal.factory.begin() as session:
            program = session.get_one(Program, self.program_id)
            for name, value in values.items():
                setattr(program, name, value)

    def program(self) -> Any:
        return self.portal.member.get(f"{PROGRAMS}/{self.program_id}").json()

    def count(self, client: TestClient | None = None) -> int:
        """메뉴의 건수. 목록의 개수와 같은지도 확인한다."""
        client = client or self.portal.member
        body = client.get(ALERTS).json()
        assert (
            client.get(MY_PROGRAMS, params=CHANGED).json()["total"]
            == (body["changed_repositories"])
        )
        assert body.keys() == {"changed_repositories", "down_sites"}
        return int(body["changed_repositories"])

    def token(self, user_id: uuid.UUID, token: str, allow: bool) -> None:
        with self.portal.factory() as session:
            save_token(session, self.portal.box, user_id=user_id, token=SecretStr(token))
        with self.portal.factory.begin() as session:
            session.get_one(GithubToken, user_id).allow_background = allow

    def allow(self, allow: bool = True) -> Any:
        return self.portal.member.patch(TOKEN_URL, json={"allow_background_check": allow})

    def dismiss(self, changed_at: Any, client: TestClient | None = None) -> Any:
        return (client or self.portal.member).post(
            f"{PROGRAMS}/{self.program_id}/repository-check/dismiss",
            json={"changed_at": changed_at},
        )

    def import_job(self, head_sha: str | None, **values: Any) -> str:
        defaults = {
            "program_id": self.program_id,
            "is_private": False,
            "head_sha": head_sha,
            "created_at": self.clock(),
            "draft": {},
        }
        return self.portal.add_job("succeeded", **(defaults | values))

    def apply(self, job_id: str, client: TestClient | None = None, **values: Any) -> Any:
        program = self.program()
        response = patch(client or self.portal.member, program, import_job_id=job_id, **values)
        assert response.status_code == 200, response.text
        return response.json()["repository_check"]


@pytest.fixture
def portal(app: FastAPI, session_factory: SessionFactory) -> Iterator[Portal]:
    with TestClient(app):  # lifespan
        yield Portal(app, session_factory)


@pytest.fixture
def checks(portal: Portal, clock: Clock, outside: respx.MockRouter) -> Checks:
    return Checks(portal, clock, outside)


def tokens_sent(route: respx.Route) -> list[str | None]:
    return [call.request.headers.get("authorization") for call in route.calls]


def headers_sent(route: respx.Route, name: str) -> list[str | None]:
    return [call.request.headers.get(name) for call in route.calls]


def error_of(state: Any) -> tuple[str, str | None]:
    return state["state"], state["error_code"]


# --- 알림 (R-1) ---


def test_new_commit_is_shown_after_the_next_check(checks: Checks) -> None:
    """첫 확인의 커밋이 기준이므로, 업데이트한 직후에는 이미 있던 프로그램에 알림이 없다."""
    pending = {"state": "pending", "changed_at": None, "checked_at": None}
    assert checks.state() == pending | {"error_code": None, "message": None}
    route = checks.answer(commit(A))
    checks.run()
    state = checks.state()
    assert state["state"] == "unchanged"
    assert state["checked_at"]
    assert checks.count() == 0

    checks.run()  # 때가 되지 않았으면 묻지 않는다.
    checks.clock.advance(hours=23)
    checks.run()
    assert route.call_count == 1

    state = checks.tomorrow(commit(B))
    assert state["state"] == "changed"
    assert state["changed_at"] == state["checked_at"]
    assert checks.count() == 1
    [item] = checks.portal.member.get(MY_PROGRAMS, params=CHANGED).json()["items"]
    assert item["alerts"] == {"repository_changed": True, "site_down": False}

    # 같은 커밋을 다시 확인하면 그대로고, 또 다른 커밋이면 시각이 바뀐다.
    again = checks.tomorrow(commit(B))
    assert again["changed_at"] == state["changed_at"] < again["checked_at"]
    newer = checks.tomorrow(commit(C))
    assert newer["changed_at"] > state["changed_at"]
    # 기준 커밋으로 되돌아가면 사라진다.
    assert checks.tomorrow(commit(A))["state"] == "unchanged"
    assert checks.count() == 0


def test_not_modified(checks: Checks) -> None:
    route = checks.answer(commit(A))
    checks.run()
    assert checks.tomorrow(httpx.Response(304))["state"] == "unchanged"
    assert checks.tomorrow(commit(B, etag='"second"'))["state"] == "changed"
    assert checks.tomorrow(httpx.Response(304))["state"] == "changed"
    assert headers_sent(route, "if-none-match") == [None, ETAG, ETAG, '"second"']


def test_changed_at_always_grows(checks: Checks) -> None:
    checks.answer(commit(A))
    checks.run()
    first = checks.tomorrow(commit(B))
    # 시계가 뒤로 가도 이전 값보다 크다.
    later = checks.clock() + timedelta(hours=1)
    checks.set_row(changed_at=later, next_check_at=checks.clock())
    checks.answer(commit(C))
    checks.run()
    row = checks.row()
    assert row and row.changed_at == later + timedelta(milliseconds=1)
    assert first["changed_at"]


def test_empty_repository_reports_its_first_commit(checks: Checks) -> None:
    checks.answer(httpx.Response(409, json={"message": "Git Repository is empty."}))
    checks.run()
    assert checks.state()["state"] == "unchanged"
    assert checks.tomorrow(httpx.Response(200, json=[]))["state"] == "unchanged"
    assert checks.tomorrow(commit(A))["state"] == "changed"


def test_failure_keeps_the_alert(checks: Checks) -> None:
    checks.answer(commit(A))
    checks.run()
    changed = checks.tomorrow(commit(B))
    failed = checks.tomorrow(httpx.Response(500))
    assert error_of(failed) == ("changed", "GITHUB_UNAVAILABLE")
    assert failed["changed_at"] == changed["changed_at"]
    assert failed["message"] == "GitHub에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요."
    assert checks.count() == 1
    assert error_of(checks.tomorrow(commit(B))) == ("changed", None)


@pytest.mark.parametrize(
    ("status", "code", "message"),
    [
        (
            404,
            "GITHUB_REPO_NOT_FOUND",
            "저장소를 찾을 수 없습니다. "
            "비공개 저장소이면 소유자가 내 설정에서 토큰 사용을 허용해야 합니다.",
        ),
        (403, "GITHUB_FORBIDDEN", "GitHub가 이 저장소를 읽는 것을 허용하지 않았습니다."),
        (422, "GITHUB_UNAVAILABLE", "GitHub에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요."),
        (304, "GITHUB_UNAVAILABLE", "GitHub에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요."),
    ],
)
def test_errors(checks: Checks, status: int, code: str, message: str) -> None:
    checks.answer(httpx.Response(status))
    checks.run()
    state = checks.state()
    assert (state["state"], state["error_code"], state["message"]) == ("unavailable", code, message)
    assert state["checked_at"]
    assert checks.count() == 0


@pytest.mark.parametrize(
    "body", [{}, [{}], [{"sha": "../x"}], [{"sha": A}], ["x"], [None], "x", [{"sha": None}]]
)
def test_malformed_answers(checks: Checks, body: Any) -> None:
    checks.answer(httpx.Response(200, json=body))
    checks.run()
    assert error_of(checks.state()) == ("unavailable", "GITHUB_UNAVAILABLE")


def test_changing_the_address_starts_over(checks: Checks) -> None:
    checks.answer(commit(A))
    checks.run()
    assert checks.tomorrow(commit(B))["state"] == "changed"
    other = f"{API}/repos/example/other"
    changed = patch(
        checks.portal.member, checks.program(), github_url="https://github.com/example/other"
    )
    assert changed.json()["repository_check"]["state"] == "pending"
    assert checks.count() == 0
    route = checks.route(other).mock(return_value=commit(C))
    checks.run()  # 하루를 기다리지 않는다.
    assert headers_sent(route, "if-none-match") == [None]  # 이전 주소의 ETag를 보내지 않는다.
    assert checks.state()["state"] == "unchanged"
    # 주소를 지우면 확인도 없다.
    removed = patch(checks.portal.member, checks.program(), github_url=None)
    assert removed.json()["repository_check"] is None


@pytest.mark.parametrize("reason", ["stopped", "suspended", "disabled"])
def test_off(checks: Checks, reason: str) -> None:
    checks.answer(commit(A))
    checks.run()
    checks.tomorrow(commit(B))
    route = checks.answer(commit(C))
    calls = route.call_count
    if reason == "stopped":
        checks.set_program(status="stopped")
    elif reason == "suspended":
        with checks.portal.factory.begin() as session:
            session.get_one(User, checks.portal.member_id).status = "suspended"
    else:
        checks.portal.app.state.settings.background_checks = False
    admin = checks.portal.admin
    off = {"state": "off", "changed_at": None, "checked_at": None}
    assert checks.state(admin) == off | {"error_code": None, "message": None}
    assert admin.get(PROGRAMS, params=CHANGED).json()["total"] == 0
    [item] = admin.get(PROGRAMS).json()["items"]
    assert item["alerts"] == {"repository_changed": False, "site_down": False}
    if reason != "disabled":
        checks.clock.advance(days=2)
        checks.run()
        assert route.call_count == calls


# --- 부작용 없음 (R-3) ---


def test_checking_changes_nothing_else(checks: Checks) -> None:
    before = checks.program()
    quota = checks.portal.member.get(ME).json()["imports"]
    checks.answer(commit(A))
    checks.run()
    checks.tomorrow(commit(B))
    assert {call.request.url.host for call in checks.outside.calls} == {"api.github.com"}
    assert {call.request.url.path for call in checks.outside.calls} == {
        "/repos/example/mytool/commits"
    }
    ignored = {"repository_check": None}
    assert checks.program() | ignored == before | ignored
    assert checks.portal.count(ImportJob) == 0
    assert checks.portal.member.get(ME).json()["imports"] == quota


def test_no_connection_is_held_while_waiting(checks: Checks) -> None:
    pool = checks.portal.factory.kw["bind"].pool

    def answer(_: httpx.Request) -> httpx.Response:
        assert checks.portal.app.state.session_factory.kw["bind"].pool.checkedout() == 0
        return commit(A)

    checks.route().mock(side_effect=answer)
    checks.run()
    assert checks.state()["state"] == "unchanged"
    assert pool.checkedout() == 0


def test_nothing_sensitive_is_stored_or_logged(
    checks: Checks, capsys: pytest.CaptureFixture[str]
) -> None:
    configure_logging()
    checks.token(checks.portal.member_id, OWNER_TOKEN, allow=True)
    checks.answer(commit(A))
    checks.run()
    checks.tomorrow(httpx.Response(401))

    def crash(_: httpx.Request) -> httpx.Response:
        raise RuntimeError(f"{URL} {OWNER_TOKEN}")

    checks.route().mock(side_effect=crash)
    checks.clock.advance(days=2)
    checks.run()  # 예상하지 못한 오류가 나도 끝난다.
    output = capsys.readouterr()
    text = output.out + output.err
    assert "repository check failed" in text and str(checks.program_id) in text
    assert "GITHUB_TOKEN_INVALID" in text
    row = checks.row()
    assert row
    stored = " ".join(
        str(getattr(row, column.name))
        for column in ProgramRepoCheck.__table__.columns
        if column.name != "github_url"
    )
    for secret in ("sensitive", "mytool", "example/", OWNER_TOKEN, "1234567890"):
        assert secret not in text
        assert secret not in stored


def test_one_crash_does_not_stop_the_rest(checks: Checks) -> None:
    second = checks.add("https://github.com/example/other")
    checks.route().mock(side_effect=RuntimeError)
    checks.route(f"{API}/repos/example/other").mock(return_value=commit(A))
    checks.run()
    assert checks.state()["state"] == "pending"
    assert checks.state(id=second)["state"] == "unchanged"


# --- 다시 정리 (R-2, R-5) ---


def test_registering_from_an_import(
    portal: Portal, clock: Clock, outside: respx.MockRouter
) -> None:
    """작업이 읽은 커밋이 기준이다. 정리한 뒤의 커밋은 알리고, 바로 다시 확인하지는 않는다."""
    routes = mock_repo(outside)
    outside.get(f"{REPO_API}/git/trees/main?recursive=1").respond(json={"sha": A, "tree": []})
    mock(outside, reply(ANSWER))
    job_id = portal.finish()["id"]
    assert portal.job(job_id).head_sha == A
    assert routes.called
    checks = Checks(portal, clock, outside)
    values = {"name": "도구", "type": "local", "summary": "요약", "status": "operating"}
    body = values | {"github_url": URL, "import_job_id": job_id, "confirm_duplicate": True}
    response = portal.member.post(PROGRAMS, json=body)
    assert response.status_code == 201
    checks.program_id = uuid.UUID(response.json()["id"])
    row = checks.row()
    assert row and (row.baseline_sha, row.checked_at) == (A, None)
    assert row.next_check_at > clock() + timedelta(hours=23)
    assert checks.tomorrow(commit(B))["state"] == "changed"


def test_registering_with_another_address(checks: Checks) -> None:
    """작업과 다른 저장소의 주소로 저장하면 작업의 커밋을 기준으로 삼지 않는다."""
    job_id = checks.import_job(A, program_id=None)
    values = {"name": "도구", "type": "local", "summary": "요약", "status": "operating"}
    other = "https://github.com/example/other"
    response = checks.portal.member.post(
        PROGRAMS, json=values | {"github_url": other, "import_job_id": job_id}
    )
    assert response.status_code == 201
    assert checks.row(uuid.UUID(response.json()["id"])) is None


@pytest.mark.parametrize("who", ["member", "admin"])
@pytest.mark.parametrize("chosen", [{}, {"summary": "새 요약"}])
def test_applying_an_import_clears_the_alert(
    checks: Checks, who: str, chosen: dict[str, str]
) -> None:
    checks.answer(commit(A))
    checks.run()
    checks.tomorrow(commit(B))
    checks.clock.advance(minutes=1)
    # 포털이 아는 것보다 새 커밋을 작업이 읽었다.
    user_id = getattr(checks.portal, f"{who}_id")
    job_id = checks.import_job(C, requested_by=user_id)
    before = checks.program()
    state = checks.apply(job_id, getattr(checks.portal, who), **chosen)
    assert state["state"] == "unchanged"
    assert checks.count() == 0
    after = checks.program()
    assert (after["updated_at"] == before["updated_at"]) is (not chosen)
    row = checks.row()
    assert row and (row.baseline_sha, row.latest_sha, row.etag) == (C, C, None)
    assert checks.tomorrow(commit(C))["state"] == "unchanged"
    assert checks.tomorrow(commit(A))["state"] == "changed"


def test_commit_noticed_after_the_import_stays(checks: Checks) -> None:
    checks.answer(commit(A))
    checks.run()
    job_id = checks.import_job(B)
    changed = checks.tomorrow(commit(C))
    assert checks.apply(job_id) == changed
    # 작업이 읽은 커밋이 최신이면 작업을 만든 때와 관계없이 사라진다.
    assert checks.apply(checks.import_job(C, created_at=utcnow()))["state"] == "unchanged"


def test_old_import_does_not_bring_back_a_dismissed_change(checks: Checks) -> None:
    checks.answer(commit(A))
    checks.run()
    old = checks.import_job(A)
    changed = checks.tomorrow(commit(B))
    assert checks.dismiss(changed["changed_at"]).json()["state"] == "unchanged"
    assert checks.apply(old)["state"] == "unchanged"
    assert checks.tomorrow(commit(B))["state"] == "unchanged"


def test_import_without_a_sha(checks: Checks) -> None:
    """폴더 구조를 읽지 못했으면 포털이 아는 최신 커밋이 기준이고, 그것도 없으면 바로 확인한다."""
    assert checks.apply(checks.import_job(None))["state"] == "pending"
    checks.answer(commit(A))
    checks.run()
    assert checks.state()["state"] == "unchanged"
    checks.tomorrow(commit(B))
    checks.clock.advance(minutes=1)
    assert checks.apply(checks.import_job(None))["state"] == "unchanged"
    row = checks.row()
    assert row and row.baseline_sha == B


def test_tree_sha_as_the_baseline(checks: Checks) -> None:
    """GitHub 문서대로 폴더 구조가 트리의 SHA를 주어도 바뀐 것으로 보지 않는다."""
    checks.apply(checks.import_job(TREE))
    assert checks.tomorrow(commit(A))["state"] == "unchanged"
    row = checks.row()
    assert row and row.baseline_sha == A
    assert checks.tomorrow(commit(B))["state"] == "changed"


def test_renamed_repository(checks: Checks) -> None:
    """이름이 바뀌면 작업의 주소가 프로그램과 다르다. 같은 커밋이면 같은 저장소로 본다."""
    checks.answer(commit(A))
    checks.run()
    checks.tomorrow(commit(B))
    renamed = "https://github.com/example/renamed"
    assert checks.apply(checks.import_job(C, github_url=renamed))["state"] == "changed"
    assert checks.apply(checks.import_job(B, github_url=renamed))["state"] == "unchanged"


def test_whole_reimport(checks: Checks) -> None:
    """실제 작업자로 다시 정리해 고른 항목만 적용한다."""
    checks.answer(commit(A))
    checks.run()
    checks.tomorrow(commit(B))
    mock_repo(checks.outside)
    checks.outside.get(f"{REPO_API}/git/trees/main?recursive=1").respond(
        json={"sha": B, "tree": []}
    )
    mock(checks.outside, reply(ANSWER))
    before = checks.program()
    response = checks.portal.member.post(
        "/api/imports", json={"github_url": URL, "program_id": str(checks.program_id)}
    )
    assert checks.portal.run()
    # 정리만으로는 알림이 사라지지 않는다.
    assert checks.state()["state"] == "changed"
    checks.apply(response.json()["id"], summary=ANSWER["summary"])
    after = checks.program()
    ignored = dict.fromkeys(("summary", "updated_at", "repository_check"))
    assert after | ignored == before | ignored
    assert (after["summary"], after["repository_check"]["state"]) == (
        ANSWER["summary"],
        "unchanged",
    )


def test_commit_is_read_before_the_contents(portal: Portal, outside: respx.MockRouter) -> None:
    """README를 읽은 뒤에 읽으면 그사이 생긴 커밋을 정리한 것으로 안다."""
    mock_repo(outside, repo(), repo())
    mock(outside, reply(ANSWER))
    portal.finish()
    paths = [call.request.url.path for call in outside.calls]
    assert paths[1].endswith("/git/trees/main")


# --- 넘기기 (R-5) ---


def test_dismiss(checks: Checks) -> None:
    checks.answer(commit(A))
    checks.run()
    shown = checks.tomorrow(commit(B))
    changed = checks.tomorrow(commit(C))
    # 화면을 연 뒤에 알아차린 커밋은 넘기지 않는다.
    response = checks.dismiss(shown["changed_at"])
    assert (response.status_code, response.json()) == (200, changed)
    assert checks.count() == 1
    before = checks.program()["updated_at"]
    for _ in range(2):  # 변경이 없어도 200
        response = checks.dismiss(changed["changed_at"])
        assert (response.status_code, response.json()["state"]) == (200, "unchanged")
    assert checks.count() == 0
    assert checks.program()["updated_at"] == before
    assert checks.tomorrow(httpx.Response(304))["state"] == "unchanged"
    assert checks.tomorrow(commit(A))["state"] == "changed"


def test_only_the_owner_dismisses(checks: Checks) -> None:
    checks.answer(commit(A))
    checks.run()
    changed_at = checks.tomorrow(commit(B))["changed_at"]
    portal = checks.portal
    other = client_for(portal.app, portal.factory, portal.add_member())
    visitor = client_for(portal.app, portal.factory, None)
    # 본문이 틀려도 권한을 먼저 답한다.
    for value in (changed_at, "x"):
        assert_error(checks.dismiss(value, portal.admin), 403, "FORBIDDEN", {})
        assert_error(checks.dismiss(value, other), 404, "NOT_FOUND", {})
        assert_error(checks.dismiss(value, visitor), 401, "UNAUTHENTICATED", {})
    checks.set_program(visibility="public")
    assert_error(checks.dismiss(changed_at, other), 403, "FORBIDDEN", {})
    invalid = {"changed_at": "입력값이 올바르지 않습니다."}
    for bad in (None, "x", "2026-12-31T00:00:00"):
        assert_error(checks.dismiss(bad), 422, "VALIDATION_ERROR", invalid)
    assert checks.state()["state"] == "changed"


def test_dismiss_without_a_repository(checks: Checks) -> None:
    checks.set_program(github_url=None)
    response = checks.dismiss("2026-12-31T00:00:00.000Z")
    assert (response.status_code, response.json()) == (200, None)


# --- 확인하는 사이의 요청 ---


def while_checking(checks: Checks, result: httpx.Response, action: Callable[[], Any]) -> None:
    def answer(_: httpx.Request) -> httpx.Response:
        action()
        return result

    checks.route().mock(side_effect=answer)
    checks.clock.advance(days=1, seconds=1)
    checks.run()


def test_applied_while_checking(checks: Checks) -> None:
    """요청이 먼저 본 이전 커밋으로 방금 정리한 저장소를 바뀐 것으로 만들지 않는다."""
    checks.answer(commit(A))
    checks.run()
    while_checking(checks, commit(A), lambda: checks.apply(checks.import_job(B)))
    row = checks.row()
    assert row and (row.baseline_sha, row.changed_at) == (B, None)
    # 정리한 뒤의 커밋을 보았으면 알린다.
    while_checking(checks, commit(C), lambda: checks.apply(checks.import_job(A)))
    assert checks.state()["state"] == "changed"


def test_dismissed_while_checking(checks: Checks) -> None:
    checks.answer(commit(A))
    checks.run()
    changed_at = checks.tomorrow(commit(B))["changed_at"]
    while_checking(checks, commit(C), lambda: checks.dismiss(changed_at))
    assert checks.state()["state"] == "changed"


def test_program_changed_or_deleted_while_checking(checks: Checks) -> None:
    url = "https://github.com/example/other"
    while_checking(checks, commit(A), lambda: checks.set_program(github_url=url))
    assert checks.state()["state"] == "pending"
    checks.set_program(github_url=URL)
    checks.set_row(next_check_at=checks.clock())

    def delete() -> None:
        response = checks.portal.member.delete(f"{PROGRAMS}/{checks.program_id}")
        assert response.status_code == 204

    while_checking(checks, commit(A), delete)
    assert checks.row() is None


def test_check_waits_for_a_running_edit(checks: Checks) -> None:
    route = checks.answer(commit(A))
    thread = threading.Thread(target=checks.run)
    with checks.portal.factory() as session:
        program = session.get_one(Program, checks.program_id, with_for_update=True)
        program.github_url = None
        session.flush()
        thread.start()
        wait_for_lock(checks.portal.factory)
        session.commit()
    thread.join(20)
    assert not route.called


# --- 토큰 (R-4) ---


def test_token_is_used_only_when_allowed(checks: Checks) -> None:
    route = checks.answer(commit(A))
    checks.token(checks.portal.member_id, OWNER_TOKEN, allow=False)
    checks.token(checks.portal.admin_id, ADMIN_TOKEN, allow=True)
    checks.run()
    assert tokens_sent(route) == [None]  # 허용한 관리자의 토큰으로 대신하지도 않는다.

    assert checks.allow().status_code == 200
    checks.run()
    assert tokens_sent(route)[1:] == [f"Bearer {OWNER_TOKEN}"]
    assert checks.allow(False).status_code == 200
    checks.tomorrow(commit(A))
    assert tokens_sent(route)[2:] == [None]

    checks.allow()
    assert checks.portal.member.delete(TOKEN_URL).status_code == 204
    checks.tomorrow(commit(A))
    assert tokens_sent(route)[3:] == [None]


def test_each_owner_pays_for_their_own_program(checks: Checks) -> None:
    other = checks.add("https://github.com/example/other", checks.portal.admin_id)
    checks.token(checks.portal.member_id, OWNER_TOKEN, allow=True)
    mine = checks.answer(commit(A))
    theirs = checks.route(f"{API}/repos/example/other").mock(return_value=commit(A))
    checks.run()
    assert (tokens_sent(mine), tokens_sent(theirs)) == ([f"Bearer {OWNER_TOKEN}"], [None])
    checks.token(checks.portal.admin_id, ADMIN_TOKEN, allow=True)
    checks.clock.advance(days=2)
    checks.run()
    assert tokens_sent(mine) == [f"Bearer {OWNER_TOKEN}"] * 2
    assert tokens_sent(theirs) == [None, f"Bearer {ADMIN_TOKEN}"]
    assert checks.state(checks.portal.admin, other)["state"] == "unchanged"


def test_private_source_is_not_asked_without_permission(checks: Checks) -> None:
    checks.set_program(source_private=True)
    checks.token(checks.portal.member_id, OWNER_TOKEN, allow=False)
    checks.run()
    assert not checks.outside.calls
    state = checks.state()
    assert error_of(state) == ("unavailable", "TOKEN_NOT_ALLOWED")
    assert state["message"] == (
        "비공개 저장소는 소유자가 내 설정에서 토큰 사용을 허용해야 확인할 수 있습니다."
    )


@pytest.mark.parametrize(
    ("status", "code"), [(404, "GITHUB_TOKEN_NO_ACCESS"), (401, "GITHUB_TOKEN_INVALID")]
)
def test_failed_token_is_not_replaced(checks: Checks, status: int, code: str) -> None:
    checks.token(checks.portal.member_id, OWNER_TOKEN, allow=True)
    route = checks.answer(httpx.Response(status))
    checks.run()
    assert error_of(checks.state()) == ("unavailable", code)
    assert tokens_sent(route) == [f"Bearer {OWNER_TOKEN}"]


def test_unreadable_token_makes_no_request(checks: Checks) -> None:
    checks.token(checks.portal.member_id, OWNER_TOKEN, allow=True)
    with checks.portal.factory.begin() as session:
        session.get_one(GithubToken, checks.portal.member_id).encrypted_token = "x"
    checks.run()
    assert not checks.outside.calls
    assert error_of(checks.state()) == ("unavailable", "GITHUB_TOKEN_INVALID")


def test_permission_api(checks: Checks) -> None:
    portal = checks.portal
    assert_error(checks.allow(), 404, "NOT_FOUND", {})
    visitor = client_for(portal.app, portal.factory, None)
    body = {"allow_background_check": True}
    assert_error(visitor.patch(TOKEN_URL, json=body), 401, "UNAUTHENTICATED", {})
    saved = portal.member.put(TOKEN_URL, json={"token": OWNER_TOKEN}).json()
    assert saved["allow_background_check"] is False
    time.sleep(0.01)
    allowed = checks.allow().json()
    assert allowed == saved | {"allow_background_check": True}  # `updated_at`은 그대로다.
    assert portal.member.get(ME).json()["github_token"] == allowed
    assert portal.admin.get(ME).json()["github_token"]["allow_background_check"] is False

    # 교체하면 유지되고 지우면 사라진다.
    replaced = portal.member.put(TOKEN_URL, json={"token": ADMIN_TOKEN}).json()
    assert replaced["allow_background_check"] is True
    portal.member.delete(TOKEN_URL)
    again = portal.member.put(TOKEN_URL, json={"token": OWNER_TOKEN}).json()
    assert again["allow_background_check"] is False
    message = {"allow_background_check": "입력값이 올바르지 않습니다."}
    for bad in (None, 1, "true"):
        response = portal.member.patch(TOKEN_URL, json={"allow_background_check": bad})
        assert_error(response, 422, "VALIDATION_ERROR", message)


def test_allowing_checks_again_at_once(checks: Checks) -> None:
    """그 회원의 저장소만 당기고, 확인하지 못하던 것은 결과가 나올 때까지 `pending`이다."""
    portal = checks.portal
    other = checks.add("https://github.com/example/other", portal.admin_id)
    theirs = checks.route(f"{API}/repos/example/other").mock(return_value=commit(A))
    route = checks.answer(httpx.Response(404))
    checks.run()
    assert checks.state()["state"] == "unavailable"
    before = checks.row(other)
    portal.member.put(TOKEN_URL, json={"token": OWNER_TOKEN})
    checks.answer(commit(A))
    checks.allow()
    pending = checks.state()
    assert (pending["state"], pending["checked_at"], pending["message"]) == ("pending", None, None)
    checks.run()
    assert checks.state()["state"] == "unchanged"
    assert (route.call_count, theirs.call_count) == (2, 1)
    after = checks.row(other)
    assert before and after and before.next_check_at == after.next_check_at

    checks.allow()  # 이미 켜져 있으면 당기지 않는다.
    checks.run()
    assert route.call_count == 2

    # 결과가 있던 것은 다시 확인할 때까지 그대로 보인다.
    checks.allow(False)
    shown = checks.tomorrow(commit(B))
    checks.allow()
    assert checks.state() == shown


def test_allowed_while_checking(checks: Checks) -> None:
    """허용하기 전에 보낸 요청의 실패가 `pending`을 덮어쓰지 않는다."""
    checks.token(checks.portal.member_id, OWNER_TOKEN, allow=False)
    while_checking(checks, httpx.Response(404), checks.allow)
    assert checks.state()["state"] == "pending"
    checks.answer(commit(A))
    checks.run()
    assert checks.state()["state"] == "unchanged"


# --- 소유자가 저장한 주소에만 토큰을 쓴다 (리뷰 M-1) ---


SECRET_URL = "https://github.com/example/secret"
SECRET_API = f"{API}/repos/example/secret"


@pytest.fixture
def owned(checks: Checks) -> Checks:
    """소유자가 주소를 저장했고 토큰을 허용한 프로그램"""
    checks.token(checks.portal.member_id, OWNER_TOKEN, allow=True)
    return checks


def save(checks: Checks, client: TestClient, **values: Any) -> Any:
    response = patch(client, checks.program(), confirm_duplicate=True, **values)
    assert response.status_code == 200, response.text
    return response.json()


def test_address_changed_by_an_admin_is_checked_without_the_token(owned: Checks) -> None:
    mine = owned.answer(commit(A))
    owned.run()
    assert tokens_sent(mine) == [f"Bearer {OWNER_TOKEN}"]
    owned.token(owned.portal.admin_id, ADMIN_TOKEN, allow=True)
    secret = owned.route(SECRET_API).mock(return_value=httpx.Response(404))
    save(owned, owned.portal.admin, github_url=SECRET_URL)
    owned.run()
    assert tokens_sent(secret) == [None]
    state = owned.state(owned.portal.admin)
    assert error_of(state) == ("unavailable", "TOKEN_URL_NOT_CONFIRMED")
    assert state["message"] == (
        "소유자가 저장한 주소인지 확인되지 않아 소유자의 토큰을 쓰지 않았습니다. "
        "비공개 저장소이면 소유자가 주소를 다시 저장해 주세요. 그러면 소유자의 토큰으로 확인합니다."
    )

    # 주소를 넣지 않은 저장과 허용을 껐다 켜는 것은 주소를 확인한 것이 아니다.
    save(owned, owned.portal.member, summary="새 요약")
    owned.allow(False)
    owned.allow()
    owned.run()
    assert tokens_sent(secret) == [None, None]

    # 소유자가 같은 주소를 다시 저장하면 바로 토큰으로 확인한다.
    secret.mock(return_value=commit(A))
    before = owned.program()["updated_at"]
    saved = save(owned, owned.portal.member, github_url=SECRET_URL)
    assert (saved["repository_check"]["state"], saved["updated_at"]) == ("pending", before)
    owned.run()
    assert tokens_sent(secret) == [None, None, f"Bearer {OWNER_TOKEN}"]
    assert owned.state()["state"] == "unchanged"

    save(owned, owned.portal.member, github_url=SECRET_URL)  # 이미 확인했으면 당기지 않는다.
    owned.run()
    assert secret.call_count == 3


def test_owner_cannot_confirm_an_address_they_have_not_seen(owned: Checks) -> None:
    seen = owned.program()
    save(owned, owned.portal.admin, github_url=SECRET_URL)
    response = patch(owned.portal.member, seen, github_url=SECRET_URL)
    assert_error(response, 409, "EDIT_CONFLICT", {})
    secret = owned.route(SECRET_API).mock(return_value=commit(A))
    owned.run()
    assert tokens_sent(secret) == [None]


def test_admin_restoring_the_address_does_not_restore_the_token(owned: Checks) -> None:
    route = owned.answer(commit(A))
    save(owned, owned.portal.admin, github_url=SECRET_URL)
    save(owned, owned.portal.admin, github_url=URL)
    owned.run()
    assert tokens_sent(route) == [None]
    assert owned.state()["state"] == "unchanged"  # 공개 저장소는 소유자가 할 일이 없다.


def test_admin_keeping_the_address_keeps_the_token(owned: Checks) -> None:
    owned.outside.get(url__regex="(?i).*/mytool/commits.*").mock(return_value=commit(A))
    save(owned, owned.portal.admin, summary="새 요약")
    save(owned, owned.portal.admin, github_url=URL)
    save(owned, owned.portal.admin, github_url=URL.replace("mytool", "MyTool"))
    owned.run()
    assert [call.request.headers.get("authorization") for call in owned.outside.calls] == [
        f"Bearer {OWNER_TOKEN}"
    ]


def test_admin_applying_an_import_with_a_new_address(owned: Checks) -> None:
    """이름이 바뀐 저장소를 다시 정리해 적용하는 것도 관리자가 주소를 바꾼 것이다."""
    secret = owned.route(SECRET_API).mock(return_value=commit(A))
    values = {"requested_by": owned.portal.admin_id, "github_url": SECRET_URL}
    owned.apply(owned.import_job(A, **values), owned.portal.admin, github_url=SECRET_URL)
    owned.clock.advance(days=1, seconds=1)
    owned.run()
    assert tokens_sent(secret) == [None]
    # 소유자가 적용해도 주소를 고르지 않았으면 그대로다.
    owned.apply(owned.import_job(A, github_url=SECRET_URL), summary="새 요약")
    owned.clock.advance(days=1, seconds=1)
    owned.run()
    assert tokens_sent(secret) == [None, None]


def test_private_source_with_an_unconfirmed_address_is_not_asked(owned: Checks) -> None:
    owned.set_program(source_private=True)
    save(owned, owned.portal.admin, github_url=SECRET_URL)
    owned.run()
    assert not owned.outside.calls
    assert error_of(owned.state()) == ("unavailable", "TOKEN_URL_NOT_CONFIRMED")
    owned.allow(False)
    owned.clock.advance(days=1, seconds=1)
    owned.run()
    assert error_of(owned.state()) == ("unavailable", "TOKEN_NOT_ALLOWED")


def test_unknown_or_previous_owner_is_not_confirmed(checks: Checks) -> None:
    """이미 있던 프로그램과, DB에서 소유자를 바꾼 프로그램"""
    for user_id in (checks.portal.member_id, checks.portal.admin_id):
        checks.token(user_id, OWNER_TOKEN, allow=True)
    checks.set_program(github_url_saved_by=None)
    route = checks.answer(commit(A))
    checks.run()
    assert tokens_sent(route) == [None]
    save(checks, checks.portal.member, github_url=URL)
    checks.run()
    assert tokens_sent(route)[1:] == [f"Bearer {OWNER_TOKEN}"]
    checks.set_program(owner_id=checks.portal.admin_id)
    checks.clock.advance(days=1, seconds=1)
    checks.run()
    assert tokens_sent(route)[2:] == [None]


def test_registering_is_saving_the_address(checks: Checks) -> None:
    checks.token(checks.portal.member_id, OWNER_TOKEN, allow=True)
    values = {"name": "도구", "type": "local", "summary": "요약", "status": "operating"}
    response = checks.portal.member.post(PROGRAMS, json=values | {"github_url": SECRET_URL})
    assert response.status_code == 201
    secret = checks.route(SECRET_API).mock(return_value=commit(A))
    checks.answer(commit(A))
    checks.run()
    assert tokens_sent(secret) == [f"Bearer {OWNER_TOKEN}"]


def test_unconfirmed_checks_count_after_a_restart(checks: Checks) -> None:
    """토큰을 허용한 소유자의 것이어도 토큰 없이 확인했으면 시간당 한도에 센다."""
    checks.token(checks.portal.member_id, OWNER_TOKEN, allow=True)
    for number in range(30):
        url = f"https://github.com/many/repo-{number}"
        add_program(checks.portal.factory, checks.portal.member_id, github_url=url)
    checks.set_program(status="stopped")
    route = checks.outside.get(url__startswith=f"{API}/repos/many/").mock(return_value=commit(A))
    checks.run()
    assert tokens_sent(route) == [None] * 20
    checks.portal.app.state.repo_checker = RepositoryChecker(
        checks.portal.factory, checks.portal.box
    )
    checks.run()
    assert route.call_count == 20


# --- 한도 ---


def limited(seconds: int) -> httpx.Response:
    return httpx.Response(403, headers={"Retry-After": str(seconds)})


def test_limited_token_waits(checks: Checks) -> None:
    """같은 토큰만 멈춘다. 허용을 껐다 켜도 풀릴 때까지 요청하지 않는다."""
    checks.token(checks.portal.member_id, OWNER_TOKEN, allow=True)
    second = checks.add("https://github.com/example/second")
    checks.add("https://github.com/example/third", checks.portal.admin_id)
    for name in ("second", "third"):
        checks.route(f"{API}/repos/example/{name}").mock(return_value=commit(A))
    route = checks.answer(limited(1800))
    checks.run()
    paths = [call.request.url.path.split("/")[3] for call in checks.outside.calls]
    assert paths == ["mytool", "third"]
    assert error_of(checks.state()) == ("pending", None)  # 오류로 보여 주지 않는다.

    checks.allow(False)
    checks.allow()
    checks.answer(commit(A))
    checks.run()
    checks.clock.advance(minutes=29)
    checks.run()
    assert route.call_count == 1
    checks.clock.advance(minutes=2)
    checks.run()
    assert checks.state()["state"] == checks.state(id=second)["state"] == "unchanged"


def add_repositories(checks: Checks, count: int, **values: Any) -> respx.Route:
    for number in range(count):
        checks.add(f"https://github.com/many/repo-{number}", **values)
    return checks.outside.get(url__startswith=f"{API}/repos/many/").mock(return_value=commit(A))


def test_anonymous_checks_are_limited(checks: Checks) -> None:
    checks.answer(commit(A))
    route = add_repositories(checks, 44)
    checks.run()
    checks.run()
    assert len(checks.outside.calls) == 20
    checks.clock.advance(minutes=59)
    checks.run()
    assert len(checks.outside.calls) == 20

    # 토큰을 쓰는 확인은 이 한도와 관계없다.
    checks.token(checks.portal.admin_id, ADMIN_TOKEN, allow=True)
    checks.add("https://github.com/many/admin", checks.portal.admin_id)
    checks.run()
    assert len(checks.outside.calls) == 21
    assert tokens_sent(route).count(f"Bearer {ADMIN_TOKEN}") == 1

    # 다시 시작해도 한 시간 안의 요청을 센다.
    checks.portal.app.state.repo_checker = RepositoryChecker(
        checks.portal.factory, checks.portal.box
    )
    checks.run()
    assert len(checks.outside.calls) == 21
    checks.clock.advance(minutes=2)
    checks.run()
    assert len(checks.outside.calls) == 41


def test_retries_and_redirects_count(checks: Checks) -> None:
    checks.answer(httpx.Response(500))
    location = {"Location": f"{API}/repositories/1/commits?per_page=1"}
    add_repositories(checks, 15)
    checks.outside.get(url__startswith=f"{API}/repos/many/").mock(
        return_value=httpx.Response(301, headers=location)
    )
    checks.outside.get(location["Location"]).mock(return_value=commit(A))
    checks.run()
    assert len(checks.outside.calls) == 20
    checks.clock.advance(hours=1, seconds=1)
    checks.run()
    assert len(checks.outside.calls) <= 40


def test_limited_without_a_token(checks: Checks) -> None:
    checks.answer(limited(1200))
    route = add_repositories(checks, 3)
    checks.run()
    first = len(checks.outside.calls)
    assert first == 1
    checks.clock.advance(minutes=19)
    checks.run()
    assert not route.called
    checks.answer(commit(A))
    checks.clock.advance(minutes=2)
    checks.run()
    assert route.call_count == 3


# --- 다시 시작과 종료 ---


def test_next_check_survives_a_restart(checks: Checks) -> None:
    route = checks.answer(commit(A))
    checks.run()
    before = checks.row()
    checks.portal.app.state.repo_checker = RepositoryChecker(
        checks.portal.factory, checks.portal.box
    )
    checks.clock.advance(hours=23)
    checks.run()
    after = checks.row()
    assert before and after and before.next_check_at == after.next_check_at
    assert route.call_count == 1


def test_crashed_check_is_not_repeated(checks: Checks) -> None:
    """요청하기 전에 다음 시각을 미뤄 적는다."""
    route = checks.route().mock(side_effect=RuntimeError)
    checks.run()
    checks.run()
    assert route.call_count == 1


def test_stop_discards_the_result(checks: Checks) -> None:
    stopping = threading.Event()
    checks.add("https://github.com/example/other")

    def answer(_: httpx.Request) -> httpx.Response:
        stopping.set()
        return httpx.Response(500)

    route = checks.route().mock(side_effect=answer)
    checks.checker.run_due(stopping)
    assert len(checks.outside.calls) == route.call_count == 1  # 다시 시도하지도 않는다.
    assert checks.state()["state"] == "pending"


class FakeCheck:
    def __init__(self, name: str, work: Callable[[threading.Event], None]) -> None:
        self.name, self.run_due = name, work


def test_runner_survives_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(background, "POLL_SECONDS", 0.01)
    calls, enough = [0], threading.Event()

    def work(_: threading.Event) -> None:
        calls[0] += 1
        if calls[0] == 3:
            enough.set()
        raise RuntimeError

    runner = BackgroundRunner([FakeCheck("fake", work)])
    assert enough.wait(20)
    runner.close()
    assert not any(thread.is_alive() for thread in runner._threads)


def test_runner_stops_within_the_shared_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(background, "SHUTDOWN_WAIT_SECONDS", 0.3)
    release, started = threading.Event(), threading.Barrier(3)

    def hang(_: threading.Event) -> None:
        started.wait(20)
        release.wait(20)

    runner = BackgroundRunner([FakeCheck("one", hang), FakeCheck("two", hang)])
    started.wait(20)
    before = time.monotonic()
    runner.close()
    assert time.monotonic() - before < 0.55  # 스레드마다 0.3초가 아니라 합쳐서다.
    release.set()


def test_shutdown_fits_in_the_service_limit() -> None:
    """진행 중인 요청, 자동 정리, 파일 정리, 메일, 주기 확인을 차례로 기다린다 (PortalApp.xml)."""
    from app.serve import GRACEFUL_SHUTDOWN_SECONDS
    from app.services import cleanup, mailer

    waits = (importer, cleanup, mailer, background)
    total = GRACEFUL_SHUTDOWN_SECONDS + sum(module.SHUTDOWN_WAIT_SECONDS for module in waits)
    assert total < 30


@pytest.mark.parametrize("enabled", [True, False])
def test_threads_follow_the_setting(
    checks: Checks, settings: Settings, enabled: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    route = checks.answer(commit(A))
    settings = settings.model_copy(update={"background_checks": enabled})
    with TestClient(create_app(settings, run_imports=False)):
        names = [thread.name for thread in threading.enumerate()]
        assert names.count("repository") == enabled
        deadline = time.monotonic() + (20 if enabled else 0.3)
        while time.monotonic() < deadline and not (enabled and checks.state()["checked_at"]):
            time.sleep(0.02)
    assert route.called is enabled
    assert "repository" not in [thread.name for thread in threading.enumerate()]


# --- 드러나지 않게 (계약 3장) ---


@pytest.fixture
def changed_world(world: World) -> World:
    """소유자의 세 프로그램이 모두 바뀐 상태"""
    with world.session_factory.begin() as session:
        for program_id in world.programs.values():
            session.get_one(Program, program_id).github_url = URL
            session.add(
                ProgramRepoCheck(
                    program_id=program_id,
                    github_url=URL,
                    baseline_sha=A,
                    latest_sha=B,
                    changed_at=utcnow(),
                    checked_at=utcnow(),
                    next_check_at=utcnow() + DAY,
                )
            )
    return world


@pytest.fixture
def world(app: FastAPI, session_factory: SessionFactory) -> Iterator[World]:
    with TestClient(app):
        yield World(app, session_factory)


@pytest.mark.parametrize("who", ["visitor", "other", "owner", "admin"])
def test_only_editors_see_the_state(changed_world: World, who: str) -> None:
    client = changed_world.client(who)
    sees = who in ("owner", "admin")
    for program_id in changed_world.programs.values():
        response = client.get(f"{PROGRAMS}/{program_id}")
        if response.status_code == 200:
            check = response.json()["repository_check"]
            assert (check is not None) is sees
    items = client.get(PROGRAMS).json()["items"]
    assert items
    alerts = {"repository_changed": True, "site_down": False} if sees else None
    assert all(item["alerts"] == alerts for item in items)
    # 숨긴 상태를 목록의 개수로도 알 수 없다.
    for query in ({}, {"q": "MyTool"}, {"owner_id": str(changed_world.users["owner"])}):
        found = client.get(PROGRAMS, params=CHANGED | query).json()
        assert (found["total"], len(found["items"])) == ((3, 3) if sees else (0, 0))

    response = client.get(ALERTS)
    if who == "visitor":
        assert_error(response, 401, "UNAUTHENTICATED", {})
        assert client.get(MY_PROGRAMS, params=CHANGED).status_code == 401
    else:
        # 관리자에게도 본인 것만 센다.
        expected = 3 if who == "owner" else 0
        assert response.json() == {"changed_repositories": expected, "down_sites": 0}
        assert client.get(MY_PROGRAMS, params=CHANGED).json()["total"] == expected


def test_unknown_attention(changed_world: World) -> None:
    client = changed_world.client("owner")
    for path in (PROGRAMS, MY_PROGRAMS):
        response = client.get(path, params={"attention": "x"})
        assert_error(
            response, 422, "VALIDATION_ERROR", {"attention": "입력값이 올바르지 않습니다."}
        )


def test_deleting_a_program_removes_its_check(changed_world: World) -> None:
    client = changed_world.client("owner")
    for program_id in changed_world.programs.values():
        assert client.delete(f"{PROGRAMS}/{program_id}").status_code == 204
    with changed_world.session_factory() as session:
        assert session.scalar(select(func.count()).select_from(ProgramRepoCheck)) == 0
