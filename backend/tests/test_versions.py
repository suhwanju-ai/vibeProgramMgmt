"""버전 이력, 새 버전, 이전 파일의 보관 (6단계 API 계약 3장, 4장)."""

import uuid
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, func, select, text
from sqlalchemy.exc import OperationalError

import app.services.files as files_service
import app.services.versions as service
from app.access import lock_for_upload, lock_member
from app.db import DEADLOCK, make_engine
from app.models import Program, ProgramFile, ProgramVersion, UserStatus
from app.services.cleanup import FileCleaner
from tests.conftest import alembic_config, make_settings
from tests.test_app import assert_error, read_logs
from tests.test_files import (
    FILES,
    ZIP,
    age,
    cleaner,
    client_raising_off,
    deleted_names,
    send_together,
    set_quota,
    stored,
    upload,
)
from tests.test_login import ME, SessionFactory, add_user, set_values
from tests.test_program_access import (
    CODES,
    PROGRAMS,
    READ_TABLE,
    WRITE_TABLE,
    World,
    add_program,
    client_for,
    without_request_id,
    world,
)
from tests.test_programs import assert_invalid, patch, wait_for_lock

__all__ = ["cleaner", "world"]  # 준비 코드를 함께 쓴다.

NEED_NAME = "버전을 입력해 주세요."
DUPLICATE = "이미 있는 버전입니다."
WEBSITE = {"type": "website", "website_url": "https://example.com"}


def read(client: TestClient, program_id: Any) -> Any:
    response = client.get(f"{PROGRAMS}/{program_id}")
    assert response.status_code == 200, response.text
    return response.json()


