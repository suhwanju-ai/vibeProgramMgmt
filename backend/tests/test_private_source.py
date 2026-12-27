"""비공개 저장소의 전송 동의와 공개 확인 (이슈 #20, PRD G-7과 G-8, 3단계 계약 4.4와 4.5)."""

import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from functools import partial
from typing import Any

import httpx
import pytest
import respx
from pydantic import SecretStr
from sqlalchemy import update

from app.models import ImportJob, ImportStatus, Program, User, Visibility, utcnow
from app.services.github_tokens import delete_token, save_token
from tests.test_app import assert_error
from tests.test_draft import ANSWER, mock, reply
from tests.test_files import send_together
from tests.test_github import BASE as REPO_API
from tests.test_github import URL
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
from tests.test_program_access import PROGRAMS, VISIBILITIES, client_for
from tests.test_programs import LOCAL, assert_invalid, patch, wait_for_lock

__all__ = ["portal"]  # 자동 정리 시험의 준비 코드를 함께 쓴다.

NOT_WAITING = "이 작업은 이미 끝났거나 취소되었습니다. 자동 정리를 다시 시작해 주세요."
NO_IMPORT = "자동 정리 결과를 찾을 수 없습니다. 다시 정리해 주세요."
CONFIRM = (
    "비공개 저장소의 내용으로 만든 프로그램입니다. "
    "공개하면 저장소 주소와 정리한 내용을 다른 사람도 볼 수 있습니다."
)
OTHER_URL = "https://github.com/example/open"


def consent(portal: Portal, job_id: str, client: Any = None) -> Any:
    return (client or portal.member).post(f"{IMPORTS}/{job_id}/consent")


def assert_not_waiting(response: Any) -> None:
    assert assert_error(response, 409, "IMPORT_NOT_AWAITING_CONSENT", {}) == NOT_WAITING


def assert_needs_confirm(response: Any) -> None:
    assert assert_error(response, 409, "PRIVATE_SOURCE_CONFIRM_REQUIRED", {}) == CONFIRM


# --- 동의 ---


def test_consent_starts_over_and_sends(portal: Portal, outside: respx.MockRouter) -> None:
    route = mock_repo(outside, repo(private=True), repo(private=True))
    model = mock(outside, reply(ANSWER))
    waiting = portal.finish()
    assert waiting["status"] == "awaiting_consent"
    assert not portal.run()
    # 동의하기 전에는 기본 정보 한 번뿐이다. 내용도 ModelDock도 부르지 않았다.
    assert [str(call.request.url) for call in outside.calls] == [REPO_API]

    response = consent(portal, waiting["id"])
    assert response.status_code == 202
    assert response.json() == {"id": waiting["id"], "status": "queued", "remaining_today": 19}
    assert portal.job(waiting["id"]).consented_at
    assert len(outside.calls) == 1  # 답하기 전에 외부를 부르지 않는다.
    assert portal.run()
    done = portal.read(waiting["id"])
    assert (done["status"], done["is_private"]) == ("succeeded", True)
    assert done["draft"]["summary"] == ANSWER["summary"]
    assert (route.call_count, model.call_count) == (2, 1)
    assert quota(portal.member) == (19, 20)  # 다시 세지 않는다.


def test_consent_after_the_last_try_of_the_day(portal: Portal) -> None:
    set_limit(portal, 1)
    job_id = portal.add_job("awaiting_consent", is_private=True)
    response = consent(portal, job_id)
    assert (response.status_code, response.json()["remaining_today"]) == (202, 0)


def test_admin_consents_to_own_job(portal: Portal) -> None:
    job_id = portal.add_job("awaiting_consent", requested_by=portal.admin_id)
    response = consent(portal, job_id, portal.admin)
    assert response.json() == {"id": job_id, "status": "queued", "remaining_today": None}


def test_consent_is_for_one_job(portal: Portal, outside: respx.MockRouter) -> None:
    """다시 정리하면 새로 받는다."""
    mock_repo(outside, *[repo(private=True)] * 3)
    mock(outside, reply(ANSWER))
    first = portal.finish()["id"]
    consent(portal, first)
    portal.run()
    assert portal.status(first) == ("succeeded", None)
    assert portal.finish()["status"] == "awaiting_consent"


@pytest.mark.parametrize(
    "status", ["queued", "fetching", "summarizing", "succeeded", "partial", "failed"]
)
def test_consenting_again_changes_nothing(portal: Portal, status: ImportStatus) -> None:
    at = utcnow() - timedelta(minutes=5)
    job_id = portal.add_job(status, is_private=True, consented_at=at)
    response = consent(portal, job_id)
    assert (response.status_code, response.json()["status"]) == (202, status)
    job = portal.job(job_id)
    assert (job.status, job.consented_at) == (status, at)


