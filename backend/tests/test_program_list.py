"""프로그램 목록과 분류 목록 (2단계 API 계약 2.1, 3.2, 4.6, 7.1)."""

import unicodedata
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, select

from app.models import Category, Program, ProgramTag, Tag, User, UserStatus
from tests.test_app import assert_error
from tests.test_login import COOKIE, SessionFactory, add_user
from tests.test_program_access import (
    PROGRAMS,
    READ_TABLE,
    VISIBILITIES,
    World,
    add_program,
    client_for,
    world,
)
from tests.test_programs import add_category, add_file

__all__ = ["world"]

NOW = datetime(2026, 12, 25, 10, tzinfo=UTC)


@pytest.fixture
def owner_id(session_factory: SessionFactory) -> uuid.UUID:
    return add_user(session_factory)


@pytest.fixture
def visitor(client: TestClient) -> TestClient:
    return client


def listed(client: TestClient, **params: Any) -> Any:
    response = client.get(PROGRAMS, params=params)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body.keys() == {"items", "total", "page", "size"}
    return body


def names(client: TestClient, **params: Any) -> list[str]:
    """한 쪽에 모두 들어올 때의 이름. `total`도 함께 확인한다."""
    body = listed(client, **params)
    assert body["total"] == len(body["items"])
    return [item["name"] for item in body["items"]]


def add_tags(session_factory: SessionFactory, program_id: uuid.UUID, *tags: str) -> None:
    with session_factory.begin() as session:
        for name in tags:
            tag = session.scalar(select(Tag).where(Tag.name == name)) or Tag(name=name)
            session.add(tag)
            session.flush()
            session.add(ProgramTag(program_id=program_id, tag_id=tag.id))


# --- 권한 표 (계약 2.1) ---


@pytest.mark.parametrize(("owner_status", "who", "expected"), READ_TABLE)
def test_read_table(world: World, owner_status: UserStatus, who: str, expected: set[str]) -> None:
    factory = world.session_factory
    category_id = add_category(factory)
    for visibility, program_id in world.programs.items():
        # 볼 수 없는 프로그램에만 있는 태그도 있게 한다.
        add_tags(factory, program_id, "공통", f"{visibility} 태그")
        with factory.begin() as session:
            program = session.get_one(Program, program_id)
            program.name = f"{visibility} 이름"
            program.summary = f"{visibility} 소개"
            program.category_id = category_id
    if owner_status == "suspended":
        world.suspend_owner()
    client = world.client(who)

    # 어떤 조건으로 찾아도 보이는 것과 전체 수가 같다.
    everything: list[dict[str, Any]] = [
        {},
        {"q": "이름"},
        {"q": "소개"},
        {"type": "local"},
        {"status": "operating"},
        {"category_id": category_id},
        {"tag": "공통"},
        {"owner_id": world.users["owner"]},
        {"sort": "name"},
    ]
    for params in everything:
        body = listed(client, **params)
        assert {item["visibility"] for item in body["items"]} == expected, params
        assert body["total"] == len(body["items"]) == len(expected), params
        for item in body["items"]:
            assert item["can_edit"] is (who in ("owner", "admin"))
            assert item["owner"]["suspended"] is (owner_status == "suspended")
            assert item["tags"] == sorted(["공통", f"{item['visibility']} 태그"])
        # 쪽을 나누거나 마지막 쪽을 넘겨도 볼 수 없는 프로그램의 수가 섞이지 않는다.
        assert listed(client, **params, size=1)["total"] == len(expected)
        assert listed(client, **params, page=9)["total"] == len(expected)

    unknown = client.get(PROGRAMS, params={"q": "없는 이름"}).text
    for visibility in VISIBILITIES:
        found = [f"{visibility} 이름"] if visibility in expected else []
        assert names(client, q=f"{visibility} 이름") == found
        assert names(client, q=f"{visibility} 소개") == found
        assert names(client, tag=f"{visibility} 태그") == found
        if not found:
            assert client.get(PROGRAMS, params={"q": f"{visibility} 이름"}).text == unknown
            assert client.get(PROGRAMS, params={"tag": f"{visibility} 태그"}).text == unknown
            assert visibility not in client.get(PROGRAMS).text


def test_owner_filter_stays_inside_what_is_visible(world: World) -> None:
    other_id = world.users["other"]
    assert other_id
    add_program(world.session_factory, other_id, name="남의 것", visibility="private")
    assert names(world.client("owner"), owner_id=other_id) == []
    assert names(world.client("other"), owner_id=other_id) == ["남의 것"]
    assert names(world.client("admin"), owner_id=other_id) == ["남의 것"]
    assert names(world.client("admin"), owner_id=uuid.uuid7()) == []


def test_bad_cookie_reads_as_visitor(world: World) -> None:
    client = world.client("owner")
    client.cookies.clear()
    client.cookies.set(COOKIE, "wrong")
    assert {item["visibility"] for item in listed(client)["items"]} == {"public"}


# --- 형식 ---


