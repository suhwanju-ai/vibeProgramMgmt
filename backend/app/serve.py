"""운영 서버의 시작 (TRD 12.1). 실행: `python -m app.serve <설정 파일> --port 8000`
`--port` 대신 `--check`를 주면 설정과 안내 문서만 검사하고 끝낸다.
`--skip-documents`를 더하면 설정만 검사한다.

설정 파일을 읽어 마이그레이션을 끝까지 적용한 뒤 Uvicorn을 이 프로세스에서 실행한다.
한 프로세스라야 서비스가 보낸 종료 신호(Windows는 Ctrl+C, Linux는 SIGTERM)를
Uvicorn이 직접 받아 진행 중인 일을 정리한다.
"""

import argparse
import os
from pathlib import Path

import uvicorn
from alembic import command
from alembic.config import Config
from dotenv import dotenv_values
from pydantic import ValidationError

from app.config import Settings
from app.services.help import DOCUMENTS, DocumentsError, load_documents

# 설정 파일보다 우선한다. 앱은 Caddy와 같은 컴퓨터에서만 접속을 받고 그 X-Forwarded-For만 믿는다.
FIXED = {"COOKIE_SECURE": "true", "FORWARDED_ALLOW_IPS": "127.0.0.1"}
# 복원 스크립트가 끝나지 않았다는 표시. 설정 파일과 같은 폴더에 있다.
RESTORE_MARKER = "restore-unfinished"
# 진행 중인 요청을 기다리는 시간. 이어지는 정리 17초까지 합쳐
# 서비스의 종료 대기 30초(PortalApp.xml, portal-app.service)보다 짧아야 한다.
GRACEFUL_SHUTDOWN_SECONDS = 10


def load_env(path: Path) -> None:
    with path.open(encoding="utf-8-sig") as file:  # 메모장이 붙이는 BOM을 허용한다.
        values = dotenv_values(stream=file, interpolate=False)
    os.environ.update({name: value or "" for name, value in values.items()} | FIXED)
    # 암호화하지 않는 http로 쓰기로 한 설정이다. Secure 쿠키는 http에서 쓰이지 않는다.
    if values.get("CADDY_TLS") == "off":
        os.environ["COOKIE_SECURE"] = "false"  # https 주소와 함께면 Settings가 거절한다.


def check(*, documents: bool = True) -> None:
    try:
        Settings()
    except ValidationError as exc:
        # 비밀 값이 나오지 않게 이름과 이유만 보여 준다.
        lines = [f"{'.'.join(map(str, e['loc'])).upper()}: {e['msg']}" for e in exc.errors()]
        raise SystemExit("\n".join(lines)) from None
    if not documents:
        return
    try:
        load_documents(DOCUMENTS)
    except DocumentsError:
        raise SystemExit(f"AI 도움말의 안내 문서를 읽을 수 없습니다: {DOCUMENTS}") from None


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m app.serve")
    parser.add_argument("env_file", type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--port", type=int)
    mode.add_argument("--check", action="store_true")
    # 설치된 앱의 시작 전 검사용. 문서가 없으면 도움말만 503이 되고 나머지는 돌아야 한다.
    parser.add_argument("--skip-documents", action="store_true")
    args = parser.parse_args()

    # 서비스 계정은 이 파일을 열 수 없고 폴더의 목록만 볼 수 있다.
    if RESTORE_MARKER in os.listdir(args.env_file.resolve().parent):
        raise SystemExit(
            "복원이 끝나지 않아 시작하지 않습니다. "
            "restore.sh(Windows는 restore.ps1)를 먼저 끝내세요."
        )
    load_env(args.env_file)
    if args.check:
        check(documents=not args.skip_documents)
        return
    command.upgrade(Config(Path(__file__).resolve().parents[1] / "alembic.ini"), "head")
    uvicorn.run(
        "app.main:create_app",
        factory=True,
        host="127.0.0.1",
        port=args.port,
        workers=1,  # 반드시 1개다 (TRD 3장). 없으면 WEB_CONCURRENCY를 따른다.
        timeout_graceful_shutdown=GRACEFUL_SHUTDOWN_SECONDS,
    )


if __name__ == "__main__":
    main()