@pytest.mark.parametrize(
    "status", ["queued", "fetching", "summarizing", "succeeded", "partial", "failed", "cancelled"]
)
def test_jobs_that_do_not_wait(portal: Portal, status: ImportStatus) -> None:
    """아직 묻지 않은 작업에 미리 동의할 수 없다."""
    job_id = portal.add_job(status)
    assert_not_waiting(consent(portal, job_id))
    job = portal.job(job_id)
    assert (job.status, job.consented_at) == (status, None)


def test_cancelled_after_consent(portal: Portal) -> None:
    job_id = portal.add_job("cancelled", is_private=True, consented_at=utcnow())
    assert_not_waiting(consent(portal, job_id))
    assert portal.status(job_id) == ("cancelled", None)


def test_only_the_requester_can_consent(portal: Portal) -> None:
    job_id = portal.add_job("awaiting_consent", is_private=True)
    visitor = client_for(portal.app, portal.factory, None)
    assert_error(consent(portal, job_id, visitor), 401, "UNAUTHENTICATED", {})
    other = client_for(portal.app, portal.factory, portal.add_member())
    old = portal.add_job(
        "awaiting_consent",
        requested_by=portal.admin_id,
        created_at=utcnow() - timedelta(days=30, minutes=1),
    )
    for client, target in (
        (other, job_id),
        (portal.admin, job_id),
        (portal.admin, old),
        (portal.member, str(uuid.uuid7())),
        (portal.member, "x"),
    ):
        assert_error(consent(portal, target, client), 404, "NOT_FOUND", {})
    assert portal.status(job_id) == ("awaiting_consent", None)
    assert portal.job(job_id).consented_at is None


# --- 동의와 동시에 일어나는 일 ---


def test_double_click(portal: Portal) -> None:
    job_id = portal.add_job("awaiting_consent", is_private=True)
    clients = [client_for(portal.app, portal.factory, portal.member_id) for _ in range(8)]
    responses = send_together([partial(consent, portal, job_id, client) for client in clients])
    assert [response.status_code for response in responses] == [202] * 8
    assert portal.status(job_id) == ("queued", None)
    assert portal.count(ImportJob) == 1


def test_consent_and_new_job(portal: Portal) -> None:
    """어느 쪽이 먼저여도 하나만 남는다. 동의가 먼저면 새 작업이, 새 작업이 먼저면 동의가 409다."""
    for _ in range(8):
        job_id = portal.add_job("awaiting_consent", is_private=True)
        clients = [client_for(portal.app, portal.factory, portal.member_id) for _ in range(2)]
        agreed, started = send_together(
            [
                partial(consent, portal, job_id, clients[0]),
                partial(clients[1].post, IMPORTS, json={"github_url": URL}),
            ]
        )
        assert (agreed.status_code, started.status_code) in ((202, 409), (409, 202))
        won = agreed.status_code == 202
        assert portal.status(job_id)[0] == ("queued" if won else "cancelled")
        with portal.factory.begin() as session:
            session.execute(update(ImportJob).values(status="failed"))


@pytest.mark.parametrize("change", ["suspended", "cancelled"])
def test_consent_waits_for_the_member_row(portal: Portal, change: str) -> None:
    """정지나 새 작업이 먼저 회원 행을 잠갔으면, 끝난 뒤의 상태로 판단한다."""
    job_id = portal.add_job("awaiting_consent", is_private=True)
    with ThreadPoolExecutor(1) as pool:
        with portal.factory.begin() as session:
            member = session.get_one(User, portal.member_id, with_for_update=True)
            waiting = pool.submit(consent, portal, job_id)
            wait_for_lock(portal.factory)
            # 작업 행은 아직 잠기지 않았다. 잠금 순서가 거꾸로면 여기서 교착이 된다.
            job = session.get_one(ImportJob, uuid.UUID(job_id), with_for_update={"nowait": True})
            job.status = "cancelled"
            if change == "suspended":
                member.status = "suspended"
        response = waiting.result(30)
    if change == "suspended":
        assert_error(response, 401, "UNAUTHENTICATED", {})
    else:
        assert_not_waiting(response)
    assert portal.status(job_id) == ("cancelled", None)
    assert portal.job(job_id).consented_at is None


