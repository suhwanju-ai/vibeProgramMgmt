"""프로그램별 의견과 개선 요청 (5단계 API 계약 2장, 4장, 이슈 #29)."""

import unicodedata
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import delete, event, func, select

import app.services.feedback as service
from app.db import run_transaction
from app.logs import configure_logging
from app.models import Feedback, Program, User, UserStatus
from app.security import RateLimiter
from tests.test_app import assert_error, read_logs
from tests.test_files import client_raising_off
from tests.test_login import set_values
from tests.test_program_access import (
    PROGRAMS,
    READ_TABLE,
    World,
    add_program,
    without_request_id,
    world,
)
from tests.test_programs import wait_for_lock

__all__ = ["world"]

FEEDBACK = "/api/feedback"
NOW = datetime(2026, 12, 31, 10, tzinfo=UTC)
GOOD = {"kind": "improvement", "body": "폴더 이름 형식을 고르고 싶습니다."}
TOO_LONG = "2,000자까지 입력할 수 있습니다."
EMPTY_PAGE = {"items": [], "total": 0, "page": 1, "size": 24}


def user_id(world: World, who: str) -> uuid.UUID:
    id = world.users[who]
    assert id
    return id


def add(world: World, who: str = "other", program: str = "public", **values: Any) -> uuid.UUID:
    """API를 거치지 않고 저장한다."""
    row = Feedback(
        id=uuid.uuid7(),
        program_id=world.programs[program],  # type: ignore[index]
        author_id=user_id(world, who),
        **({"kind": "opinion", "body": "좋아요", "created_at": NOW, "updated_at": NOW} | values),
    )
    with world.session_factory.begin() as session:
        session.add(row)
    return row.id


def load(world: World, id: uuid.UUID) -> Feedback | None:
    with world.session_factory() as session:
        return session.get(Feedback, id)


def count(world: World) -> int:
    with world.session_factory() as session:
        return session.scalar(select(func.count()).select_from(Feedback)) or 0


def change(world: World, model: Any, id: Any, **values: Any) -> None:
    with world.session_factory.begin() as session:
        for name, value in values.items():
            setattr(session.get_one(model, id), name, value)


def send(client: Any, program_id: Any, **values: Any) -> Any:
    return client.post(f"{PROGRAMS}/{program_id}/feedback", json=GOOD | values)


def listed(client: Any, **params: Any) -> Any:
    response = client.get(FEEDBACK, params=params)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def ids(client: Any, **params: Any) -> list[str]:
    body = listed(client, **params)
    assert body["total"] == len(body["items"])
    return [item["id"] for item in body["items"]]


# --- 남기기 ---


def test_create(world: World) -> None:
    response = send(world.client("other"), world.programs["public"])
    assert response.status_code == 201
    body = response.json()
    with world.session_factory() as session:
        [row] = session.scalars(select(Feedback)).all()
        author = session.get_one(User, user_id(world, "other"))
    assert row.author_id == author.id
    assert body.pop("created_at") == body.pop("updated_at")
    assert body == {
        "id": str(row.id),
        "program": {"id": str(world.programs["public"]), "name": "MyTool"},
        "kind": "improvement",
        "body": GOOD["body"],
        "status": "open",
        "reply": None,
        "author": {"name": author.name},
        "is_author": True,
        "can_respond": False,
        "can_delete": True,
    }


@pytest.mark.parametrize(("owner_status", "who", "expected"), READ_TABLE)
def test_who_can_send(world: World, owner_status: UserStatus, who: str, expected: set[str]) -> None:
    """볼 수 없는 프로그램은 없는 프로그램과 응답이 같고 아무것도 남지 않는다."""
    if owner_status == "suspended":
        world.suspend_owner()
    client = world.client(who)
    unknown = send(client, uuid.uuid7())
    for visibility, program_id in world.programs.items():
        before = count(world)
        response = send(client, program_id)
        # 권한이 없으면 입력 오류보다 먼저 답한다.
        invalid = send(client, program_id, kind="x")
        if who == "visitor":
            assert_error(response, 401, "UNAUTHENTICATED", {})
            assert_error(invalid, 401, "UNAUTHENTICATED", {})
        elif visibility in expected:
            assert (response.status_code, invalid.status_code) == (201, 422)
            assert response.json()["can_respond"] is (who in ("owner", "admin"))
            continue
        else:
            assert_error(response, 404, "NOT_FOUND", {})
            assert without_request_id(response) == without_request_id(unknown)
            assert without_request_id(invalid) == without_request_id(unknown)
        assert count(world) == before


