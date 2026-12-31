# 이슈 #30 시험 결과

- 작성일: 2026-12-31, 브랜치 `feat/30-repo-changes` (커밋 전 작업 트리)
- 결과: **완료 조건 11개 모두 통과. 첫 시험에서 찾은 화면 문구 1건(아래 결함)은 고쳐졌다. 최신 결과는 맨 끝의 '최종 코드로 다시 확인'이다.**
- 제품 코드는 고치지 않았다. 시험 코드만 바꿨다.
- 환경: Windows 11, 3399의 개발용 MariaDB, 설치된 Chrome. GitHub와 ModelDock은 가짜 서버

## 결함

**화면 문구가 실제와 다르다** (`frontend/src/features/checks/ChecksPanel.tsx:29`, 리뷰의 M-2와 같음)

- 재현: 자동 정리로 저장소를 읽어 새로 등록하고 상세를 연다.
- 실제: 상태는 `pending`이고 화면은 `곧 확인합니다. 그 뒤로는 하루에 한 번 확인합니다.`이다. DB의 `next_check_at`은 등록한 때의 하루 뒤이고, 바로 확인을 돌려도 요청이 0번이다.
- 원인: 계약 5.4(하루 뒤)와 UX 스펙 4.2(곧)가 어긋난다. 백엔드는 계약대로다.
- 제안: `아직 확인하지 않았습니다. 하루 안에 확인합니다.`처럼 두 경우에 모두 맞는 문구. 직접 입력한 주소와 토큰을 허용한 직후에는 지금 문구가 맞다.
- e2e는 상태와 시각만 고정했다. 토큰 허용 시험이 `곧 확인합니다.`를 보므로 문구를 바꾸면 `repository-changes.spec.ts`의 그 한 줄도 고친다.

## 완료 조건

`py`는 `backend/tests/test_repo_checks.py`, `e2e`는 새 `frontend/e2e/repository-changes.spec.ts`다.

| 완료 조건 | 결과 | 시험 |
|---|---|---|
| R-1 다음 확인 뒤 메뉴, 목록, 상세에 표시 | 통과 | e2e `새 커밋은 다음 확인 뒤에…`, py `test_new_commit_is_shown_after_the_next_check` |
| R-1 업데이트 직후 알림 없음 | 통과 | 같은 e2e(기록이 없던 프로그램의 첫 확인이 `변경 없음`), py 같은 시험 |
| R-3 확인 중 ModelDock, 작업, 프로그램, 횟수 0 | 통과 | 같은 e2e(프로그램과 이어진 표의 모든 행, `GET /api/me`, 가짜 서버가 받은 요청 비교), py `test_checking_changes_nothing_else` |
| R-2, R-5 다시 정리와 넘기기 | 통과 | e2e `알림에서 다시 정리해…`, `화면을 연 사이에…`, `달라진 항목이 없으면…`, py `test_applying_an_import_clears_the_alert` 등 |
| R-5 다른 관리자는 403, 알림 유지 | 통과 | e2e `소유자가 아닌 관리자는…`, py `test_only_the_owner_dismisses` |
| R-4 허용하지 않은 토큰, 다른 회원의 프로그램 | 통과 | e2e `토큰은 허용한 동안에만…`(가짜 GitHub가 받은 `Authorization`), py `test_token_is_used_only_when_allowed` |
| R-4 허용하면 바로 확인, 한도 넘은 토큰은 대기 | 통과 | 같은 e2e(바로 확인, `확인 전`), 한도는 py `test_limited_token_waits`만 |
| 토큰 없는 확인은 시간당 20회 | 통과 | py `test_anonymous_checks_are_limited`, `test_retries_and_redirects_count`, `test_limited_without_a_token`. e2e에서는 한도를 풀어 두었다 |
| 커밋 글, 이메일, 토큰, 저장소 이름이 남지 않음 | 통과 | py `test_nothing_sensitive_is_stored_or_logged`, e2e는 화면과 확인 기록에 커밋 글과 이메일이 없음, 아래 실제 실행의 로그에 저장소 이름과 커밋 글 0건 |
| 다른 사람에게 `null`, `attention`으로 찾을 수 없음 | 통과 | e2e `소유자가 아닌 관리자는…`(방문자, 다른 회원), py `test_only_editors_see_the_state` |
| 다시 시작해도 시각 유지, 30초 안에 종료 | 통과 | 아래 실제 실행, py `test_next_check_survives_a_restart`, `test_shutdown_fits_in_the_service_limit` |

## 주기 확인을 실제로 돌린 것

`create_app`의 기본값(스레드 켬, 간격 60초)을 Uvicorn으로 띄웠다. 저장소에 남기지 않은 일회용 스크립트다. 서비스(WinSW)로는 돌리지 않았고, 종료 신호 대신 Uvicorn의 종료 플래그를 썼다.

| 확인 | 결과 |
|---|---|
| 등록한 뒤 저절로 첫 확인 | 58.1초 뒤 `unchanged` |
| 새 커밋을 만들고 때를 당긴 뒤 | 58.1초 뒤 `changed`, 건수 1. 프로그램과 이어진 표는 그대로 |
| 다시 시작 | `next_check_at`이 같고 5초 동안 새 요청 0번 |
| 쉬는 중의 종료 | 0.2초 |
| GitHub가 답하지 않는 동안의 종료 | 2.2초, 결과를 버림 |

## 바꾼 시험 코드 (`frontend/e2e/`)

