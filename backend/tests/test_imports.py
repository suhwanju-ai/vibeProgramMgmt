"""자동 정리 작업과 작업자, 하루 횟수 (이슈 #18, #19, TRD 7.1과 7.5와 8.3, 3단계 계약 4장과 5장)."""

import threading
import time
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta, timezone
from functools import partial
from typing import Any, get_args

import httpx
import pytest
import respx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import delete, func, select
from sqlalchemy.exc import OperationalError

from app.config import Settings
from app.db import run_transaction
from app.logs import configure_logging
from app.main import create_app
from app.models import ImportJob, ImportStatus, Program, Setting, User, utcnow
from app.routers import me as me_router
from app.security import SecretBox
from app.services import github, importer
from app.services import settings as setting_keys
from app.services.cleanup import FileCleaner
from app.services.draft import DraftErrorCode
from app.services.github_tokens import save_token
from app.services.importer import MESSAGES, ImportWorker
from tests.conftest import make_settings
from tests.test_app import assert_error, read_logs
from tests.test_draft import ANSWER, BASE, KEY, mock, reply, sent
from tests.test_files import send_together
from tests.test_github import API, REPO, URL, mock_all
from tests.test_github import BASE as REPO_API
from tests.test_login import ME, SessionFactory, add_user, log_in, set_values
from tests.test_program_access import PROGRAMS, client_for

IMPORTS = "/api/imports"
TOKEN = "github_pat_requester_1234567890"
IN_PROGRESS = "이미 진행 중인 자동 정리가 있습니다. 끝난 뒤 다시 시도해 주세요."


@pytest.fixture(autouse=True)
def no_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(github, "RETRY_SECONDS", 0)


class Portal:
    """회원과 관리자, 설정된 ModelDock이 있는 앱. 작업은 `run()`으로 한 건씩 처리한다."""

    def __init__(self, app: FastAPI, factory: SessionFactory) -> None:
        self.app, self.factory = app, factory
        self.box: SecretBox = app.state.secret_box
        self.member_id = add_user(factory)
        self.admin_id = add_user(factory, "admin@example.com", role="admin")
        self.member = client_for(app, factory, self.member_id)
        self.admin = client_for(app, factory, self.admin_id)
        with factory.begin() as session:
            session.add_all(
                [
                    Setting(setting_key=setting_keys.BASE_URL, setting_value=BASE),
                    Setting(setting_key=setting_keys.MODEL, setting_value="my-model"),
                    Setting(
                        setting_key=setting_keys.API_KEY,
                        setting_value=self.box.encrypt(SecretStr(KEY)),
                        is_secret=True,
                    ),
                ]
            )

    def run(self) -> bool:
        worker: ImportWorker = self.app.state.import_worker
        return worker.run_next()

    def start(self, url: str = URL) -> str:
        response = self.member.post(IMPORTS, json={"github_url": url})
        assert response.status_code == 202, response.text
        return str(response.json()["id"])

    def read(self, job_id: str) -> dict[str, Any]:
        response = self.member.get(f"{IMPORTS}/{job_id}")
        assert response.status_code == 200
        body: dict[str, Any] = response.json()
        return body

    def finish(self) -> dict[str, Any]:
        """시작해서 한 번 처리한 결과"""
        job_id = self.start()
        assert self.run()
        return self.read(job_id)

    def suspend(self) -> None:
        response = self.admin.patch(
            f"/api/admin/users/{self.member_id}", json={"status": "suspended"}
        )
        assert response.status_code == 200

    def add_job(self, status: ImportStatus, **values: Any) -> str:
        """이미 있는 작업. 진행 중인 작업이 둘 이상이면 `requested_by`를 다르게 준다."""
        defaults = {"github_url": URL, "requested_by": self.member_id}
        with self.factory.begin() as session:
            job = ImportJob(status=status, **(defaults | values))
            session.add(job)
            session.flush()
            return str(job.id)

    def add_member(self) -> uuid.UUID:
        return add_user(self.factory, f"{uuid.uuid4().hex}@example.com")

    def job(self, job_id: str) -> ImportJob:
        with self.factory() as session:
            return session.get_one(ImportJob, uuid.UUID(job_id))

    def status(self, job_id: str) -> tuple[str, str | None]:
        job = self.job(job_id)
        return job.status, job.error_code

    def count(self, model: type[ImportJob] | type[Program]) -> int:
        with self.factory() as session:
            return session.scalar(select(func.count()).select_from(model)) or 0


@pytest.fixture
def portal(app: FastAPI, session_factory: SessionFactory) -> Iterator[Portal]:
    with TestClient(app):  # lifespan
        yield Portal(app, session_factory)


def mock_repo(outside: respx.MockRouter, *replies: Any) -> respx.Route:
    """1번 요청과 보내기 직전의 확인. 나머지 정보도 함께 준비한다."""
    mock_all(outside)
    route = outside.get(REPO_API)
    if replies:
        return route.mock(side_effect=list(replies))
    return route.mock(return_value=repo())


def repo(**values: Any) -> httpx.Response:
    return httpx.Response(200, json=REPO | values)


