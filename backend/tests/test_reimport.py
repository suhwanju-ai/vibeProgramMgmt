"""이미 등록한 프로그램의 다시 정리 (이슈 #21, PRD G-6과 G-7, 3단계 계약 4.2, 4.5, 6.4)."""

import uuid
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.models import ImportJob, Program, User, Visibility
from app.services.github_tokens import save_token
from tests.test_app import assert_error
from tests.test_draft import ANSWER, mock, reply
from tests.test_files import send_together
from tests.test_github import API, URL
from tests.test_imports import (
    IMPORTS,
    TOKEN,
    Portal,
    mock_repo,
    portal,
    quota,
    repo,
    set_limit,
)
from tests.test_private_source import assert_needs_confirm, consent, source_private
from tests.test_program_access import PROGRAMS, client_for
from tests.test_programs import EVERYTHING, LOCAL, assert_invalid, patch, wait_for_lock

__all__ = ["portal"]  # 자동 정리 시험의 준비 코드를 함께 쓴다.

ADMIN_TOKEN = "github_pat_admin_1234567890"
OTHER_URL = "https://github.com/example/other"
SHOWN_TO_OWNER = (
    "비공개 저장소에서 정리한 내용입니다. 저장하면 이 프로그램의 소유자도 볼 수 있습니다."
)
WRONG_URL = "저장된 GitHub 주소와 다릅니다. 프로그램을 먼저 저장해 주세요."


def register(client: TestClient, **values: Any) -> Any:
    response = client.post(PROGRAMS, json=LOCAL | EVERYTHING | {"confirm_duplicate": True} | values)
    assert response.status_code == 201, response.text
    return response.json()


def request(client: TestClient, program_id: Any, url: str = URL) -> Any:
    return client.post(IMPORTS, json={"github_url": url, "program_id": program_id})


def start(client: TestClient, program: Any) -> str:
    response = request(client, program["id"])
    assert response.status_code == 202, response.text
    return str(response.json()["id"])


def read(client: TestClient, path: str) -> Any:
    response = client.get(path)
    assert response.status_code == 200, response.text
    return response.json()


def read_program(client: TestClient, program: Any) -> Any:
    return read(client, f"{PROGRAMS}/{program['id']}")


def set_token(portal: Portal, user_id: uuid.UUID, token: str) -> None:
    with portal.factory() as session:
        save_token(session, portal.box, user_id=user_id, token=SecretStr(token))


# --- 고른 항목만 ---


def test_only_chosen_items_change(portal: Portal, outside: respx.MockRouter) -> None:
    program = register(portal.member)
    mock_repo(outside)
    mock(outside, reply(ANSWER | {"tags": ["정리", "도구"]}))
    response = request(portal.member, program["id"])
    assert response.status_code == 202
    job_id = response.json()["id"]
    assert response.json() == {"id": job_id, "status": "queued", "remaining_today": 19}
    assert not outside.calls
    assert portal.run()
    job = portal.read(job_id)
    assert (job["status"], job["program_id"]) == ("succeeded", program["id"])
    # 정리만으로는 프로그램이 바뀌지 않는다 (G-5).
    assert read_program(portal.member, program) == program

    draft = job["draft"]
    assert all(draft[name] != program[name] for name in ("summary", "tags", "description"))
    chosen = {"summary": draft["summary"], "tags": draft["tags"]}
    saved = patch(portal.member, program, **chosen, import_job_id=job_id)
    assert saved.status_code == 200, saved.text
    after = saved.json()
    assert sorted(after["tags"]) == sorted(chosen["tags"])
    ignored = {"summary": None, "tags": None, "updated_at": None}
    assert after | ignored == program | ignored
    assert after["summary"] == chosen["summary"]
    assert after["updated_at"] > program["updated_at"]
    assert read_program(portal.member, program) == after


def test_partial_draft_can_be_applied(portal: Portal, outside: respx.MockRouter) -> None:
    program = register(portal.member, version="1.0.0")
    mock_repo(outside)
    mock(outside, httpx.Response(500))
    job_id = start(portal.member, program)
    portal.run()
    job = portal.read(job_id)
    assert job["status"] == "partial"
    values = {"version": job["draft"]["version"], "import_job_id": job_id}
    after = patch(portal.member, program, **values).json()
    changed = {"version": "1.2.0", "updated_at": after["updated_at"]}
    assert after == program | changed


