"""파일 올리기, 내려받기, 삭제, 용량, 정리 (2단계 API 계약 5장, 6장, TRD 9장)."""

import asyncio
import hashlib
import io
import os
import threading
import time
import tracemalloc
import uuid
import zlib
from collections.abc import AsyncIterator, Callable, Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from functools import partial
from pathlib import Path
from typing import Any, get_args

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import func, select, text
from sqlalchemy.exc import OperationalError
from starlette.types import Message, Receive, Scope, Send

import app.services.files as service
from app.access import lock_for_upload
from app.config import Settings
from app.db import run_transaction
from app.models import (
    DeletedFile,
    FileKind,
    Program,
    ProgramFile,
    Setting,
    User,
    UserStatus,
    utcnow,
)
from app.services import cleanup, storage
from app.services.cleanup import FileCleaner
from tests.test_app import assert_error, read_logs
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

__all__ = ["world"]  # 권한 표의 준비 코드를 함께 쓴다.

FILES = "/api/files"
KINDS: tuple[FileKind, ...] = get_args(FileKind)
ZIP = b"PK\x03\x04" + b"z" * 96
WRONG_TYPE = "올릴 수 없는 파일 형식입니다."
QUOTA = "저장 공간이 부족합니다. 쓰지 않는 파일을 지운 뒤 다시 올려 주세요."


def image_bytes(format: str = "PNG", size: tuple[int, int] = (8, 6), **options: Any) -> bytes:
    output = io.BytesIO()
    Image.new(options.pop("mode", "RGB"), size, options.pop("color", None) or 0).save(
        output, format, **options
    )
    return output.getvalue()


PNG = image_bytes()


def upload(
    client: TestClient,
    program_id: Any,
    kind: str = "installer",
    content: Any = None,
    filename: str | None = None,
    **options: Any,
) -> Any:
    if content is None:
        content = ZIP if kind == "installer" else PNG
    params = {"kind": kind, "filename": filename or ("a.zip" if kind == "installer" else "a.png")}
    url = f"{PROGRAMS}/{program_id}/files"
    return client.post(url, params=params, content=content, **options)


def chunked(content: bytes) -> Iterator[bytes]:
    """`Content-Length` 없이 보내 미리 거르는 검사를 지나게 한다."""
    yield content


def stored(tmp_path: Path) -> list[Path]:
    directory = tmp_path / "files"
    return sorted(directory.iterdir()) if directory.exists() else []


def assert_no_tmp(tmp_path: Path) -> None:
    assert list((tmp_path / "tmp").glob("*")) == []


def set_quota(session_factory: SessionFactory, size: int) -> None:
    with session_factory.begin() as session:
        session.merge(Setting(setting_key="storage.user_quota_bytes", setting_value=str(size)))


def deleted_names(session_factory: SessionFactory) -> set[str]:
    with session_factory() as session:
        return set(session.scalars(select(DeletedFile.stored_name)))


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
    return add_program(session_factory, user_id)


# --- 권한 표 (계약 2장, PRD 3장) ---


@pytest.mark.parametrize(("owner_status", "who", "expected"), READ_TABLE)
def test_read_table(world: World, owner_status: UserStatus, who: str, expected: set[str]) -> None:
    owner = world.client("owner")
    uploaded = {
        (visibility, kind): upload(owner, program_id, kind).json()
        for visibility, program_id in world.programs.items()
        for kind in KINDS
    }
    if owner_status == "suspended":
        world.suspend_owner()
    client = world.client(who)
    unknown = without_request_id(client.get(f"{FILES}/{uuid.uuid7()}"))
    assert unknown[0] == 404
    for (visibility, kind), file in uploaded.items():
        # 이어받기와 캐시 확인도 권한 확인이 먼저다.
        requests = [{}, {"Range": "bytes=0-1"}, {"If-None-Match": f'"{file["sha256"]}"'}]
        responses = [client.get(f"{FILES}/{file['id']}", headers=headers) for headers in requests]
        if visibility in expected:
            statuses = [response.status_code for response in responses]
            assert statuses == [200, 206, 304], (visibility, kind)
            assert ("content-disposition" in responses[0].headers) is (kind == "installer")
            continue
        for response in responses:
            assert_error(response, 404, "NOT_FOUND", {})
            assert without_request_id(response) == unknown


@pytest.mark.parametrize(("owner_status", "who", "expected"), WRITE_TABLE)
def test_write_table(
    world: World, owner_status: UserStatus, who: str, expected: dict[str, int], tmp_path: Path
) -> None:
    owner = world.client("owner")
    files = {
        visibility: upload(owner, program_id).json()["id"]
        for visibility, program_id in world.programs.items()
    }
    if owner_status == "suspended":
        world.suspend_owner()
    client = world.client(who)
    unknown = client.delete(f"{FILES}/{uuid.uuid7()}")
    for visibility, program_id in world.programs.items():
        status = expected[visibility]
        before = stored(tmp_path)
        created = [upload(client, program_id, kind) for kind in KINDS]
        # 권한이 없으면 입력 오류나 크기보다 먼저 답한다.
        invalid = client.post(f"{PROGRAMS}/{program_id}/files?kind=wrong", content=b"")
        deleted = client.delete(f"{FILES}/{files[visibility]}")
        if status == 200:
            assert [item.status_code for item in created] == [201] * 3
            assert invalid.status_code == 422
            assert (deleted.status_code, deleted.content) == (204, b"")
            again = client.delete(f"{FILES}/{files[visibility]}")
            assert_error(again, 404, "NOT_FOUND", {})
            assert_error(client.get(f"{FILES}/{files[visibility]}"), 404, "NOT_FOUND", {})
            continue
        for response in (*created, invalid, deleted):
            assert_error(response, status, CODES[status], {})
            if status == 404:
                assert without_request_id(response) == without_request_id(unknown)
        assert stored(tmp_path) == before
        with world.session_factory() as session:
            assert session.get(ProgramFile, uuid.UUID(files[visibility]))
    assert_no_tmp(tmp_path)


def test_access_changes_apply_to_the_next_request(world: World) -> None:
    program_id = world.programs["public"]
    url = f"{FILES}/{upload(world.client('owner'), program_id).json()['id']}"
    visitor = world.client("visitor")
    assert visitor.get(url).status_code == 200
    set_values(world.session_factory, Program, visibility="private")
    assert visitor.get(url).status_code == 404
    set_values(world.session_factory, Program, visibility="public")
    assert visitor.get(url).status_code == 200
    world.suspend_owner()
    assert visitor.get(url).status_code == 404


