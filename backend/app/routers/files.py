"""파일 올리기, 내려받기, 삭제 (API 계약 5장)."""

import asyncio
import math
import uuid
from typing import Annotated

from fastapi import APIRouter, Header, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse

from app.access import CurrentMember, CurrentViewer, EditableProgram, find_visible_file
from app.db import SessionDep
from app.inputs import FileName
from app.models import FileKind
from app.routers.programs import ProgramFileItem, describe_file
from app.security import ClientIpDep, RateLimiterDep
from app.services import files, storage
from app.services.usage import count_download

router = APIRouter(prefix="/api")


@router.post("/programs/{program_id}/files", status_code=201)
async def upload_file(
    request: Request,
    kind: FileKind,
    filename: FileName,
    target: EditableProgram,
    member: CurrentMember,
    session: SessionDep,
) -> ProgramFileItem:
    """본문을 선언하지 않아야 FastAPI가 먼저 읽지 않는다. DB와 디스크 작업은 스레드로 넘긴다."""
    settings = request.app.state.settings
    data_dir = settings.data_dir
    program_id, member_id = target.id, member.id  # 확인이 끝나면 객체가 만료된다.
    length = request.headers.get("content-length", "")
    await run_in_threadpool(
        files.check_upload,
        session,
        settings,
        program=target,
        kind=kind,
        name=filename,
        content_length=int(length) if length.isdecimal() else None,
    )

    async def save(temp: storage.TempFile) -> ProgramFileItem:
        file = await run_in_threadpool(
            files.save_file,
            session,
            data_dir=data_dir,
            temp=temp,
            actor_id=member_id,
            program_id=program_id,
            kind=kind,
            name=filename,
        )
        return describe_file(file)

    # 미들웨어의 초과 오류는 422이므로 풀고, 읽으면서 직접 세어 413으로 답한다 (계약 3.6).
    request.state.max_body_bytes = math.inf
    async with storage.temp_file(data_dir) as received:
        await storage.receive(request.stream(), received, files.max_bytes(settings, kind))
        if kind == "installer":
            await run_in_threadpool(storage.check_installer, received.path, filename)
            return await save(received)
        async with storage.temp_file(data_dir) as converted:
            # 메모리를 많이 써서 동시에 하는 수가 정해진 스레드에서 한다. 기다리는 동안 다른 API가
            # 함께 쓰는 스레드를 차지하지 않는다.
            await asyncio.get_running_loop().run_in_executor(
                request.app.state.image_pool,
                storage.convert_image,
                received.path,
                converted,
                kind,
            )
            return await save(converted)


@router.get("/files/{file_id}")
def read_file(
    file_id: uuid.UUID,
    request: Request,
    viewer: CurrentViewer,
    session: SessionDep,
    limiter: RateLimiterDep,
    ip: ClientIpDep,
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    file, program = find_visible_file(session, viewer, file_id)
    installer = file.kind == "installer"
    path = storage.files_dir(request.app.state.settings.data_dir) / file.stored_name
    name = file.original_name if installer else None
    etag = f'"{file.sha256.hex()}"'
    not_modified = if_none_match is not None and _matches(if_none_match, etag)
    if installer and not not_modified:
        count_download(session, limiter, viewer, ip, program, file_id)
    session.rollback()  # 파일을 보내는 동안 DB 연결을 잡고 있지 않는다.

    headers = {
        "ETag": etag,
        "Cache-Control": "private, no-cache",
        "X-Content-Type-Options": "nosniff",
    }
    if not_modified:
        return Response(status_code=304, headers=headers)
    return FileResponse(
        path,
        headers=headers,
        media_type="application/octet-stream" if installer else "image/webp",
        filename=name,  # 있으면 Content-Disposition: attachment가 붙는다.
    )


def _matches(if_none_match: str, etag: str) -> bool:
    tags = [item.strip().removeprefix("W/") for item in if_none_match.split(",")]
    return "*" in tags or etag in tags


@router.delete("/files/{file_id}", status_code=204)
def delete_file(file_id: uuid.UUID, member: CurrentMember, session: SessionDep) -> None:
    files.delete_file(session, actor_id=member.id, file_id=file_id)