KIND = "의견과 개선 요청 중 하나를 골라 주세요."
BLANK = "내용을 입력해 주세요."


@pytest.mark.parametrize(
    ("values", "fields"),
    [
        ({"kind": None}, {"kind": KIND}),
        ({"kind": ""}, {"kind": KIND}),
        ({"kind": "bug"}, {"kind": KIND}),
        ({"kind": ["opinion"]}, {"kind": KIND}),
        ({"body": None}, {"body": BLANK}),
        ({"body": ""}, {"body": BLANK}),
        ({"body": " \r\n\t\u200b\u3164"}, {"body": BLANK}),
        ({"body": "가" * 2001}, {"body": TOO_LONG}),
        ({"body": 1}, {"body": "입력값이 올바르지 않습니다."}),
        ({"kind": "", "body": ""}, {"kind": KIND, "body": BLANK}),
        ({"status": "done"}, {"status": "허용되지 않는 항목입니다."}),
        ({"reply": "답"}, {"reply": "허용되지 않는 항목입니다."}),
    ],
)
def test_invalid_feedback(world: World, values: Any, fields: dict[str, str]) -> None:
    response = send(world.client("other"), world.programs["public"], **values)
    assert_error(response, 422, "VALIDATION_ERROR", fields)
    assert count(world) == 0


# 보낸 글, 저장되는 글 (계약 4.2, 4.4)
TEXTS = [
    ("  앞뒤 공백 \n", "앞뒤 공백"),
    ("하나\r\n둘\r셋\n\n넷", "하나\n둘\n셋\n\n넷"),
    (unicodedata.normalize("NFD", "한글"), "한글"),
    ("<script>alert(1)</script> **굵게** &amp;", "<script>alert(1)</script> **굵게** &amp;"),
    ("가" * 2000, "가" * 2000),
    ("😀" * 2000, "😀" * 2000),
    # 줄바꿈은 한 글자로 센다.
    ("가" + "\r\n" * 1998 + "나", "가" + "\n" * 1998 + "나"),
]


@pytest.mark.parametrize(("sent", "stored"), TEXTS)
def test_text_is_kept_as_written(world: World, sent: str, stored: str) -> None:
    created = send(world.client("other"), world.programs["public"], body=sent)
    assert (created.status_code, created.json()["body"]) == (201, stored)
    url = f"{FEEDBACK}/{created.json()['id']}"
    replied = world.client("owner").patch(url, json={"reply": sent})
    assert (replied.status_code, replied.json()["reply"]) == (200, stored)
    [item] = listed(world.client("other"), box="sent")["items"]
    assert (item["body"], item["reply"]) == (stored, stored)


def test_ten_an_hour_per_member(world: World) -> None:
    class Clock:
        now = 1000.0

        def __call__(self) -> float:
            return self.now

    clock = Clock()
    world.app.state.rate_limiter = RateLimiter(clock)
    client, program_id = world.client("other"), world.programs["public"]
    # 저장하지 못한 요청은 세지 않는다.
    assert send(client, program_id, body="").status_code == 422
    assert send(client, world.programs["private"]).status_code == 404
    for _ in range(10):
        assert send(client, program_id).status_code == 201
    response = send(client, world.programs["members"])  # 프로그램을 바꿔도 합쳐서 센다.
    assert_error(response, 429, "RATE_LIMITED", {})
    assert response.headers["retry-after"] == "3600"
    assert count(world) == 10
    assert send(world.client("owner"), program_id).status_code == 201
    clock.now += 3600
    assert send(client, program_id).status_code == 201


# --- 보기 ---