- `server.py`: 주기 확인을 끄고 `POST /__check`로 고른 프로그램만 확인한다. 가짜 GitHub에 `commits`(ETag, 304)와 폴더 구조의 `sha`, `POST /__commit`, `/__checks/<ID>`를 더했다. 서버가 이 컴퓨터 밖으로 연결하려 하면 막고 `/__outside`와 출력에 남긴다.
- `repository-changes.spec.ts`: 새 시험 8개. 7개는 360px과 1280px, 관리자 탭의 `99+`는 360px만
- `private-source.spec.ts`: 폴더 구조를 먼저 읽는 순서(계약 5.4)
- `program-detail.spec.ts`: `이용 통계` 앞의 `자동 확인`
- `admin-screens-check.spec.ts`: 목록 항목의 `alerts`
- `README.md`: 위 내용

## 실행

`check.ps1`의 단계를 DB 시작만 빼고 하나씩 실행했다.

| 명령 | 결과 |
|---|---|
| `uv run ruff check`, `ruff format --check` | 통과, 111개 파일 |
| `uv run mypy` | 통과, 110개 파일 |
| `uv run pytest -q` | 1766 통과 (398초) |
| `npx tsc --noEmit` | 통과 |
| `npx vitest run --maxWorkers=4` | 파일 34개, 953 통과 |
| `npm run build` | 성공 |
| `npx playwright test` (`E2E_CHANNEL=chrome`, `E2E_PORT=8130`) | 278 통과, 1 건너뜀(1280px의 `99+` 시험), 17.4분 |

- 마지막 Playwright는 나누지 않고 한 번에 돌렸다. 앞서 넷으로 나눠 돌렸을 때는 드러나지 않은, 새 시험이 관리자를 더 만들어 `마지막 관리자` 시험을 깨는 문제가 순서를 바꾸자 나왔기 때문이다. 새 시험을 고친 뒤의 결과다.
- 바깥으로 나간 연결: 전체 e2e의 서버에서 0건. 막는 장치가 `api.github.com`을 실제로 막는 것을 확인했다. 브라우저의 바깥 요청은 새 시험에서만 보았고 0건이다.

## 확인하지 못한 것

- 실제 GitHub의 응답, 운영 버전 MariaDB(12.3), Windows 서비스로 실행한 종료
- 화면 낭독기, 실제 휴대폰, 200% 확대
- 리뷰의 M-1(관리자가 바꾼 주소에 소유자 토큰을 씀)과 M-5(이미 확인한 커밋을 다시 알림)는 재현하지 않았고 고정하는 시험도 없다. M-1은 동작을 정한 뒤 시험을 더해야 한다.

## 최종 코드로 다시 확인 (리뷰 M-1~M-3 반영 뒤)

- 결과: **모두 통과. 새 결함은 없다.** 위의 `실행` 표보다 이 절이 최신이다.
- 위의 결함(M-2)은 `아직 확인하지 않았습니다. 하루에 한 번 확인합니다.`로 고쳐졌고, e2e로 확인했다.

### 더한 e2e

`repository-changes.spec.ts`의 `관리자가 바꾼 주소에는 소유자의 토큰을 쓰지 않고, 소유자가 다시 저장해야 쓴다`(360px, 1280px). 비공개 저장소 4개로 실제 서버와 가짜 GitHub가 받은 `Authorization`까지 본다.

| 상황 | 확인한 것 |
|---|---|
| 관리자가 수정 화면에서 주소를 바꿈 | 다음 확인은 토큰 없이 나간다. 두 사람 모두 이유를 보고, `지금 주소`와 버튼은 소유자에게만 있다 |
| 소유자가 누르기 전에 주소가 또 바뀌고 그 주소를 확인함 | `409`, 새 주소가 보이고 초점은 안내에 있다. 저절로 다시 보내지 않는다 |
| 또 바뀌었지만 아직 확인하지 않음 | `409`, `최신 내용을 불러왔습니다`, `확인 전`, 버튼 없음 |
| 소유자가 키보드로 다시 저장 | `200`, 보인 주소와 `updated_at`만 보낸다. `updated_at`은 그대로다. 하루를 기다리지 않고 소유자의 토큰으로 확인해 `변경 없음`이 된다 |
| 거쳐 간 주소 | 소유자의 토큰이 한 번도 쓰이지 않았다. `409` 뒤에도 `github_url_saved_by`는 소유자가 아니다 |

가로 스크롤은 없다.

### 실행

| 명령 | 결과 |
|---|---|
| `uv run ruff check`, `ruff format --check` | 통과, 112개 파일 |
| `uv run mypy` | 통과, 111개 파일 |
| `uv run pytest -q` | 1775 통과 (413초) |
| `npx tsc --noEmit`, `npm run build` | 통과 |
| `npx vitest run --maxWorkers=4` | 파일 34개, 962 통과 |
| `npx playwright test` (나누지 않고 한 번에) | 280 통과, 1 건너뜀(1280px의 `99+` 시험), 19.0분. 서버의 바깥 연결 0건 |

### 남은 것

- M-3(다른 관리자에게 보이는 토큰 오류 문구)과, `changed`인 동안의 `주소 다시 저장`은 Vitest로만 확인했다.
- 주기 확인을 실제로 돌린 것(60초 간격, 다시 시작, 종료)은 M-1 반영 전의 코드로 한 것이고 다시 하지 않았다.
- `확인하지 못한 것`의 M-1은 이 절로 풀렸다. M-5와 나머지는 그대로다.
