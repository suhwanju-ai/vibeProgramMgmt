# 스크립트 사용 가이드

이 컴퓨터에서 개발할 때 쓴다. uv, Node.js 24 이상, Windows용 MariaDB 프로그램이 필요하다.

| 목적 | 명령 |
|---|---|
| 개발 서버 시작 (DB, 백엔드 8000, 화면 5173) | `scripts\dev\start-dev.bat` |
| 개발용 DB 중지 | `scripts\dev\stop-dev.bat` |
| 화면 빌드 (`frontend\dist`) | `scripts\build\build.bat` |
| 전체 검사 | `scripts\build\check.bat` (`-E2E`를 붙이면 Playwright까지) |

처음 시작하면 루트에 개발용 `.env`와 `data` 폴더를 만든다. 있는 `.env`는 바꾸지 않는다.

## 서버에 설치하고 운영하기

설치, 업데이트, 백업, 복원, 제거 스크립트는 운영 서버용이 `deploy/ubuntu`, Windows용이 `deploy\windows`에 있다. 관리자 권한이 필요하며 사용법은 [루트 README](../README.md)와 [Windows README](../deploy/windows/README.md)를 따른다. Docker는 쓰지 않는다.
