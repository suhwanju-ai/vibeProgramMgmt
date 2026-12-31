# 이슈 #30 저장소 변경 알림 (백엔드)

기준: `01_backend_api-contract_s6.md` 3장, 5장, 7~9장. 브랜치 `feat/30-repo-changes`, 커밋하지 않음.

## 구현

- 마이그레이션 `0018`(`program_repo_checks`), `0019`(`github_tokens.allow_background`, 기본 거짓), `0020`(`import_jobs.head_sha`). 사용자의 개발 DB에는 적용하지 않았다.
- `app/services/repo_checks.py`: 상태 계산, 확인(`RepositoryChecker`), 자동 정리 적용, 넘기기, 토큰 허용.
- `app/services/github.py`: `read_head`. 커밋 SHA와 트리 SHA, `ETag`만 꺼낸다.
- `app/access.py`: `can_see_checks`, `can_dismiss_repository_change`, `editable_by`, `DismissibleProgramId`.
- API: 상세의 `repository_check`, 목록 항목의 `alerts`, 두 목록의 `attention=repository_changed`, `GET /api/me/alerts`, `PATCH /api/me/github-token`, `POST /api/programs/{id}/repository-check/dismiss`.

## #26이 이어 쓸 틀

- `app/services/background.py`: `run_due(stopping)`과 `name`이 있는 확인을 만들어 `main.py`의 `checks` 목록에 넣는다. 60초 간격, 오류 뒤 계속, 합쳐서 2초 종료는 틀이 한다.
- `app/services/alerts.py`: `Attention`, `CONDITIONS`, `Alerts`, `AlertCounts`에 더하면 메뉴 건수, 목록 조건, 항목이 같은 조건을 쓴다. `routers/programs.py`의 `ProgramAlerts`와 `routers/me.py`의 `AlertsInfo`에도 더한다.
- `attention`은 지금 `repository_changed`만 받는다. `site_down`, `site_blocked`는 422다. `down_sites`도 아직 없다.

## 정한 것

- 자동 정리는 폴더 구조를 README보다 먼저 읽는다. 읽는 사이에 생긴 커밋을 정리한 것으로 잘못 아는 일을 막는다. 계약 5.4와 TRD 7.3에 적었다. 요청과 응답의 형식은 그대로다.
- 커밋이 없는 저장소는 `baseline_sha`에 빈 글자를 둔다. 첫 커밋이 생기면 알린다.
- 토큰 없는 요청의 시간당 20회는 다시 시도, 리디렉션, `304`까지 실제 요청마다 센다. 다시 시작하면 지난 한 시간의 확인을 DB에서 어림한다. 그 확인이 다시 시도나 리디렉션으로 더 보낸 요청은 세지 못한다.
- 한도에 걸린 토큰은 메모리에 둔다. 다시 시작하면 다른 저장소에서 한 번 더 요청해 다시 안다.
- 자동 정리로 등록한 직후는 `pending`이고 첫 확인은 하루 뒤다(계약 5.4). 화면 문구가 '곧 확인합니다'이면 맞지 않는다.
- 마지막 확인이 실패였고 그 전에 만든 작업을 적용하면, 작업의 커밋이 포털이 아는 최신과 다를 때 알림이 남을 수 있다. 놓치는 쪽이 아니라 한 번 더 알리는 쪽이다.

## 설정

- `BACKGROUND_CHECKS`(기본 `true`). `.env.example`에 넣었고, `start-dev.ps1`이 새로 만드는 `.env`는 `false`다. 이미 있는 개발 `.env`에는 병합하기 전에 `BACKGROUND_CHECKS=false`를 직접 넣어야 한다.
- 설치 환경은 값이 없으면 켜진다. `api.github.com` 443으로 나갈 수 있어야 한다(README 1장).

## 외부 요청

- pytest는 `conftest.py`가 `background_checks=False`로 두고, 새 시험만 켜서 respx로 답한다. `measure_list.py`는 `BACKGROUND_CHECKS=false`로 띄운다.
- `frontend/e2e/server.py`를 고치지 않고 연결을 기록하며 띄웠다. 간격만 0.5초로 줄였다. 확인 요청은 가짜 GitHub(127.0.0.1)로만 갔고, 그 밖의 연결은 3399와 127.0.0.1뿐이었다.
- 다만 e2e에서도 주기 스레드가 돌아 가짜 GitHub의 `/__received`에 `commits` 요청이 섞이고, 가짜 GitHub는 `commits`에 404로 답한다. 요청 기록을 비교하는 `private-source.spec.ts`, `reimport-check.spec.ts`가 때에 따라 실패할 수 있다. `create_app(settings, run_checks=False)`로 띄우고 `app.state.repo_checker.run_due(threading.Event())`를 시험이 부르게 하는 것을 권한다.