def test_renamed_repository(portal: Portal, outside: respx.MockRouter) -> None:
    old = "https://github.com/old/name"
    program = register(portal.member, github_url=old)
    mock_repo(outside)
    outside.get(f"{API}/repos/old/name").mock(return_value=repo())
    mock(outside, reply(ANSWER))
    response = request(portal.member, program["id"], old)
    assert response.status_code == 202
    job_id = response.json()["id"]
    portal.run()
    job = portal.read(job_id)
    assert (job["github_url"], job["program_id"]) == (URL, program["id"])
    assert read_program(portal.member, program)["github_url"] == old
    after = patch(portal.member, program, github_url=URL, import_job_id=job_id).json()
    assert after == program | {"github_url": URL, "updated_at": after["updated_at"]}


def test_edit_conflict_keeps_the_draft(portal: Portal, outside: respx.MockRouter) -> None:
    """정리하는 사이의 수정을 덮어쓰지 않고, 다시 읽으면 같은 초안을 쓸 수 있다."""
    program = register(portal.member)
    mock_repo(outside)
    mock(outside, reply(ANSWER))
    job_id = start(portal.member, program)
    edited = patch(portal.admin, program, summary="관리자가 고침", version="9.0").json()
    portal.run()
    values = {"summary": portal.read(job_id)["draft"]["summary"], "import_job_id": job_id}
    assert_error(patch(portal.member, program, **values), 409, "EDIT_CONFLICT", {})
    current = read_program(portal.member, program)
    assert current == edited | {"is_owner": True}
    after = patch(portal.member, current, **values)
    assert after.status_code == 200
    assert (after.json()["summary"], after.json()["version"]) == (ANSWER["summary"], "9.0")


# --- 시작 요청의 검사와 순서 ---


def test_program_is_checked_first(portal: Portal, outside: respx.MockRouter) -> None:
    owner_id = portal.add_member()
    owner = client_for(portal.app, portal.factory, owner_id)
    hidden = register(owner)["id"]
    shown = [register(owner, visibility=name)["id"] for name in ("members", "public")]
    gone_id = portal.add_member()
    gone = register(client_for(portal.app, portal.factory, gone_id), visibility="public")["id"]
    with portal.factory.begin() as session:
        session.get_one(User, gone_id).status = "suspended"

    portal.add_job("queued")  # 진행 중인 작업보다 먼저 답한다.
    visitor = client_for(portal.app, portal.factory, None)
    assert_error(request(visitor, shown[1]), 401, "UNAUTHENTICATED", {})
    for url in (URL, OTHER_URL, "x"):  # 주소로 저장된 값을 알아낼 수 없다.
        for target in (hidden, gone, str(uuid.uuid7())):
            assert_error(request(portal.member, target, url), 404, "NOT_FOUND", {})
        for target in shown:
            assert_error(request(portal.member, target, url), 403, "FORBIDDEN", {})
    assert portal.count(ImportJob) == 1
    assert not outside.calls


@pytest.mark.parametrize("program_id", ["", "x", 1, [], {}])
def test_malformed_program_id(portal: Portal, program_id: Any) -> None:
    message = "입력값이 올바르지 않습니다."
    assert_invalid(request(portal.member, program_id), program_id=message)
    empty = "GitHub 저장소 주소를 입력해 주세요."
    response = request(portal.member, program_id, "")
    assert_invalid(response, program_id=message, github_url=empty)


def test_only_the_saved_address(portal: Portal) -> None:
    program = register(portal.member)
    portal.add_job("queued")
    portal.add_job("queued", requested_by=portal.admin_id)
    for client in (portal.member, portal.admin):
        assert_error(
            request(client, program["id"], "https://gitlab.com/a/b"),
            400,
            "GITHUB_URL_INVALID",
            {"github_url": "https://github.com/소유자/저장소 형식의 주소를 입력해 주세요."},
        )
        assert_invalid(request(client, program["id"], OTHER_URL), github_url=WRONG_URL)
        response = request(client, program["id"])
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "IMPORT_IN_PROGRESS"
    no_address = register(portal.member, github_url=None)
    assert_invalid(request(portal.member, no_address["id"]), github_url=WRONG_URL)


@pytest.mark.parametrize(
    "url", ["https://github.com/Example/MyTool", f" {URL}.git ", f"{URL}/tree/main?x=1"]
)
def test_same_address_written_differently(portal: Portal, url: str) -> None:
    program = register(portal.member)
    assert request(portal.member, program["id"], url).status_code == 202