@pytest.mark.parametrize("author", ["other", "owner", "admin"])
@pytest.mark.parametrize(("owner_status", "who", "expected"), READ_TABLE)
def test_who_can_read(
    world: World, owner_status: UserStatus, who: str, expected: set[str], author: str
) -> None:
    """작성자, 소유자, 관리자만 보고, 작성자도 볼 수 없는 프로그램의 것은 보지 못한다."""
    rows = {name: add(world, author, name) for name in world.programs}
    if owner_status == "suspended":
        world.suspend_owner()
    client = world.client(who)
    if who == "visitor":
        for box in ("received", "sent", "all"):
            response = client.get(FEEDBACK, params={"box": box})
            assert_error(response, 401, "UNAUTHENTICATED", {})
        return

    visible = {str(id) for name, id in rows.items() if name in expected}
    sent = visible if who == author else set()
    assert set(ids(client, box="sent")) == sent
    assert set(ids(client)) == set(ids(client, box="received"))
    assert set(ids(client, box="received")) == (visible if who == "owner" else set())
    if who == "admin":
        assert set(ids(client, box="all")) == visible
    else:
        assert_error(client.get(FEEDBACK, params={"box": "all"}), 403, "FORBIDDEN", {})
    for item in listed(client, box="all" if who == "admin" else "sent")["items"]:
        assert item["is_author"] is (who == author)
        assert item["can_delete"] is (who in (author, "admin"))
        assert item["can_respond"] is (who in ("owner", "admin"))
        assert item["author"].keys() == {"name"}
        assert item["program"].keys() == {"id", "name"}

    # 남의 의견과 볼 수 없는 프로그램의 의견은 없는 의견과 같다.
    url = f"{FEEDBACK}/{{}}"
    unknown = client.patch(url.format(uuid.uuid7()), json={})
    assert_error(unknown, 404, "NOT_FOUND", {})
    for name, id in rows.items():
        seen = name in expected and who in (author, "owner", "admin")
        responses = [client.patch(url.format(id), json={"status": "x"})]
        if not seen:
            responses.append(client.delete(url.format(id)))
            for response in responses:
                assert without_request_id(response) == without_request_id(unknown)
        else:
            status = 422 if who in ("owner", "admin") else 403
            assert responses[0].status_code == status
    assert count(world) == 3


def test_hidden_feedback_disappears_and_comes_back(world: World) -> None:
    client, program_id = world.client("other"), world.programs["public"]
    id = add(world)
    url = f"{FEEDBACK}/{id}"
    owner = world.client("owner")

    def assert_seen(seen: bool) -> None:
        expected = [str(id)] if seen else []
        assert ids(client, box="sent") == expected
        assert ids(client, box="sent", program_id=program_id) == expected
        assert client.patch(url, json={}).status_code == (403 if seen else 404)
        if not seen:
            assert_error(client.delete(url), 404, "NOT_FOUND", {})
        assert ids(world.client("admin"), box="all") == [str(id)]

    assert_seen(True)
    change(world, Program, program_id, visibility="private")
    assert_seen(False)
    assert ids(owner) == [str(id)]
    change(world, Program, program_id, visibility="members")
    assert_seen(True)
    change(world, User, user_id(world, "owner"), status="suspended")
    assert_seen(False)
    change(world, User, user_id(world, "owner"), status="active")
    assert_seen(True)


def test_feedback_of_a_suspended_author_stays(world: World) -> None:
    id = add(world)
    change(world, User, user_id(world, "other"), status="suspended")
    assert ids(world.client("owner")) == [str(id)]
    assert ids(world.client("admin"), box="all") == [str(id)]


def test_filters_and_pages(world: World) -> None:
    client = world.client("owner")
    first = add(world, kind="improvement")
    second = add(world, status="done")
    latest = add(world, program="members", created_at=NOW + timedelta(seconds=1))
    oldest = add(world, created_at=NOW - timedelta(seconds=1), updated_at=NOW + timedelta(days=1))
    # 같은 때에 쓴 것은 ID 역순이고, 답한 때는 순서와 관계없다.
    order = [str(id) for id in (latest, second, first, oldest)]
    assert ids(client) == order
    pages = [listed(client, page=page, size=3) for page in (1, 2, 3)]
    assert [[item["id"] for item in page["items"]] for page in pages] == [order[:3], order[3:], []]
    assert {(page["total"], page["size"]) for page in pages} == {(4, 3)}

    assert ids(client, status="done") == [str(second)]
    assert ids(client, kind="improvement") == [str(first)]
    assert ids(client, status="done", kind="improvement") == []
    assert ids(client, program_id=world.programs["members"]) == [str(latest)]
    assert listed(client, status="open", size=1)["total"] == 3
    # 남의 프로그램, 볼 수 없는 프로그램, 없는 프로그램은 똑같이 빈 목록이다.
    other = world.client("other")
    for program_id in (*world.programs.values(), uuid.uuid7()):
        assert listed(other, program_id=program_id) == EMPTY_PAGE
    assert listed(other, box="sent", program_id=world.programs["private"]) == EMPTY_PAGE