def test_item_shape(
    app: FastAPI, client: TestClient, session_factory: SessionFactory, owner_id: uuid.UUID
) -> None:
    category_id = add_category(session_factory)
    full = add_program(
        session_factory,
        owner_id,
        category_id=category_id,
        updated_at=NOW,
        version="1.0",
        github_url="https://github.com/a/b",
    )
    add_tags(session_factory, full, "정리", "사진")
    add_program(session_factory, owner_id, name="빈 것", updated_at=NOW - timedelta(days=1))
    for kind in ("icon", "screenshot", "screenshot", "installer"):
        add_file(session_factory, str(full), kind)
    with session_factory() as session:
        owner_name = session.get_one(User, owner_id).name

    with client_for(app, session_factory, owner_id) as owner:
        body = listed(owner)
        detail = owner.get(f"{PROGRAMS}/{full}").json()
    assert (body["total"], body["page"], body["size"]) == (2, 1, 24)
    first, second = body["items"]  # 파일이 많아도 한 번만 나온다.
    assert first == {
        "id": str(full),
        "name": "MyTool",
        "type": "local",
        "summary": "사진 정리",
        "status": "operating",
        "visibility": "private",
        "owner": {"name": owner_name, "suspended": False},
        "category": {"id": str(category_id), "name": "유틸리티"},
        "tags": ["사진", "정리"],
        "icon_id": detail["icon"]["id"],
        "alerts": {"repository_changed": False, "site_down": False},
        "can_edit": True,
        "is_favorite": False,
        "stats": {"view_count": 0, "download_count": 0, "favorite_count": 0},
        "updated_at": "2026-12-25T10:00:00.000Z",
    }
    assert (second["category"], second["tags"], second["icon_id"]) == (None, [], None)


# --- 검색과 필터 ---


@pytest.fixture
def add(session_factory: SessionFactory, owner_id: uuid.UUID) -> Any:
    def add(name: str, *tags: str, **values: Any) -> uuid.UUID:
        program_id = add_program(
            session_factory, owner_id, **({"name": name, "visibility": "public"} | values)
        )
        add_tags(session_factory, program_id, *tags)
        return program_id

    return add


@pytest.mark.parametrize(
    ("q", "found"),
    [
        ("%", ["100% 정리"]),
        ("_", ["my_tool"]),
        ("y_t", ["my_tool"]),
        ("\\", ["C:\\dir"]),
        ("/", ["a/b"]),
        ("/%", []),
        ("'", ["it's"]),
        ("MY_TOOL", ["my_tool"]),
        ("  my_tool  ", ["my_tool"]),
        (unicodedata.normalize("NFD", "정리"), ["100% 정리"]),
        ("ㅈ", []),
        ("\u200b", []),
        ("%%", []),
        ("없음", []),
    ],
)
def test_search_is_literal(visitor: TestClient, add: Any, q: str, found: list[str]) -> None:
    for name in ("100% 정리", "my_tool", "myXtool", "C:\\dir", "a/b", "it's"):
        add(name, summary="도구")
    assert names(visitor, q=q) == found


def test_search_covers_name_and_summary_only(visitor: TestClient, add: Any) -> None:
    add("찾기 이름", "태그")
    add("둘째", summary="찾기 소개", description="본문")
    assert names(visitor, q="찾기", sort="name") == ["둘째", "찾기 이름"]
    assert names(visitor, q="본문") == names(visitor, q="태그") == []
    assert len(names(visitor, q="")) == len(names(visitor, q="   ")) == 2


def test_filters_are_combined(
    visitor: TestClient, add: Any, session_factory: SessionFactory
) -> None:
    tools, games = add_category(session_factory, "도구"), add_category(session_factory, "게임")
    match = {"type": "app", "status": "developing", "category_id": tools}
    add("맞음", "React", "사진", **match)
    add("종류", "React", "사진", **match | {"type": "local"})
    add("상태", "React", "사진", **match | {"status": "stopped"})
    add("분류", "React", "사진", **match | {"category_id": games})
    add("태그", "React", **match)
    add("소개", "React", "사진", **match, summary="다른 것")

    tags = ["react", "사진"]  # 태그는 대소문자를 구분하지 않는다.
    assert names(visitor, **match, tag=tags, q="사진 정리") == ["맞음"]
    assert "종류" in names(visitor, status="developing", category_id=tools, tag=tags, q="사진 정리")
    assert "상태" in names(visitor, type="app", category_id=tools, tag=tags, q="사진 정리")
    assert "분류" in names(visitor, type="app", status="developing", tag=tags, q="사진 정리")
    assert "태그" in names(visitor, **match, tag="react", q="사진 정리")
    assert "소개" in names(visitor, **match, tag=tags)
    assert names(visitor, category_id=uuid.uuid7()) == []


