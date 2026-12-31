"""프로그램 등록, 상세, 수정, 삭제 (2단계 API 계약 3.1, 3.3~3.8, 4.1~4.5)."""

import json
import threading
import time
import unicodedata
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select, text

import app.services.programs as service
from app.db import run_transaction
from app.main import MAX_BODY_BYTES, MAX_PROGRAM_BODY_BYTES
from app.models import (
    Category,
    DeletedFile,
    FileKind,
    Program,
    ProgramFile,
    ProgramTag,
    Tag,
    User,
)
from app.services.github import parse_github_url
from tests.test_app import assert_error
from tests.test_login import SessionFactory, add_user, set_values
from tests.test_program_access import PROGRAMS, client_for

BAD_URL = "http:// 또는 https://로 시작하는 주소를 입력해 주세요."
BAD_GITHUB = "https://github.com/소유자/저장소 형식의 주소를 입력해 주세요."
BLANK_ITEM = "빈 항목은 넣을 수 없습니다."
INVALID = "입력값이 올바르지 않습니다."
ONE_LINE = "한 줄로 입력해 주세요."
NO_STORES = {"google_play": None, "app_store": None, "other": None}
LOCAL = {"name": "MyTool", "type": "local", "summary": "사진 정리", "status": "operating"}
WEBSITE = LOCAL | {"type": "website", "website_url": "https://example.com"}
# 모든 종류의 항목을 채운 값
EVERYTHING = {
    "description": "## 소개",
    "features": ["폴더 만들기"],
    "usage_guide": "사용법",
    "install_guide": "설치",
    "tech_stack": ["Python"],
    "tags": ["사진"],
    "version": "1.2.0",
    "website_url": "https://example.com/web",
    "download_url": "https://example.com/down",
    "store_urls": {"google_play": "https://play.google.com/x"},
    "supported_os": ["windows", "macos", "windows"],
    "github_url": "https://github.com/example/mytool",
}


@pytest.fixture
def user_id(session_factory: SessionFactory) -> uuid.UUID:
    return add_user(session_factory)


@pytest.fixture
def client(
    app: FastAPI, session_factory: SessionFactory, user_id: uuid.UUID
) -> Iterator[TestClient]:
    """로그인한 회원"""
    with client_for(app, session_factory, user_id) as client:
        yield client


def create(client: TestClient, **values: Any) -> Any:
    response = client.post(PROGRAMS, json=LOCAL | values)
    assert response.status_code == 201, response.text
    return response.json()


def patch(client: TestClient, program: Any, **values: Any) -> Any:
    body = {"expected_updated_at": program["updated_at"]} | values
    return client.patch(f"{PROGRAMS}/{program['id']}", json=body)


def assert_invalid(response: Any, **fields: str) -> None:
    assert_error(response, 422, "VALIDATION_ERROR", fields)


def add_category(session_factory: SessionFactory, name: str = "유틸리티") -> uuid.UUID:
    with session_factory.begin() as session:
        category = Category(name=name)
        session.add(category)
        session.flush()
        return category.id


def add_file(session_factory: SessionFactory, program_id: str, kind: FileKind = "installer") -> str:
    name = str(uuid.uuid7())
    with session_factory.begin() as session:
        session.add(
            ProgramFile(
                program_id=uuid.UUID(program_id),
                kind=kind,
                original_name="a.zip",
                stored_name=name,
                size=1,
                sha256=bytes(32),
            )
        )
    return name


# --- 등록과 상세 ---


