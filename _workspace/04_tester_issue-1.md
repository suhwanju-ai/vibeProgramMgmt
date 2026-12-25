# 이슈 #1 시험 결과

- 작성일: 2026-12-25, 브랜치 `feat/1-skeleton` (커밋 전 작업 트리)
- 결과: 완료 조건 4개 중 3개 통과. 1번은 잠금 파일 커밋만 남음. 실패한 시험 없음
- 방법: git이 무시하지 않는 파일만 임시 폴더에 복사해 새로 설치하고 실행했다. 시험 뒤 체크섬으로 원본이 복사본과 같음을 확인했다.
- 환경: Windows 11, uv 0.11.6, Node v24.12.0, MariaDB 12.3.4(전용 컨테이너 `portal-tester`, 포트 3398, 시험 뒤 볼륨까지 삭제)
- 제품 코드와 저장소의 시험 코드는 고치지 않았다.

## 완료 조건

| 완료 조건 | 결과 | 근거 |
|---|---|---|
| 1. TRD 4장 구조와 잠금 파일 커밋 | 커밋 대기 | 폴더가 있고 두 잠금 파일은 무시 대상이 아니다(`git check-ignore`). `uv sync --locked`, `uv lock --check`, `npm ci` 통과. 아직 추적되지 않으므로 커밋해야 완료된다 |
| 2. 전체 스키마가 MariaDB 12.3에 적용 | 통과 | `alembic upgrade head` → `0012 (head)`, `alembic check` 차이 없음. TRD 5.2의 SQL을 별도 DB에서 직접 실행해 `SHOW CREATE TABLE`을 비교했고 12개 테이블이 모두 같음 |
| 3. `/api/health`가 DB와 볼륨 확인 | 통과 | 정상 200 `{"status":"ok"}`. `DATA_DIR`을 없애면 503, DB를 멈추면 503(2.1초), 되돌리면 각각 200. 실패한 점검 이름은 로그에만 있음. 임시 파일이 남지 않음 |
| 4. 검사 명령 통과 | 통과 | 아래 표 |

## 실행한 명령

| 명령 | 결과 |
|---|---|
| `uv run ruff check` | All checks passed |
| `uv run ruff format --check` | 34 files already formatted |
| `uv run mypy` | 33개 파일, 문제 없음 |
| `uv run pytest -q` (`TEST_DB_PORT=3398`) | 83 통과, 0 실패 |
| `npm ci` | 성공, 취약점 0 |
| `npx tsc --noEmit` | 종료 코드 0 |
| `npx vitest run` | 18 통과, 0 실패 |
| `npm run build` | 성공 |

## 경계: 빌드한 화면을 실제 백엔드로 제공

| 확인 | 결과 |
|---|---|
| `/`, `/login?x=1`, `/my/settings`, `/reset-password/...`, `HEAD /login` | 200, `index.html`, CSP 있음 |
| `/api/nope`, `/api/`, `/api/x/y`(`Accept: text/html`) | 404 `NOT_FOUND` JSON, `no-store` |
| `POST /api/health`, `POST /login` | 405 `METHOD_NOT_ALLOWED` JSON |
| `/favicon.svg`, `/assets/*.js` | 200, 형식 맞음 |
| `/../backend/pyproject.toml`, `/%2e%2e/%2e%2e/.env` | 파일이 새지 않고 `index.html` |
| 운영 설정에서 `/docs`, `/openapi.json` | 문서 대신 `index.html` |
| Chrome 360px, 1280px에서 `/`, `/no/such`, '홈으로' 링크 | 표시됨. 콘솔 메시지, 실패한 요청, 외부 요청, 가로 스크롤 없음 |

오류 형식: 계약 2.4, `backend/app/errors.py`, `frontend/src/api/client.ts`의 항목(`code`, `message`, `fields`, `request_id`)과 형이 같다. 화면의 실제 `api` 클라이언트로 실행 중인 백엔드를 불러 200, 404, 405를 올바르게 읽는 것도 확인했다(임시 시험 1개, 저장소에 넣지 않음).

## 참고 (실패 아님)

- 없는 `/assets/missing.js`도 200 `index.html`이다. 계약 2.8의 글자 그대로지만, 배포 뒤 옛 화면이 사라진 파일을 요청하면 404 대신 HTML을 받는다.
- 끝에 `/`가 없는 `/api`는 `index.html`이다. 계약은 `/api/`로 시작하는 경로만 제외하므로 맞다.
- `deploy/`에는 `compose.dev.yaml`만 있다. TRD 4장의 Dockerfile, `compose.yaml`, Caddyfile, 백업 스크립트는 아직 없다(구현 보고는 #23으로 미룸).

## 실행하지 않은 것

- `playwright test`: 전체 흐름 시험이 아직 없다. 이 이슈의 완료 조건에도 없다. 브라우저 확인은 임시 스크립트로 했고, Playwright용 Chromium이 없어 설치된 Chrome을 썼다.
- 권한 표, 동시성, 외부 연동, 성능, 복원 시험: 해당 기능이 아직 없다.
- Linux와 Docker 이미지, Node 26에서의 실행.
- `/api/health`의 읽기 전용 볼륨: 폴더가 없는 경우만 확인했다.
- 화면 클라이언트로 422, 500 응답을 받는 경계: 실제로 이를 내는 API가 없어 각 쪽의 시험과 코드 비교로만 확인했다.
