"""파일 저장 폴더와 파일 형식 (TRD 9.1, API 계약 5.1). DB는 쓰지 않는다.

올리는 파일은 `tmp/`에 쓰고, 검사가 끝나면 임의 이름으로 `files/`에 옮긴다. 회원이 보낸 이름은
경로에 쓰지 않는다.
"""

import hashlib
import io
import os
import re
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi.concurrency import run_in_threadpool
from PIL import Image, ImageOps
from starlette.requests import ClientDisconnect

from app.errors import AppError, ErrorCode
from app.models import FileKind

IMAGE_EXTENSIONS = ("png", "jpg", "jpeg", "webp")
MAX_PIXELS = 40_000_000
MAX_SIDE: dict[FileKind, int] = {"icon": 512, "screenshot": 2560}
# 변환 하나가 메모리를 약 390MB까지 쓴다(3,970만 화소 RGBA PNG 실측). 둘이면 약 800MB다.
MAX_IMAGE_CONVERSIONS = 2
# 화소와 파일 크기가 작아도 오래 걸리는 이미지를 막는다. JPEG는 스캔마다 이미지 전체를 다시 훑고
# (보통 10개쯤), Pillow는 JPEG 구간과 PNG 청크를 하나씩 파이썬으로 읽는다.
MAX_JPEG_SCANS = 100
MAX_JPEG_SEGMENTS = 1000
MAX_JPEG_HEADER_GAP = 1024
MAX_PNG_CHUNKS = 10_000
WRITE_BYTES = 1024 * 1024