def history(client: TestClient, program_id: Any, **params: Any) -> Any:
    response = client.get(f"{PROGRAMS}/{program_id}/versions", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def post_version(client: TestClient, program: Any, version: Any, **values: Any) -> Any:
    body = {"version": version, "expected_updated_at": program["updated_at"]} | values
    return client.post(f"{PROGRAMS}/{program['id']}/versions", json=body)


def release(client: TestClient, program_id: Any, version: str, **values: Any) -> Any:
    response = post_version(client, read(client, program_id), version, **values)
    assert response.status_code == 201, response.text
    return response.json()


def edit(client: TestClient, program_id: Any, version_id: Any, **values: Any) -> Any:
    return client.patch(f"{PROGRAMS}/{program_id}/versions/{version_id}", json=values)


def names(items: Any) -> list[Any]:
    return [item["version"] for item in items]


@pytest.fixture
def user_id(session_factory: SessionFactory) -> uuid.UUID:
    return add_user(session_factory)


@pytest.fixture
def client(
    app: FastAPI, session_factory: SessionFactory, user_id: uuid.UUID
) -> Iterator[TestClient]:
    with client_for(app, session_factory, user_id) as client:
        yield client


@pytest.fixture
def program_id(session_factory: SessionFactory, user_id: uuid.UUID) -> uuid.UUID:
    return add_program(session_factory, user_id, version="1.0")


# --- 권한 (계약 3장) ---


@pytest.mark.parametrize(("owner_status", "who", "expected"), READ_TABLE)
def test_read_table(world: World, owner_status: UserStatus, who: str, expected: set[str]) -> None:
    owner = world.client("owner")
    old_files = {}
    for visibility, program_id in world.programs.items():
        for number in range(5):  # 다음에 지워질 버전이 있다
            release(owner, program_id, f"{number}")
            old_files[visibility, number] = upload(owner, program_id).json()["id"]
    if owner_status == "suspended":
        world.suspend_owner()
    client = world.client(who)
    unknown = without_request_id(client.get(f"{PROGRAMS}/{uuid.uuid7()}/versions"))
    assert unknown[0] == 404
    for visibility, program_id in world.programs.items():
        listed = client.get(f"{PROGRAMS}/{program_id}/versions")
        file = client.get(f"{FILES}/{old_files[visibility, 0]}")
        if visibility not in expected:
            for response in (listed, file):
                assert_error(response, 404, "NOT_FOUND", {})
                assert without_request_id(response) == unknown
            continue
        assert (file.status_code, file.content) == (200, ZIP)
        assert names(listed.json()["items"]) == ["4", "3", "2", "1", "0"]
        detail = read(client, program_id)
        assert (detail["version_count"], detail["previous_installer_count"]) == (5, 4)
        assert (detail["next_removed_version"] is not None) is (who in ("owner", "admin"))


@pytest.mark.parametrize(("owner_status", "who", "expected"), WRITE_TABLE)
def test_write_table(
    world: World, owner_status: UserStatus, who: str, expected: dict[str, int]
) -> None:
    owner = world.client("owner")
    details, records = {}, {}
    for visibility, program_id in world.programs.items():
        details[visibility] = release(owner, program_id, "1.0")
        records[visibility] = history(owner, program_id)["items"][0]["id"]
    if owner_status == "suspended":
        world.suspend_owner()
    client = world.client(who)
    unknown = client.delete(f"{PROGRAMS}/{uuid.uuid7()}")
    for visibility, program_id in world.programs.items():
        status = expected[visibility]
        url = f"{PROGRAMS}/{program_id}/versions"
        created = post_version(client, details[visibility], "2.0")
        changed = edit(client, program_id, records[visibility], notes="바꿈")
        # 권한이 없으면 입력 오류보다 먼저 답한다.
        invalid = [client.post(url, json={}), edit(client, program_id, records[visibility], x=1)]
        if status == 200:
            assert (created.status_code, changed.status_code) == (201, 200)
            assert [item.status_code for item in invalid] == [422, 422]
            continue
        for response in (created, changed, *invalid):
            assert_error(response, status, CODES[status], {})
            if status == 404:
                assert without_request_id(response) == without_request_id(unknown)
        with world.session_factory() as session:
            record = session.get_one(ProgramVersion, uuid.UUID(records[visibility]))
            assert (record.version, record.notes) == ("1.0", "")
            mine = ProgramVersion.program_id == program_id
            assert session.scalar(select(func.count()).where(mine)) == 1


def test_known_old_file_is_hidden_when_the_program_becomes_private(world: World) -> None:
    owner, visitor = world.client("owner"), world.client("visitor")
    program_id = world.programs["public"]
    file_id = upload(owner, program_id).json()["id"]
    release(owner, program_id, "2.0")
    assert visitor.get(f"{FILES}/{file_id}").status_code == 200
    assert patch(owner, read(owner, program_id), visibility="private").status_code == 200
    assert_error(visitor.get(f"{FILES}/{file_id}"), 404, "NOT_FOUND", {})
    assert_error(visitor.get(f"{PROGRAMS}/{program_id}/versions"), 404, "NOT_FOUND", {})


def test_version_of_another_program_is_not_found(world: World) -> None:
    owner = world.client("owner")
    release(owner, world.programs["public"], "1.0")
    record = history(owner, world.programs["public"])["items"][0]
    for target in (record["id"], uuid.uuid7(), "not-a-uuid"):
        for values in ({"notes": "x"}, {"version": ""}):
            response = edit(owner, world.programs["private"], target, **values)
            assert_error(response, 404, "NOT_FOUND", {})


def test_origin_is_checked(client: TestClient, program_id: uuid.UUID) -> None:
    body = {"version": "2", "expected_updated_at": read(client, program_id)["updated_at"]}
    url = f"{PROGRAMS}/{program_id}/versions"
    response = client.post(url, json=body, headers={"Origin": "https://evil.example"})
    assert_error(response, 403, "ORIGIN_MISMATCH", {})
    assert history(client, program_id)["total"] == 0


# --- 새 버전 ---


def test_first_new_version_keeps_the_old_one(client: TestClient, program_id: uuid.UUID) -> None:
    old = [upload(client, program_id, filename=name).json() for name in ("a.zip", "b.zip")]
    icon = upload(client, program_id, "icon").json()
    before = read(client, program_id)
    assert before["installers"] == old
    empty = {"items": [], "total": 0, "page": 1, "size": 24}
    assert history(client, program_id) == empty
    assert (before["version_count"], before["previous_installer_count"]) == (0, 0)

    after = release(client, program_id, " 1.1 ", notes=" - 바뀐 점\n")
    assert after == before | {
        "version": "1.1",
        "installers": [],
        "version_count": 2,
        "previous_installer_count": 2,
        "updated_at": after["updated_at"],
    }
    assert after["updated_at"] > before["updated_at"]
    assert after["icon"] == icon
    assert read(client, program_id) == after

    new = upload(client, program_id, filename="c.zip").json()
    assert read(client, program_id)["installers"] == [new]
    current, previous = history(client, program_id)["items"]
    assert datetime.fromisoformat(current["released_at"]).tzinfo
    assert current == {
        "id": current["id"],
        "version": "1.1",
        "notes": "- 바뀐 점",
        "is_current": True,
        "released_at": current["released_at"],
        "files": [new],
        "files_removed": False,
    }
    assert previous == {
        "id": previous["id"],
        "version": "1.0",
        "notes": "",
        "is_current": False,
        "released_at": None,
        "files": old,
        "files_removed": False,
    }
    for file in (*old, new):
        assert client.get(f"{FILES}/{file['id']}").content == ZIP


@pytest.mark.parametrize(
    ("version", "with_file", "expected"),
    [(None, False, ["2.0"]), (None, True, ["2.0", None]), ("1.0", False, ["2.0", "1.0"])],
)
def test_what_becomes_the_previous_version(
    client: TestClient,
    session_factory: SessionFactory,
    user_id: uuid.UUID,
    version: str | None,
    with_file: bool,
    expected: list[str | None],
) -> None:
    program_id = add_program(session_factory, user_id, version=version)
    if with_file:
        upload(client, program_id)
    assert release(client, program_id, "2.0")["previous_installer_count"] == int(with_file)
    assert names(history(client, program_id)["items"]) == expected


# 전각 숫자도 DB의 정렬 규칙(고유 색인)에서는 같은 이름이다.
@pytest.mark.parametrize("name", ["V1.0", " v1.0 ", "ｖ１.０"])
def test_same_name_records_the_current_version(
    client: TestClient, session_factory: SessionFactory, user_id: uuid.UUID, name: str
) -> None:
    program_id = add_program(session_factory, user_id, version="v1.0")
    file = upload(client, program_id).json()
    after = release(client, program_id, name, notes="첫 기록")
    assert (after["version"], after["installers"]) == (name.strip(), [file])
    assert (after["version_count"], after["previous_installer_count"]) == (1, 0)
    [record] = history(client, program_id)["items"]
    assert (record["notes"], record["is_current"]) == ("첫 기록", True)
    assert (record["released_at"], record["files"]) == (None, [file])
    # 기록한 뒤에는 겹치는 이름이다.
    assert_invalid(post_version(client, after, name), version=DUPLICATE)
    assert upload(client, program_id).status_code == 201
    assert len(read(client, program_id)["installers"]) == 2


def test_website_keeps_only_notes(client: TestClient, program_id: uuid.UUID) -> None:
    assert patch(client, read(client, program_id), **WEBSITE).status_code == 200
    release(client, program_id, "2.0", notes="새 화면")
    assert [item["notes"] for item in history(client, program_id)["items"]] == ["새 화면", ""]


@pytest.mark.parametrize(
    ("values", "fields"),
    [
        ({"version": ""}, {"version": NEED_NAME}),
        ({"version": " \u200b"}, {"version": NEED_NAME}),
        ({"version": None}, {"version": NEED_NAME}),
        ({"version": "1" * 51}, {"version": "50자까지 입력할 수 있습니다."}),
        ({"notes": "가" * 10_001}, {"notes": "10,000자까지 입력할 수 있습니다."}),
        ({"files": []}, {"files": "허용되지 않는 항목입니다."}),
    ],
)
def test_input_errors(
    client: TestClient, program_id: uuid.UUID, values: Any, fields: dict[str, str]
) -> None:
    release(client, program_id, "2.0")
    before = history(client, program_id)
    body = {"version": "3.0"} | values
    assert_invalid(post_version(client, read(client, program_id), **body), **fields)
    current = before["items"][0]["id"]
    assert_invalid(edit(client, program_id, current, **values), **fields)
    assert history(client, program_id) == before


def test_longest_input(client: TestClient, program_id: uuid.UUID) -> None:
    release(client, program_id, "가" * 50, notes="😀" * 10_000)
    record = history(client, program_id)["items"][0]
    assert (record["version"], record["notes"]) == ("가" * 50, "😀" * 10_000)


def test_name_used_by_any_version_is_refused(client: TestClient, program_id: uuid.UUID) -> None:
    for name in ("beta", "2.0"):
        release(client, program_id, name)
    before = read(client, program_id)
    for name in ("BETA", "1.0", "2.0"):
        assert_invalid(post_version(client, before, name), version=DUPLICATE)
    assert read(client, program_id) == before


def test_conflict_comes_before_the_name(client: TestClient, program_id: uuid.UUID) -> None:
    before = read(client, program_id)
    assert post_version(client, before, "2.0").status_code == 201
    assert_error(post_version(client, before, "2.0"), 409, "EDIT_CONFLICT", {})
    assert history(client, program_id)["total"] == 2


def test_only_one_of_simultaneous_requests_succeeds(
    app: FastAPI,
    client: TestClient,
    session_factory: SessionFactory,
    user_id: uuid.UUID,
    program_id: uuid.UUID,
) -> None:
    upload(client, program_id)
    program = read(client, program_id)
    clients = [client_for(app, session_factory, user_id) for _ in range(4)]
    responses = send_together([partial(post_version, c, program, "2.0") for c in clients])
    assert sorted(item.status_code for item in responses) == [201, 409, 409, 409]
    assert names(history(client, program_id)["items"]) == ["2.0", "1.0"]


# --- 버전 칸과 파일만으로는 새 버전이 생기지 않는다 ---


def test_program_edit_renames_the_current_version(
    client: TestClient, program_id: uuid.UUID
) -> None:
    program = patch(client, read(client, program_id), version="1.0.1").json()
    upload(client, program_id)
    assert (program["version"], program["version_count"]) == ("1.0.1", 0)
    program = patch(client, program, version=None).json()  # 기록이 없으면 비울 수 있다
    assert program["version"] is None

    program = release(client, program_id, "2.0", notes="글")
    program = patch(client, program, version="2.0.1", summary="바꿈").json()
    assert (program["version"], program["version_count"]) == ("2.0.1", 2)
    items = history(client, program_id)["items"]
    assert (names(items), items[0]["notes"]) == (["2.0.1", None], "글")
    program = release(client, program_id, "3.0")

    for empty in (None, "", "\u200b"):
        assert_invalid(patch(client, program, version=empty), version=NEED_NAME)
    assert_invalid(patch(client, program, version="2.0.1", summary="x"), version=DUPLICATE)
    assert read(client, program_id) == program
    assert patch(client, program, version="3.0").json() == program
    stale = {"id": program["id"], "updated_at": "2020-01-01T00:00:00Z"}
    assert_error(patch(client, stale, version="2.0.1"), 409, "EDIT_CONFLICT", {})


# --- 버전 고치기 ---


def test_edit_version(client: TestClient, program_id: uuid.UUID) -> None:
    file = upload(client, program_id).json()
    before = release(client, program_id, "2.0", notes="둘")
    current, previous = history(client, program_id)["items"]

    # 이전 버전과 변경 내용은 프로그램을 바꾸지 않는다.
    response = edit(client, program_id, previous["id"], version="0.9", notes="하나")
    assert response.status_code == 200
    assert response.json() == previous | {"version": "0.9", "notes": "하나", "files": [file]}
    assert edit(client, program_id, current["id"], notes="").json() == current | {"notes": ""}
    assert edit(client, program_id, current["id"], version="2.0").json()["version"] == "2.0"
    assert edit(client, program_id, current["id"]).status_code == 200
    assert read(client, program_id) == before

    renamed = edit(client, program_id, current["id"], version="V2").json()
    assert renamed == current | {"version": "V2", "notes": ""}
    after = read(client, program_id)
    assert after == before | {"version": "V2", "updated_at": after["updated_at"]}
    assert after["updated_at"] > before["updated_at"]
    # 자기 이름의 대소문자는 바꿀 수 있고, 다른 버전의 이름은 쓸 수 없다.
    assert edit(client, program_id, current["id"], version="v2").json()["version"] == "v2"
    for target, name in ((previous["id"], "V2"), (current["id"], "0.9")):
        assert_invalid(edit(client, program_id, target, version=name), version=DUPLICATE)
    assert_invalid(
        edit(client, program_id, current["id"], notes=None), notes="입력값이 올바르지 않습니다."
    )


def test_notes_of_a_nameless_version(
    client: TestClient, session_factory: SessionFactory, user_id: uuid.UUID
) -> None:
    program_id = add_program(session_factory, user_id)
    upload(client, program_id)
    release(client, program_id, "2.0")
    nameless = history(client, program_id)["items"][1]
    assert edit(client, program_id, nameless["id"], notes="글").json()["version"] is None
    assert edit(client, program_id, nameless["id"], version="1.0").json()["version"] == "1.0"
    assert read(client, program_id)["version"] == "2.0"


# --- 보관 한도: 지금 버전을 포함해 5개 [K-72] ---


def test_sixth_version_removes_the_oldest_files(
    client: TestClient,
    program_id: uuid.UUID,
    tmp_path: Path,
    session_factory: SessionFactory,
    cleaner: FileCleaner,
) -> None:
    contents = {f"1.{number}": ZIP + bytes([number]) for number in range(7)}
    files: dict[str, str] = {}
    screenshot = upload(client, program_id, "screenshot").json()["id"]

    def put(name: str) -> None:
        response = upload(client, program_id, content=contents[name], filename=f"{name}.zip")
        files[name] = response.json()["id"]

    put("1.0")
    upload(client, program_id, content=ZIP, filename="second.zip")
    for number in range(1, 5):
        assert read(client, program_id)["next_removed_version"] is None
        release(client, program_id, f"1.{number}", notes=f"글 {number}")
        put(f"1.{number}")
    oldest = history(client, program_id)["items"][-1]
    before = read(client, program_id)
    assert before["next_removed_version"] == {
        "id": oldest["id"],
        "version": "1.0",
        "file_count": 2,
        "size": 2 * len(ZIP) + 1,
    }
    assert deleted_names(session_factory) == set()
    used = client.get(ME).json()["storage"]["used_bytes"]

    after = release(client, program_id, "1.5")
    # 만든 직후 지금 버전에는 파일이 없고, 다음에 지워질 것은 그다음 버전이다.
    assert after["next_removed_version"]["version"] == "1.1"
    assert (after["version_count"], after["previous_installer_count"]) == (6, 4)
    put("1.5")
    items = history(client, program_id)["items"]
    assert names(items) == [f"1.{number}" for number in range(5, -1, -1)]
    assert [len(item["files"]) for item in items] == [1, 1, 1, 1, 1, 0]
    assert [item["files_removed"] for item in items] == [False] * 5 + [True]
    assert (items[1]["notes"], items[-1]["id"]) == ("글 4", oldest["id"])
    freed = before["next_removed_version"]["size"]
    assert client.get(ME).json()["storage"]["used_bytes"] == used - freed + len(contents["1.5"])

    # 지운 것은 가장 오래된 버전의 파일뿐이고 나머지는 내용까지 그대로다.
    removed = deleted_names(session_factory)
    assert len(removed) == 2
    on_disk = {path.name: path.read_bytes() for path in stored(tmp_path)}
    assert {on_disk[name] for name in removed} == {contents["1.0"], ZIP}
    assert_error(client.get(f"{FILES}/{files['1.0']}"), 404, "NOT_FOUND", {})
    assert client.delete(f"{FILES}/{files['1.0']}").status_code == 404

    # 디스크에서는 24시간 뒤에 지운다.
    for name in removed:
        age(session_factory, name, 23.9)
    assert cleaner.run_once()
    assert len(stored(tmp_path)) == len(on_disk)
    for name in removed:
        age(session_factory, name, 24.1)
    assert cleaner.run_once()
    assert {path.name for path in stored(tmp_path)} == on_disk.keys() - removed
    for name in list(contents)[1:6]:
        assert client.get(f"{FILES}/{files[name]}").content == contents[name], name
    assert client.get(f"{FILES}/{screenshot}").status_code == 200

    release(client, program_id, "1.6")
    assert_error(client.get(f"{FILES}/{files['1.1']}"), 404, "NOT_FOUND", {})
    assert client.get(f"{FILES}/{files['1.2']}").content == contents["1.2"]
    flags = [item["files_removed"] for item in history(client, program_id)["items"]]
    assert flags == [False] * 5 + [True] * 2


def test_versions_without_files_also_count(
    client: TestClient, program_id: uuid.UUID, session_factory: SessionFactory
) -> None:
    file_id = upload(client, program_id).json()["id"]
    for number in range(2, 6):
        release(client, program_id, f"{number}.0")
    assert client.get(f"{FILES}/{file_id}").status_code == 200
    release(client, program_id, "6.0")
    assert client.get(f"{FILES}/{file_id}").status_code == 404
    # 처음부터 파일이 없던 버전은 한도를 넘어도 지운 것이 아니다.
    assert read(client, program_id)["next_removed_version"] is None
    release(client, program_id, "7.0")
    flags = [item["files_removed"] for item in history(client, program_id)["items"]]
    assert flags == [False] * 6 + [True]
    assert len(deleted_names(session_factory)) == 1


def test_files_the_owner_deleted_are_not_marked_as_removed(
    client: TestClient, program_id: uuid.UUID
) -> None:
    file_id = upload(client, program_id).json()["id"]
    for number in range(2, 6):
        release(client, program_id, f"{number}.0")
    before = read(client, program_id)
    assert client.delete(f"{FILES}/{file_id}").status_code == 204
    after = read(client, program_id)
    assert after == before | {"previous_installer_count": 0, "next_removed_version": None}
    release(client, program_id, "6.0")
    assert history(client, program_id)["items"][-1]["files_removed"] is False


def test_other_programs_are_not_touched(
    client: TestClient,
    program_id: uuid.UUID,
    session_factory: SessionFactory,
    user_id: uuid.UUID,
) -> None:
    other = add_program(session_factory, user_id, version="1.0")
    plain = add_program(session_factory, user_id, version="1.0")
    kept = [upload(client, other).json()["id"], upload(client, plain).json()["id"]]
    release(client, other, "2.0")
    upload(client, program_id)
    for number in range(2, 9):
        release(client, program_id, f"{number}.0")
    assert len(deleted_names(session_factory)) == 1
    assert [client.get(f"{FILES}/{id}").status_code for id in kept] == [200, 200]
    assert len(read(client, plain)["installers"]) == 1


# --- 실패하면 파일이 남는다 ---


@pytest.fixture
def full(client: TestClient, program_id: uuid.UUID) -> list[str]:
    """버전 5개에 파일이 하나씩 있다. 새 버전을 만들면 첫 파일이 지워진다."""
    files = [upload(client, program_id).json()["id"]]
    for number in range(2, 6):
        release(client, program_id, f"{number}.0")
        files.append(upload(client, program_id).json()["id"])
    return files


def state(client: TestClient, program_id: uuid.UUID) -> Any:
    return read(client, program_id), history(client, program_id)


@pytest.mark.parametrize("moment", ["after_delete", "commit"])
def test_failure_keeps_every_file(
    client: TestClient,
    program_id: uuid.UUID,
    full: list[str],
    tmp_path: Path,
    session_factory: SessionFactory,
    engine: Engine,
    app: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
    cleaner: FileCleaner,
    moment: str,
) -> None:
    before, on_disk = state(client, program_id), stored(tmp_path)
    quiet = client_raising_off(client)
    reached = []

    def fail(*args: Any) -> None:
        reached.append(moment)
        raise OperationalError("", {}, Exception(2013))

    if moment == "after_delete":
        original = files_service.delete_files

        def delete_then_fail(*args: Any) -> bool:
            assert original(*args)
            fail()
            return True

        monkeypatch.setattr(service, "delete_files", delete_then_fail)
        response = post_version(quiet, before[0], "6.0")
    else:
        app_engine = app.state.session_factory.kw["bind"]
        event.listen(app_engine, "commit", fail)
        try:
            response = post_version(quiet, before[0], "6.0")
        finally:
            event.remove(app_engine, "commit", fail)
    assert_error(response, 500, "INTERNAL_ERROR", {})
    assert reached == [moment]
    monkeypatch.undo()

    assert state(client, program_id) == before
    assert deleted_names(session_factory) == set()
    assert cleaner.run_once()
    assert stored(tmp_path) == on_disk
    assert [client.get(f"{FILES}/{id}").status_code for id in full] == [200] * 5
    # 같은 요청을 다시 보내면 된다.
    assert post_version(client, before[0], "6.0").status_code == 201
    assert len(deleted_names(session_factory)) == 1


def test_deadlock_is_retried_without_removing_twice(
    client: TestClient,
    program_id: uuid.UUID,
    full: list[str],
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    original, calls = files_service.delete_files, []

    def fail_once(*args: Any) -> bool:
        result = original(*args)
        calls.append(result)
        if len(calls) == 1:
            raise OperationalError("", {}, Exception(DEADLOCK))
        return result

    monkeypatch.setattr(service, "delete_files", fail_once)
    after = release(client, program_id, "6.0")
    assert calls == [True, True]
    assert after["version_count"] == 6
    assert len(deleted_names(session_factory)) == 1
    codes = [client.get(f"{FILES}/{id}").status_code for id in full]
    assert codes == [404, 200, 200, 200, 200]


def test_refused_version_removes_nothing(
    client: TestClient, program_id: uuid.UUID, full: list[str], session_factory: SessionFactory
) -> None:
    before = state(client, program_id)
    assert_invalid(post_version(client, before[0], "2.0"), version=DUPLICATE)
    old = before[0] | {"updated_at": "2020-01-01T00:00:00Z"}
    assert_error(post_version(client, old, "6.0"), 409, "EDIT_CONFLICT", {})
    assert state(client, program_id) == before
    assert deleted_names(session_factory) == set()


def test_deleting_and_removing_the_same_file_at_once(
    app: FastAPI,
    client: TestClient,
    session_factory: SessionFactory,
    user_id: uuid.UUID,
    program_id: uuid.UUID,
    full: list[str],
) -> None:
    program = read(client, program_id)
    other = client_for(app, session_factory, user_id)
    created, deleted = send_together(
        [
            partial(post_version, client, program, "6.0"),
            partial(other.delete, f"{FILES}/{full[0]}"),
        ]
    )
    assert created.status_code == 201
    assert deleted.status_code in (204, 404)
    assert len(deleted_names(session_factory)) == 1
    removed = history(client, program_id)["items"][-1]["files_removed"]
    assert removed is (deleted.status_code == 404)


# --- 올리기와 한도 ---


def test_upload_attaches_to_the_version_at_the_time_of_saving(
    client: TestClient,
    program_id: uuid.UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pending = ["2.0", "3.0"]

    def lock(*args: Any) -> Program:
        # 본문을 다 받은 뒤, 행을 잠그기 전에 새 버전이 생긴다.
        release(client, program_id, pending.pop(0))
        return lock_for_upload(*args)

    monkeypatch.setattr(files_service, "lock_for_upload", lock)
    uploaded = [upload(client, program_id).json() for _ in range(2)]
    items = history(client, program_id)["items"]
    assert names(items) == ["3.0", "2.0", "1.0"]
    assert [item["files"] for item in items] == [[uploaded[1]], [uploaded[0]], []]


def test_new_version_waits_for_a_running_upload(
    client: TestClient, program_id: uuid.UUID, session_factory: SessionFactory
) -> None:
    """먼저 저장하던 파일은 버전 없이 남지 않고 이전 버전에 붙는다."""
    program = read(client, program_id)
    with ThreadPoolExecutor(1) as pool, session_factory() as first:
        first.get_one(Program, program_id, with_for_update=True)
        first.add(
            ProgramFile(
                program_id=program_id,
                kind="installer",
                original_name="a.zip",
                stored_name=str(uuid.uuid4()),
                size=1,
                sha256=bytes(32),
            )
        )
        first.flush()
        second = pool.submit(post_version, client, program, "2.0")
        wait_for_lock(session_factory)
        first.commit()
        assert second.result().status_code == 201
    assert [len(item["files"]) for item in history(client, program_id)["items"]] == [0, 1]


def test_failed_upload_after_a_new_version(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path
) -> None:
    kept = upload(client, program_id).json()
    release(client, program_id, "2.0")
    assert upload(client, program_id, content=b"no").status_code == 415
    assert read(client, program_id)["version"] == "2.0"
    assert len(stored(tmp_path)) == 1
    assert client.get(f"{FILES}/{kept['id']}").status_code == 200
    assert upload(client, program_id).status_code == 201


def test_count_limit_is_per_version(client: TestClient, program_id: uuid.UUID) -> None:
    for _ in range(10):
        assert upload(client, program_id).status_code == 201
    assert_error(upload(client, program_id), 409, "FILE_COUNT_EXCEEDED", {})
    release(client, program_id, "2.0")
    for _ in range(10):
        assert upload(client, program_id).status_code == 201
    assert_error(upload(client, program_id), 409, "FILE_COUNT_EXCEEDED", {})
    assert len(read(client, program_id)["installers"]) == 10


def test_old_files_use_the_quota(
    client: TestClient, program_id: uuid.UUID, session_factory: SessionFactory
) -> None:
    set_quota(session_factory, 150)
    old = upload(client, program_id).json()["id"]
    release(client, program_id, "2.0")
    assert_error(upload(client, program_id), 413, "QUOTA_EXCEEDED", {})
    assert client.delete(f"{FILES}/{old}").status_code == 204
    assert client.get(ME).json()["storage"]["used_bytes"] == 0
    assert upload(client, program_id).status_code == 201


def test_old_installers_block_the_website_type(client: TestClient, program_id: uuid.UUID) -> None:
    old = upload(client, program_id).json()["id"]
    program = release(client, program_id, "2.0")
    message = "이전 버전을 포함해 설치 파일을 먼저 삭제해 주세요."
    assert_invalid(patch(client, program, **WEBSITE), type=message)
    client.delete(f"{FILES}/{old}")
    assert patch(client, program, **WEBSITE).status_code == 200


def test_old_downloads_are_counted_for_the_program(world: World) -> None:
    owner, program_id = world.client("owner"), world.programs["public"]
    old = upload(owner, program_id).json()["id"]
    release(owner, program_id, "2.0")
    new = upload(owner, program_id).json()["id"]
    visitor = world.client("visitor")
    for file_id in (old, new):
        assert visitor.get(f"{FILES}/{file_id}").status_code == 200
    assert read(owner, program_id)["stats"]["download_count"] == 2


# --- 프로그램 삭제, 이력의 쪽 ---


def test_deleting_the_program_removes_files_of_every_version(
    client: TestClient,
    program_id: uuid.UUID,
    full: list[str],
    tmp_path: Path,
    session_factory: SessionFactory,
    cleaner: FileCleaner,
) -> None:
    upload(client, program_id, "icon")
    release(client, program_id, "6.0")  # 첫 파일은 이미 지울 목록에 있다
    assert client.delete(f"{PROGRAMS}/{program_id}").status_code == 204
    names_on_disk = {path.name for path in stored(tmp_path)}
    assert (len(names_on_disk), deleted_names(session_factory)) == (6, names_on_disk)
    with session_factory() as session:
        for table in (ProgramVersion, ProgramFile):
            assert session.scalar(select(func.count()).select_from(table)) == 0
    for name in names_on_disk:
        age(session_factory, name, 25)
    assert cleaner.run_once()
    assert stored(tmp_path) == []


def test_pages(client: TestClient, program_id: uuid.UUID) -> None:
    for number in range(2, 5):
        release(client, program_id, f"{number}.0")
    first, second = (history(client, program_id, page=page, size=3) for page in (1, 2))
    assert names(first["items"]) == ["4.0", "3.0", "2.0"]
    assert [item["is_current"] for item in first["items"]] == [True, False, False]
    assert (names(second["items"]), second["items"][0]["is_current"]) == (["1.0"], False)
    assert (second["total"], second["page"], second["size"]) == (4, 2, 3)
    assert history(client, program_id, page=10**20, size=3)["items"] == []
    for params in ({"page": 0}, {"size": 101}):
        response = client.get(f"{PROGRAMS}/{program_id}/versions", params=params)
        assert response.status_code == 422


def test_rights_lost_before_the_lock(
    client: TestClient,
    program_id: uuid.UUID,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """확인한 뒤 잠그기 전에 권한을 잃으면 아무것도 바뀌지 않는다."""
    program = read(client, program_id)
    other = add_user(session_factory, "other@example.com")

    def lock(*args: Any) -> Any:
        set_values(session_factory, Program, owner_id=other)
        return lock_member(*args)

    monkeypatch.setattr(service, "lock_member", lock)
    assert_error(post_version(client, program, "2.0"), 404, "NOT_FOUND", {})
    with session_factory() as session:
        assert session.scalar(select(func.count()).select_from(ProgramVersion)) == 0


def test_notes_are_not_logged(
    client: TestClient, program_id: uuid.UUID, capsys: pytest.CaptureFixture[str]
) -> None:
    release(client, program_id, "sensitive-name", notes="sensitive-notes")
    assert "sensitive" not in str(read_logs(capsys))


def test_migrations_keep_existing_files() -> None:
    """있던 파일은 지금 버전의 파일로 남고, 되돌려도 파일 기록은 지워지지 않는다."""
    name = f"portal_test_{uuid.uuid4().hex[:12]}"
    admin = make_engine(make_settings(db_name="mysql"))
    engine = make_engine(make_settings(db_name=name))
    user_id, program_id, record_id = uuid.uuid7(), uuid.uuid7(), uuid.uuid7()

    def migrate(run: Any, target: str) -> None:
        with engine.connect() as connection:
            run(alembic_config(connection), target)

    def execute(statement: str, **values: Any) -> Any:
        with engine.begin() as connection:
            result = connection.execute(text(statement), values)
            return result.all() if result.returns_rows else None

    with admin.begin() as connection:
        connection.execute(text(f"CREATE DATABASE {name}"))
    try:
        migrate(command.upgrade, "0015")
        execute(
            "INSERT INTO users (id, email, password_hash, name, created_at)"
            " VALUES (:id, 'a@example.com', 'x', '회원', NOW())",
            id=str(user_id),
        )
        execute(
            "INSERT INTO programs (id, owner_id, name, type, summary, description, features,"
            " usage_guide, install_guide, tech_stack, version, status, store_urls, supported_os,"
            " created_at, updated_at) VALUES (:id, :owner, '이름', 'local', '소개', '', '[]', '',"
            " '', '[]', '1.0', 'operating', '{}', '[]', NOW(), NOW())",
            id=str(program_id),
            owner=str(user_id),
        )
        execute(
            "INSERT INTO program_files (id, program_id, kind, original_name, stored_name, size,"
            " sha256, created_at) VALUES (:id, :program, 'installer', 'a.zip', :name, 1,"
            " REPEAT('x', 32), NOW())",
            id=str(uuid.uuid7()),
            program=str(program_id),
            name=str(uuid.uuid4()),
        )
        before = execute("SELECT * FROM program_files")
        migrate(command.upgrade, "0017")
        assert execute("SELECT * FROM program_files") == [(*before[0], None)]
        assert execute("SELECT * FROM program_versions") == []

        execute(
            "INSERT INTO program_versions (id, program_id, seq, version, notes)"
            " VALUES (:id, :program, 1, '1.0', '')",
            id=str(record_id),
            program=str(program_id),
        )
        execute("UPDATE program_files SET version_id = :id", id=str(record_id))
        migrate(command.downgrade, "0015")
        assert execute("SELECT * FROM program_files") == before
    finally:
        engine.dispose()
        with admin.begin() as connection:
            connection.execute(text(f"DROP DATABASE {name}"))
        admin.dispose()