def test_reimport_counts_and_replaces_the_waiting_job(portal: Portal) -> None:
    set_limit(portal, 1)
    program = register(portal.member)
    waiting = portal.add_job("awaiting_consent", requested_by=portal.admin_id)
    # 거절된 요청은 기다리는 작업을 취소하지 않는다.
    assert request(portal.admin, program["id"], OTHER_URL).status_code == 422
    assert portal.status(waiting) == ("awaiting_consent", None)
    response = request(portal.admin, program["id"])
    assert (response.status_code, response.json()["remaining_today"]) == (202, None)
    assert portal.status(waiting) == ("cancelled", None)

    # 관리자가 쓴 것은 소유자의 횟수가 아니다.
    assert quota(portal.member) == (1, 1)
    assert request(portal.member, program["id"]).json()["remaining_today"] == 0
    portal.run()
    portal.run()
    assert request(portal.member, program["id"]).status_code == 429


# --- 관리자는 본인의 토큰으로 (G-7) ---


@pytest.mark.parametrize("own_token", [ADMIN_TOKEN, None])
def test_admin_never_uses_the_owners_token(
    portal: Portal, outside: respx.MockRouter, own_token: str | None
) -> None:
    program = register(portal.member)
    set_token(portal, portal.member_id, TOKEN)
    if own_token:
        set_token(portal, portal.admin_id, own_token)
    mock_repo(outside)
    mock(outside, reply(ANSWER))
    job_id = start(portal.admin, program)
    portal.run()
    assert portal.status(job_id) == ("succeeded", None)
    seen = {
        call.request.headers.get("authorization")
        for call in outside.calls
        if call.request.url.host == "api.github.com"
    }
    assert seen == {f"Bearer {own_token}" if own_token else None}

    # 작업은 요청한 관리자의 것이다. 소유자도 보거나 쓸 수 없다.
    assert_error(portal.member.get(f"{IMPORTS}/{job_id}"), 404, "NOT_FOUND", {})
    job = read(portal.admin, f"{IMPORTS}/{job_id}")
    values = {"summary": job["draft"]["summary"], "import_job_id": job_id}
    assert patch(portal.member, program, **values).status_code == 422
    after = patch(portal.admin, program, **values)
    assert (after.status_code, after.json()["owner"]) == (200, program["owner"])


@pytest.mark.parametrize("own_token", [ADMIN_TOKEN, None])
def test_repository_only_the_owner_can_see(
    portal: Portal, outside: respx.MockRouter, own_token: str | None
) -> None:
    program = register(portal.member)
    set_token(portal, portal.member_id, TOKEN)
    if own_token:
        set_token(portal, portal.admin_id, own_token)

    def answer(request: httpx.Request) -> httpx.Response:
        mine = request.headers.get("authorization") == f"Bearer {TOKEN}"
        return repo(private=True) if mine else httpx.Response(404)

    mock_repo(outside).mock(side_effect=answer)
    job_id = start(portal.admin, program)
    portal.run()
    assert portal.status(job_id) == ("failed", "GITHUB_REPO_NOT_FOUND")
    assert len(outside.calls) == 1


# --- 비공개 저장소 (G-8) ---


def test_consent_and_publishing(portal: Portal, outside: respx.MockRouter) -> None:
    program = register(portal.member, visibility="public")
    route = mock_repo(outside, *[repo(private=True)] * 3)
    model = mock(outside, reply(ANSWER))
    job_id = start(portal.member, program)
    portal.run()
    job = portal.read(job_id)
    assert (job["status"], job["program_id"]) == ("awaiting_consent", program["id"])
    assert (len(outside.calls), model.called) == (1, False)
    # 아직 초안이 없어 적용할 수 없다.
    assert patch(portal.member, program, summary="x", import_job_id=job_id).status_code == 422

    assert consent(portal, job_id).status_code == 202
    portal.run()
    job = portal.read(job_id)
    assert (job["status"], job["program_id"]) == ("succeeded", program["id"])
    assert route.call_count == 2
    values = {"summary": job["draft"]["summary"], "import_job_id": job_id}
    assert_needs_confirm(patch(portal.member, program, **values))
    assert read_program(portal.member, program) == program
    after = patch(portal.member, program, **values, confirm_private_source=True)
    assert after.status_code == 200
    assert source_private(portal, program)

    # 한 번 동의했어도 다시 정리하면 새로 받는다.
    again = start(portal.member, program)
    portal.run()
    assert portal.status(again) == ("awaiting_consent", None)


def private_draft(portal: Portal, program: Any, requested_by: uuid.UUID, **values: Any) -> str:
    values = {"is_private": True, "program_id": uuid.UUID(program["id"])} | values
    return portal.add_job("succeeded", requested_by=requested_by, **values)