def test_minimal_program(client: TestClient, session_factory: SessionFactory) -> None:
    body = create(client)
    assert uuid.UUID(body["id"]).version == 7
    assert body == LOCAL | {
        "id": body["id"],
        "visibility": "private",
        "owner": {"name": "홍길동", "suspended": False},
        "category": None,
        "tags": [],
        "description": "",
        "features": [],
        "usage_guide": "",
        "install_guide": "",
        "tech_stack": [],
        "version": None,
        "website_url": None,
        "download_url": None,
        "store_urls": NO_STORES,
        "supported_os": [],
        "github_url": None,
        "icon": None,
        "screenshots": [],
        "installers": [],
        "version_count": 0,
        "previous_installer_count": 0,
        "next_removed_version": None,
        "repository_check": None,
        "site_check": None,
        "can_edit": True,
        "is_owner": True,
        "is_favorite": False,
        "stats": {"view_count": 0, "download_count": 0, "favorite_count": 0},
        "created_at": body["created_at"],
        "updated_at": body["created_at"],
    }
    assert client.get(f"{PROGRAMS}/{body['id']}").json() == body
    with session_factory() as session:
        assert session.scalars(select(Program)).one().source_private is False


@pytest.mark.parametrize(
    ("program_type", "cleared"),
    [
        (
            "website",
            {
                "supported_os": [],
                "download_url": None,
                "install_guide": "",
                "store_urls": NO_STORES,
            },
        ),
        ("local", {"website_url": None, "store_urls": NO_STORES}),
        ("app", {"website_url": None, "download_url": None, "install_guide": ""}),
    ],
)
def test_each_type_keeps_only_its_fields(
    client: TestClient, program_type: str, cleared: dict[str, Any]
) -> None:
    body = create(client, **EVERYTHING, type=program_type)
    kept = EVERYTHING | {
        "supported_os": ["windows", "macos"],
        "store_urls": NO_STORES | {"google_play": "https://play.google.com/x"},
    }
    assert {name: body[name] for name in EVERYTHING} == kept | cleared
    assert client.get(f"{PROGRAMS}/{body['id']}").json() == body


def test_text_is_trimmed_and_normalized(client: TestClient) -> None:
    decomposed = unicodedata.normalize("NFD", "사진")
    body = create(client, name=f" {decomposed} ", version="  ", tags=[f" {decomposed}"])
    assert (body["name"], body["version"], body["tags"]) == ("사진", None, ["사진"])


def test_empty_strings_become_null(client: TestClient) -> None:
    names = ("version", "download_url", "github_url", "category_id", "website_url")
    body = create(client, store_urls={"other": ""}, **dict.fromkeys(names, ""))
    assert body["category"] is None
    assert [body[name] for name in names if name != "category_id"] == [None] * 4


@pytest.mark.parametrize("name", ["owner_id", "source_private"])
def test_unknown_fields(client: TestClient, name: str) -> None:
    response = client.post(PROGRAMS, json=LOCAL | {name: None})
    assert_invalid(response, **{name: "허용되지 않는 항목입니다."})


def test_admin_cannot_edit_as_owner_and_sees_no_contact(
    app: FastAPI, client: TestClient, session_factory: SessionFactory, user_id: uuid.UUID
) -> None:
    program = create(client)
    admin_id = add_user(session_factory, "admin@example.com", role="admin", name="관리자")
    admin = client_for(app, session_factory, admin_id)
    response = patch(admin, program, summary="관리자가 고침")
    assert response.json()["owner"] == {"name": "홍길동", "suspended": False}
    assert (response.json()["can_edit"], response.json()["is_owner"]) == (True, False)
    assert str(user_id) not in response.text and "@" not in response.text


# --- 입력 규칙 ---


def test_required_fields(client: TestClient) -> None:
    missing = "필수 항목입니다."
    assert_invalid(
        client.post(PROGRAMS, json={}), name=missing, type=missing, summary=missing, status=missing
    )