def test_visitor_and_malformed_id(world: World) -> None:
    visitor, owner = world.client("visitor"), world.client("owner")
    for target in (uuid.uuid7(), "not-a-uuid"):
        assert_error(upload(visitor, target), 401, "UNAUTHENTICATED", {})
        assert_error(visitor.delete(f"{FILES}/{target}"), 401, "UNAUTHENTICATED", {})
        assert_error(upload(owner, target), 404, "NOT_FOUND", {})
        assert_error(owner.get(f"{FILES}/{target}"), 404, "NOT_FOUND", {})
        assert_error(owner.delete(f"{FILES}/{target}"), 404, "NOT_FOUND", {})


def test_origin_is_checked(client: TestClient, program_id: uuid.UUID, tmp_path: Path) -> None:
    response = upload(client, program_id, headers={"Origin": "https://evil.example"})
    assert_error(response, 403, "ORIGIN_MISMATCH", {})
    assert stored(tmp_path) == []


# --- 올리기 ---


def test_installer_is_stored_as_is(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path, session_factory: SessionFactory
) -> None:
    before = client.get(f"{PROGRAMS}/{program_id}").json()
    response = upload(client, program_id, filename="내 도구-1.2.0.ZIP")
    assert response.status_code == 201
    body = response.json()
    assert uuid.UUID(body["id"]).version == 7
    assert body == {
        "id": body["id"],
        "kind": "installer",
        "original_name": "내 도구-1.2.0.ZIP",
        "size": len(ZIP),
        "sha256": hashlib.sha256(ZIP).hexdigest(),
        "created_at": body["created_at"],
    }
    [path] = stored(tmp_path)
    assert path.read_bytes() == ZIP
    assert uuid.UUID(path.name) != uuid.UUID(body["id"])
    assert_no_tmp(tmp_path)

    after = client.get(f"{PROGRAMS}/{program_id}").json()
    assert after["installers"] == [body]
    assert after["updated_at"] == before["updated_at"]  # [K-18]
    assert client.get(ME).json()["storage"]["used_bytes"] == len(ZIP)


@pytest.mark.parametrize(
    ("format", "name"),
    [("PNG", "a.png"), ("JPEG", "a.JPG"), ("JPEG", "a.jpeg"), ("WEBP", "a.webp")],
)
def test_image_becomes_webp(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path, format: str, name: str
) -> None:
    response = upload(client, program_id, "icon", image_bytes(format), name)
    assert response.status_code == 201
    [path] = stored(tmp_path)
    content = path.read_bytes()
    assert Image.open(io.BytesIO(content)).format == "WEBP"
    body = response.json()
    assert body["original_name"] is None
    assert (body["size"], body["sha256"]) == (len(content), hashlib.sha256(content).hexdigest())
    assert_no_tmp(tmp_path)


@pytest.mark.parametrize(("kind", "expected"), [("icon", (256, 512)), ("screenshot", (1280, 2560))])
def test_image_is_rotated_shrunk_and_stripped(
    client: TestClient, program_id: uuid.UUID, kind: str, expected: tuple[int, int]
) -> None:
    exif = Image.Exif()
    exif[0x0112] = 6  # 오른쪽으로 90도 돌려야 바르게 보인다
    exif[0x010F] = "SECRET-CAMERA"
    exif.get_ifd(0x8825)[1] = "N"  # 위치
    options = {"exif": exif, "comment": b"SECRET-COMMENT", "icc_profile": b"SECRET-ICC"}
    content = image_bytes("JPEG", (3000, 1500), **options)
    assert b"SECRET" in content
    file_id = upload(client, program_id, kind, content, "a.jpg").json()["id"]
    downloaded = client.get(f"{FILES}/{file_id}").content
    image = Image.open(io.BytesIO(downloaded))
    assert image.size == expected
    assert not image.getexif()
    assert b"SECRET" not in downloaded
    assert {b"EXIF", b"XMP ", b"ICCP"} & {downloaded[i : i + 4] for i in range(200)} == set()


@pytest.mark.parametrize(
    ("mode", "color", "expected"),
    [
        ("RGBA", (255, 0, 0, 0), None),
        ("LA", (200, 255), (200, 200, 200)),
        ("P", 0, (0, 0, 0)),
        ("1", 1, (255, 255, 255)),
        ("I;16", 128 * 256, (128, 128, 128)),
    ],
)
def test_image_modes(mode: str, color: Any, expected: tuple[int, ...] | None) -> None:
    source = Image.open(io.BytesIO(image_bytes(mode=mode, color=color)))
    result = storage._shrink(source, 512)
    pixel = result.convert("RGBA").getpixel((0, 0))
    assert isinstance(pixel, tuple)
    if expected is None:
        assert (result.mode, pixel[3]) == ("RGBA", 0)
    else:
        assert all(abs(a - b) <= 1 for a, b in zip(pixel, (*expected, 255), strict=True))


def test_cmyk_and_animated_images(client: TestClient, program_id: uuid.UUID) -> None:
    cmyk = image_bytes("JPEG", mode="CMYK")
    assert upload(client, program_id, "screenshot", cmyk, "a.jpg").status_code == 201
    frames = [Image.new("RGB", (8, 8), color) for color in ("red", "blue")]
    output = io.BytesIO()
    frames[0].save(output, "WEBP", save_all=True, append_images=frames[1:], lossless=True)
    response = upload(client, program_id, "screenshot", output.getvalue(), "a.webp")
    image = Image.open(io.BytesIO(client.get(f"{FILES}/{response.json()['id']}").content))
    assert getattr(image, "n_frames", 1) == 1
    pixel = image.convert("RGB").getpixel((4, 4))
    assert isinstance(pixel, tuple) and pixel[0] > 200 > pixel[2]