@pytest.mark.parametrize("before", ["private", "public"])
def test_admin_confirms_showing_private_content_to_the_owner(
    portal: Portal, outside: respx.MockRouter, before: Visibility
) -> None:
    """관리자만 읽을 수 있는 저장소의 내용은 비공개 프로그램에 넣어도 소유자가 보게 된다."""
    program = register(portal.member, visibility=before)
    set_token(portal, portal.admin_id, ADMIN_TOKEN)

    def answer(request: httpx.Request) -> httpx.Response:
        can_see = request.headers.get("authorization") == f"Bearer {ADMIN_TOKEN}"
        return repo(private=True) if can_see else httpx.Response(404)

    mock_repo(outside).mock(side_effect=answer)
    mock(outside, reply(ANSWER))
    job_id = start(portal.admin, program)
    portal.run()
    assert consent(portal, job_id, portal.admin).status_code == 202
    portal.run()
    values = {
        "description": read(portal.admin, f"{IMPORTS}/{job_id}")["draft"]["description"],
        "visibility": "private",
        "import_job_id": job_id,
    }
    response = patch(portal.admin, program, **values)
    message = assert_error(response, 409, "PRIVATE_SOURCE_CONFIRM_REQUIRED", {})
    assert message == SHOWN_TO_OWNER
    assert read_program(portal.member, program) == program
    after = patch(portal.admin, program, **values, confirm_private_source=True)
    assert after.status_code == 200
    assert read_program(portal.member, program)["description"] == ANSWER["description"]
    assert source_private(portal, program)

    # 확인은 기억하지 않는다. 작업을 쓰지 않는 수정은 묻지 않는다.
    again = {"summary": "고침", "import_job_id": job_id}
    assert patch(portal.admin, after.json(), **again).status_code == 409
    assert patch(portal.admin, after.json(), summary="고침").status_code == 200


def test_shown_program_keeps_the_usual_message(portal: Portal) -> None:
    program = register(portal.member, visibility="members")
    job_id = private_draft(portal, program, portal.admin_id)
    assert_needs_confirm(patch(portal.admin, program, summary="고침", import_job_id=job_id))


@pytest.mark.parametrize("owner", ["member", "admin"])
def test_own_private_program_is_not_asked(portal: Portal, owner: str) -> None:
    client, owner_id = getattr(portal, owner), getattr(portal, f"{owner}_id")
    program = register(client)
    job_id = private_draft(portal, program, owner_id)
    assert patch(client, program, summary="고침", import_job_id=job_id).status_code == 200
    assert source_private(portal, program)


def test_admin_with_a_public_repository_is_not_asked(portal: Portal) -> None:
    program = register(portal.member)
    job_id = private_draft(portal, program, portal.admin_id, is_private=False)
    response = patch(portal.admin, program, summary="고침", import_job_id=job_id)
    assert response.status_code == 200


def test_conflicts_come_before_the_owner_confirmation(portal: Portal) -> None:
    register(portal.admin, github_url=OTHER_URL)
    program = register(portal.member)
    job_id = private_draft(portal, program, portal.admin_id)
    values = {"github_url": OTHER_URL, "import_job_id": job_id}
    stale = program | {"updated_at": "2026-01-01T00:00:00Z"}
    for target, extra, code in (
        (stale, {}, "EDIT_CONFLICT"),
        (program, {}, "DUPLICATE_GITHUB_URL"),
        (program, {"confirm_duplicate": True}, "PRIVATE_SOURCE_CONFIRM_REQUIRED"),
    ):
        response = patch(portal.admin, target, **values, **extra)
        assert response.status_code == 409
        assert response.json()["error"]["code"] == code


# --- 정리하는 사이에 프로그램이나 권한이 바뀜 ---


def delete_program(client: TestClient, program: Any) -> int:
    return client.delete(f"{PROGRAMS}/{program['id']}").status_code


def assert_program_gone(portal: Portal, program: Any, job_id: str) -> None:
    job = portal.read(job_id)
    assert (job["status"], job["program_id"]) == ("succeeded", None)
    assert portal.count(Program) == 0
    for client in (portal.member, portal.admin):
        response = patch(client, program, summary="고침", import_job_id=job_id)
        assert_error(response, 404, "NOT_FOUND", {})
    assert_error(request(portal.member, program["id"]), 404, "NOT_FOUND", {})


@pytest.mark.parametrize("client", ["member", "admin"])
def test_deleted_before_the_job_runs(
    portal: Portal, outside: respx.MockRouter, client: str
) -> None:
    program = register(portal.member)
    mock_repo(outside)
    mock(outside, reply(ANSWER))
    job_id = start(portal.member, program)
    assert delete_program(getattr(portal, client), program) == 204
    assert portal.run()
    assert_program_gone(portal, program, job_id)