@pytest.mark.parametrize(
    ("name", "value", "message"),
    [
        ("name", "", "이름을 입력해 주세요."),
        ("name", None, "이름을 입력해 주세요."),
        ("name", "\u200b", "이름을 입력해 주세요."),
        ("name", "a\nb", "이름을 입력해 주세요."),
        ("name", "가" * 101, "100자까지 입력할 수 있습니다."),
        ("name", 1, INVALID),
        ("type", "", "종류를 골라 주세요."),
        ("type", None, "종류를 골라 주세요."),
        ("type", ["local"], "종류를 골라 주세요."),
        ("status", "deleted", "상태를 골라 주세요."),
        ("summary", " ", "한 줄 소개를 입력해 주세요."),
        ("summary", None, "한 줄 소개를 입력해 주세요."),
        ("summary", "a\nb", ONE_LINE),
        ("summary", "a\u2028b", ONE_LINE),
        ("summary", "가" * 121, "120자까지 입력할 수 있습니다."),
        ("visibility", "secret", INVALID),
        ("visibility", None, INVALID),
        (
            "category_id",
            "0193f5a0-3333-7000-8000-000000000001",
            "없는 분류입니다. 다시 골라 주세요.",
        ),
        ("category_id", "x", "없는 분류입니다. 다시 골라 주세요."),
        ("description", "가" * 10_001, "10,000자까지 입력할 수 있습니다."),
        ("description", None, INVALID),
        ("usage_guide", "가" * 10_001, "10,000자까지 입력할 수 있습니다."),
        ("install_guide", "가" * 10_001, "10,000자까지 입력할 수 있습니다."),
        ("features", ["a"] * 21, "20개까지 입력할 수 있습니다."),
        ("features", ["가" * 201], "200자까지 입력할 수 있습니다."),
        ("features", ["a\nb"], ONE_LINE),
        ("features", ["a", " "], BLANK_ITEM),
        ("features", None, INVALID),
        ("features", [1], INVALID),
        ("tech_stack", ["a"] * 31, "기술 스택은 30개까지 넣을 수 있습니다."),
        ("tech_stack", ["가" * 51], "50자까지 입력할 수 있습니다."),
        ("tech_stack", [""], BLANK_ITEM),
        ("tags", [str(n) for n in range(11)], "태그는 10개까지 넣을 수 있습니다."),
        ("tags", ["가" * 31], "30자까지 입력할 수 있습니다."),
        ("tags", ["\u200b"], BLANK_ITEM),
        ("tags", ["사\u200b진"], INVALID),
        ("tags", ["React\ufe0f"], INVALID),
        ("tags", ["사\u3164진"], INVALID),
        ("version", "1" * 51, "50자까지 입력할 수 있습니다."),
        ("supported_os", ["dos"], INVALID),
        ("store_urls", None, INVALID),
        ("store_urls", {"other": "ftp://x"}, BAD_URL),
        ("store_urls", {"huawei": "https://x"}, "허용되지 않는 항목입니다."),
        ("download_url", "javascript:alert(1)", BAD_URL),
        ("confirm_duplicate", None, INVALID),
    ],
)
def test_invalid_values(client: TestClient, name: str, value: Any, message: str) -> None:
    assert_invalid(client.post(PROGRAMS, json=LOCAL | {name: value}), **{name: message})
    program = create(client)
    assert_invalid(patch(client, program, **{name: value}), **{name: message})
    assert client.get(f"{PROGRAMS}/{program['id']}").json() == program


def test_unpaired_surrogate(client: TestClient) -> None:
    for name, message in (("description", INVALID), ("tags", INVALID), ("website_url", BAD_URL)):
        value = ["\ud800"] if name == "tags" else "\ud800"
        content = json.dumps(WEBSITE | {name: value})
        response = client.post(
            PROGRAMS, content=content, headers={"Content-Type": "application/json"}
        )
        assert_invalid(response, **{name: message})


def test_values_at_the_limit(client: TestClient) -> None:
    values = {
        "name": "가" * 100,
        "summary": "가" * 120,
        "description": "가" * 10_000,
        "features": ["가" * 200] * 20,
        "tech_stack": ["가" * 50] * 30,
        "tags": [str(n) * 30 for n in range(10)],
        "version": "1" * 50,
        "download_url": "https://example.com/".ljust(2048, "a"),
    }
    body = create(client, **values)
    assert {name: body[name] for name in values} == values