def test_invalid_queries(world: World) -> None:
    client = world.client("other")
    for name, value in (
        ("box", "mine"),
        ("status", "x"),
        ("kind", "x"),
        ("program_id", "x"),
        ("page", "0"),
        ("size", "101"),
    ):
        response = client.get(FEEDBACK, params={name: value})
        assert_error(response, 422, "VALIDATION_ERROR", {name: "입력값이 올바르지 않습니다."})
    # 권한을 입력값보다 먼저 본다.
    response = client.get(FEEDBACK, params={"box": "all", "page": 0})
    assert_error(response, 403, "FORBIDDEN", {})


# --- 상태와 답변 ---


@pytest.mark.parametrize("who", ["owner", "admin"])
def test_respond(world: World, who: str) -> None:
    client, id = world.client(who), add(world)
    author, url = world.client("other"), f"{FEEDBACK}/{id}"
    last = NOW

    def patch(**body: Any) -> tuple[str, str | None]:
        """바뀐 뒤의 상태와 답변. 작성자에게도 똑같이 보여야 한다."""
        response = client.patch(url, json=body)
        assert response.status_code == 200, response.text
        [seen] = listed(author, box="sent")["items"]
        for name in ("status", "reply", "updated_at", "created_at"):
            assert response.json()[name] == seen[name]
        return seen["status"], seen["reply"]

    def assert_time_moved(moved: bool) -> None:
        nonlocal last
        row = load(world, id)
        assert row and row.created_at == NOW
        assert (row.updated_at > last) is moved
        last = row.updated_at

    assert patch(status="in_progress") == ("in_progress", None)
    assert_time_moved(True)
    assert patch(reply="Next") == ("in_progress", "Next")
    assert_time_moved(True)
    assert patch(reply="next") == ("in_progress", "next")  # 대소문자만 바꿔도 바뀐 것이다.
    assert_time_moved(True)
    assert patch(status="done") == ("done", "next")
    assert_time_moved(True)
    for same in (
        {},
        {"status": "done"},
        {"reply": " next\r\n"},
        {"status": "done", "reply": "next"},
    ):
        assert patch(**same) == ("done", "next")
        assert_time_moved(False)
    assert patch(status="open", reply="둘 다") == ("open", "둘 다")
    for blank in (None, "", " \r\n\t", "\u200b\u3164"):
        patch(reply="지울 답변")
        assert patch(reply=blank) == ("open", None)
    assert_time_moved(True)
    assert patch(status="declined") == ("declined", None)


STATUS = "상태를 골라 주세요."


@pytest.mark.parametrize(
    ("values", "fields"),
    [
        ({"status": None}, {"status": STATUS}),
        ({"status": ""}, {"status": STATUS}),
        ({"status": "closed"}, {"status": STATUS}),
        ({"reply": "가" * 2001}, {"reply": TOO_LONG}),
        ({"reply": 1}, {"reply": "입력값이 올바르지 않습니다."}),
        ({"body": "고침"}, {"body": "허용되지 않는 항목입니다."}),
        ({"kind": "opinion"}, {"kind": "허용되지 않는 항목입니다."}),
    ],
)
def test_invalid_response(world: World, values: Any, fields: dict[str, str]) -> None:
    id = add(world, reply="그대로")
    response = world.client("owner").patch(f"{FEEDBACK}/{id}", json={"status": "done"} | values)
    assert_error(response, 422, "VALIDATION_ERROR", fields)
    row = load(world, id)
    assert row and (row.status, row.reply, row.updated_at) == ("open", "그대로", NOW)


def test_author_cannot_respond(world: World) -> None:
    id = add(world)
    for body in ({"status": "done"}, {"reply": "답"}, {"status": "x"}, {}):
        response = world.client("other").patch(f"{FEEDBACK}/{id}", json=body)
        assert_error(response, 403, "FORBIDDEN", {})
    row = load(world, id)
    assert row and (row.status, row.reply) == ("open", None)