def wait_until(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + 20
    while not condition():
        assert time.monotonic() < deadline
        time.sleep(0.02)


# --- 정상 ---


def test_public_repository(portal: Portal, outside: respx.MockRouter) -> None:
    mock_repo(outside)
    model = mock(outside, reply(ANSWER))
    response = portal.member.post(IMPORTS, json={"github_url": f" {URL}.git/tree/main?x=1 "})
    assert response.status_code == 202
    job_id = response.json()["id"]
    assert response.json() == {"id": job_id, "status": "queued", "remaining_today": 19}
    assert not outside.calls  # GitHub를 기다리지 않는다.

    waiting = portal.read(job_id)
    assert waiting == {
        "id": job_id,
        "status": "queued",
        "github_url": URL,
        "program_id": None,
        "is_private": None,
        "error_code": None,
        "message": None,
        "retry_at": None,
        "draft": None,
        "created_at": waiting["created_at"],
        "finished_at": None,
    }
    assert portal.run()
    done = portal.read(job_id)
    draft = {
        "name": "mytool",
        "version": "1.2.0",
        "website_url": "https://mytool.example.com",
        "type": "local",
    } | {name: value for name, value in ANSWER.items() if name != "program_type"}
    changes = {"status": "succeeded", "is_private": False, "draft": draft}
    assert done == waiting | changes | {"finished_at": done["finished_at"]}
    assert done["finished_at"] >= done["created_at"]
    assert model.call_count == 1
    assert not portal.run()

    # 저장하기 전에는 프로그램이 없고, 초안을 그대로 저장할 수 있다.
    assert portal.count(Program) == 0
    saved = portal.member.post(PROGRAMS, json=draft | {"github_url": URL, "status": "developing"})
    assert saved.status_code == 201


def test_empty_items_are_null_and_saved_as_empty_text(
    portal: Portal, outside: respx.MockRouter
) -> None:
    mock_repo(outside)
    mock(outside, reply({"summary": "사진 정리", "program_type": "local"}))
    draft = portal.finish()["draft"]
    guides = ("description", "install_guide", "usage_guide")
    assert [draft[name] for name in (*guides, "features")] == [None, None, None, []]
    body = draft | {"status": "developing"}
    assert_error(
        portal.member.post(PROGRAMS, json=body),
        422,
        "VALIDATION_ERROR",
        dict.fromkeys(guides, "입력값이 올바르지 않습니다."),
    )
    body |= dict.fromkeys(guides, "")
    assert portal.member.post(PROGRAMS, json=body).status_code == 201


def test_draft_saved_before_usage_guide(portal: Portal) -> None:
    """`usage_guide`가 생기기 전에 저장한 초안도 읽을 수 있고, 그 항목은 null이다."""
    old = {
        "name": "mytool",
        "type": "local",
        "summary": "사진 정리",
        "description": None,
        "features": [],
        "tech_stack": ["Python"],
        "install_guide": "설치",
        "tags": [],
        "version": None,
        "website_url": None,
    }
    job_id = portal.add_job("succeeded", draft=old)
    assert portal.read(job_id)["draft"] == old | {"usage_guide": None}


def test_renamed_repository(portal: Portal, outside: respx.MockRouter) -> None:
    mock_repo(outside)
    outside.get(f"{API}/repos/old/name").mock(return_value=repo())
    mock(outside, reply(ANSWER))
    job_id = portal.start("https://github.com/old/name")
    portal.run()
    assert portal.read(job_id)["github_url"] == URL


# --- 비공개 저장소 (G-8) ---


def test_private_repository_waits_for_consent(portal: Portal, outside: respx.MockRouter) -> None:
    route = mock_repo(outside, repo(private=True))
    done = portal.finish()
    assert (done["status"], done["is_private"]) == ("awaiting_consent", True)
    assert (done["draft"], done["finished_at"], done["message"]) == (None, None, None)
    assert len(outside.calls) == route.call_count == 1  # 나머지 GitHub 요청과 ModelDock은 0건
    assert not portal.run()


def test_repository_made_private_while_reading(portal: Portal, outside: respx.MockRouter) -> None:
    mock_repo(outside, repo(), repo(private=True))
    model = mock(outside)
    done = portal.finish()
    assert (done["status"], done["is_private"]) == ("awaiting_consent", True)
    assert done["draft"] is None
    assert not model.called


@pytest.mark.parametrize(
    ("status", "code"), [(404, "GITHUB_REPO_NOT_FOUND"), (500, "GITHUB_UNAVAILABLE")]
)
def test_nothing_is_sent_when_visibility_is_unknown(
    portal: Portal, outside: respx.MockRouter, status: int, code: str
) -> None:
    """토큰이 없으면 비공개로 바뀐 저장소는 404다."""
    mock_repo(outside, repo(), *[httpx.Response(status)] * 2)
    model = mock(outside)
    done = portal.finish()
    assert (done["status"], done["error_code"], done["draft"]) == ("failed", code, None)
    assert not model.called


@pytest.mark.parametrize(
    ("third", "status", "code"),
    [
        (repo(private=True), "awaiting_consent", None),
        (httpx.Response(404), "failed", "GITHUB_REPO_NOT_FOUND"),
        (repo(), "succeeded", None),
    ],
)
def test_visibility_is_checked_before_the_retry(
    portal: Portal,
    outside: respx.MockRouter,
    third: httpx.Response,
    status: str,
    code: str | None,
) -> None:
    """틀린 답을 받은 뒤 비공개로 바뀌었거나 확인할 수 없으면 다시 보내지 않는다."""
    route = mock_repo(outside, repo(), repo(), third)
    model = mock(outside, reply("틀린 답"), reply(ANSWER))
    done = portal.finish()
    assert (done["status"], done["error_code"]) == (status, code)
    assert done["is_private"] is (status == "awaiting_consent")
    assert (done["draft"] is not None) is (status == "succeeded")
    assert (done["finished_at"] is None) is (status == "awaiting_consent")
    assert model.call_count == (2 if status == "succeeded" else 1)
    assert route.call_count == 3
    assert not portal.run()


def test_consented_job_is_sent_again_without_a_check(
    portal: Portal, outside: respx.MockRouter
) -> None:
    route = mock_repo(outside, repo(private=True))
    model = mock(outside, reply("틀린 답"), reply(ANSWER))
    job_id = portal.add_job("queued", is_private=True, consented_at=utcnow())
    assert portal.run()
    assert portal.status(job_id) == ("succeeded", None)
    assert (route.call_count, model.call_count) == (1, 2)


def test_consented_job_is_sent(portal: Portal, outside: respx.MockRouter) -> None:
    route = mock_repo(outside, repo(private=True))
    mock(outside, reply(ANSWER))
    job_id = portal.add_job("queued", is_private=True, consented_at=utcnow())
    assert portal.run()
    done = portal.read(job_id)
    assert (done["status"], done["is_private"]) == ("succeeded", True)
    assert route.call_count == 1


# --- 실패 ---


def test_rate_limit_keeps_retry_at(portal: Portal, outside: respx.MockRouter) -> None:
    reset = int(time.time()) + 1200
    headers = {"x-ratelimit-remaining": "0", "x-ratelimit-reset": str(reset)}
    mock_repo(outside, httpx.Response(403, headers=headers))
    done = portal.finish()
    assert (done["status"], done["error_code"]) == ("failed", "GITHUB_RATE_LIMITED")
    assert done["message"] == "GitHub 호출 한도를 넘었습니다."
    assert datetime.fromisoformat(done["retry_at"]) == datetime.fromtimestamp(reset, UTC)
    assert done["finished_at"]


def test_failed_job_can_be_started_again(portal: Portal, outside: respx.MockRouter) -> None:
    mock_repo(outside, httpx.Response(404), repo(), repo())
    mock(outside, reply(ANSWER))
    first = portal.finish()
    assert (first["status"], first["error_code"]) == ("failed", "GITHUB_REPO_NOT_FOUND")
    second = portal.finish()
    assert second["status"] == "succeeded" and second["id"] != first["id"]


def test_requester_token_is_used(portal: Portal, outside: respx.MockRouter) -> None:
    mock_repo(outside)
    mock(outside, reply(ANSWER))
    with portal.factory() as session:
        for user_id, token in ((portal.member_id, TOKEN), (portal.admin_id, "x" * 40)):
            save_token(session, portal.box, user_id=user_id, token=SecretStr(token))
    assert portal.finish()["status"] == "succeeded"
    keys = {call.request.url.host: call.request.headers["authorization"] for call in outside.calls}
    assert keys == {"api.github.com": f"Bearer {TOKEN}", "modeldock.example.com": f"Bearer {KEY}"}


def test_unreadable_token_makes_no_request(portal: Portal, outside: respx.MockRouter) -> None:
    other_box = SecretBox(make_settings().encryption_keys)
    with portal.factory() as session:
        save_token(session, other_box, user_id=portal.member_id, token=SecretStr(TOKEN))
    done = portal.finish()
    assert (done["status"], done["error_code"]) == ("failed", "GITHUB_TOKEN_INVALID")
    assert not outside.calls


MODEL_FAILURES: list[tuple[str, list[httpx.Response | Exception]]] = [
    ("MODELDOCK_AUTH", [httpx.Response(401)]),
    ("MODELDOCK_AUTH", [httpx.Response(403)]),
    ("MODELDOCK_NOT_FOUND", [httpx.Response(404)]),
    ("MODELDOCK_REJECTED", [httpx.Response(400)]),
    ("MODELDOCK_REJECTED", [httpx.Response(429)]),
    ("MODELDOCK_UNAVAILABLE", [httpx.Response(500)]),
    ("MODELDOCK_UNAVAILABLE", [httpx.Response(302, headers={"location": "https://x.example"})]),
    ("MODELDOCK_UNAVAILABLE", [httpx.ConnectError("x")]),
    ("MODELDOCK_UNAVAILABLE", [httpx.ConnectTimeout("x")]),
    ("MODELDOCK_TIMEOUT", [httpx.ReadTimeout("x")]),
    ("MODELDOCK_BAD_OUTPUT", [httpx.Response(200, text="JSON이 아님")] * 2),
    ("MODELDOCK_BAD_OUTPUT", [reply("틀린 답")] * 2),
    ("MODELDOCK_BAD_OUTPUT", [reply(ANSWER, finish_reason="length")] * 2),
    # 첫 답은 형식이 틀리고, 다시 요청하니 서버가 멈춘 경우
    ("MODELDOCK_UNAVAILABLE", [reply("틀린 답"), httpx.ConnectError("x")]),
]


def assert_registers_by_hand(portal: Portal, done: dict[str, Any], code: str) -> None:
    """`partial`이고, 비어 있는 항목만 입력하면 그 초안으로 등록된다 (G-9)."""
    assert (done["status"], done["error_code"]) == ("partial", code)
    assert done["message"] == MESSAGES[code]  # type: ignore[index]
    assert done["finished_at"]
    draft = done["draft"]
    assert draft == {
        "name": "mytool",
        "type": None,
        "summary": "Photo organizer",
        "description": None,
        "features": [],
        "tech_stack": draft["tech_stack"],
        "install_guide": None,
        "usage_guide": None,
        "tags": draft["tags"],
        "version": "1.2.0",
        "website_url": "https://mytool.example.com",
    }
    assert "Python" in draft["tech_stack"]
    assert portal.count(Program) == 0
    guides = dict.fromkeys(("description", "install_guide", "usage_guide"), "")
    by_hand = {"type": "local", "status": "developing"} | guides
    saved = portal.member.post(PROGRAMS, json=draft | by_hand | {"github_url": URL})
    assert saved.status_code == 201, saved.text
    assert (saved.json()["name"], saved.json()["version"]) == ("mytool", "1.2.0")
    portal.start()  # 바로 다시 시도할 수도 있다.


@pytest.mark.parametrize(("code", "replies"), MODEL_FAILURES)
def test_every_modeldock_failure_can_be_registered_by_hand(
    portal: Portal,
    outside: respx.MockRouter,
    code: str,
    replies: list[httpx.Response | Exception],
) -> None:
    mock_repo(outside)
    model = mock(outside, *replies)
    assert_registers_by_hand(portal, portal.finish(), code)
    assert model.call_count == len(replies)


@pytest.mark.parametrize("missing", [setting_keys.BASE_URL, setting_keys.MODEL, None])
def test_not_configured_can_be_registered_by_hand(
    portal: Portal, outside: respx.MockRouter, missing: str | None
) -> None:
    """주소나 모델이 없거나, 설정을 한 번도 저장하지 않았다."""
    with portal.factory.begin() as session:
        if missing:
            session.get_one(Setting, missing).setting_value = ""
        else:
            session.execute(delete(Setting))
    mock_repo(outside)
    model = mock(outside)
    assert_registers_by_hand(portal, portal.finish(), "MODELDOCK_NOT_CONFIGURED")
    assert not model.called


def test_unreadable_key_can_be_registered_by_hand(
    portal: Portal, outside: respx.MockRouter
) -> None:
    other_box = SecretBox(make_settings().encryption_keys)
    with portal.factory.begin() as session:
        row = session.get_one(Setting, setting_keys.API_KEY)
        row.setting_value = other_box.encrypt(SecretStr(KEY))
    mock_repo(outside)
    model = mock(outside)
    assert_registers_by_hand(portal, portal.finish(), "MODELDOCK_AUTH")
    assert not model.called


def test_every_error_code_has_a_message() -> None:
    model_code, not_configured = get_args(DraftErrorCode.__value__)
    codes = {
        *get_args(github.GithubCode.__value__),
        *get_args(model_code.__value__),
        *get_args(not_configured),
        *get_args(importer.OrphanCode.__value__),
    }
    assert codes == MESSAGES.keys()


# --- 정지와 취소 ---


@pytest.mark.parametrize("status", ["queued", "awaiting_consent", "succeeded"])
def test_suspension_cancels_waiting_jobs(portal: Portal, status: ImportStatus) -> None:
    job_id = portal.add_job(status)
    other = portal.add_job(status, requested_by=portal.add_member())
    portal.suspend()
    job = portal.job(job_id)
    assert job.status == ("succeeded" if status == "succeeded" else "cancelled")
    assert (job.finished_at is not None) is (status != "succeeded")
    assert job.error_code is None
    assert portal.job(other).status == status


def test_suspension_while_reading(portal: Portal, outside: respx.MockRouter) -> None:
    def suspend(request: httpx.Request) -> httpx.Response:
        portal.suspend()
        return repo()

    mock_repo(outside).mock(side_effect=iter_calls(lambda _: repo(), suspend))
    model = mock(outside)
    job_id = portal.start()
    assert portal.run()
    assert portal.status(job_id) == ("cancelled", None)
    assert not model.called


def iter_calls(
    *handlers: Callable[[httpx.Request], httpx.Response],
) -> Callable[[httpx.Request], httpx.Response]:
    """부를 때마다 다음 함수로 답한다."""
    remaining = iter(handlers)
    return lambda request: next(remaining)(request)


@pytest.mark.parametrize("answer", ["틀린 답", ANSWER])
def test_suspension_while_summarizing(
    portal: Portal, outside: respx.MockRouter, answer: Any
) -> None:
    """틀린 답이어도 다시 요청하지 않고, 맞는 답이어도 저장하지 않는다."""

    def suspend(request: httpx.Request) -> httpx.Response:
        portal.suspend()
        return reply(answer)

    mock_repo(outside)
    model = outside.post(f"{BASE}/v1/chat/completions").mock(side_effect=iter_calls(suspend))
    job_id = portal.start()
    assert portal.run()
    job = portal.job(job_id)
    assert (job.status, job.error_code, job.draft) == ("cancelled", None, None)
    assert model.call_count == 1


# --- 작업자의 안전 ---


def test_no_db_connection_during_requests(portal: Portal, outside: respx.MockRouter) -> None:
    engine = portal.app.state.session_factory.kw["bind"]
    busy: list[int] = []

    def check(answer: httpx.Response) -> Callable[[httpx.Request], httpx.Response]:
        def handle(request: httpx.Request) -> httpx.Response:
            busy.append(engine.pool.checkedout())
            return answer

        return handle

    mock_repo(outside).mock(side_effect=check(repo()))
    outside.post(f"{BASE}/v1/chat/completions").mock(side_effect=check(reply(ANSWER)))
    assert portal.finish()["status"] == "succeeded"
    assert busy == [0, 0, 0]


def test_unexpected_error(
    portal: Portal,
    outside: respx.MockRouter,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def crash(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("sensitive")

    configure_logging()
    mock_repo(outside)
    monkeypatch.setattr(importer, "make_draft", crash)
    done = portal.finish()
    assert (done["status"], done["error_code"]) == ("failed", "INTERNAL_ERROR")
    assert done["finished_at"]
    logs = str(read_logs(capsys))
    assert "import job crashed" in logs and "sensitive" not in logs
    portal.start()


def test_database_error_does_not_leave_the_job_running(
    portal: Portal, outside: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    """결과도 실패도 쓸 수 없었으면, DB가 돌아온 뒤 다음 작업보다 먼저 끝낸다."""
    mock_repo(outside)
    mock(outside, reply(ANSWER))
    job_id = portal.start()

    def broken(*args: Any) -> Any:
        raise OperationalError("", None, Exception(2013))

    def draft_then_break(*args: Any, **kwargs: Any) -> Any:
        monkeypatch.setattr(importer, "run_transaction", broken)
        raise RuntimeError

    with monkeypatch.context() as patch:
        patch.setattr(importer, "make_draft", draft_then_break)
        with pytest.raises(OperationalError):
            portal.run()
    assert portal.status(job_id) == ("summarizing", None)
    with pytest.raises(OperationalError):
        portal.run()
    monkeypatch.setattr(importer, "run_transaction", run_transaction)
    assert not portal.run()
    assert portal.status(job_id) == ("failed", "INTERNAL_ERROR")


def test_claim_without_an_answer_is_closed(portal: Portal, monkeypatch: pytest.MonkeyPatch) -> None:
    """커밋은 됐지만 연결이 끊겨 답을 받지 못한 작업"""
    portal.run()  # 시작할 때의 정리
    job_id = portal.start()

    def lose_answer(*args: Any) -> Any:
        run_transaction(*args)
        raise OperationalError("", None, Exception(2013))

    with monkeypatch.context() as patch:
        patch.setattr(importer, "run_transaction", lose_answer)
        with pytest.raises(OperationalError):
            portal.run()
    assert portal.status(job_id) == ("fetching", None)
    assert not portal.run()
    assert portal.status(job_id) == ("failed", "INTERNAL_ERROR")


def test_other_running_job_survives_an_error(
    portal: Portal, outside: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    reading, go_on = threading.Event(), threading.Event()

    def hold(request: httpx.Request) -> httpx.Response:
        reading.set()
        assert go_on.wait(20)
        return repo()

    mock_repo(outside).mock(side_effect=iter_calls(hold, lambda _: repo()))
    mock(outside, reply(ANSWER))
    slow = portal.start()
    thread = threading.Thread(target=portal.run)
    thread.start()
    try:
        assert reading.wait(20)
        bad = portal.add_job("queued", requested_by=portal.add_member(), github_url="broken")
        assert portal.run()  # 주소가 틀린 작업은 예상하지 못한 오류다.
        assert portal.status(bad) == ("failed", "INTERNAL_ERROR")
        assert portal.status(slow) == ("fetching", None)
    finally:
        go_on.set()
        thread.join(20)
    assert portal.status(slow) == ("succeeded", None)


def test_oldest_first_and_locked_jobs_are_skipped(
    portal: Portal, outside: respx.MockRouter
) -> None:
    mock_repo(outside, *[httpx.Response(404)] * 3)
    now = utcnow()
    jobs = [
        portal.add_job(
            "queued", requested_by=portal.add_member(), created_at=now - timedelta(minutes=minutes)
        )
        for minutes in (1, 3, 2)
    ]

    def states() -> list[str]:
        return [portal.job(job_id).status for job_id in jobs]

    with portal.factory.begin() as session:
        session.get_one(ImportJob, uuid.UUID(jobs[1]), with_for_update=True)
        assert portal.run()
        assert states() == ["queued", "queued", "failed"]
    portal.run()
    assert states() == ["queued", "failed", "failed"]
    portal.run()
    assert states() == ["failed"] * 3


def test_restart(portal: Portal, settings: Settings, outside: respx.MockRouter) -> None:
    """진행 중이던 작업은 중단되고, 기다리던 작업은 이어서 처리한다. 스레드도 함께 확인한다."""
    mock_repo(outside)
    mock(outside, reply(ANSWER), reply(ANSWER))
    jobs = {
        status: portal.add_job(status, requested_by=portal.add_member())
        for status in ("fetching", "summarizing", "queued", "awaiting_consent", "partial")
    }
    app = create_app(settings)
    with TestClient(app):
        wait_until(lambda: portal.status(jobs["queued"]) == ("succeeded", None))
        assert {status: portal.status(job_id) for status, job_id in jobs.items()} == {
            "fetching": ("failed", "INTERRUPTED"),
            "summarizing": ("failed", "INTERRUPTED"),
            "queued": ("succeeded", None),
            "awaiting_consent": ("awaiting_consent", None),
            "partial": ("partial", None),
        }
        assert portal.job(jobs["fetching"]).finished_at

        # 새 작업은 확인 간격을 기다리지 않고 바로 시작한다.
        client = client_for(app, portal.factory, portal.member_id)
        time.sleep(0.3)
        started = time.monotonic()
        job_id = client.post(IMPORTS, json={"github_url": URL}).json()["id"]
        wait_until(lambda: portal.status(job_id)[0] == "succeeded")
        assert time.monotonic() - started < importer.POLL_SECONDS - 1


def test_threads_survive_database_errors(
    portal: Portal, monkeypatch: pytest.MonkeyPatch, outside: respx.MockRouter
) -> None:
    mock_repo(outside, httpx.Response(404))
    monkeypatch.setattr(importer, "POLL_SECONDS", 0.01)
    failures = [0]

    def flaky(*args: Any) -> Any:
        if failures[0] < 5:
            failures[0] += 1
            raise OperationalError("", None, Exception(2003))
        return run_transaction(*args)

    old = portal.add_job("fetching", requested_by=portal.add_member())
    job_id = portal.add_job("queued")
    monkeypatch.setattr(importer, "run_transaction", flaky)
    worker = ImportWorker(portal.factory, portal.box, threads=2)
    wait_until(lambda: portal.status(job_id)[0] == "failed")
    worker.close()
    assert portal.status(old) == ("failed", "INTERRUPTED")
    assert not any(thread.is_alive() for thread in worker._threads)


def test_close_does_not_wait_for_long_requests(
    portal: Portal, outside: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    """늦게 끝난 스레드의 결과는 다음 시작이 `INTERRUPTED`로 바꾼 작업을 덮어쓰지 않는다."""
    reading, go_on = threading.Event(), threading.Event()

    def hold(request: httpx.Request) -> httpx.Response:
        reading.set()
        assert go_on.wait(20)
        return repo()

    mock_repo(outside).mock(side_effect=iter_calls(hold))
    monkeypatch.setattr(importer, "SHUTDOWN_WAIT_SECONDS", 0.1)
    job_id = portal.start()
    worker = ImportWorker(portal.factory, portal.box, threads=1)
    try:
        assert reading.wait(20)
        started = time.monotonic()
        worker.close()
        assert time.monotonic() - started < 2
        assert not ImportWorker(portal.factory, portal.box, threads=0).run_next()
        assert portal.status(job_id) == ("failed", "INTERRUPTED")
    finally:
        go_on.set()
        worker._threads[0].join(20)
    assert not worker._threads[0].is_alive()
    assert portal.status(job_id) == ("failed", "INTERRUPTED")


def test_nothing_secret_is_logged(
    portal: Portal, outside: respx.MockRouter, capsys: pytest.CaptureFixture[str]
) -> None:
    configure_logging()
    mock_repo(outside)
    model = mock(outside, reply(ANSWER))
    job_id = portal.finish()["id"]
    text = capsys.readouterr().out
    assert "내 도구" in str(sent(model))  # README를 보냈다.
    for secret in ("mytool", "example/", "내 도구", ANSWER["summary"], KEY, "Photo"):
        assert secret not in text
    assert job_id in text and '"status": "succeeded"' in text
    with portal.factory() as session:
        row = session.get_one(ImportJob, uuid.UUID(job_id))
        assert "내 도구" not in str(vars(row))


# --- 시작 요청 ---


def test_start_errors(portal: Portal, outside: respx.MockRouter) -> None:
    visitor = client_for(portal.app, portal.factory, None)
    assert_error(visitor.post(IMPORTS, json={}), 401, "UNAUTHENTICATED", {})
    empty = {"github_url": "GitHub 저장소 주소를 입력해 주세요."}
    not_allowed = "허용되지 않는 항목입니다."
    for body, fields in (
        ({}, empty),
        ({"github_url": " "}, empty),
        ({"github_url": None}, empty),
        ({"github_url": 1}, {"github_url": "입력값이 올바르지 않습니다."}),
        ({"github_url": URL, "status": "succeeded"}, {"status": not_allowed}),
    ):
        response = portal.member.post(IMPORTS, json=body)
        assert_error(response, 422, "VALIDATION_ERROR", fields)
    for url in ("https://gitlab.com/a/b", "https://github.com.evil.com/a/b", "http://127.0.0.1/a"):
        message = "https://github.com/소유자/저장소 형식의 주소를 입력해 주세요."
        response = portal.member.post(IMPORTS, json={"github_url": url})
        assert_error(response, 400, "GITHUB_URL_INVALID", {"github_url": message})
    assert portal.count(ImportJob) == 0
    assert not outside.calls
    response = portal.member.post(IMPORTS, json={"github_url": URL, "program_id": None})
    assert response.status_code == 202


@pytest.mark.parametrize("status", ["queued", "fetching", "summarizing"])
def test_only_one_job_at_a_time(portal: Portal, status: ImportStatus) -> None:
    job_id = portal.add_job(status)
    response = portal.member.post(IMPORTS, json={"github_url": URL})
    assert response.status_code == 409
    error = response.json()["error"]
    assert (error["code"], error["message"]) == ("IMPORT_IN_PROGRESS", IN_PROGRESS)
    assert error["details"] == {"import_id": job_id}
    assert portal.job(job_id).status == status
    # 다른 회원은 막지 않는다. 관리자에게도 똑같이 적용한다.
    assert portal.admin.post(IMPORTS, json={"github_url": URL}).status_code == 202
    assert portal.admin.post(IMPORTS, json={"github_url": URL}).status_code == 409


def test_new_job_replaces_the_one_waiting_for_consent(portal: Portal) -> None:
    old = portal.add_job("awaiting_consent", is_private=True)
    assert portal.member.post(IMPORTS, json={"github_url": "x"}).status_code == 400
    assert portal.job(old).status == "awaiting_consent"
    new = portal.start()
    assert portal.status(old) == ("cancelled", None)
    assert portal.job(old).finished_at
    assert portal.job(new).status == "queued"


def test_parallel_starts_make_one_job(portal: Portal) -> None:
    portal.add_job("awaiting_consent")
    clients = [client_for(portal.app, portal.factory, portal.member_id) for _ in range(8)]
    responses = send_together([partial(c.post, IMPORTS, json={"github_url": URL}) for c in clients])
    assert sorted(item.status_code for item in responses) == [202] + [409] * 7
    [job_id] = [item.json()["id"] for item in responses if item.status_code == 202]
    details = [item.json()["error"]["details"] for item in responses if item.status_code == 409]
    assert details == [{"import_id": job_id}] * 7


def test_unique_index_is_the_last_guard(portal: Portal, monkeypatch: pytest.MonkeyPatch) -> None:
    job_id = portal.add_job("queued")
    original = importer._active_job_id
    answers: list[Any] = [lambda *args: None, original]
    monkeypatch.setattr(importer, "_active_job_id", lambda *args: answers.pop(0)(*args))
    response = portal.member.post(IMPORTS, json={"github_url": URL})
    assert response.status_code == 409
    assert response.json()["error"]["details"] == {"import_id": job_id}


def test_parallel_suspension_and_start(portal: Portal) -> None:
    """어느 쪽이 먼저 끝나도 정지된 회원의 진행 중 작업은 남지 않는다."""
    for _ in range(10):
        client = client_for(portal.app, portal.factory, portal.member_id)
        started, _ = send_together(
            [partial(client.post, IMPORTS, json={"github_url": URL}), portal.suspend]
        )
        assert started.status_code in (202, 401)
        with portal.factory() as session:
            assert importer._active_job_id(session, portal.member_id, importer.ACTIVE) is None
        response = portal.admin.patch(
            f"/api/admin/users/{portal.member_id}", json={"status": "active"}
        )
        assert response.status_code == 200


# --- 하루 횟수 (#19, 계약 2.2) ---

KST = timezone(timedelta(hours=9))
USED_UP = "오늘 남은 자동 정리 횟수가 0회입니다. 내일 다시 하거나 직접 입력해 등록해 주세요."


def set_limit(portal: Portal, limit: int) -> None:
    limits = {"import_daily_limit": limit, "storage_user_quota_bytes": 2 * 1024**3}
    response = portal.admin.put("/api/admin/integrations", json={"limits": limits})
    assert response.status_code == 200


def quota(client: TestClient) -> tuple[int | None, int | None]:
    body = client.get(ME).json()["imports"]
    assert body.keys() == {"remaining_today", "daily_limit"}
    return body["remaining_today"], body["daily_limit"]


def request_start(client: TestClient) -> httpx.Response:
    response: Any = client.post(IMPORTS, json={"github_url": URL})
    return response  # type: ignore[no-any-return]


def assert_used_up(response: Any) -> int:
    """429를 확인하고 `Retry-After`를 준다."""
    assert assert_error(response, 429, "IMPORT_DAILY_LIMIT", {}) == USED_UP
    return int(response.headers["retry-after"])


class Clock:
    """앱이 보는 현재 시각. 한국 시간으로 정한다."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.now = utcnow()
        for module in (importer, me_router):
            monkeypatch.setattr(module, "utcnow", lambda: self.now)

    def set(self, day: int, hour: int, minute: int, second: int, ms: int = 0) -> None:
        at = datetime(2026, 12, day, hour, minute, second, ms * 1000, KST)
        self.now = at.astimezone(UTC)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    return Clock(monkeypatch)


def test_default_limit_is_20(portal: Portal) -> None:
    assert quota(portal.member) == (20, 20)
    for _ in range(19):
        portal.add_job("succeeded")
    response = request_start(portal.member)
    assert (response.status_code, response.json()["remaining_today"]) == (202, 0)
    assert quota(portal.member) == (0, 20)

    # 진행 중인 작업이 있으면 횟수보다 먼저 알린다.
    assert request_start(portal.member).status_code == 409
    set_values(portal.factory, ImportJob, status="failed")
    assert 0 < assert_used_up(request_start(portal.member)) <= 86_400
    assert portal.count(ImportJob) == 20
    assert log_in(portal.member).json()["imports"] == {"remaining_today": 0, "daily_limit": 20}

    # 직접 등록은 계속할 수 있다.
    values = {"name": "도구", "type": "local", "summary": "-", "status": "developing"}
    assert portal.member.post(PROGRAMS, json=values).status_code == 201


def test_every_created_job_counts_but_rejected_requests_do_not(portal: Portal) -> None:
    set_limit(portal, 5)
    ended: tuple[ImportStatus, ...] = ("succeeded", "partial", "failed", "cancelled")
    for status in ended:
        portal.add_job(status)
    portal.add_job("succeeded", requested_by=portal.add_member())
    assert quota(portal.member) == (1, 5)
    for body, status_code in (({}, 422), ({"github_url": "https://gitlab.com/a/b"}, 400)):
        assert portal.member.post(IMPORTS, json=body).status_code == status_code
    assert quota(portal.member) == (1, 5)
    portal.start()
    assert request_start(portal.member).status_code == 409
    assert quota(portal.member) == (0, 5)


def test_changed_limit_applies_to_the_next_request(portal: Portal) -> None:
    for _ in range(3):
        portal.add_job("failed")
    set_limit(portal, 3)
    assert_used_up(request_start(portal.member))
    set_limit(portal, 1)  # 이미 쓴 횟수보다 줄여도 음수가 되지 않는다.
    assert quota(portal.member) == (0, 1)
    set_limit(portal, 5)
    assert request_start(portal.member).json()["remaining_today"] == 1
    set_limit(portal, 0)
    set_values(portal.factory, ImportJob, status="failed")
    assert quota(portal.member) == (0, 0)
    assert_used_up(request_start(portal.member))


def test_rejected_start_keeps_the_job_waiting_for_consent(portal: Portal) -> None:
    job_id = portal.add_job("awaiting_consent", is_private=True)
    set_limit(portal, 1)
    assert_used_up(request_start(portal.member))
    assert portal.status(job_id) == ("awaiting_consent", None)


def test_admin_has_no_daily_limit(portal: Portal) -> None:
    set_limit(portal, 0)
    for _ in range(25):
        portal.add_job("succeeded", requested_by=portal.admin_id)
    assert quota(portal.admin) == (None, None)
    response = request_start(portal.admin)
    assert (response.status_code, response.json()["remaining_today"]) == (202, None)
    assert request_start(portal.admin).status_code == 409


def test_day_changes_at_midnight_in_korea(portal: Portal, clock: Clock) -> None:
    set_limit(portal, 2)
    clock.set(26, 23, 59, 59, 999)
    portal.add_job("failed", created_at=clock.now)  # 전날의 마지막 순간
    clock.set(27, 0, 0, 0)
    assert quota(portal.member) == (2, 2)
    assert request_start(portal.member).json()["remaining_today"] == 1
    set_values(portal.factory, ImportJob, status="failed")
    clock.set(27, 9, 0, 0)  # UTC의 날짜가 바뀌어도 그대로다.
    assert quota(portal.member) == (1, 2)
    assert request_start(portal.member).json()["remaining_today"] == 0
    set_values(portal.factory, ImportJob, status="failed")

    for (hour, minute, second, ms), wait in (
        ((9, 0, 0, 0), 15 * 3600),
        ((23, 59, 59, 0), 1),
        ((23, 59, 59, 999), 1),
    ):
        clock.set(27, hour, minute, second, ms)
        assert quota(portal.member) == (0, 2)
        assert assert_used_up(request_start(portal.member)) == wait
    clock.set(28, 0, 0, 0)
    assert quota(portal.member) == (2, 2)
    job_id = portal.start()
    assert portal.job(job_id).created_at == clock.now


def test_retry_after_is_a_whole_day_at_midnight(portal: Portal, clock: Clock) -> None:
    set_limit(portal, 0)
    clock.set(27, 0, 0, 0)
    assert assert_used_up(request_start(portal.member)) == 86_400


def test_parallel_starts_never_exceed_the_limit(portal: Portal) -> None:
    """작업이 바로 끝나 '동시에 하나'에 걸리지 않아도, 8곳에서 계속 시작하면 한도까지만 만든다."""
    set_limit(portal, 10)
    clients = [client_for(portal.app, portal.factory, portal.member_id) for _ in range(8)]

    def start_until_used_up(client: TestClient) -> list[int]:
        remaining: list[int] = []
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            response = request_start(client)
            if response.status_code == 429:
                return remaining
            if response.status_code == 409:
                continue
            assert response.status_code == 202
            remaining.append(response.json()["remaining_today"])
            with portal.factory.begin() as session:
                job = session.get_one(ImportJob, uuid.UUID(response.json()["id"]))
                job.status = "failed"
        raise AssertionError("한도에 닿지 않았다")

    results = send_together([partial(start_until_used_up, client) for client in clients])
    assert sorted(sum(results, [])) == list(range(10))
    assert portal.count(ImportJob) == 10


def test_count_is_read_after_the_member_is_locked(portal: Portal) -> None:
    """먼저 온 요청이 마지막 한 번을 쓰는 동안 기다린 요청은 거절된다."""
    set_limit(portal, 1)
    with ThreadPoolExecutor(1) as pool:
        with portal.factory.begin() as session:
            session.get_one(User, portal.member_id, with_for_update=True)
            waiting = pool.submit(request_start, portal.member)
            time.sleep(0.5)
            assert not waiting.done()
            session.add(ImportJob(requested_by=portal.member_id, github_url=URL, status="failed"))
        assert_used_up(waiting.result(30))
    assert portal.count(ImportJob) == 1


def test_midnight_passes_while_waiting_for_the_lock(portal: Portal, clock: Clock) -> None:
    set_limit(portal, 1)
    clock.set(26, 23, 59, 59)
    portal.add_job("failed", created_at=clock.now)
    with ThreadPoolExecutor(1) as pool:
        with portal.factory.begin() as session:
            session.get_one(User, portal.member_id, with_for_update=True)
            waiting = pool.submit(request_start, portal.member)
            time.sleep(0.5)
            assert not waiting.done()
            clock.set(27, 0, 0, 0)
        response = waiting.result(30)
    assert (response.status_code, response.json()["remaining_today"]) == (202, 0)
    assert portal.job(response.json()["id"]).created_at == clock.now


# --- 상태 확인과 정리 ---


def test_only_the_requester_can_read(portal: Portal) -> None:
    job_id = portal.start()
    path = f"{IMPORTS}/{job_id}"
    assert portal.member.get(path).status_code == 200
    visitor = client_for(portal.app, portal.factory, None)
    assert_error(visitor.get(path), 401, "UNAUTHENTICATED", {})
    other = client_for(portal.app, portal.factory, portal.add_member())
    for client, target in (
        (other, path),
        (portal.admin, path),
        (portal.member, f"{IMPORTS}/{uuid.uuid7()}"),
        (portal.member, f"{IMPORTS}/x"),
    ):
        assert_error(client.get(target), 404, "NOT_FOUND", {})


def test_jobs_are_deleted_after_30_days(portal: Portal, settings: Settings) -> None:
    now = utcnow()
    program_values = {"name": "도구", "type": "local", "summary": "-", "status": "developing"}
    program_id = portal.member.post(PROGRAMS, json=program_values).json()["id"]
    old = portal.add_job(
        "succeeded",
        created_at=now - timedelta(days=30, minutes=1),
        program_id=uuid.UUID(program_id),
        draft={"name": "x"},
    )
    waiting = portal.add_job("awaiting_consent", created_at=now - timedelta(days=31))
    recent = portal.add_job("failed", created_at=now - timedelta(days=29, hours=23))
    for job_id in (old, waiting):
        assert_error(portal.member.get(f"{IMPORTS}/{job_id}"), 404, "NOT_FOUND", {})
    portal.read(recent)

    cleaner = FileCleaner(portal.factory, settings.data_dir)
    try:
        assert cleaner.run_once()
    finally:
        cleaner.close()
    with portal.factory() as session:
        assert [str(id) for id in session.scalars(select(ImportJob.id))] == [recent]
    assert portal.count(Program) == 1