def test_suspended_after_consent(portal: Portal, outside: respx.MockRouter) -> None:
    job_id = portal.add_job("awaiting_consent", is_private=True)
    assert consent(portal, job_id).status_code == 202
    portal.suspend()
    assert portal.status(job_id) == ("cancelled", None)
    assert not portal.run()
    assert not outside.calls


# --- 본인의 토큰만 (G-7) ---


@pytest.mark.parametrize("own_token", [None, TOKEN])
def test_other_members_token_is_never_used(
    portal: Portal, outside: respx.MockRouter, own_token: str | None
) -> None:
    """관리자나 다른 회원의 토큰으로는 보이는 저장소도 본인이 볼 수 없으면 없는 저장소다."""
    others = {portal.admin_id: "github_pat_admin_1234567890", portal.add_member(): "x" * 40}
    with portal.factory() as session:
        for user_id, token in others.items():
            save_token(session, portal.box, user_id=user_id, token=SecretStr(token))
        if own_token:
            save_token(session, portal.box, user_id=portal.member_id, token=SecretStr(own_token))
    seen: list[str | None] = []

    def answer(request: httpx.Request) -> httpx.Response:
        header = request.headers.get("authorization")
        seen.append(header)
        can_see = header in [f"Bearer {token}" for token in others.values()]
        return repo(private=True) if can_see else httpx.Response(404)

    mock_repo(outside).mock(side_effect=answer)
    done = portal.finish()
    assert (done["status"], done["error_code"]) == ("failed", "GITHUB_REPO_NOT_FOUND")
    assert done["message"] == "저장소가 없거나 볼 권한이 없습니다."
    assert (done["is_private"], done["draft"]) == (None, None)
    assert seen == [f"Bearer {own_token}" if own_token else None]
    assert len(outside.calls) == 1


def test_access_lost_between_waiting_and_consent(portal: Portal, outside: respx.MockRouter) -> None:
    """동의한 뒤에도 그때의 본인 토큰으로 다시 확인한다."""

    def answer(request: httpx.Request) -> httpx.Response:
        mine = request.headers.get("authorization") == f"Bearer {TOKEN}"
        return repo(private=True) if mine else httpx.Response(404)

    mock_repo(outside).mock(side_effect=answer)
    model = mock(outside)
    with portal.factory() as session:
        save_token(session, portal.box, user_id=portal.member_id, token=SecretStr(TOKEN))
        save_token(session, portal.box, user_id=portal.admin_id, token=SecretStr("x" * 40))
    job_id = portal.finish()["id"]
    assert portal.status(job_id) == ("awaiting_consent", None)
    with portal.factory() as session:
        delete_token(session, user_id=portal.member_id)
    assert consent(portal, job_id).status_code == 202
    assert portal.run()
    assert portal.status(job_id) == ("failed", "GITHUB_REPO_NOT_FOUND")
    assert len(outside.calls) == 2
    assert not model.called


# --- 등록 ---


def draft_job(portal: Portal, is_private: bool | None = True, **values: Any) -> str:
    status: ImportStatus = values.pop("status", "succeeded")
    return portal.add_job(status, is_private=is_private, **values)


def create(portal: Portal, **values: Any) -> Any:
    return portal.member.post(PROGRAMS, json=LOCAL | values)


def source_private(portal: Portal, program: Any) -> bool:
    with portal.factory() as session:
        return session.get_one(Program, uuid.UUID(program["id"])).source_private


def add_program(portal: Portal, visibility: Visibility = "private") -> Any:
    """비공개 저장소의 초안으로 만든 프로그램"""
    values = {"visibility": visibility, "github_url": URL, "confirm_private_source": True}
    response = create(portal, import_job_id=draft_job(portal), **values)
    assert response.status_code == 201, response.text
    assert source_private(portal, response.json())
    return response.json()


@pytest.mark.parametrize("status", ["succeeded", "partial"])
@pytest.mark.parametrize("visibility", ["members", "public"])
def test_create_needs_confirmation(
    portal: Portal, status: ImportStatus, visibility: Visibility
) -> None:
    values = {
        "visibility": visibility,
        "tags": ["새 태그"],
        "import_job_id": draft_job(portal, status=status),
    }
    assert_needs_confirm(create(portal, **values))
    assert_needs_confirm(create(portal, **values, confirm_private_source=False))
    assert portal.count(Program) == 0
    response = create(portal, **values, confirm_private_source=True)
    assert response.status_code == 201
    assert response.json()["visibility"] == visibility
    assert source_private(portal, response.json())
    assert "source_private" not in response.text and "import_job" not in response.text


def test_create_private_needs_no_confirmation(portal: Portal) -> None:
    response = create(portal, import_job_id=draft_job(portal))
    assert response.status_code == 201
    assert source_private(portal, response.json())