@pytest.mark.parametrize(
    "url",
    [
        "example.com",
        "//example.com",
        "ftp://example.com",
        "javascript://example.com/%0aalert(1)",
        "http://",
        "http:///path",
        "https://:443",
        "https://user:pw@example.com",
        "https://user@example.com",
        "https://@example.com",
        "https://example.com\\@evil.com",
        "https://exam ple.com",
        "https://example.com/a b",
        "https://example.com/a\nb",
        "https://example.com/\u200b",
        "https://example.com:99999",
        "https://[::1",
        "https://example.com/".ljust(2049, "a"),
    ],
)
def test_bad_urls(client: TestClient, url: str) -> None:
    assert_invalid(client.post(PROGRAMS, json=WEBSITE | {"website_url": url}), website_url=BAD_URL)


@pytest.mark.parametrize(
    "url",
    ["HTTP://Example.com", "https://한글.com:8443/경로?q=1#a", "http://[::1]:80/", "https://a/@b"],
)
def test_good_urls(client: TestClient, url: str) -> None:
    assert create(client, **WEBSITE | {"website_url": f" {url} "})["website_url"] == url


@pytest.mark.parametrize("values", [{}, {"website_url": None}, {"website_url": " "}])
def test_website_needs_url(client: TestClient, values: dict[str, Any]) -> None:
    response = client.post(PROGRAMS, json=LOCAL | {"type": "website"} | values)
    assert_invalid(response, website_url="웹사이트는 접속 주소가 필요합니다.")


# --- GitHub 주소 ---


@pytest.mark.parametrize(
    "url",
    [
        "https://github.com/Example/my.tool",
        " https://www.github.com/Example/my.tool.git ",
        "https://github.com:443/Example/my.tool/tree/main?tab=readme#top",
        "HTTPS://GITHUB.com//Example/my.tool/",
    ],
)
def test_github_url_is_normalized(client: TestClient, url: str) -> None:
    assert create(client, github_url=url)["github_url"] == "https://github.com/Example/my.tool"


BAD_GITHUB_URLS = [
    "github.com/a/b",
    "http://github.com/a/b",
    "https://github.com/a",
    "https://github.com/a/..",
    "https://github.com/a/.git",
    "https://github.com/-a/b",
    "https://github.com/a/b%20c",
    "https://github.com.evil.com/a/b",
    "https://user@github.com/a/b",
    "https://github.com:8443/a/b",
    "https://github.com:x/a/b",
    "https://gist.github.com/a/b",
    "https://github.com/" + "a" * 40 + "/b",
    "https://github.com/a/" + "b" * 101,
]


@pytest.mark.parametrize("url", BAD_GITHUB_URLS)
def test_parse_bad_github_url(url: str) -> None:
    with pytest.raises(ValueError):
        parse_github_url(url)


def test_invalid_github_url(client: TestClient, session_factory: SessionFactory) -> None:
    fields = {"github_url": BAD_GITHUB}
    bad = {"github_url": BAD_GITHUB_URLS[0]}
    response = client.post(PROGRAMS, json=LOCAL | bad)
    message = assert_error(response, 400, "GITHUB_URL_INVALID", fields)
    assert message == "GitHub 저장소 주소를 확인해 주세요."
    with session_factory() as session:
        assert not session.scalars(select(Program)).all()
    assert_error(patch(client, create(client), **bad), 400, "GITHUB_URL_INVALID", fields)
    # 다른 입력 오류가 먼저다.
    assert_invalid(
        client.post(PROGRAMS, json=LOCAL | bad | {"name": ""}), name="이름을 입력해 주세요."
    )
    assert_invalid(
        client.post(PROGRAMS, json=LOCAL | bad | {"type": "website"}),
        website_url="웹사이트는 접속 주소가 필요합니다.",
    )


# --- 태그와 분류 ---


def test_tags_are_shared_and_sorted(client: TestClient, session_factory: SessionFactory) -> None:
    assert create(client, tags=["사진", "React", "react", "C++", "C"])["tags"] == [
        "C",
        "C++",
        "React",
        "사진",
    ]
    assert create(client, tags=["REACT", "c#"])["tags"] == ["c#", "React"]
    # 중복을 합친 뒤에 개수를 센다.
    assert len(create(client, tags=[*map(str, range(10)), "9"])["tags"]) == 10
    with session_factory() as session:
        names = session.scalars(select(Tag.name)).all()
    assert len(names) == 5 + 10