def test_new_icon_replaces_the_old_one(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path, session_factory: SessionFactory
) -> None:
    old = upload(client, program_id, "icon").json()
    [old_path] = stored(tmp_path)
    # 이전 아이콘을 빼면 들어가지만 더하면 넘는 한도
    set_quota(session_factory, old["size"] + 10)
    new = upload(client, program_id, "icon").json()
    assert client.get(f"{PROGRAMS}/{program_id}").json()["icon"] == new
    assert new["id"] != old["id"]
    assert_error(client.get(f"{FILES}/{old['id']}"), 404, "NOT_FOUND", {})
    assert deleted_names(session_factory) == {old_path.name}
    assert client.get(ME).json()["storage"]["used_bytes"] == new["size"]
    assert len(stored(tmp_path)) == 2  # 실제 파일은 24시간 뒤에 지운다

    # 바꾸는 데 실패하면 기존 아이콘이 남는다.
    assert upload(client, program_id, "icon", b"broken").status_code == 415
    set_quota(session_factory, 1)
    assert_error(upload(client, program_id, "icon"), 413, "QUOTA_EXCEEDED", {})
    assert client.get(f"{PROGRAMS}/{program_id}").json()["icon"] == new
    assert client.get(f"{FILES}/{new['id']}").status_code == 200
    assert len(stored(tmp_path)) == 2


@pytest.mark.parametrize(
    ("kind", "message"),
    [
        ("screenshot", "스크린샷은 10장까지 올릴 수 있습니다."),
        ("installer", "설치 파일은 10개까지 올릴 수 있습니다."),
    ],
)
def test_count_limit_and_order(
    client: TestClient, program_id: uuid.UUID, kind: str, message: str
) -> None:
    uploaded = [upload(client, program_id, kind).json() for _ in range(10)]
    response = upload(client, program_id, kind)
    assert assert_error(response, 409, "FILE_COUNT_EXCEEDED", {}) == message
    assert client.get(f"{PROGRAMS}/{program_id}").json()[f"{kind}s"] == uploaded

    # 가운데를 지우고 다시 올리면 맨 뒤에 온다.
    removed = uploaded.pop(4)
    assert client.delete(f"{FILES}/{removed['id']}").status_code == 204
    uploaded.append(upload(client, program_id, kind).json())
    assert client.get(f"{PROGRAMS}/{program_id}").json()[f"{kind}s"] == uploaded


# --- 입력과 형식 ---


def test_input_errors(client: TestClient, program_id: uuid.UUID, tmp_path: Path) -> None:
    url = f"{PROGRAMS}/{program_id}/files"
    invalid, missing = "입력값이 올바르지 않습니다.", "필수 항목입니다."
    for query, fields in (
        ("", {"kind": missing, "filename": missing}),
        ("?kind=video&filename=a.zip", {"kind": invalid}),
        ("?kind=installer&filename=", {"filename": invalid}),
        ("?kind=installer&filename=dir/", {"filename": invalid}),
        ("?kind=installer&filename=%00%E2%80%AE", {"filename": invalid}),
        (
            f"?kind=installer&filename={'a' * 252}.zip",
            {"filename": "255자까지 입력할 수 있습니다."},
        ),
    ):
        assert_error(client.post(url + query, content=ZIP), 422, "VALIDATION_ERROR", fields)
    assert stored(tmp_path) == []
    assert upload(client, program_id, filename="가" * 251 + ".zip").status_code == 201


@pytest.mark.parametrize("content", [b"", chunked(b"")])
@pytest.mark.parametrize("kind", KINDS)
def test_empty_file(
    client: TestClient, program_id: uuid.UUID, kind: str, content: Any, tmp_path: Path
) -> None:
    fields = {"file": "빈 파일은 올릴 수 없습니다."}
    response = upload(client, program_id, kind, content)
    assert_error(response, 422, "VALIDATION_ERROR", fields)
    assert stored(tmp_path) == []
    assert_no_tmp(tmp_path)


def test_website_has_no_installers(
    client: TestClient, session_factory: SessionFactory, user_id: uuid.UUID
) -> None:
    program_id = add_program(
        session_factory, user_id, type="website", website_url="https://example.com"
    )
    fields = {"kind": "웹사이트에는 설치 파일을 올릴 수 없습니다."}
    assert_error(upload(client, program_id), 422, "VALIDATION_ERROR", fields)
    assert upload(client, program_id, "icon").status_code == 201


HEADS = {
    "exe": b"MZ",
    "msi": b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",
    "msix": b"PK\x03\x04",
    "zip": b"PK\x03\x04",
    "7z": b"7z\xbc\xaf\x27\x1c",
    "tar.gz": b"\x1f\x8b",
    "dmg": b"\x78\xda",
    "pkg": b"xar!",
    "deb": b"!<arch>\n",
    "rpm": b"\xed\xab\xee\xdb",
    "AppImage": b"\x7fELF",
    "apk": b"PK\x03\x04",
    "ipa": b"PK\x03\x04",
}


@pytest.mark.parametrize("extension", HEADS)
def test_installer_formats(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path, extension: str
) -> None:
    name = f"tool.{extension}"
    assert upload(client, program_id, content=HEADS[extension] + b"x", filename=name).is_success
    # 다른 형식의 내용이면 거절한다.
    wrong = b"MZ" if extension != "exe" else b"PK\x03\x04"
    response = upload(client, program_id, content=wrong + b"x" * 20, filename=name)
    assert assert_error(response, 415, "FILE_TYPE_NOT_ALLOWED", {}) == WRONG_TYPE
    assert len(stored(tmp_path)) == 1
    assert_no_tmp(tmp_path)