ZIP = (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08")
# 확장자와 파일 앞부분. dmg는 앞부분이 정해져 있지 않아, 다른 형식이 아닌지만 본다.
SIGNATURES: dict[str, tuple[bytes, ...]] = {
    "exe": (b"MZ",),
    "msi": (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",),
    "msix": ZIP,
    "zip": ZIP,
    "7z": (b"7z\xbc\xaf\x27\x1c",),
    "tar.gz": (b"\x1f\x8b",),
    "dmg": (),
    "pkg": (b"xar!",),
    "deb": (b"!<arch>\n",),
    "rpm": (b"\xed\xab\xee\xdb",),
    "appimage": (b"\x7fELF",),
    "apk": ZIP,
    "ipa": ZIP,
}
KNOWN_SIGNATURES = tuple({item for items in SIGNATURES.values() for item in items})

# 한도가 우리 기준과 다르고 경고만 하는 구간이 있어 끄고, 화소를 풀기 전에 직접 확인한다.
Image.MAX_IMAGE_PIXELS = None


def files_dir(data_dir: Path) -> Path:
    return data_dir / "files"


def tmp_dir(data_dir: Path) -> Path:
    return data_dir / "tmp"


# --- 받기 ---


class TempFile:
    """`tmp/`의 새 파일. 쓰면서 크기와 SHA-256을 센다."""

    def __init__(self, data_dir: Path) -> None:
        directory = tmp_dir(data_dir)
        directory.mkdir(exist_ok=True)  # DATA_DIR은 만들지 않는다. 디스크가 없으면 실패해야 한다.
        self.path = directory / str(uuid.uuid4())
        self.size = 0
        self._hash = hashlib.sha256()
        self._file = self.path.open("xb")

    def write(self, data: bytes | bytearray) -> None:
        self._file.write(data)
        self._hash.update(data)
        self.size += len(data)

    def finish(self) -> None:
        """디스크에 남긴다. 기록만 있고 내용이 없는 파일이 생기지 않게 DB보다 먼저 한다."""
        self._file.flush()
        os.fsync(self._file.fileno())
        self._file.close()

    @property
    def sha256(self) -> bytes:
        return self._hash.digest()

    def discard(self) -> None:
        """이미 옮긴 파일이면 아무것도 하지 않는다."""
        self._file.close()
        self.path.unlink(missing_ok=True)


@asynccontextmanager
async def temp_file(data_dir: Path) -> AsyncIterator[TempFile]:
    temp = await run_in_threadpool(TempFile, data_dir)
    try:
        yield temp
    finally:
        await run_in_threadpool(temp.discard)


async def receive(stream: AsyncIterator[bytes], temp: TempFile, limit: int) -> None:
    """본문을 디스크로 옮긴다. 메모리에는 `WRITE_BYTES`쯤만 두고, 한도를 넘으면 바로 멈춘다."""
    received = 0
    buffer = bytearray()
    try:
        async for chunk in stream:
            received += len(chunk)
            if received > limit:
                raise file_too_large(limit)
            buffer += chunk
            if len(buffer) >= WRITE_BYTES:
                await run_in_threadpool(temp.write, buffer)
                buffer = bytearray()
    except ClientDisconnect:  # 올리기를 취소했다. 답을 받을 사람이 없고 서버 오류도 아니다.
        raise AppError(ErrorCode.VALIDATION_ERROR) from None
    if not received:
        raise empty_file()
    await run_in_threadpool(temp.write, buffer)
    await run_in_threadpool(temp.finish)


def file_too_large(limit: int) -> AppError:
    message = f"파일이 너무 큽니다. 최대 {_format_size(limit)}까지 올릴 수 있습니다."
    return AppError(ErrorCode.FILE_TOO_LARGE, message)


def empty_file() -> AppError:
    return AppError(ErrorCode.VALIDATION_ERROR, fields={"file": "빈 파일은 올릴 수 없습니다."})


def _format_size(size: int) -> str:
    """화면과 같게 1,024 단위, 소수 한 자리까지 (UX 스펙 3.3)."""
    value = float(size)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            break
        value /= 1024
    return f"{value:.1f}".removesuffix(".0") + unit


# --- 형식 ---


def _installer_extension(name: str) -> str | None:
    lowered = name.lower()
    return next((item for item in SIGNATURES if lowered.endswith(f".{item}")), None)


def check_extension(kind: FileKind, name: str) -> None:
    if kind == "installer":
        allowed = _installer_extension(name) is not None
    else:
        allowed = name.lower().endswith(tuple(f".{item}" for item in IMAGE_EXTENSIONS))
    if not allowed:
        raise AppError(ErrorCode.FILE_TYPE_NOT_ALLOWED)


def check_installer(path: Path, name: str) -> None:
    """파일 앞부분이 확장자와 맞는지 본다. 내용은 실행하거나 풀지 않는다."""
    with path.open("rb") as file:
        head = file.read(16)
    signatures = SIGNATURES[_installer_extension(name) or ""]
    matches = head.startswith(signatures) if signatures else not head.startswith(KNOWN_SIGNATURES)
    if not matches:
        raise AppError(ErrorCode.FILE_TYPE_NOT_ALLOWED)


def convert_image(source: Path, target: TempFile, kind: FileKind) -> None:
    """방향을 맞추고 줄여서 WebP로 다시 저장한다. 메타데이터는 옮기지 않는다."""
    _check_structure(source.read_bytes())
    try:
        with Image.open(source, formats=("PNG", "JPEG", "WEBP")) as opened:
            if opened.width * opened.height > MAX_PIXELS:
                raise AppError(
                    ErrorCode.FILE_TOO_LARGE,
                    "이미지가 너무 큽니다. 4천만 화소까지 올릴 수 있습니다.",
                )
            image = _shrink(opened, MAX_SIDE[kind])
    except AppError, MemoryError:
        raise
    except Exception as exc:
        # 깨진 이미지는 형식에 따라 여러 예외를 낸다. errno가 있으면 디스크 문제다.
        if isinstance(exc, OSError) and exc.errno is not None:
            raise
        raise AppError(ErrorCode.FILE_TYPE_NOT_ALLOWED) from exc
    output = io.BytesIO()
    image.save(output, "WEBP", quality=90)
    target.write(output.getvalue())
    target.finish()


# 압축된 데이터 안의 FF 00과 RSTn(D0~D7), 채움용 FF, 길이가 없는 TEM(01)은 건너뛴다.
_JPEG_MARKER = re.compile(rb"\xff([^\x00\x01\xff\xd0-\xd7])")
_JPEG_EOI, _JPEG_SOS = 0xD9, 0xDA
# libjpeg가 길이를 읽고 넘어가는 표시: SOF0~2, DHT, SOF9~10, DAC, SOS, DQT, DNL, DRI, APPn, COM
_JPEG_SEGMENTS = frozenset(
    (
        0xC0,
        0xC1,
        0xC2,
        0xC4,
        0xC9,
        0xCA,
        0xCC,
        _JPEG_SOS,
        0xDB,
        0xDC,
        0xDD,
        *range(0xE0, 0xF0),
        0xFE,
    )
)


def _check_structure(data: bytes) -> None:
    """Pillow에 넘기기 전에 스캔, 구간, 청크의 수를 센다. `Image.open`부터 느려질 수 있다."""
    if data.startswith(b"\xff\xd8"):
        allowed = _jpeg_is_reasonable(data)
    elif data.startswith(b"\x89PNG\r\n\x1a\n"):
        allowed = _png_is_reasonable(data)
    else:  # WebP는 첫 장면만, 모두 C로 읽는다.
        return
    if not allowed:
        raise AppError(ErrorCode.FILE_TYPE_NOT_ALLOWED)


def _jpeg_is_reasonable(data: bytes) -> bool:
    """libjpeg와 같은 순서로 첫 이미지의 끝(EOI)까지 읽는다.

    파일 전체에서 `FF DA`만 세면 메타데이터나 뒤에 붙은 동영상(모션 포토)의 우연한 값도 세게 된다.
    libjpeg가 풀지 못하는 표시는 거절한다. 다르게 읽는 틈에 스캔을 숨길 수 없게 한다.
    """
    position, segments, scans = 2, 0, 0
    while found := _JPEG_MARKER.search(data, position):
        if not scans and found.start() - position > MAX_JPEG_HEADER_GAP:
            return False
        marker = found[1][0]
        if marker == _JPEG_EOI:
            return scans > 0
        segments += 1
        scans += marker == _JPEG_SOS
        if marker not in _JPEG_SEGMENTS or segments > MAX_JPEG_SEGMENTS or scans > MAX_JPEG_SCANS:
            return False
        length = int.from_bytes(data[found.end() : found.end() + 2], "big")
        position = found.end() + max(length, 2)
    return True  # 끝이 잘린 파일은 Pillow가 거절한다.


def _png_is_reasonable(data: bytes) -> bool:
    position = 8
    for _ in range(MAX_PNG_CHUNKS):
        if position + 8 > len(data) or data[position + 4 : position + 8] == b"IEND":
            return True
        position += 12 + int.from_bytes(data[position : position + 4], "big")
    return False


def _shrink(image: Image.Image, max_side: int) -> Image.Image:
    mode = "RGBA" if image.has_transparency_data else "RGB"
    if image.mode.startswith("I;16"):  # 16비트 흑백은 그냥 바꾸면 대부분 흰색이 된다.
        image = image.point(lambda value: value / 256).convert("L")
    elif image.mode not in ("RGB", "RGBA", "L", "CMYK") or "transparency" in image.info:
        image = image.convert(mode)
    # 줄인 뒤에 돌린다. JPEG는 처음부터 작게 풀어 메모리를 덜 쓴다. 정사각형 한도라 순서는 상관없다.
    image.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    return ImageOps.exif_transpose(image).convert(mode)