def test_same_new_tags_at_once(
    app: FastAPI, client: TestClient, session_factory: SessionFactory
) -> None:
    clients = [
        client_for(app, session_factory, add_user(session_factory, f"u{n}@example.com"))
        for n in range(8)
    ]
    barrier = threading.Barrier(len(clients))
    names = [f"tag{n}" for n in range(10)]

    def send(index: int) -> Any:
        barrier.wait()
        tags = names[index:] + names[:index]
        return clients[index].post(PROGRAMS, json=LOCAL | {"tags": tags})

    with ThreadPoolExecutor(len(clients)) as pool:
        responses = list(pool.map(send, range(len(clients))))
    assert [response.status_code for response in responses] == [201] * len(clients)
    assert all(response.json()["tags"] == names for response in responses)


def test_category(client: TestClient, session_factory: SessionFactory) -> None:
    category_id = add_category(session_factory)
    program = create(client, category_id=str(category_id))
    assert program["category"] == {"id": str(category_id), "name": "유틸리티"}
    with session_factory.begin() as session:
        session.delete(session.get_one(Category, category_id))
    after = client.get(f"{PROGRAMS}/{program['id']}").json()
    assert after == program | {"category": None}
    assert_invalid(
        patch(client, after, category_id=str(category_id)),
        category_id="없는 분류입니다. 다시 골라 주세요.",
    )


# --- 수정 ---


def test_patch_changes_only_sent_fields(client: TestClient) -> None:
    before = create(client, **EVERYTHING)
    after = patch(client, before, version="1.3.0", features=[], confirm_duplicate=True).json()
    assert after["updated_at"] > before["updated_at"]
    changed = {"version": "1.3.0", "features": [], "updated_at": after["updated_at"]}
    assert after == before | changed
    assert client.get(f"{PROGRAMS}/{before['id']}").json() == after


def test_patch_replaces_store_urls(client: TestClient) -> None:
    program = create(
        client, type="app", store_urls={"google_play": "https://a", "other": "https://b"}
    )
    after = patch(client, program, store_urls={"app_store": "https://c"}).json()
    assert after["store_urls"] == NO_STORES | {"app_store": "https://c"}


def test_expected_updated_at_is_required(client: TestClient) -> None:
    url = f"{PROGRAMS}/{create(client)['id']}"
    assert_invalid(client.patch(url, json={"name": "a"}), expected_updated_at="필수 항목입니다.")
    for value in (None, "x", "2026-12-25T10:00:00"):
        response = client.patch(url, json={"expected_updated_at": value})
        assert_invalid(response, expected_updated_at=INVALID)


def test_edit_conflict(client: TestClient) -> None:
    first = create(client)
    second = patch(client, first, summary="첫 번째 탭").json()
    response = patch(client, first, summary="두 번째 탭", tags=["새 태그"])
    message = assert_error(response, 409, "EDIT_CONFLICT", {})
    assert message == "그 사이에 내용이 바뀌었습니다. 새로 불러온 뒤 다시 수정해 주세요."
    # 바꿀 것이 없어도 충돌은 알린다.
    assert_error(patch(client, first), 409, "EDIT_CONFLICT", {})
    assert client.get(f"{PROGRAMS}/{first['id']}").json() == second


def test_only_one_of_concurrent_edits_wins(
    app: FastAPI, client: TestClient, session_factory: SessionFactory, user_id: uuid.UUID
) -> None:
    program = create(client)
    # 서로 다른 회원이어야 회원 행이 아니라 프로그램 행의 잠금을 확인한다.
    admins = [add_user(session_factory, f"a{n}@example.com", role="admin") for n in range(5)]
    clients = [client_for(app, session_factory, id) for id in (user_id, *admins)]
    barrier = threading.Barrier(len(clients))

    def send(index: int) -> int:
        barrier.wait()
        response = patch(clients[index], program, summary=f"수정 {index}")
        return int(response.status_code)

    with ThreadPoolExecutor(len(clients)) as pool:
        assert sorted(pool.map(send, range(len(clients)))) == [200] + [409] * 5


