"""같은 GitHub 주소 안내 (2단계 API 계약 3.5, 4.4)."""

import re
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.models import Program, ProgramTag, Tag
from tests.test_app import assert_error
from tests.test_login import SessionFactory, add_user, set_values
from tests.test_program_access import PROGRAMS, READ_TABLE, World, add_program, world
from tests.test_programs import LOCAL, add_category, create, patch

__all__ = ["world"]

URL = "https://github.com/Example/my.tool"
MESSAGE = "같은 GitHub 주소로 등록한 프로그램이 있습니다."


def shown(response: Any) -> list[Any]:
    """오류의 모든 항목을 확인하고, 알려 준 프로그램을 준다."""
    assert response.status_code == 409, response.text
    assert response.headers["cache-control"] == "no-store"
    assert response.json().keys() == {"error"}
    error = response.json()["error"]
    assert error == {
        "code": "DUPLICATE_GITHUB_URL",
        "message": MESSAGE,
        "fields": {},
        "details": {"programs": error["details"]["programs"]},
        "request_id": error["request_id"],
    }
    programs = error["details"]["programs"]
    assert isinstance(programs, list)
    return programs


def ids(response: Any) -> list[str]:
    return [program["id"] for program in shown(response)]


def register(client: TestClient, **values: Any) -> Any:
    return client.post(PROGRAMS, json=LOCAL | {"github_url": URL} | values)