def test_create_from_public_repository(portal: Portal) -> None:
    response = create(portal, import_job_id=draft_job(portal, False), visibility="public")
    assert response.status_code == 201
    assert not source_private(portal, response.json())


def test_unknown_visibility_counts_as_private(portal: Portal) -> None:
    job_id = draft_job(portal, None)
    assert_needs_confirm(create(portal, import_job_id=job_id, visibility="public"))


@pytest.mark.parametrize("value", [None, ""])
def test_no_import(portal: Portal, value: str | None) -> None:
    response = create(portal, import_job_id=value, visibility="public")
    assert response.status_code == 201
    assert not source_private(portal, response.json())


def test_private_flow_from_consent_to_publishing(portal: Portal, outside: respx.MockRouter) -> None:
    mock_repo(outside, repo(private=True), repo(private=True))
    mock(outside, reply(ANSWER))
    job_id = portal.finish()["id"]
    values = {"visibility": "public", "github_url": URL, "import_job_id": job_id}
    assert_invalid(create(portal, **values), import_job_id=NO_IMPORT)  # 아직 초안이 없다.
    consent(portal, job_id)
    portal.run()
    values |= portal.read(job_id)["draft"] | {"status": "developing"}
    assert_needs_confirm(create(portal, **values))
    assert create(portal, **values, confirm_private_source=True).status_code == 201


def unusable_jobs(portal: Portal) -> list[str]:
    return [
        portal.add_job("failed"),
        portal.add_job("cancelled"),
        draft_job(portal, requested_by=portal.admin_id),
        draft_job(portal, False, requested_by=portal.add_member()),
        draft_job(portal, created_at=utcnow() - timedelta(days=30, minutes=1)),
        str(uuid.uuid7()),
        "x",
    ]


def test_unusable_imports_look_the_same(portal: Portal) -> None:
    for job_id in unusable_jobs(portal):
        response = create(portal, import_job_id=job_id, confirm_private_source=True)
        assert_invalid(response, import_job_id=NO_IMPORT)
    assert portal.count(Program) == 0


@pytest.mark.parametrize("status", ["queued", "fetching", "awaiting_consent", "summarizing"])
def test_unfinished_import(portal: Portal, status: ImportStatus) -> None:
    job_id = portal.add_job(status, is_private=True)
    assert_invalid(create(portal, import_job_id=job_id), import_job_id=NO_IMPORT)


# --- 수정 ---


@pytest.mark.parametrize("before", VISIBILITIES)
@pytest.mark.parametrize("after", VISIBILITIES)
def test_only_widening_asks(portal: Portal, before: Visibility, after: Visibility) -> None:
    program = add_program(portal, before)
    is_wider = (before, after) in (
        ("private", "members"),
        ("private", "public"),
        ("members", "public"),
    )
    response = patch(portal.member, program, visibility=after, summary="고침")
    if is_wider:
        assert_needs_confirm(response)
        assert portal.member.get(f"{PROGRAMS}/{program['id']}").json() == program
        response = patch(portal.member, program, visibility=after, confirm_private_source=True)
    assert response.status_code == 200
    assert response.json()["visibility"] == after


def test_confirmation_is_not_remembered(portal: Portal) -> None:
    """좁혔다가 넓혀도, 한 단계씩 넓혀도 매번 묻는다."""
    program = add_program(portal, "public")
    for visibility in ("private", "members"):
        program = patch(portal.member, program, visibility="private").json()
        response = patch(portal.member, program, visibility=visibility, confirm_private_source=True)
        program = response.json()
        assert program["visibility"] == visibility
        assert_needs_confirm(patch(portal.member, program, visibility="public"))


def test_admin_is_asked_too(portal: Portal) -> None:
    program = add_program(portal)
    assert_needs_confirm(patch(portal.admin, program, visibility="members"))


def test_editing_without_widening_is_not_asked(portal: Portal) -> None:
    program = add_program(portal, "members")
    response = patch(portal.member, program, summary="고침", import_job_id=None)
    assert response.status_code == 200
    # 확인을 보내도 저장하거나 다음 저장에 이어 쓰지 않는다.
    same = patch(portal.member, response.json(), confirm_private_source=True)
    assert same.json() == response.json()
    assert_needs_confirm(patch(portal.member, same.json(), visibility="public"))


def test_program_from_public_repository_is_not_asked(portal: Portal) -> None:
    program = create(portal, import_job_id=draft_job(portal, False)).json()
    assert patch(portal.member, program, visibility="public").status_code == 200


