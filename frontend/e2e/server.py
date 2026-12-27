"""전체 흐름 시험용 서버. playwright.config.ts가 실행한다.

개발용 MariaDB에 시험 전용 데이터베이스를 새로 만들고, 계정과 분류를 넣은 뒤 빌드한 화면과 API를
함께 제공한다. 데이터베이스는 끝난 뒤가 아니라 다음에 시작할 때 지운다(Windows에서는 서버가 강제로 꺼진다).
"""

import json
import os
import socket
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import ClassVar

import uvicorn
from cryptography.fernet import Fernet
from sqlalchemy import text

BACKEND_DIR = Path(__file__).resolve().parents[2] / "backend"
sys.path.insert(0, str(BACKEND_DIR))

from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from app.config import Settings  # noqa: E402
from app.db import make_engine, make_session_factory  # noqa: E402
from app.main import FRONTEND_DIST, create_app  # noqa: E402
from app.models import Category  # noqa: E402
from app.services import github  # noqa: E402
from app.services.users import create_user  # noqa: E402

PORT = int(os.environ["E2E_PORT"])
GITHUB_PORT = int(os.environ["E2E_GITHUB_PORT"])
# 시작할 때 지우는 이름이다. 운영과 개발의 portal, 백엔드 시험의 portal_test_*와 겹치지 않는다.
DB_NAME = f"portal_e2e_{PORT}"


def make_settings(db_name: str, data_dir: Path) -> Settings:
    return Settings.model_validate(
        {
            "public_origin": os.environ["E2E_ORIGIN"],
            "cookie_secure": False,
            "encryption_keys": Fernet.generate_key().decode(),
            "db_host": os.environ.get("TEST_DB_HOST", "127.0.0.1"),
            "db_port": os.environ.get("TEST_DB_PORT", "3399"),
            "db_name": db_name,
            "db_user": "root",
            "db_password": os.environ.get("TEST_DB_ROOT_PASSWORD", "portal-dev-root"),
            "data_dir": data_dir,
        }
    )


class FakeGithub(BaseHTTPRequestHandler):
    """실제 GitHub 대신 답한다. 저장소 이름에 든 말로 경우를 고른다.

    missing: 없음, private: 비공개, restricted: 비공개이고 `OWNER_TOKEN`으로만 보임,
    turning: 기본 정보를 두 번째로 읽을 때부터 비공개(정리하는 도중에 바뀐 것).
    받은 요청은 `/__received/{저장소 이름}`으로 시험에 알려 준다.
    """

    OWNER_TOKEN = "github_pat_e2e_owner_0123456789"
    received: ClassVar[list[dict[str, str | None]]] = []

    def do_GET(self) -> None:
        if self.path.startswith("/__received/"):
            wanted = self.path.removeprefix("/__received/")
            self._answer(200, [entry for entry in self.received if entry["repo"] == wanted])
            return
        _, _, owner, name, *rest = self.path.partition("?")[0].split("/")
        token = self.headers.get("Authorization")
        self.received.append({"repo": name, "path": "/".join(rest), "authorization": token})
        reads = sum(entry["repo"] == name and not entry["path"] for entry in self.received)
        hidden = "restricted" in name and token != f"Bearer {self.OWNER_TOKEN}"
        if "missing" in name or hidden:
            self._answer(404, {"message": "Not Found"})
        elif not rest:
            self._answer(
                200,
                {
                    "full_name": f"{owner}/{name}",
                    "private": "private" in name
                    or "restricted" in name
                    or ("turning" in name and reads > 1),
                    "description": "Photo organizer",
                    "homepage": "https://example.com",
                    "topics": ["photo"],
                    "default_branch": "main",
                },
            )
        elif rest == ["languages"]:
            self._answer(200, {"Python": 10})
        elif rest == ["readme"]:
            self._answer(200, "# README")
        elif rest == ["releases", "latest"]:
            self._answer(200, {"tag_name": "v1.2.0"})
        elif rest[:2] == ["git", "trees"]:
            self._answer(200, {"tree": []})
        else:
            self._answer(404, {"message": "Not Found"})

    def _answer(self, status: int, body: object) -> None:
        content = (body if isinstance(body, str) else json.dumps(body)).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, format: str, *args: object) -> None:
        pass


def use_fake_github() -> None:
    """운영 코드에는 GitHub 주소를 바꾸는 설정이 없으므로 여기서만 바꾼다 (3단계 계약 9.4)."""
    server = ThreadingHTTPServer(("127.0.0.1", GITHUB_PORT), FakeGithub)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    github.API = f"http://127.0.0.1:{server.server_address[1]}"


def main() -> None:
    if not (FRONTEND_DIST / "index.html").is_file():
        raise SystemExit("frontend/dist가 없습니다. 먼저 npm run build를 실행해 주세요.")
    # 포트를 먼저 차지한다. 이미 쓰는 실행이 있으면 그 데이터베이스를 지우기 전에 여기서 멈춘다.
    listener = socket.create_server(("127.0.0.1", PORT))
    data_dir = Path(tempfile.mkdtemp(prefix="portal-e2e-"))

    server = make_engine(make_settings("mysql", data_dir))
    with server.begin() as connection:
        connection.execute(text(f"DROP DATABASE IF EXISTS {DB_NAME}"))
        connection.execute(text(f"CREATE DATABASE {DB_NAME}"))
    server.dispose()

    settings = make_settings(DB_NAME, data_dir)
    engine = make_engine(settings)
    with engine.connect() as connection:
        config = Config(BACKEND_DIR / "alembic.ini")
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
    # 관리자를 만드는 명령은 터미널에서 비밀번호를 물으므로 같은 함수를 직접 부른다.
    with make_session_factory(engine)() as session:
        create_user(
            session,
            email=os.environ["E2E_ADMIN_EMAIL"],
            password=os.environ["E2E_PASSWORD"],
            name="시험 관리자",
            role="admin",
            status="active",
        )
        # 가입은 IP마다 1시간에 5번뿐이라 목록 시험의 다른 회원은 여기서 만든다.
        for email, name in (
            ("e2e-list-other@example.com", "목록 다른 회원"),
            ("e2e-list-suspended@example.com", "목록 정지 회원"),
        ):
            create_user(
                session,
                email=email,
                password=os.environ["E2E_PASSWORD"],
                name=name,
                role="member",
                status="active",
            )
    # 목록과 상세 시험이 쓴다. 이름순과 다른 sort_order를 준다.
    with make_session_factory(engine).begin() as session:
        session.add(Category(name="업무", sort_order=20))
        session.add(Category(name="유틸리티", sort_order=10))
    engine.dispose()

    use_fake_github()
    uvicorn.Server(uvicorn.Config(create_app(settings))).run(sockets=[listener])


if __name__ == "__main__":
    main()