## 시험

새 시험은 `tests/test_repo_checks.py`다. 기존 시험은 새 항목, 테이블 수, 요청 순서의 기대값만 고쳤다.

| 명령 (`backend/`) | 결과 |
|---|---|
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 111 files already formatted |
| `uv run mypy` | Success: no issues found in 110 source files |
| `uv run pytest -q` | 1766 passed in 359.38s |
| `uv run python -m tests.measure_list` | 가장 느린 조합의 p95 209.9ms: 통과 |

## 확인하지 못한 것

- 실제 GitHub와의 확인. 안전 규칙에 따라 모의 응답으로만 시험했다.
- 화면과 함께 쓰는 것, e2e 시험.
- 운영 버전 MariaDB(12.3)에서의 마이그레이션. 3399에서만 확인했다.

## 리뷰 M-1: 소유자가 저장한 주소에만 토큰 쓰기 (사용자 결정)

계약 5.1, 5.3, 5.4, 9장과 TRD 5.2, 7.7, 15장을 먼저 고쳤다.

- 마이그레이션 `0021`: `programs.github_url_saved_by`(지금 주소를 저장한 회원, 모르면 `NULL`). #26의 `program_site_checks`는 `0022`로 밀렸다.
- `access.allows_owner_token`: `github_url_saved_by == owner_id`일 때만 소유자의 토큰을 쓴다. 아니면 토큰 없이 확인한다. 관리자의 토큰으로 대신하지 않는다.

| 경우 | 처리 |
|---|---|
| 새 등록 | 등록한 회원이 소유자이므로 저장한 것이다 |
| 소유자가 `PATCH`에 `github_url`을 보냄 | 같은 값이어도 저장한 것이다. 토큰을 허용했으면 바로 다시 확인한다. 주소만 다시 저장하면 `updated_at`은 그대로다 |
| 소유자가 다른 항목만 저장하거나 자동 정리를 적용함 | 주소를 확인한 것이 아니다 |
| 관리자가 다른 주소로 바꿈(이름이 바뀐 저장소의 자동 정리 적용 포함) | 토큰을 쓰지 않는다. 원래 주소로 되돌려도 같다 |
| 관리자가 같은 주소나 대소문자만 다른 주소를 보냄 | 그대로 둔다 |
| 이미 있던 프로그램 | 누가 저장했는지 모르므로 토큰을 쓰지 않는다 |
| 소유자 변경 | 기능은 없다. DB에서 바꿔도 새 소유자가 저장할 때까지 쓰지 않는다 |

- `github_url`을 쓰는 곳은 `create_program`과 `update_program`뿐이다. 작업자(`importer.py`)와 확인(`repo_checks.py`)은 `programs`를 고치지 않는다.
- 새 오류 코드 `TOKEN_URL_NOT_CONFIRMED`: 토큰을 허용했는데 주소 때문에 쓰지 못했고, 비공개 저장소에서 만들었거나 GitHub가 404로 답한 때다. 공개 저장소에는 나오지 않는다. 응답의 항목은 그대로다.
- 수정 양식은 바뀐 항목만 보내므로 화면에 '주소 다시 저장' 버튼이 필요하다. fe-30에게 응답과 요청 형식을 알렸다.
- 다시 시작한 뒤 토큰 없는 요청을 셀 때, 허용한 소유자의 것이라도 저장하지 않은 주소면 함께 센다.

시험은 먼저 만들었다. 구현 전에는 새 시험 9개 가운데 7개가 실패했다(나머지 2개는 바뀌지 않아야 하는 동작). 구현한 뒤의 결과는 다음과 같다. 위의 표보다 이것이 최신이다.

| 명령 (`backend/`) | 결과 |
|---|---|
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 112 files already formatted |
| `uv run mypy` | Success: no issues found in 111 source files |
| `uv run pytest -q` | 1775 passed in 352.47s |

리뷰의 M-2~M-6은 고치지 않았다.