def test_deleted_while_summarizing(portal: Portal, outside: respx.MockRouter) -> None:
    program = register(portal.member)
    mock_repo(outside)

    def answer(request: httpx.Request) -> httpx.Response:
        assert delete_program(portal.member, program) == 204
        return reply(ANSWER)

    mock(outside).mock(side_effect=answer)
    job_id = start(portal.member, program)
    assert portal.run()
    assert_program_gone(portal, program, job_id)


def test_deleted_while_waiting_for_consent(portal: Portal, outside: respx.MockRouter) -> None:
    program = register(portal.member)
    mock_repo(outside, *[repo(private=True)] * 2)
    mock(outside, reply(ANSWER))
    job_id = start(portal.member, program)
    portal.run()
    assert delete_program(portal.member, program) == 204
    assert consent(portal, job_id).status_code == 202
    portal.run()
    assert_program_gone(portal, program, job_id)


@pytest.mark.parametrize(
    ("visibility", "status", "code"),
    [("private", 404, "NOT_FOUND"), ("members", 403, "FORBIDDEN"), ("public", 403, "FORBIDDEN")],
)
def test_admin_demoted_while_the_job_runs(
    portal: Portal, outside: respx.MockRouter, visibility: Visibility, status: int, code: str
) -> None:
    """작업은 본인의 것이라 볼 수 있지만, 남의 프로그램에는 더 쓸 수 없다."""
    program = register(portal.member, visibility=visibility)
    mock_repo(outside)
    mock(outside, reply(ANSWER))
    job_id = start(portal.admin, program)
    with portal.factory.begin() as session:
        session.get_one(User, portal.admin_id).role = "member"
    portal.run()
    assert read(portal.admin, f"{IMPORTS}/{job_id}")["status"] == "succeeded"
    response = patch(portal.admin, program, summary="고침", import_job_id=job_id)
    assert_error(response, status, code, {})
    assert_error(request(portal.admin, program["id"]), status, code, {})
    assert read_program(portal.member, program) == program


def test_owner_changes_while_the_admin_reimports(portal: Portal, outside: respx.MockRouter) -> None:
    """공개 범위와 주소를 바꿔도 작업은 그 프로그램의 것이다. 수정은 충돌로 알린다."""
    program = register(portal.member, visibility="public")
    mock_repo(outside)
    mock(outside, reply(ANSWER))
    job_id = start(portal.admin, program)
    changed = patch(portal.member, program, visibility="private", github_url=OTHER_URL)
    assert changed.status_code == 200
    portal.run()
    values = {"summary": "고침", "import_job_id": job_id}
    assert_error(patch(portal.admin, program, **values), 409, "EDIT_CONFLICT", {})
    after = patch(portal.admin, changed.json(), **values).json()
    assert (after["visibility"], after["github_url"]) == ("private", OTHER_URL)


@pytest.mark.parametrize("change", ["deleted", "address"])
def test_start_waits_for_the_program_row(portal: Portal, change: str) -> None:
    """먼저 시작한 삭제나 주소 수정이 끝난 뒤의 상태로 판단한다."""
    program = register(portal.member)
    with ThreadPoolExecutor(1) as pool:
        with portal.factory.begin() as session:
            row = session.get_one(Program, uuid.UUID(program["id"]), with_for_update=True)
            waiting = pool.submit(request, portal.admin, program["id"])
            wait_for_lock(portal.factory)
            if change == "deleted":
                session.delete(row)
            else:
                row.github_url = OTHER_URL
        response = waiting.result(30)
    if change == "deleted":
        assert_error(response, 404, "NOT_FOUND", {})
    else:
        assert_invalid(response, github_url=WRONG_URL)
    assert portal.count(ImportJob) == 0


def test_parallel_delete_and_start(portal: Portal) -> None:
    for _ in range(8):
        program = register(portal.member)
        clients = [client_for(portal.app, portal.factory, portal.admin_id) for _ in range(2)]
        started, deleted = send_together(
            [
                partial(request, clients[0], program["id"]),
                partial(delete_program, clients[1], program),
            ]
        )
        assert deleted == 204
        assert started.status_code in (202, 404)
        if started.status_code == 202:
            job = portal.job(started.json()["id"])
            assert (job.status, job.program_id) == ("queued", None)
            with portal.factory.begin() as session:
                session.get_one(ImportJob, job.id).status = "failed"