def wait_for_lock(session_factory: SessionFactory) -> None:
    """이 시험 DB의 다른 트랜잭션이 잠금을 기다리기 시작할 때까지 기다린다."""
    waiting = text(
        "SELECT COUNT(*) FROM information_schema.innodb_trx t"
        " JOIN information_schema.processlist p ON p.id = t.trx_mysql_thread_id"
        " WHERE t.trx_state = 'LOCK WAIT' AND p.db = DATABASE()"
    )
    deadline = time.monotonic() + 10
    with session_factory() as watcher:
        while not watcher.scalar(waiting):
            assert time.monotonic() < deadline, "기다리는 트랜잭션이 없다"
            time.sleep(0.15)  # 0.1초 안에 다시 읽으면 InnoDB가 이전 결과를 준다.


def test_edit_waits_for_a_running_edit(client: TestClient, session_factory: SessionFactory) -> None:
    """잠그지 않고 `updated_at`을 비교하면 먼저 시작한 수정을 덮어쓴다."""
    program = create(client)
    with ThreadPoolExecutor(1) as pool, session_factory() as first:
        row = first.get_one(Program, uuid.UUID(program["id"]))
        row.summary, row.updated_at = "먼저 한 수정", row.updated_at + timedelta(seconds=1)
        first.flush()
        second = pool.submit(patch, client, program, summary="나중 수정")
        wait_for_lock(session_factory)
        first.commit()
        assert_error(second.result(), 409, "EDIT_CONFLICT", {})
    assert client.get(f"{PROGRAMS}/{program['id']}").json()["summary"] == "먼저 한 수정"


def test_unchanged_patch_keeps_updated_at(client: TestClient) -> None:
    program = create(client, **EVERYTHING)
    same = {name: program[name] for name in [*LOCAL, *EVERYTHING]} | {"tags": ["사진", "사진"]}
    response = patch(client, program, **same)
    assert (response.status_code, response.json()) == (200, program)