@pytest.mark.parametrize(
    ("kind", "name", "content"),
    [
        ("installer", "a.html", b"<script>"),
        ("installer", "a.zip.html", ZIP),
        ("installer", "a.gz", b"\x1f\x8b"),
        ("installer", "zip", ZIP),
        ("installer", "a.exe\u202egnp.html", b"MZ"),
        ("installer", "a.png", PNG),
        ("installer", "a.zip", b"<html><script>alert(1)</script>"),
        ("icon", "a.zip", PNG),
        ("icon", "a.svg", b"<svg onload='alert(1)'/>"),
        ("icon", "a.gif", image_bytes("GIF")),
        # 확장자는 맞지만 내용이 다르다.
        ("icon", "a.png", image_bytes("GIF")),
        ("screenshot", "a.png", b"<html><script>alert(1)</script>"),
        ("screenshot", "a.png", b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
        ("screenshot", "a.jpg", b"%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 9 9\n"),
        # 앞부분만 맞는 깨진 이미지
        ("screenshot", "a.png", PNG[:40]),
        ("screenshot", "a.jpg", image_bytes("JPEG", (200, 200))[:400]),
        ("screenshot", "a.webp", image_bytes("WEBP", (200, 200))[:30]),
    ],
)
def test_wrong_format(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path, kind: str, name: str, content: bytes
) -> None:
    # Content-Type은 보지 않는다. 이미지라고 해도 마찬가지다.
    response = upload(
        client, program_id, kind, content, name, headers={"Content-Type": "image/png"}
    )
    assert assert_error(response, 415, "FILE_TYPE_NOT_ALLOWED", {}) == WRONG_TYPE
    assert stored(tmp_path) == []
    assert_no_tmp(tmp_path)


def test_script_hidden_in_an_image_does_not_survive(
    client: TestClient, program_id: uuid.UUID
) -> None:
    file = upload(client, program_id, "icon", PNG + b"<script>alert(1)</script>").json()
    response = client.get(f"{FILES}/{file['id']}")
    assert response.headers["content-type"] == "image/webp"
    assert b"script" not in response.content


@pytest.mark.parametrize(
    ("sent", "saved"),
    [
        ("../../etc/evil.zip", "evil.zip"),
        ("..\\..\\windows\\evil.zip", "evil.zip"),
        ("/abs/evil.zip", "evil.zip"),
        ("C:\\evil.zip", "evil.zip"),
        ("a\r\nX-Injected: 1.zip", "aX-Injected: 1.zip"),
        ("\u202egpj.exe\u2066.zip", "gpj.exe.zip"),
        ('"quoted";x.zip', '"quoted";x.zip'),
        ("\u1112\u1161\u11ab.zip", "한.zip"),
    ],
)
def test_file_name_never_becomes_a_path(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path, sent: str, saved: str
) -> None:
    body = upload(client, program_id, filename=sent).json()
    assert body["original_name"] == saved
    [path] = stored(tmp_path)
    uuid.UUID(path.name)
    assert {item.name for item in tmp_path.iterdir()} == {"files", "tmp"}
    assert not list(tmp_path.parent.glob("evil*"))
    response = client.get(f"{FILES}/{body['id']}")
    assert "x-injected" not in response.headers
    assert response.headers["content-disposition"].startswith("attachment; filename")


@pytest.mark.parametrize("path", ["..%2F..%2Fsecret.txt", "%2e%2e/secret.txt", "../secret.txt"])
def test_download_path_traversal(client: TestClient, tmp_path: Path, path: str) -> None:
    (tmp_path / "secret.txt").write_text("secret")
    response = client.get(f"{FILES}/{path}")
    assert response.status_code == 404
    assert "secret" not in response.text


# --- 크기 ---


@pytest.fixture
def small_limits(settings: Settings) -> None:
    settings.max_installer_bytes = 200
    settings.max_image_bytes = 1536


@pytest.mark.parametrize(
    ("kind", "limit", "text"), [("installer", 200, "200B"), ("screenshot", 1536, "1.5KB")]
)
@pytest.mark.parametrize("wrap", [bytes, chunked])
def test_size_limit(
    small_limits: None,
    client: TestClient,
    program_id: uuid.UUID,
    tmp_path: Path,
    kind: str,
    limit: int,
    text: str,
    wrap: Callable[[bytes], Any],
) -> None:
    head = ZIP if kind == "installer" else PNG
    response = upload(client, program_id, kind, wrap(head.ljust(limit + 1, b"\0")))
    message = f"파일이 너무 큽니다. 최대 {text}까지 올릴 수 있습니다."
    assert assert_error(response, 413, "FILE_TOO_LARGE", {}) == message
    assert stored(tmp_path) == []
    assert_no_tmp(tmp_path)
    assert upload(client, program_id, kind, wrap(head.ljust(limit, b"\0"))).status_code == 201


def test_default_limit_messages() -> None:
    assert "최대 10MB까지" in storage.file_too_large(10 * 1024**2).message
    assert "최대 500MB까지" in storage.file_too_large(500 * 1024**2).message
    assert "최대 1.5GB까지" in storage.file_too_large(1536 * 1024**2).message


def through(
    client: TestClient,
    *,
    receive_with: Callable[[Receive], Receive] | None = None,
    on_send: Callable[[Message], None] | None = None,
) -> TestClient:
    """같은 회원으로, ASGI 메시지를 지켜보거나 바꾸는 클라이언트."""

    async def wrapped(scope: Scope, receive: Receive, send: Send) -> None:
        async def watched_send(message: Message) -> None:
            if on_send:
                on_send(message)
            await send(message)

        await client.app(scope, receive_with(receive) if receive_with else receive, watched_send)

    result = TestClient(wrapped, base_url="https://testserver", headers=dict(client.headers))
    result.cookies = client.cookies
    return result


def checked_out(app: FastAPI) -> int:
    count: int = app.state.session_factory.kw["bind"].pool.checkedout()
    return count


def test_reading_stops_at_the_limit_without_a_db_connection(
    app: FastAPI, settings: Settings, client: TestClient, program_id: uuid.UUID, tmp_path: Path
) -> None:
    settings.max_installer_bytes = 3 * 1024 * 1024
    chunk = b"x" * 65536
    sent, connections, on_disk = 0, set(), 0

    def endless(_: Receive) -> Receive:
        async def receive() -> Message:
            nonlocal sent, on_disk
            sent += 1
            connections.add(checked_out(app))
            on_disk = max([0, *(p.stat().st_size for p in (tmp_path / "tmp").glob("*"))])
            return {"type": "http.request", "body": chunk, "more_body": True}

        return receive

    response = upload(through(client, receive_with=endless), program_id, content=chunked(b"x"))
    assert_error(response, 413, "FILE_TOO_LARGE", {})
    assert sent == 3 * 16 + 1
    assert connections == {0}
    assert on_disk >= 1024 * 1024  # 다 받기 전에 디스크에 쓴다
    assert_no_tmp(tmp_path)


def test_large_body_is_not_kept_in_memory(tmp_path: Path) -> None:
    size = 40 * 1024 * 1024

    async def body() -> AsyncIterator[bytes]:
        for _ in range(size // 65536):
            yield bytes(65536)

    async def run() -> int:
        async with storage.temp_file(tmp_path) as temp:
            await storage.receive(body(), temp, size)
            assert temp.path.stat().st_size == temp.size == size
            return tracemalloc.get_traced_memory()[1]

    tracemalloc.start()
    try:
        assert asyncio.run(run()) < 8 * 1024 * 1024
    finally:
        tracemalloc.stop()


def test_cancelled_upload_leaves_nothing(
    client: TestClient,
    program_id: uuid.UUID,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def disconnecting(_: Receive) -> Receive:
        messages: list[Message] = [
            {"type": "http.request", "body": ZIP, "more_body": True},
            {"type": "http.disconnect"},
        ]

        async def receive() -> Message:
            return messages.pop(0)

        return receive

    capsys.readouterr()
    response = upload(through(client, receive_with=disconnecting), program_id)
    assert response.status_code == 422
    assert "unhandled" not in capsys.readouterr().out
    assert stored(tmp_path) == []
    assert_no_tmp(tmp_path)


@pytest.mark.parametrize(("size", "status"), [((8000, 5000), 201), ((8000, 5001), 413)])
def test_pixel_limit(
    client: TestClient, program_id: uuid.UUID, size: tuple[int, int], status: int
) -> None:
    response = upload(client, program_id, "screenshot", image_bytes(size=size, mode="1"))
    assert response.status_code == status
    if status == 413:
        message = assert_error(response, 413, "FILE_TOO_LARGE", {})
        assert message == "이미지가 너무 큽니다. 4천만 화소까지 올릴 수 있습니다."


def test_decompression_bomb_is_refused_before_decoding(
    client: TestClient, program_id: uuid.UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    bomb = image_bytes(size=(20000, 20000), mode="1")
    assert len(bomb) < 100_000

    def fail(*args: Any) -> None:
        pytest.fail("화소를 풀었다")

    monkeypatch.setattr(storage, "_shrink", fail)
    assert_error(upload(client, program_id, "icon", bomb), 413, "FILE_TOO_LARGE", {})


PROGRESSIVE = image_bytes("JPEG", (64, 64), progressive=True)
# 마지막 스캔과 그 허프만 표. 되풀이해 붙여도 올바른 JPEG다.
LAST_SCAN = PROGRESSIVE[PROGRESSIVE.rindex(b"\xff\xc4") : -2]
SCANS = PROGRESSIVE.count(b"\xff\xda")
EXTRA_SCANS = 300


def with_scans(extra: bytes) -> bytes:
    return PROGRESSIVE[:-2] + extra + PROGRESSIVE[-2:]


def app_segment(payload: bytes, marker: int = 0xE1) -> bytes:
    return bytes([0xFF, marker]) + (len(payload) + 2).to_bytes(2, "big") + payload


def with_header(segments: bytes) -> bytes:
    return PROGRESSIVE[:2] + segments + PROGRESSIVE[2:]


def png_chunks(kind: bytes, count: int) -> bytes:
    chunk = bytes(4) + kind + zlib.crc32(kind).to_bytes(4, "big")
    position = PNG.index(b"IDAT") - 4
    return PNG[:position] + chunk * count + PNG[position:]


@pytest.mark.parametrize(
    ("name", "content"),
    [
        ("a.jpg", with_scans(LAST_SCAN * (storage.MAX_JPEG_SCANS - SCANS + 1))),
        # 스캔 수를 적게 세게 하려는 파일
        ("a.jpg", with_scans((app_segment(b"\xff\xd9", 0xFE) + LAST_SCAN) * EXTRA_SCANS)),
        ("a.jpg", with_scans((b"junk\xff\x00\xff\xff" + LAST_SCAN) * EXTRA_SCANS)),
        ("a.jpg", with_scans((b"\xff\xd0" + LAST_SCAN) * EXTRA_SCANS)),
        ("a.jpg", with_scans(app_segment(b"\xff\xd9", 0xDF) + LAST_SCAN * EXTRA_SCANS)),
        ("a.jpg", with_header(b"\xff\xd9")),
        # 풀기 전에 읽는 구간이 아주 많은 파일. 아주 짧은 EXIF는 수의 제곱에 비례해 느려진다.
        ("a.jpg", with_header(app_segment(b"Exif\0\0x") * 5000)),
        ("a.jpg", with_header(b"\xff\x00" * 5000)),
        ("a.png", png_chunks(b"prVt", storage.MAX_PNG_CHUNKS)),
        ("a.png", png_chunks(b"IDAT", storage.MAX_PNG_CHUNKS)),
        # 내용으로 판단하므로 이름을 바꿔도 같다.
        ("a.webp", with_scans(LAST_SCAN * EXTRA_SCANS)),
    ],
)
def test_slow_image_is_refused_before_opening(
    client: TestClient,
    program_id: uuid.UUID,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    name: str,
    content: bytes,
) -> None:
    monkeypatch.setattr(Image, "open", lambda *args, **kwargs: pytest.fail("열었다"))
    response = upload(client, program_id, "icon", content, name)
    assert_error(response, 415, "FILE_TYPE_NOT_ALLOWED", {})
    assert stored(tmp_path) == []
    assert_no_tmp(tmp_path)


def test_ordinary_images_pass_the_structure_check(
    client: TestClient, program_id: uuid.UUID
) -> None:
    looks_like_scans = b"\xff\xda" * EXTRA_SCANS
    noise = Image.frombytes("RGB", (300, 200), os.urandom(180_000))
    progressive, restarts, multi, animated = (io.BytesIO() for _ in range(4))
    noise.save(progressive, "JPEG", progressive=True, quality=95)
    noise.save(restarts, "JPEG", restart_marker_blocks=1)
    noise.save(multi, "MPO", save_all=True, append_images=[noise, noise])
    noise.save(animated, "PNG", save_all=True, append_images=[noise.rotate(90)])
    for content in (
        progressive.getvalue(),
        restarts.getvalue(),  # 재시작 표시는 구간으로 세지 않는다
        multi.getvalue(),
        animated.getvalue(),
        with_scans(LAST_SCAN * (storage.MAX_JPEG_SCANS - SCANS)),
        # EXIF의 미리 보기, 메타데이터의 우연한 값, 뒤에 붙은 동영상(모션 포토)
        with_header(app_segment(b"Exif\0\0" + PROGRESSIVE)),
        with_header(app_segment(b"meta" + looks_like_scans, 0xED)),
        PROGRESSIVE + looks_like_scans,
    ):
        response = upload(client, program_id, "icon", content, "a.jpg")
        assert response.status_code == 201, response.text


def test_very_thin_image(client: TestClient, program_id: uuid.UUID) -> None:
    thin = image_bytes(size=(30000, 1))
    file = upload(client, program_id, "screenshot", thin).json()
    content = client.get(f"{FILES}/{file['id']}").content
    assert Image.open(io.BytesIO(content)).size == (2560, 1)


# --- 용량 ---


def test_quota(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path, session_factory: SessionFactory
) -> None:
    set_quota(session_factory, 250)
    first = upload(client, program_id).json()
    assert upload(client, program_id, content=ZIP[:50]).status_code == 201
    for content in (ZIP + b"z", chunked(ZIP + b"z")):  # 미리 거를 때와 저장할 때
        response = upload(client, program_id, content=content)
        assert assert_error(response, 413, "QUOTA_EXCEEDED", {}) == QUOTA
    assert len(stored(tmp_path)) == 2
    assert_no_tmp(tmp_path)
    assert upload(client, program_id, content=ZIP).status_code == 201  # 딱 맞으면 된다
    assert client.get(ME).json()["storage"]["used_bytes"] == 250

    client.delete(f"{FILES}/{first['id']}")
    storage_info = client.get(ME).json()["storage"]
    assert (storage_info["used_bytes"], storage_info["quota_bytes"]) == (150, 250)
    set_quota(session_factory, 10)  # 줄여도 기존 파일은 그대로다
    assert client.get(ME).json()["storage"] == storage_info | {"quota_bytes": 10}
    assert_error(upload(client, program_id, "screenshot"), 413, "QUOTA_EXCEEDED", {})

    client.delete(f"{PROGRAMS}/{program_id}")
    assert client.get(ME).json()["storage"]["used_bytes"] == 0


def test_admin_uploads_count_for_the_owner(world: World) -> None:
    set_quota(world.session_factory, 150)
    owner, admin = world.client("owner"), world.client("admin")
    assert upload(admin, world.programs["private"]).status_code == 201
    assert owner.get(ME).json()["storage"]["used_bytes"] == len(ZIP)
    assert admin.get(ME).json()["storage"]["used_bytes"] == 0
    assert_error(upload(owner, world.programs["public"]), 413, "QUOTA_EXCEEDED", {})
    # 관리자가 소유한 프로그램에도 한도가 있고, 남의 사용량과 섞이지 않는다.
    admin_id = world.users["admin"]
    assert admin_id
    own = add_program(world.session_factory, admin_id)
    assert upload(admin, own).status_code == 201
    assert_error(upload(admin, own), 413, "QUOTA_EXCEEDED", {})


def send_together(calls: Sequence[Callable[[], Any]]) -> list[Any]:
    barrier = threading.Barrier(len(calls))

    def run(call: Callable[[], Any]) -> Any:
        barrier.wait()
        return call()

    with ThreadPoolExecutor(len(calls)) as pool:
        return list(pool.map(run, calls))


def test_concurrent_uploads_never_exceed_the_quota(world: World, tmp_path: Path) -> None:
    """프로그램과 올리는 사람이 달라도 소유자가 같으면 한도 하나를 나눠 쓴다."""
    set_quota(world.session_factory, 350)
    clients = [(world.client(who), world.programs[v]) for who in ("owner", "admin") for v in
               ("public", "members", "private")] * 2  # fmt: skip
    calls = [partial(upload, c, p, content=chunked(ZIP)) for c, p in clients]
    responses = send_together(calls)
    assert sorted(item.status_code for item in responses) == [201] * 3 + [413] * 9
    assert world.client("owner").get(ME).json()["storage"]["used_bytes"] == 300
    assert len(stored(tmp_path)) == 3
    assert_no_tmp(tmp_path)


def test_admin_upload_waits_for_the_owner_row(world: World, tmp_path: Path) -> None:
    """관리자 자신의 행만 잠그면, 소유자가 다른 프로그램에 올리는 중인 파일을 세지 못한다."""
    set_quota(world.session_factory, 150)
    admin = world.client("admin")
    waiting = text("SELECT COUNT(*) FROM information_schema.innodb_trx WHERE trx_state='LOCK WAIT'")
    factory = world.session_factory
    with ThreadPoolExecutor(1) as pool, factory() as first, factory() as watcher:
        first.get_one(User, world.users["owner"], with_for_update=True)
        first.add(
            ProgramFile(
                program_id=world.programs["private"],
                kind="installer",
                original_name="a.zip",
                stored_name=str(uuid.uuid4()),
                size=100,
                sha256=bytes(32),
            )
        )
        first.flush()
        second = pool.submit(upload, admin, world.programs["public"])
        deadline = time.monotonic() + 10
        while not second.done() and not watcher.scalar(waiting) and time.monotonic() < deadline:
            time.sleep(0.05)
        first.commit()
        assert_error(second.result(), 413, "QUOTA_EXCEEDED", {})
    assert stored(tmp_path) == []


def test_concurrent_uploads_respect_counts(
    app: FastAPI,
    client: TestClient,
    session_factory: SessionFactory,
    user_id: uuid.UUID,
    program_id: uuid.UUID,
    tmp_path: Path,
) -> None:
    for _ in range(9):
        upload(client, program_id)
    clients = [client_for(app, session_factory, user_id) for _ in range(4)]
    responses = send_together([partial(upload, c, program_id) for c in clients])
    assert sorted(item.status_code for item in responses) == [201, 409, 409, 409]
    assert len(stored(tmp_path)) == 10

    icons = send_together([partial(upload, c, program_id, "icon") for c in clients])
    assert [item.status_code for item in icons] == [201] * 4
    with session_factory() as session:
        statement = select(func.count()).where(ProgramFile.kind == "icon")
        assert session.scalar(statement) == 1
    assert len(deleted_names(session_factory)) == 3


# --- 올리는 사이에 바뀐 것 ---


@pytest.fixture
def meanwhile(monkeypatch: pytest.MonkeyPatch) -> Callable[[Callable[[], Any]], None]:
    """본문을 다 받고 트랜잭션을 시작한 뒤, 행을 잠그기 전에 실행한다."""

    def install(action: Callable[[], Any]) -> None:
        original, pending = lock_for_upload, [action]

        def lock(*args: Any) -> Program:
            if pending:
                pending.pop()()
            return original(*args)

        monkeypatch.setattr(service, "lock_for_upload", lock)

    return install


def test_program_deleted_meanwhile(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path, meanwhile: Any
) -> None:
    meanwhile(lambda: client.delete(f"{PROGRAMS}/{program_id}"))
    assert_error(upload(client, program_id), 404, "NOT_FOUND", {})
    assert stored(tmp_path) == []
    assert_no_tmp(tmp_path)


def test_type_changed_meanwhile(
    client: TestClient,
    program_id: uuid.UUID,
    tmp_path: Path,
    meanwhile: Any,
    session_factory: SessionFactory,
) -> None:
    change = {"type": "website", "website_url": "https://example.com"}
    meanwhile(lambda: set_values(session_factory, Program, **change))
    fields = {"kind": "웹사이트에는 설치 파일을 올릴 수 없습니다."}
    assert_error(upload(client, program_id), 422, "VALIDATION_ERROR", fields)
    assert stored(tmp_path) == []


def test_rights_lost_meanwhile(world: World, tmp_path: Path, meanwhile: Any) -> None:
    owner, admin = world.client("owner"), world.client("admin")
    other = world.users["other"]
    meanwhile(lambda: set_values(world.session_factory, Program, owner_id=other))
    assert_error(upload(owner, world.programs["public"]), 403, "FORBIDDEN", {})
    set_values(world.session_factory, Program, owner_id=world.users["owner"])

    meanwhile(world.suspend_owner)
    assert_error(upload(owner, world.programs["public"]), 401, "UNAUTHENTICATED", {})
    assert stored(tmp_path) == []

    def demote() -> None:
        with world.session_factory.begin() as session:
            session.get_one(User, world.users["admin"]).role = "member"

    meanwhile(demote)
    assert_error(upload(admin, world.programs["private"]), 404, "NOT_FOUND", {})
    assert stored(tmp_path) == []


def test_failed_transaction_removes_the_file(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path, meanwhile: Any
) -> None:
    def fail() -> None:
        raise OperationalError("", {}, Exception(2013))

    meanwhile(fail)
    with client_raising_off(client) as quiet:
        assert_error(upload(quiet, program_id), 500, "INTERNAL_ERROR", {})
    assert stored(tmp_path) == []
    assert client.get(f"{PROGRAMS}/{program_id}").json()["installers"] == []


def client_raising_off(client: TestClient) -> TestClient:
    result = TestClient(
        client.app,
        base_url="https://testserver",
        headers=dict(client.headers),
        raise_server_exceptions=False,
    )
    result.cookies = client.cookies
    return result


def test_file_stays_when_the_commit_succeeded_but_the_answer_was_lost(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    original = run_transaction

    def lose_answer(*args: Any) -> None:
        original(*args)
        raise OperationalError("", {}, Exception(2013))

    monkeypatch.setattr(service, "run_transaction", lose_answer)
    assert upload(client_raising_off(client), program_id).status_code == 500
    monkeypatch.undo()
    [file] = client.get(f"{PROGRAMS}/{program_id}").json()["installers"]
    assert client.get(f"{FILES}/{file['id']}").content == ZIP


def test_type_change_waits_for_a_running_upload(client: TestClient, program_id: uuid.UUID) -> None:
    """설치 파일과 종류를 함께 바꿔도 웹사이트에 설치 파일이 남지 않는다."""
    program = client.get(f"{PROGRAMS}/{program_id}").json()
    body = {
        "expected_updated_at": program["updated_at"],
        "type": "website",
        "website_url": "https://example.com",
    }
    uploaded, changed = send_together(
        [
            lambda: upload(client, program_id),
            lambda: client.patch(f"{PROGRAMS}/{program_id}", json=body),
        ]
    )
    assert sorted([uploaded.is_success, changed.is_success]) == [False, True]


# --- 내려받기 ---


def test_installer_headers(client: TestClient, program_id: uuid.UUID) -> None:
    body = upload(client, program_id, filename="내 도구.zip").json()
    response = client.get(f"{FILES}/{body['id']}")
    assert response.content == ZIP
    headers = response.headers
    assert headers["content-type"] == "application/octet-stream"
    name = "%EB%82%B4%20%EB%8F%84%EA%B5%AC.zip"
    assert headers["content-disposition"] == f"attachment; filename*=utf-8''{name}"
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["cache-control"] == "private, no-cache"
    assert headers["etag"] == f'"{body["sha256"]}"'
    assert headers["content-length"] == str(len(ZIP))


def test_image_headers(client: TestClient, program_id: uuid.UUID) -> None:
    body = upload(client, program_id, "icon").json()
    headers = client.get(f"{FILES}/{body['id']}").headers
    assert headers["content-type"] == "image/webp"
    assert "content-disposition" not in headers
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["cache-control"] == "private, no-cache"


def test_range(client: TestClient, program_id: uuid.UUID) -> None:
    body = upload(client, program_id).json()
    url = f"{FILES}/{body['id']}"
    etag = f'"{body["sha256"]}"'
    part = client.get(url, headers={"Range": "bytes=2-5", "If-Range": etag})
    assert (part.status_code, part.content) == (206, ZIP[2:6])
    assert part.headers["content-range"] == f"bytes 2-5/{len(ZIP)}"
    assert part.headers["content-disposition"].startswith("attachment")
    assert part.headers["x-content-type-options"] == "nosniff"
    # 그사이 파일이 달라졌으면 처음부터 다시 준다.
    changed = client.get(url, headers={"Range": "bytes=2-5", "If-Range": '"other"'})
    assert (changed.status_code, changed.content) == (200, ZIP)
    assert client.get(url, headers={"Range": "bytes=1000-"}).status_code == 416
    assert client.get(url, headers={"Range": "lines=1-2"}).status_code == 400


def test_not_modified(client: TestClient, program_id: uuid.UUID) -> None:
    body = upload(client, program_id, "icon").json()
    url, etag = f"{FILES}/{body['id']}", f'"{body["sha256"]}"'
    for value in (etag, f"W/{etag}", f'"other", {etag}', "*"):
        response = client.get(url, headers={"If-None-Match": value})
        assert (response.status_code, response.content) == (304, b"")
        assert response.headers["etag"] == etag
        assert response.headers["cache-control"] == "private, no-cache"
    assert client.get(url, headers={"If-None-Match": '"other"'}).status_code == 200


def test_download_does_not_hold_a_db_connection(
    app: FastAPI, client: TestClient, program_id: uuid.UUID
) -> None:
    file_id = upload(client, program_id).json()["id"]
    connections: list[int] = []
    watching = through(client, on_send=lambda _: connections.append(checked_out(app)))
    assert watching.get(f"{FILES}/{file_id}").content == ZIP
    assert connections and set(connections) == {0}


def test_missing_file_on_disk(client: TestClient, program_id: uuid.UUID, tmp_path: Path) -> None:
    file_id = upload(client, program_id).json()["id"]
    [path] = stored(tmp_path)
    path.unlink()
    response = client_raising_off(client).get(f"{FILES}/{file_id}")
    assert_error(response, 500, "INTERNAL_ERROR", {})


# --- 삭제와 정리 ---


def test_delete_file(
    client: TestClient, program_id: uuid.UUID, tmp_path: Path, session_factory: SessionFactory
) -> None:
    before = client.get(f"{PROGRAMS}/{program_id}").json()
    file_id = upload(client, program_id).json()["id"]
    assert client.delete(f"{FILES}/{file_id}").status_code == 204
    assert client.get(f"{PROGRAMS}/{program_id}").json() == before
    [path] = stored(tmp_path)
    assert deleted_names(session_factory) == {path.name}


def test_deleting_twice_at_once(
    app: FastAPI,
    client: TestClient,
    program_id: uuid.UUID,
    user_id: uuid.UUID,
    session_factory: SessionFactory,
) -> None:
    file_id = upload(client, program_id).json()["id"]
    clients = [client_for(app, session_factory, user_id) for _ in range(4)]
    responses = send_together([partial(c.delete, f"{FILES}/{file_id}") for c in clients])
    assert sorted(item.status_code for item in responses) == [204, 404, 404, 404]


@pytest.fixture
def cleaner(session_factory: SessionFactory, tmp_path: Path) -> Iterator[FileCleaner]:
    cleaner = FileCleaner(session_factory, tmp_path)
    yield cleaner
    cleaner.close()


def age(session_factory: SessionFactory, name: str, hours: float) -> None:
    with session_factory.begin() as session:
        row = session.get_one(DeletedFile, name)
        row.deleted_at = utcnow() - timedelta(hours=hours)


def test_deleted_files_are_removed_after_24_hours(
    client: TestClient,
    program_id: uuid.UUID,
    tmp_path: Path,
    session_factory: SessionFactory,
    cleaner: FileCleaner,
) -> None:
    kept = upload(client, program_id).json()
    [kept_path] = stored(tmp_path)
    for _ in range(2):
        client.delete(f"{FILES}/{upload(client, program_id).json()['id']}")
    old, recent = deleted_names(session_factory)
    age(session_factory, old, 24.1)
    age(session_factory, recent, 23.9)
    assert cleaner.run_once()
    assert {path.name for path in stored(tmp_path)} == {recent, kept_path.name}
    assert deleted_names(session_factory) == {recent}
    assert client.get(f"{FILES}/{kept['id']}").content == ZIP

    client.delete(f"{PROGRAMS}/{program_id}")
    for name in deleted_names(session_factory):
        age(session_factory, name, 25)
    assert cleaner.run_once()
    assert (stored(tmp_path), deleted_names(session_factory)) == ([], set())


def test_failed_removal_is_tried_again(
    tmp_path: Path,
    session_factory: SessionFactory,
    cleaner: FileCleaner,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    (tmp_path / "files").mkdir()
    names = [str(uuid.uuid4()) for _ in range(3)]
    old = utcnow() - timedelta(days=2)
    with session_factory.begin() as session:
        session.add_all([DeletedFile(stored_name=name, deleted_at=old) for name in names])
    for name in names[:2]:  # 세 번째는 이미 없는 파일이다
        (tmp_path / "files" / name).write_bytes(b"x")
    original = Path.unlink

    def unlink(path: Path, missing_ok: bool = False) -> None:
        if path.name == names[0]:
            raise PermissionError(13, "busy")
        original(path, missing_ok=missing_ok)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", unlink)
        assert not cleaner.run_once()
    assert deleted_names(session_factory) == {names[0]}
    assert cleaner.run_once()
    assert (stored(tmp_path), deleted_names(session_factory)) == ([], set())


def test_records_stay_when_the_volume_is_missing(
    tmp_path: Path, session_factory: SessionFactory, cleaner: FileCleaner
) -> None:
    name = str(uuid.uuid4())
    with session_factory.begin() as session:
        session.add(DeletedFile(stored_name=name, deleted_at=utcnow() - timedelta(days=2)))
    assert not cleaner.run_once()
    assert deleted_names(session_factory) == {name}


def test_old_tmp_files_are_removed(tmp_path: Path, cleaner: FileCleaner) -> None:
    (tmp_path / "tmp").mkdir()
    for name, hours in (("old", 24.1), ("recent", 23.9)):
        path = tmp_path / "tmp" / name
        path.write_bytes(b"x")
        at = time.time() - hours * 3600
        os.utime(path, (at, at))
    assert cleaner.run_once()
    assert [path.name for path in (tmp_path / "tmp").iterdir()] == ["recent"]


def test_cleanup_runs_at_startup(
    app: FastAPI, tmp_path: Path, session_factory: SessionFactory
) -> None:
    (tmp_path / "files").mkdir()
    name = str(uuid.uuid4())
    (tmp_path / "files" / name).write_bytes(b"x")
    with session_factory.begin() as session:
        session.add(DeletedFile(stored_name=name, deleted_at=utcnow() - timedelta(days=2)))
    with TestClient(app):
        deadline = time.monotonic() + 10
        while deleted_names(session_factory) and time.monotonic() < deadline:
            time.sleep(0.02)
    assert (stored(tmp_path), deleted_names(session_factory)) == ([], set())


def test_cleanup_repeats_and_survives_errors(
    tmp_path: Path, session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(cleanup, "INTERVAL_SECONDS", 0.01)
    monkeypatch.setattr(cleanup, "RETRY_SECONDS", 0.01)
    runs, enough = [0], threading.Event()

    def crash(*args: Any) -> bool:
        runs[0] += 1
        if runs[0] == 3:
            enough.set()
        raise RuntimeError

    monkeypatch.setattr(cleanup, "clean_deleted_files", crash)
    cleaner = FileCleaner(session_factory, tmp_path)
    assert enough.wait(10)
    cleaner.close()
    assert not cleaner._thread.is_alive()


def test_file_names_are_not_logged(
    client: TestClient, program_id: uuid.UUID, capsys: pytest.CaptureFixture[str]
) -> None:
    upload(client, program_id, filename="sensitive.zip")
    upload(client, program_id, filename="sensitive.html")
    assert "sensitive" not in str(read_logs(capsys))
