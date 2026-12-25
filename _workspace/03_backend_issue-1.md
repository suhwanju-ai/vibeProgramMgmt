# 이슈 #1 백엔드 결과

- 작성일: 2026-12-25, 브랜치 `feat/1-skeleton` (커밋하지 않음)
- 범위: `backend/`, `deploy/compose.dev.yaml`, `.env.example`. `frontend/`는 별도 작업
- API 계약 변경: 없음

## 만든 것

| 위치 | 내용 |
|---|---|
| `backend/pyproject.toml`, `uv.lock` | Python 3.14, 의존성 고정 |
| `app/config.py` | TRD 12.2의 환경 변수 전부. 필수 값이 없거나 형식이 틀리면 시작하지 않고, 오류에 값을 보이지 않음 |
| `app/db.py` | TRD 5.1 연결 규칙, `run_transaction`(1205, 1213이면 2회까지 재시도), `SessionDep` |
| `app/models.py`, `migrations/` | TRD 5.2의 테이블 12개. 테이블마다 변경 1개 |
| `app/errors.py` | 계약 2.4의 오류 형식과 1단계 오류 코드 전부 |
| `app/logs.py`, `app/main.py` | JSON 로그, 요청 ID(UUIDv7), `no-store`, 500 처리 |
| `app/spa.py` | 계약 2.8의 화면 제공, TRD 11의 CSP |
| `app/routers/health.py` | `GET /api/health` |
| `app/{security,access,cli}.py`, `app/services/` | 설명만 있는 빈 자리. 해당 이슈에서 채움 |
| `deploy/compose.dev.yaml` | 개발·시험용 MariaDB 12.3, `127.0.0.1:3399` |

## 다음 이슈에서 쓰는 방법

- 오류: `raise AppError(ErrorCode.X, 문구, fields=..., headers=...)`
- 입력란 문구: 입력 모델의 검사 함수에서 `raise FieldError("한국어 문구")`(`app.errors`). 그대로 `fields`에 들어감. `Field(max_length=...)` 같은 기본 검사는 일반 문구가 되므로 UX 3.4 문구가 필요하면 검사 함수를 쓸 것
- 읽기: `SessionDep`. 쓰기: 같은 세션을 `run_transaction(session, work)`에 넘김. 라우터에서 세션을 따로 열지 않음. 명령과 작업자는 `with factory() as session:`으로 연 세션을 넘김
- 접속 로그에 회원을 남기려면 인증 뒤 `request.state.user_id`에 문자열을 넣음
- 로그에는 예외 문구를 남기지 않음(종류, 오류 번호, 코드 위치만). `extra`는 `logs.EXTRA_FIELDS`에 있는 이름만 남음

## 실행한 명령과 결과 (`backend/`에서)

| 명령 | 결과 |
|---|---|
| `docker compose -f ../deploy/compose.dev.yaml up -d --wait` | 정상. 서버 12.3.4-MariaDB |
| `uv lock --check` | 통과 |
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 34 files already formatted |
| `uv run mypy` (strict) | Success: no issues found in 33 source files |
| `uv run pytest` | 83 passed in 7.24s (MariaDB 12.3.4에서 실행, 경고는 오류로 처리) |
| `uv run --env-file <임시 env> alembic upgrade head`, `current`, `check` | `0012 (head)`, No new upgrade operations detected. 권한이 제한된 `portal` 계정으로 실행 |
| 필수 환경 변수 없이 `uvicorn app.main:create_app --factory` | `public_origin`, `encryption_keys`, `db_password` 오류로 시작하지 않음 |
| 서버를 띄우고 `curl /api/health` | 200 `{"status":"ok"}`. DB를 멈추면 503(2.1초), 다시 켜면 200 |
| `docker compose -f ../deploy/compose.dev.yaml down -v` | 컨테이너와 볼륨 삭제 확인. `mariadb:12.3` 이미지는 남김 |

시험이 확인하는 것: 스키마 제약(아이콘 1개, 진행 중 작업 1개, 웹사이트 주소, 고유 값, CASCADE·SET NULL), 정렬 규칙, 내림차순 색인, 되돌렸다가 다시 적용, 실제 교착 상태 재시도, 연결 설정, 오류 형식, 로그에 비밀 값이 없는지, 화면 경로.

## TRD와 다르거나 정한 것

- 라이브러리는 모두 TRD 버전 그대로 있었음. 시험용으로 `httpx2`를 추가함(Starlette 1.x의 TestClient가 `httpx`를 더는 권장하지 않음)
- `httpx`, `respx`, `argon2-cffi`, `Pillow`는 아직 쓰지 않아 넣지 않음. 해당 이슈에서 TRD 버전으로 추가
- TRD 4장에 없는 파일 `logs.py`, `spa.py`, `routers/health.py` 추가
- 개발 환경인지는 `COOKIE_SECURE=false`로 판단해 이때만 `/docs`, `/openapi.json`을 엶(TRD에 별도 변수 없음)
- 화면 위치는 `backend/`와 나란한 `frontend/dist`로 고정. 시작할 때 `index.html`이 없으면 화면을 제공하지 않음. #23의 이미지도 이 배치를 따라야 함
- 계약 2.4에 문구가 없는 코드(`UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `METHOD_NOT_ALLOWED`, `MAIL_CONFIGURED`, `SERVICE_UNAVAILABLE`)와 일반 입력란 문구는 임의로 정함
- `SMTP_HOST`가 있으면 `SMTP_FROM`도 필수로 봄

## 남은 것

- HSTS는 넣지 않음. #23(Caddy)에서 처리하거나 앱에서 할지 정해야 함
- `DATA_DIR`의 `files/`, `tmp/`는 만들지 않음. 상태 점검은 `DATA_DIR` 바로 아래에 임시 파일을 써 봄
- Linux와 Docker 이미지에서는 실행하지 않음(Windows에서만 확인). #23에서 확인

## 리뷰 반영 (`04_reviewer_issue-1.md`)

| 지적 | 고친 내용 | 시험 |
|---|---|---|
| Major: 한 요청이 연결 2개 | `run_transaction`이 세션 팩토리 대신 요청의 세션을 받음. 앞선 읽기를 끝내 연결을 반납한 뒤 트랜잭션을 시작하므로 요청마다 연결은 최대 1개. 앞에서 읽은 객체는 트랜잭션 안에서 새로 읽음 | 풀 1개에서 회원 확인 후 쓰기, 풀 2개에서 동시 요청 12개, 읽은 뒤 바뀐 회원 상태 |
| Minor 1: 검사 문구에 입력값 | `FieldError`의 문구만 응답에 넣고 나머지는 일반 문구. `ctx`가 없어도 오류가 나지 않음 | `int()`와 `AssertionError`의 문구가 나가지 않음 |
| Minor 2: https와 `COOKIE_SECURE=false` | 시작하지 않음 | 추가 |
| Minor 4: 특이하거나 긴 경로 | `OSError`도 `index.html`로 넘김 | 경로 8종 |
| Minor 5: `ErrorCode` | `@unique` 추가 | 없음(불러올 때 검사됨) |

연결과 경로 처리를 이전 동작으로 되돌려 실행하면 연결 시험 3개와 경로 시험 3개가 실패하는 것을 확인했다(Windows).
Minor 7(`Program.updated_at`)과 8(HSTS, DB TLS)은 요청 범위가 아니어서 바꾸지 않았다.

마지막 실행 결과(MariaDB 12.3): `ruff check` 통과, `ruff format --check` 34개 통과, `mypy` 33개 통과, `pytest` 97 passed. 끝난 뒤 컨테이너와 볼륨을 삭제했다.