def test_updated_at_moves_even_if_clock_does_not(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    program = create(client)
    monkeypatch.setattr(service, "utcnow", lambda: datetime(2020, 1, 1, tzinfo=UTC))
    # 태그만 바꿔도 갱신된다.
    for tags in (["a"], ["a", "b"], []):
        after = patch(client, program, tags=tags).json()
        assert after["tags"] == tags
        step = datetime.fromisoformat(after["updated_at"]) - datetime.fromisoformat(
            program["updated_at"]
        )
        assert step == timedelta(milliseconds=1)
        program = after


def test_change_type(client: TestClient, session_factory: SessionFactory) -> None:
    program = create(client, **EVERYTHING)
    need_url = "웹사이트는 접속 주소가 필요합니다."
    assert_invalid(patch(client, program, type="website"), website_url=need_url)

    add_file(session_factory, program["id"], "screenshot")
    website = {"type": "website", "website_url": "https://example.com"}
    installer = add_file(session_factory, program["id"])
    message = "이전 버전을 포함해 설치 파일을 먼저 삭제해 주세요."
    assert_invalid(patch(client, program, **website), type=message)
    with session_factory.begin() as session:
        session.delete(
            session.scalars(select(ProgramFile).where(ProgramFile.stored_name == installer)).one()
        )
    after = patch(client, program, **website).json()
    assert (after["type"], after["website_url"]) == ("website", "https://example.com")
    assert (after["supported_os"], after["install_guide"], after["download_url"]) == ([], "", None)
    assert_invalid(patch(client, after, website_url=None), website_url=need_url)

    back = patch(client, after, type="local").json()
    assert (back["website_url"], back["install_guide"]) == (None, "")


# --- 삭제 ---


def test_delete_records_files(client: TestClient, session_factory: SessionFactory) -> None:
    program, kept = create(client, tags=["사진"]), create(client, tags=["사진"])
    stored = {
        add_file(session_factory, program["id"], "icon"),
        add_file(session_factory, program["id"]),
    }
    other = add_file(session_factory, kept["id"])
    kept = client.get(f"{PROGRAMS}/{kept['id']}").json()
    assert len(kept["installers"]) == 1
    assert client.delete(f"{PROGRAMS}/{program['id']}").status_code == 204
    assert_error(client.get(f"{PROGRAMS}/{program['id']}"), 404, "NOT_FOUND", {})
    with session_factory() as session:
        assert set(session.scalars(select(DeletedFile.stored_name))) == stored
        assert session.scalars(select(ProgramFile.stored_name)).all() == [other]
        assert len(session.scalars(select(ProgramTag)).all()) == 1
    assert client.get(f"{PROGRAMS}/{kept['id']}").json() == kept


# --- 처리하는 사이의 변화 ---


@pytest.mark.parametrize(
    ("action", "change"),
    [
        ("post", "suspend"),
        ("patch", "suspend"),
        ("delete", "suspend"),
        ("patch", "remove"),
        ("delete", "remove"),
    ],
)
def test_state_is_checked_again_in_transaction(
    client: TestClient,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
    action: str,
    change: str,
) -> None:
    """앞선 권한 확인을 통과한 뒤 회원이 정지되거나 프로그램이 지워진 경우"""
    program = create(client)

    def change_first(session: Any, work: Callable[[Any], Any]) -> Any:
        if change == "suspend":
            set_values(session_factory, User, status="suspended")
        else:
            with session_factory.begin() as other:
                other.delete(other.get_one(Program, uuid.UUID(program["id"])))
        return run_transaction(session, work)

    monkeypatch.setattr(service, "run_transaction", change_first)
    if action == "post":
        response = client.post(PROGRAMS, json=LOCAL)
    elif action == "patch":
        response = patch(client, program, summary="바꿈")
    else:
        response = client.delete(f"{PROGRAMS}/{program['id']}")
    expected = (401, "UNAUTHENTICATED") if change == "suspend" else (404, "NOT_FOUND")
    assert_error(response, *expected, {})
    with session_factory() as session:
        summaries = session.scalars(select(Program.summary)).all()
    assert summaries == (["사진 정리"] if change == "suspend" else [])


# --- 본문 크기 ---


def test_body_limits(client: TestClient) -> None:
    decomposed = unicodedata.normalize("NFD", "각" * 10_000)
    guides = dict.fromkeys(("description", "usage_guide", "install_guide"), decomposed)
    program = create(client, **guides)  # 약 270KB
    assert program["description"] == "각" * 10_000

    url = f"{PROGRAMS}/{program['id']}"
    headers = {"Content-Type": "application/json"}
    for method, path in (("POST", PROGRAMS), ("PATCH", url)):
        exact = b"{}".ljust(MAX_PROGRAM_BODY_BYTES)
        response = client.request(method, path, content=exact, headers=headers)
        assert response.json()["error"]["fields"] != {}
        response = client.request(method, path, content=exact + b" ", headers=headers)
        assert_error(response, 422, "VALIDATION_ERROR", {})
        nested = b"[" * MAX_PROGRAM_BODY_BYTES
        response = client.request(method, path, content=nested, headers=headers)
        assert_error(response, 422, "VALIDATION_ERROR", {})
    # 다른 요청은 64KiB 그대로다.
    response = client.put(
        "/api/me/github-token", content=b"{}".ljust(MAX_BODY_BYTES + 1), headers=headers
    )
    assert_error(response, 422, "VALIDATION_ERROR", {})


def test_origin_is_required(client: TestClient, session_factory: SessionFactory) -> None:
    program = create(client)
    del client.headers["Origin"]
    response = client.delete(f"{PROGRAMS}/{program['id']}")
    assert_error(response, 403, "ORIGIN_MISMATCH", {})
    assert client.get(f"{PROGRAMS}/{program['id']}").json() == program