def shape(response: Any) -> Any:
    """요청마다 다른 값(ID, 시각)만 가린 응답"""
    text = re.sub(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", "ID", response.text)
    text = re.sub(r"\d{4}-\d\d-\d\dT[\d:.]+Z", "TIME", text)
    names = {name for name in response.headers if name != "x-request-id"}
    return response.status_code, text, names


def snapshot(session_factory: SessionFactory) -> Any:
    with session_factory() as session:
        return (
            [
                (p.id, p.summary, p.github_url, p.category_id, p.updated_at)
                for p in session.scalars(select(Program).order_by(Program.id))
            ],
            sorted(session.scalars(select(Tag.name))),
            session.scalar(select(func.count()).select_from(ProgramTag)),
        )


# --- 누가 무엇을 보는가 ---


@pytest.mark.parametrize("action", ["post", "patch"])
@pytest.mark.parametrize(
    ("owner_status", "who", "visible"), [row for row in READ_TABLE if row[1] != "visitor"]
)
def test_only_visible_programs_are_shown(
    world: World, action: str, owner_status: Any, who: str, visible: set[str]
) -> None:
    """계약 2.1의 표와 같아야 한다. 정지된 회원의 프로그램은 관리자만 본다."""
    set_values(world.session_factory, Program, github_url=URL)
    client = world.client(who)
    mine = create(client)
    if owner_status == "suspended":
        world.suspend_owner()

    def send(**values: Any) -> Any:
        if action == "post":
            return register(client, **values)
        return patch(client, mine, github_url=URL, **values)

    expected = {str(world.programs[visibility]) for visibility in visible}  # type: ignore[index]
    if expected:
        assert set(ids(send())) == expected
        response = send(confirm_duplicate=True)
    else:
        response = send()
    assert response.status_code == (201 if action == "post" else 200)
    assert response.json()["github_url"] == URL


@pytest.mark.parametrize("hidden", ["private", "suspended"])
def test_hidden_programs_change_nothing(world: World, hidden: str) -> None:
    """같은 주소가 볼 수 없는 프로그램에만 있을 때와 아예 없을 때의 응답이 같다."""
    owner_id = world.users["owner"]
    assert owner_id
    client = world.client("other")
    values = {"name": "숨긴 프로그램", "github_url": URL}
    if hidden == "suspended":
        world.suspend_owner()
        for visibility in ("public", "members"):
            add_program(world.session_factory, owner_id, visibility=visibility, **values)
    else:
        add_program(world.session_factory, owner_id, visibility="private", **values)

    free = "https://github.com/Example/no.tool"
    requests: list[Callable[[str, bool], Any]] = [
        lambda url, confirm: register(client, github_url=url, confirm_duplicate=confirm),
        lambda url, confirm: patch(
            client, create(client), github_url=url, confirm_duplicate=confirm
        ),
    ]
    for send in requests:
        for confirm in (False, True):
            taken, unused = send(URL, confirm), send(free, confirm)
            assert taken.status_code in (200, 201)
            assert shape(taken) == tuple(
                part.replace(free, URL) if isinstance(part, str) else part for part in shape(unused)
            )
            # 다음 요청에서는 본인 프로그램이 되므로 지운다.
            for response in (taken, unused):
                client.delete(f"{PROGRAMS}/{response.json()['id']}")


def test_hidden_programs_do_not_take_places_or_block(world: World) -> None:
    """볼 수 없는 프로그램이 5개 한도를 차지하거나, 그 행의 잠금 때문에 기다리게 하지 않는다."""
    owner_id = world.users["owner"]
    assert owner_id
    public = world.programs["public"]
    now = datetime.now(UTC)
    with world.session_factory.begin() as session:
        row = session.get_one(Program, public)
        row.github_url, row.updated_at = URL, now - timedelta(days=1)
    hidden = [
        add_program(world.session_factory, owner_id, visibility="private", github_url=URL)
        for _ in range(6)
    ]
    client = world.client("other")
    with world.session_factory.begin() as session:
        session.scalars(select(Program).where(Program.id.in_(hidden)).with_for_update()).all()
        assert ids(register(client)) == [str(public)]


# --- 응답 내용 ---


def test_details(world: World) -> None:
    """본인 프로그램도 알려 준다. 최근 수정순으로 5개까지이고 이메일은 없다."""
    owner_id = add_user(world.session_factory, "second@example.com", name="김철수")
    client = world.client("other")
    own = create(client, name="내 것", type="app", github_url=URL)
    start = datetime(2030, 1, 1, tzinfo=UTC)
    added = [
        add_program(
            world.session_factory,
            owner_id,
            name=f"P{n}",
            visibility="members",
            github_url=URL,
            updated_at=start + timedelta(days=n % 3),
        )
        for n in range(4)
    ]
    order = [added[2], added[1], added[0], added[3]]
    names = {id: f"P{n}" for n, id in enumerate(added)}
    assert shown(register(client)) == [
        {"id": str(id), "name": names[id], "type": "local", "owner": {"name": "김철수"}}
        for id in order
    ] + [{"id": own["id"], "name": "내 것", "type": "app", "owner": {"name": "홍길동"}}]

    newest = add_program(
        world.session_factory,
        owner_id,
        visibility="public",
        github_url=URL,
        updated_at=start + timedelta(days=9),
    )
    assert ids(register(client)) == [str(id) for id in [newest, *order]]


# --- 같은 주소인지 ---


@pytest.mark.parametrize(
    "url",
    [
        "https://github.com/example/MY.TOOL",
        " https://www.github.com/EXAMPLE/my.tool.git ",
        "HTTPS://GITHUB.com:443/example/my.tool/tree/main?tab=readme#top",
    ],
)
def test_same_address(world: World, url: str) -> None:
    client = world.client("other")
    program = create(client, github_url=URL)
    assert ids(register(client, github_url=url)) == [program["id"]]
    assert ids(patch(client, create(client), github_url=url)) == [program["id"]]


@pytest.mark.parametrize(
    "path",
    [
        "Example/mytool",
        "Example/my-tool",
        "Example/my_tool",
        "Example/my.tool2",
        "Exam-ple/my.tool",
    ],
)
def test_different_address(world: World, path: str) -> None:
    """DB의 정렬 규칙이 구두점을 무시하면 다른 저장소가 같다고 나온다."""
    client = world.client("other")
    create(client, github_url=URL)
    create(client, github_url=f"https://github.com/{path}")


def test_programs_without_url_do_not_match(world: World) -> None:
    client = world.client("other")
    for value in (None, ""):
        create(client, github_url=value)
        assert patch(client, create(client), github_url=value).status_code == 200


# --- 수정 ---


def test_patch_checks_only_a_changed_address(world: World) -> None:
    client = world.client("other")
    create(client, github_url=URL)
    program = create(client, github_url=URL, confirm_duplicate=True)
    # 보내지 않음, 같은 주소, 정리하면 같은 주소
    for values in ({}, {"github_url": URL}, {"github_url": f"{URL}.git"}):
        response = patch(client, program, summary=f"수정 {values}", **values)
        assert (response.status_code, response.json()["github_url"]) == (200, URL)
        program = response.json()
    # 대소문자만 바꾸면 묻지 않고 새 표기로 저장한다.
    response = patch(client, program, github_url=URL.lower())
    assert (response.status_code, response.json()["github_url"]) == (200, URL.lower())
    # 지웠다가 다시 넣으면 달라진 것이다.
    program = patch(client, response.json(), github_url=None).json()
    assert len(ids(patch(client, program, github_url=URL))) == 1


def test_admin_editing_sees_what_the_admin_can_see(world: World) -> None:
    """소유자가 아니라 요청한 사람을 기준으로 한다."""
    private = str(world.programs["private"])
    with world.session_factory.begin() as session:
        session.get_one(Program, world.programs["private"]).github_url = URL
    other = world.client("other")
    program = create(other)
    assert ids(patch(world.client("admin"), program, github_url=URL)) == [private]
    assert patch(other, program, github_url=URL).status_code == 200


# --- 다른 오류와의 순서, 저장하지 않음 ---


def test_order_of_errors(world: World) -> None:
    set_values(world.session_factory, Program, github_url=URL)
    taken = "https://github.com/example/taken"
    other = world.client("other")
    program = create(other, github_url=taken)
    # 모두 볼 수 있는 프로그램과 주소가 겹치는 요청이다.
    for visibility, status, code in (
        ("private", 404, "NOT_FOUND"),
        ("public", 403, "FORBIDDEN"),
    ):
        target = {"id": world.programs[visibility], "updated_at": program["updated_at"]}  # type: ignore[index]
        assert_error(patch(other, target, github_url=taken), status, code, {})
    assert_error(register(world.client("visitor")), 401, "UNAUTHENTICATED", {})

    no_url = {"website_url": "웹사이트는 접속 주소가 필요합니다."}
    no_category = {"category_id": "없는 분류입니다. 다시 골라 주세요."}
    for values, fields in (
        ({"name": ""}, {"name": "이름을 입력해 주세요."}),
        ({"type": "website"}, no_url),
        ({"category_id": str(uuid.uuid7())}, no_category),
    ):
        assert_error(register(other, **values), 422, "VALIDATION_ERROR", fields)
        response = patch(other, program, github_url=URL, **values)
        assert_error(response, 422, "VALIDATION_ERROR", fields)

    stale = program
    program = patch(other, program, summary="다른 탭").json()
    for confirm in (False, True):
        response = patch(other, stale, github_url=URL, confirm_duplicate=confirm)
        assert_error(response, 409, "EDIT_CONFLICT", {})
    shown(patch(other, program, github_url=URL))


def test_nothing_is_written_until_confirmed(world: World) -> None:
    factory = world.session_factory
    client = world.client("other")
    create(client, github_url=URL)
    program = create(client, tags=["사진"])
    category_id = str(add_category(factory))
    before = snapshot(factory)
    values = {"summary": "바꿈", "tags": ["새 태그"], "category_id": category_id}

    shown(register(client, **values))
    shown(patch(client, program, github_url=URL, **values))
    assert snapshot(factory) == before
    assert client.get(f"{PROGRAMS}/{program['id']}").json() == program

    # 같은 요청에 confirm_duplicate만 더하면 저장된다.
    confirmed = {"confirm_duplicate": True} | values
    for response in (
        register(client, **confirmed),
        patch(client, program, github_url=URL, **confirmed),
    ):
        assert response.status_code in (200, 201)
        body = response.json()
        assert (body["github_url"], body["summary"], body["tags"]) == (URL, "바꿈", ["새 태그"])
        assert body["category"] == {"id": category_id, "name": "유틸리티"}
        assert "confirm_duplicate" not in body
