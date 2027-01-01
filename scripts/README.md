# 스크립트 사용 가이드

이 컴퓨터에서 개발할 때 쓴다. 모두 관리자 권한 없이 실행한다.

| 목적 | Windows | Ubuntu |
|---|---|---|
| 개발 서버 시작 (DB, 백엔드 8000, 화면 5173) | `scripts\dev\start-dev.bat` | `scripts/dev/start-dev.sh` |
| 개발용 DB 중지 | `scripts\dev\stop-dev.bat` | `scripts/dev/stop-dev.sh` |
| 화면 빌드 (`frontend/dist`) | `scripts\build\build.bat` | `scripts/build/build.sh` |
| 전체 검사 | `scripts\build\check.bat` | `scripts/build/check.sh` |
| 전체 검사와 Playwright | `scripts\build\check.bat -E2E` | `scripts/build/check.sh --e2e` |

처음 시작하면 루트에 개발용 `.env`와 `data` 폴더를 만든다. 있는 `.env`는 바꾸지 않는다. 개발용 DB는 `127.0.0.1:3399`에 따로 뜨고, 컴퓨터에 있는 MariaDB의 서비스와 데이터는 건드리지 않는다. 다만 `.env`의 `DB_HOST`나 `DB_PORT`를 다른 DB로 바꿨으면 그 DB에 스키마 변경을 적용한다.

## Windows

uv, Node.js 24 이상, Windows용 MariaDB 프로그램이 필요하다. 백엔드와 화면은 새 창 두 개에서 실행된다. 끝낼 때는 두 창을 닫고 DB를 중지한다.

## Ubuntu

[uv](https://docs.astral.sh/uv/)와 [Node.js](https://nodejs.org) 24 이상, `curl`이 필요하다. Ubuntu의 `apt`가 설치하는 Node.js는 버전이 낮을 수 있다.

- 백엔드와 화면은 `start-dev.sh`를 실행한 터미널에서 함께 실행된다. Ctrl+C로 둘을 끝내고 `stop-dev.sh`로 DB를 중지한다. 브라우저를 열지 않으려면 `--no-browser`를 붙인다.
- MariaDB는 설치하지 않아도 된다. 처음에 운영과 같은 버전을 받아 `~/.cache/program-portal`에 둔다(x86_64). 다른 프로그램을 쓰려면 먼저 `deploy/dev-db.sh start --mariadb-dir 폴더`를 실행한다.
- DB의 데이터까지 지우려면 `deploy/dev-db.sh delete`를 실행한다.
- `check.sh --e2e`는 설치된 Chrome을 쓴다. Playwright의 Chromium을 쓰려면 `frontend`에서 `npx playwright install --with-deps chromium`을 한 번 실행하고, `E2E_CHANNEL= scripts/build/check.sh --e2e`로 실행한다.
- WSL에서는 저장소를 Ubuntu의 홈 폴더에 따로 받는다. `/mnt/c`, `/mnt/d`에 있는 Windows의 저장소를 함께 쓰지 않는다. `.venv`와 `node_modules`가 서로 다르기 때문이다.

## 서버에 설치하고 운영하기

설치, 업데이트, 백업과 예약 백업, 복원, 서비스 관리, 제거 스크립트는 운영 서버용이 `deploy/ubuntu`, Windows용이 `deploy\windows`에 있다. 관리자 권한이 필요하며 사용법은 [루트 README](../README.md)와 [Windows README](../deploy/windows/README.md)를 따른다. Docker는 쓰지 않는다.