def test_tag_filter_matches_whole_names(visitor: TestClient, add: Any) -> None:
    add("씨플플", "C++", "C")
    add("씨샵", "C#")
    assert names(visitor, tag="c") == names(visitor, tag="c++") == ["씨플플"]
    assert names(visitor, tag=["C", "C#"]) == []
    assert names(visitor, tag="C%") == names(visitor, tag="없음") == []
    # DB가 같은 이름으로 보는 전각 문자를 함께 보내도 태그 하나로 맞는다.
    assert names(visitor, tag=["C", "Ｃ"]) == ["씨플플"]
    assert names(visitor, tag=["C"] * 11) == ["씨플플"]
    assert names(visitor, tag=[f"t{n}" for n in range(10)]) == []


@pytest.mark.parametrize(
    ("params", "message"),
    [
        ({"q": "가" * 101}, "100자까지 입력할 수 있습니다."),
        ({"type": "abc"}, None),
        ({"type": ""}, None),
        ({"status": "deleted"}, None),
        ({"category_id": "abc"}, None),
        ({"owner_id": "abc"}, None),
        ({"sort": "id"}, None),
        ({"page": 0}, None),
        ({"size": 0}, None),
        ({"size": 101}, None),
        ({"tag": "가" * 31}, "30자까지 입력할 수 있습니다."),
        ({"tag": ""}, "빈 항목은 넣을 수 없습니다."),
        ({"tag": [f"t{n}" for n in range(11)]}, "태그는 10개까지 넣을 수 있습니다."),
    ],
)
def test_invalid_query(visitor: TestClient, params: dict[str, Any], message: str | None) -> None:
    (name,) = params
    fields = {name: message or "입력값이 올바르지 않습니다."}
    assert_error(visitor.get(PROGRAMS, params=params), 422, "VALIDATION_ERROR", fields)


def test_limits_and_unknown_query_are_accepted(visitor: TestClient, add: Any) -> None:
    add("하나")
    assert names(visitor, q="가" * 100) == []
    assert names(visitor, visibility="private", size=100) == ["하나"]


# --- 정렬과 쪽 ---


def test_sort(visitor: TestClient, add: Any) -> None:
    for days, name in enumerate(("나무", "apple", "가방", "Banana")):
        add(name, updated_at=NOW - timedelta(days=days))
    assert names(visitor) == names(visitor, sort="updated") == ["나무", "apple", "가방", "Banana"]
    assert names(visitor, sort="name") == ["apple", "Banana", "가방", "나무"]


@pytest.mark.parametrize("sort", ["updated", "name"])
def test_ties_are_paged_without_overlap(visitor: TestClient, add: Any, sort: str) -> None:
    # 이름은 대소문자만 달라 DB가 같다고 본다. 순서는 ID가 정한다.
    ids = [str(add(name, updated_at=NOW)) for name in ("Tool", "tool", "TOOL", "tooL", "tOOl")]
    pages = [listed(visitor, sort=sort, page=page, size=2) for page in range(1, 5)]
    assert [len(page["items"]) for page in pages] == [2, 2, 1, 0]
    assert {page["total"] for page in pages} == {5}
    assert [item["id"] for page in pages for item in page["items"]] == ids


def test_page_far_beyond_the_end(visitor: TestClient, add: Any) -> None:
    add("하나")
    body = listed(visitor, page=10**30)
    assert (body["items"], body["total"]) == ([], 1)


# --- 조회 수 ---


def test_query_count_does_not_grow(
    app: FastAPI, client: TestClient, session_factory: SessionFactory, owner_id: uuid.UUID, add: Any
) -> None:
    category_id = add_category(session_factory)
    statements: list[str] = []

    def record(*args: Any) -> None:
        statements.append(args[2])

    def count() -> int:
        statements.clear()
        assert listed(owner, tag="공통", q="도구")["total"] == len(owner_programs)
        return len(statements)

    owner_programs = [add("도구", "공통", category_id=category_id)]
    engine = app.state.session_factory.kw["bind"]
    assert isinstance(engine, Engine)
    with client_for(app, session_factory, owner_id) as owner:
        listed(owner)  # 첫 연결에서만 나가는 조회를 뺀다.
        event.listen(engine, "before_cursor_execute", record)
        try:
            one = count()
            for n in range(10):
                owner_programs.append(add("도구", "공통", f"t{n}", category_id=category_id))
                add_file(session_factory, str(owner_programs[-1]), "icon")
            assert count() == one
        finally:
            event.remove(engine, "before_cursor_execute", record)
    assert "description" not in "".join(statements)


# --- 분류 목록 ---


def test_categories(visitor: TestClient, session_factory: SessionFactory) -> None:
    assert visitor.get("/api/categories").json() == {"items": []}
    with session_factory.begin() as session:
        for name, order in (("나", 1), ("라", 0), ("가", 1)):
            session.add(Category(name=name, sort_order=order))
    response = visitor.get("/api/categories")
    assert (response.status_code, response.headers["cache-control"]) == (200, "no-store")
    items = response.json()["items"]
    assert [(item["name"], item["sort_order"]) for item in items] == [
        ("라", 0),
        ("가", 1),
        ("나", 1),
    ]
    assert all(item.keys() == {"id", "name", "sort_order"} for item in items)
