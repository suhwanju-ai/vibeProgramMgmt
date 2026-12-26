"""내 프로그램 (2단계 API 계약 4.7, PRD P-7).

조건, 정렬, 쪽 나누기는 `GET /api/programs`와 같은 코드이며 `test_program_list.py`가 자세히 본다.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.test_app import assert_error
from tests.test_login import COOKIE
from tests.test_program_access import PROGRAMS, VISIBILITIES, World, add_program, world
from tests.test_program_list import add_tags
from tests.test_programs import add_category

__all__ = ["world"]

MY_PROGRAMS = "/api/me/programs"
NOW = datetime(2026, 12, 25, 10, tzinfo=UTC)


def listed(client: TestClient, **params: Any) -> Any:
    response = client.get(MY_PROGRAMS, params=params)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def names(client: TestClient, **params: Any) -> list[str]:
    """한 쪽에 모두 들어올 때의 이름. `total`도 함께 확인한다."""
    body = listed(client, **params)
    assert body["total"] == len(body["items"])
    return [item["name"] for item in body["items"]]


def add_for(world: World, who: str, name: str, **values: Any) -> uuid.UUID:
    user_id = world.users[who]
    assert user_id
    return add_program(world.session_factory, user_id, name=name, **values)


def test_only_my_programs_in_every_visibility(world: World) -> None:
    """남이 공개한 것은 나오지 않는다. 모든 것을 볼 수 있는 관리자도 본인 것만 나온다."""
    for who in ("other", "admin"):
        for visibility in VISIBILITIES:
            add_for(world, who, f"{who} {visibility}", visibility=visibility)

    owner = listed(world.client("owner"))
    assert {item["id"] for item in owner["items"]} == {str(id) for id in world.programs.values()}
    assert owner["total"] == len(VISIBILITIES)
    for who in ("other", "admin"):
        client = world.client(who)
        assert set(names(client)) == {f"{who} {visibility}" for visibility in VISIBILITIES}
        assert all(item["can_edit"] for item in listed(client)["items"])


def test_no_programs(world: World) -> None:
    expected = {"items": [], "total": 0, "page": 1, "size": 24}
    for who in ("other", "admin"):
        assert listed(world.client(who)) == expected


def test_items_match_the_public_list(world: World) -> None:
    client = world.client("owner")
    assert listed(client) == client.get(PROGRAMS).json()


def test_login_is_required(world: World) -> None:
    visitor = world.client("visitor")
    assert_error(visitor.get(MY_PROGRAMS), 401, "UNAUTHENTICATED", {})
    visitor.cookies.set(COOKIE, "wrong")
    assert_error(visitor.get(MY_PROGRAMS), 401, "UNAUTHENTICATED", {})

    owner = world.client("owner")
    world.suspend_owner()
    assert_error(owner.get(MY_PROGRAMS), 401, "UNAUTHENTICATED", {})


def test_visibility_filter(world: World) -> None:
    add_for(world, "other", "남의 것", visibility="public")
    client = world.client("owner")
    for visibility, program_id in world.programs.items():
        body = listed(client, visibility=visibility)
        assert [item["id"] for item in body["items"]] == [str(program_id)]
        assert body["total"] == 1


def test_owner_id_is_ignored(world: World) -> None:
    add_for(world, "other", "남의 것", visibility="public")
    add_for(world, "admin", "관리자 것")
    assert names(world.client("admin"), owner_id=world.users["other"]) == ["관리자 것"]


def test_filters_are_combined(world: World) -> None:
    tools = add_category(world.session_factory, "도구")
    match: dict[str, Any] = {
        "type": "app",
        "status": "developing",
        "category_id": tools,
        "visibility": "members",
    }
    different: dict[str, dict[str, Any]] = {
        "맞음": {},
        "type": {"type": "local"},
        "status": {"status": "stopped"},
        "category_id": {"category_id": None},
        "visibility": {"visibility": "private"},
        "q": {"summary": "다른 것"},
        "tag": {},
    }
    for name, values in different.items():
        program_id = add_for(world, "other", name, **match | values)
        add_tags(world.session_factory, program_id, "사진" if name != "tag" else "음악")

    client = world.client("other")
    query = match | {"q": "사진 정리", "tag": "사진"}
    assert names(client, **query) == ["맞음"]
    for left_out in query:
        rest = {key: value for key, value in query.items() if key != left_out}
        assert set(names(client, **rest)) == {"맞음", left_out}


def test_sort_and_pages(world: World) -> None:
    for days, name in enumerate(("나", "가", "다")):
        add_for(world, "other", name, updated_at=NOW - timedelta(days=days))
    client = world.client("other")
    assert names(client) == ["나", "가", "다"]
    assert names(client, sort="name") == ["가", "나", "다"]
    second = listed(client, size=2, page=2)
    assert [item["name"] for item in second["items"]] == ["다"]
    assert (second["total"], second["page"], second["size"]) == (3, 2, 2)


@pytest.mark.parametrize(
    "params",
    [
        {"visibility": "all"},
        {"visibility": ""},
        {"type": "abc"},
        {"status": "deleted"},
        {"category_id": "abc"},
        {"sort": "id"},
        {"page": 0},
        {"size": 101},
    ],
)
def test_invalid_query(world: World, params: dict[str, Any]) -> None:
    (name,) = params
    response = world.client("owner").get(MY_PROGRAMS, params=params)
    assert_error(response, 422, "VALIDATION_ERROR", {name: "입력값이 올바르지 않습니다."})