def test_simultaneous_changes_keep_each_other(world: World) -> None:
    """상태를 바꾸는 동안 다른 사람이 쓴 답변이 사라지지 않는다."""
    id = add(world)
    with ThreadPoolExecutor(1) as pool, world.session_factory() as first:
        first.get_one(Feedback, id).reply = "먼저 쓴 답변"
        first.flush()
        client = world.client("owner")
        second = pool.submit(client.patch, f"{FEEDBACK}/{id}", json={"status": "done"})
        wait_for_lock(world.session_factory)
        first.commit()
        body = second.result().json()
    assert (body["status"], body["reply"]) == ("done", "먼저 쓴 답변")
    row = load(world, id)
    assert row and (row.status, row.reply) == ("done", "먼저 쓴 답변")


def test_responding_does_not_wait_for_a_program_edit(world: World) -> None:
    id = add(world)
    with world.session_factory() as session:
        session.scalars(select(Program).with_for_update()).all()
        response = world.client("owner").patch(f"{FEEDBACK}/{id}", json={"status": "done"})
        assert response.status_code == 200


# --- 삭제 ---


@pytest.mark.parametrize(
    ("author", "who", "status"),
    [
        ("other", "other", 204),
        ("other", "admin", 204),
        ("other", "owner", 403),
        ("admin", "owner", 403),
        ("admin", "other", 404),
        ("owner", "owner", 204),
        ("other", "visitor", 401),
    ],
)
def test_delete(world: World, author: str, who: str, status: int) -> None:
    id = add(world, author, status="done", reply="반영했습니다.")
    client, url = world.client(who), f"{FEEDBACK}/{id}"
    response = client.delete(url)
    if status == 204:
        assert (response.status_code, response.content, count(world)) == (204, b"", 0)
        assert_error(client.delete(url), 404, "NOT_FOUND", {})
    else:
        codes = {401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND"}
        assert_error(response, status, codes[status], {})
        assert count(world) == 1


def test_deleting_a_program_removes_its_feedback(world: World) -> None:
    add(world, reply="답변")
    kept = add(world, program="members")
    owner = world.client("owner")
    assert owner.delete(f"{PROGRAMS}/{world.programs['public']}").status_code == 204
    assert ids(owner) == [str(kept)]
    assert count(world) == 1


def test_bad_ids_and_origin(world: World) -> None:
    client, id = world.client("admin"), add(world)
    for method, url in (
        ("POST", f"{PROGRAMS}/abc/feedback"),
        ("PATCH", f"{FEEDBACK}/abc"),
        ("DELETE", f"{FEEDBACK}/abc"),
    ):
        assert_error(client.request(method, url, json={}), 404, "NOT_FOUND", {})
        assert_error(
            world.client("visitor").request(method, url, json={}), 401, "UNAUTHENTICATED", {}
        )
    evil = {"Origin": "https://evil.example"}
    for method, url in (
        ("POST", f"{PROGRAMS}/{world.programs['public']}/feedback"),
        ("PATCH", f"{FEEDBACK}/{id}"),
        ("DELETE", f"{FEEDBACK}/{id}"),
    ):
        response = client.request(method, url, json=GOOD, headers=evil)
        assert_error(response, 403, "ORIGIN_MISMATCH", {})
    assert count(world) == 1


# --- 확인한 뒤에 바뀌는 경우 ---


@pytest.fixture
def meanwhile(monkeypatch: pytest.MonkeyPatch) -> Callable[[Callable[[], None]], None]:
    """쓰기 트랜잭션을 시작하기 바로 전에 다른 일이 끼어들게 한다."""

    def set_change(work_first: Callable[[], None]) -> None:
        def change_first(session: Any, work: Any) -> Any:
            work_first()
            return run_transaction(session, work)

        monkeypatch.setattr(service, "run_transaction", change_first)

    return set_change


def write(world: World, client: Any, method: str, id: uuid.UUID) -> Any:
    if method == "POST":
        return send(client, world.programs["public"])
    return client.request(method, f"{FEEDBACK}/{id}", json={"status": "done"})


@pytest.mark.parametrize("method", ["POST", "PATCH", "DELETE"])
def test_member_suspended_meanwhile(world: World, meanwhile: Any, method: str) -> None:
    id, client = add(world, "admin"), world.client("admin")
    meanwhile(lambda: set_values(world.session_factory, User, status="suspended"))
    assert_error(write(world, client, method, id), 401, "UNAUTHENTICATED", {})
    row = load(world, id)
    assert row and row.status == "open" and count(world) == 1


@pytest.mark.parametrize("method", ["POST", "DELETE"])
def test_program_hidden_meanwhile(world: World, meanwhile: Any, method: str) -> None:
    id, client = add(world), world.client("other")
    meanwhile(lambda: change(world, Program, world.programs["public"], visibility="private"))
    assert_error(write(world, client, method, id), 404, "NOT_FOUND", {})
    assert count(world) == 1


@pytest.mark.parametrize("method", ["PATCH", "DELETE"])
def test_feedback_deleted_while_changing_it(world: World, method: str) -> None:
    """볼 수 있는지 확인한 뒤에 지워져도 500이 아니라 404다."""
    id, client = add(world), world.client("admin")
    with ThreadPoolExecutor(1) as pool, world.session_factory() as other:
        other.execute(delete(Feedback).where(Feedback.id == id))
        waiting = pool.submit(write, world, client, method, id)
        wait_for_lock(world.session_factory)
        other.commit()
        assert_error(waiting.result(), 404, "NOT_FOUND", {})


def test_program_deleted_while_sending(world: World) -> None:
    client, program_id = world.client("other"), world.programs["public"]
    with ThreadPoolExecutor(1) as pool, world.session_factory() as other:
        other.execute(delete(Program).where(Program.id == program_id))
        sending = pool.submit(send, client, program_id)
        wait_for_lock(world.session_factory)
        other.commit()
        assert_error(sending.result(), 404, "NOT_FOUND", {})
    assert count(world) == 0


def test_text_is_not_logged(
    world: World, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """저장에 실패해도 본문과 답변이 로그에 남지 않고, 차지한 횟수는 돌려준다."""
    client = client_raising_off(world.client("owner"))
    id = add(world)
    with world.session_factory.begin() as session:  # 저장이 실패하게 한다.
        session.connection().exec_driver_sql(
            "ALTER TABLE feedback ADD CONSTRAINT ck_test CHECK (body <> '비밀 본문'"
            " AND (reply IS NULL OR reply <> '비밀 답변'))"
        )
    try:
        configure_logging()  # 로그가 지금의 표준 출력으로 나가게 한다.
        for _ in range(11):
            response = send(client, world.programs["public"], body="비밀 본문")
            assert_error(response, 500, "INTERNAL_ERROR", {})
        response = client.patch(f"{FEEDBACK}/{id}", json={"reply": "비밀 답변"})
        assert_error(response, 500, "INTERNAL_ERROR", {})
    finally:
        with world.session_factory.begin() as session:
            session.connection().exec_driver_sql("ALTER TABLE feedback DROP CONSTRAINT ck_test")
    logs = read_logs(capsys)
    assert any(line["message"] == "unhandled error" for line in logs)
    assert "비밀" not in str(logs)
    assert send(client, world.programs["public"]).status_code == 201


# --- 조회 수 ---


@pytest.mark.parametrize(
    ("who", "box"), [("owner", "received"), ("other", "sent"), ("admin", "all")]
)
def test_query_count_does_not_grow(world: World, app: FastAPI, who: str, box: str) -> None:
    client = world.client(who)
    statements: list[str] = []

    def record(*args: Any) -> None:
        statements.append(args[2])

    def queries() -> int:
        statements.clear()
        assert listed(client, box=box)["items"]
        return len(statements)

    add(world)
    listed(client, box=box)  # 첫 연결에서만 나가는 조회를 뺀다.
    engine = app.state.session_factory.kw["bind"]
    event.listen(engine, "before_cursor_execute", record)
    try:
        before = queries()
        for number in range(5):
            id = add_program(
                world.session_factory,
                user_id(world, "owner"),
                name=f"{number}",
                visibility="public",
            )
            with world.session_factory.begin() as session:
                session.add(
                    Feedback(
                        program_id=id, author_id=user_id(world, "other"), kind="opinion", body="글"
                    )
                )
        assert queries() == before
    finally:
        event.remove(engine, "before_cursor_execute", record)