@pytest.mark.parametrize("visibility", ["members", "public"])
def test_private_content_added_to_a_shown_program(portal: Portal, visibility: Visibility) -> None:
    """범위를 바꾸지 않아도, 이미 확인한 프로그램이어도 새 비공개 내용은 다시 확인한다."""
    program = create(portal, visibility=visibility).json()
    job_id = draft_job(portal, program_id=uuid.UUID(program["id"]))
    for _ in range(2):
        values = {"summary": uuid.uuid4().hex, "import_job_id": job_id}
        assert_needs_confirm(patch(portal.member, program, **values))
        response = patch(portal.member, program, **values, confirm_private_source=True)
        assert response.status_code == 200
        program = response.json()
        assert source_private(portal, program)


def test_private_content_added_while_narrowing(portal: Portal) -> None:
    program = create(portal, visibility="public").json()
    job_id = draft_job(portal, program_id=uuid.UUID(program["id"]))
    response = patch(portal.member, program, visibility="members", import_job_id=job_id)
    assert_needs_confirm(response)
    response = patch(portal.member, program, visibility="private", import_job_id=job_id)
    assert response.status_code == 200
    assert source_private(portal, program)


def test_only_source_private_changes(portal: Portal) -> None:
    program = create(portal).json()
    job_id = draft_job(portal, program_id=uuid.UUID(program["id"]))
    response = patch(portal.member, program, import_job_id=job_id)
    assert response.json()["updated_at"] > program["updated_at"]
    assert source_private(portal, program)
    again = patch(portal.member, response.json(), import_job_id=job_id)
    assert again.json() == response.json()


def test_public_import_does_not_clear_the_mark(portal: Portal) -> None:
    """주소를 공개 저장소로 바꾸고 다시 정리해도, 남아 있는 비공개 내용은 확인 없이 못 연다."""
    program = add_program(portal)
    program = patch(portal.member, program, github_url=OTHER_URL).json()
    job_id = draft_job(portal, False, github_url=OTHER_URL, program_id=uuid.UUID(program["id"]))
    program = patch(portal.member, program, summary="새 소개", import_job_id=job_id).json()
    assert source_private(portal, program)
    for values in ({}, {"import_job_id": job_id}, {"github_url": None}):
        assert_needs_confirm(patch(portal.member, program, visibility="public", **values))


def test_patch_takes_only_imports_of_that_program(portal: Portal) -> None:
    program, other = create(portal).json(), create(portal).json()
    target = uuid.UUID(program["id"])
    jobs = [
        *unusable_jobs(portal),
        draft_job(portal),  # 새 등록에서 만든 작업
        draft_job(portal, program_id=uuid.UUID(other["id"])),
        draft_job(portal, program_id=target, requested_by=portal.admin_id),
        portal.add_job("failed", program_id=target),
    ]
    for job_id in jobs:
        response = patch(portal.member, program, summary="고침", import_job_id=job_id)
        assert_invalid(response, import_job_id=NO_IMPORT)
    assert portal.member.get(f"{PROGRAMS}/{program['id']}").json() == program
    # 관리자는 본인이 다시 정리한 작업만 쓴다.
    response = patch(
        portal.admin,
        program,
        summary="고침",
        import_job_id=jobs[-2],
        confirm_private_source=True,
    )
    assert response.status_code == 200


def test_order_of_conflicts(portal: Portal) -> None:
    create(portal, github_url=OTHER_URL)
    program = add_program(portal)
    values = {"visibility": "public", "github_url": OTHER_URL}
    stale = program | {"updated_at": utcnow().isoformat()}
    response = patch(portal.member, stale, **values)
    assert response.json()["error"]["code"] == "EDIT_CONFLICT"
    response = patch(portal.member, program, **values)
    assert response.json()["error"]["code"] == "DUPLICATE_GITHUB_URL"
    assert_needs_confirm(patch(portal.member, program, **values, confirm_duplicate=True))
    confirmed = {"confirm_duplicate": True, "confirm_private_source": True}
    assert patch(portal.member, program, **values, **confirmed).status_code == 200

    # 등록도 같다.
    values = {"visibility": "public", "github_url": URL, "import_job_id": draft_job(portal)}
    add_program(portal)
    response = create(portal, **values)
    assert response.json()["error"]["code"] == "DUPLICATE_GITHUB_URL"
    assert_needs_confirm(create(portal, **values, confirm_duplicate=True))


def test_confirmation_must_be_a_boolean(portal: Portal) -> None:
    response = create(portal, confirm_private_source=None)
    assert_invalid(response, confirm_private_source="입력값이 올바르지 않습니다.")
