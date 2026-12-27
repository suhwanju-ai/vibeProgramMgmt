# 이슈 #21 시험 결과 (다시 정리와 항목별 적용, 3단계 완료 조건)

- 시험일: 2026-12-27. 브랜치 `feat/21-reimport`, 커밋하지 않은 작업 폴더
- **완료 조건 2개는 모두 통과. 결함 1개(낮음~보통)를 고쳐야 한다.** 제품 코드는 고치지 않았다.
- 실제 GitHub와 ModelDock은 쓰지 않았다.

## 결함

**적용할 때 프로그램이 이미 지워졌으면 틀린 안내가 남는다.** (UX 스펙 7.4의 `404`)

1. 비교 화면에서 항목을 고른다. 2. 다른 곳에서 그 프로그램을 지운다. 3. `고른 항목 적용`을 누른다.

- 기대: `삭제되었거나 볼 수 없는 프로그램입니다.`
- 실제: 그 문구가 잠깐 나왔다가 비교와 함께 사라지고, `자동 정리 결과를 찾을 수 없습니다. 다시 정리해 주세요.`와 `정리 시작`이 남는다. 저장된 값에는 영향이 없다.
- 요청 기록: `PATCH` 404 → `GET /api/imports/{id}` 200
- 원인(코드로 판단): `use-import-job.ts`의 조회는 적용하는 동안 `paused`로 멈췄다가, 끝나면 이미 끝난 작업을 다시 읽는다. 프로그램이 지워져 `program_id`가 `null`이므로 다른 화면의 작업으로 보고(`isLost`) 치운다.
- 재현: `cd frontend && npm run build && E2E_CHANNEL=chrome npx playwright test reimport-check -g "지워졌으면"`. 8번 중 8번 재현.
- 이 시험은 `test.fail()`로 표시해 두어 전체 실행에서는 통과로 센다. **고치면 이 시험이 실패로 바뀌므로 `test.fail()` 줄을 지운다.**

## 완료 조건

| 조건 | 결과 | 시험 |
|---|---|---|
| 달라진 항목만 기존과 새 초안으로 나란히 | 통과 | `reimport-check` 1번: 9개 항목이 다를 때 9개만, 하나를 적용할 때마다 하나씩 줄어 마지막에 `달라진 항목이 없습니다.` 나란히 놓인 자리는 `reimport` 1번 |
| 처음에는 선택 없음, 고른 항목만 바뀜 | 통과 | 비교를 열 때마다 선택이 0개. 적용 앞뒤로 DB를 비교 |

DB 비교는 `programs`, `program_tags`, `tags`, `program_files`, `deleted_files`, `categories`의 모든 행과 열이다. 다른 프로그램의 행도 본다. 요청에 고르지 않은 항목을 일부러 끼워 넣으면 시험이 실패하는 것을 확인했다.

## 경계 확인 (`e2e/reimport-check.spec.ts`)

| 경우 | DB에서 바뀐 것 |
|---|---|
| 정리만 함 | 없음 |
| 이름, 한 줄 소개, 설치, 상세, 주요 기능, 기술 스택, 버전, GitHub 주소를 하나씩 | 그 열과 `updated_at`만 |
| 태그 | 이 프로그램의 연결과 `updated_at`. 새 태그 이름은 `tags`에 더해짐 |
| 로컬 → 웹사이트 | 고른 `type`, `website_url`과 화면이 알린 지원 OS, 다운로드 주소, 설치 방법. 취소하면 없음. 설치 파일이 있으면 고를 수 없음 |
| 충돌 | 없음. 남이 바꾼 항목의 선택만 풀리고, 다시 적용하면 남의 수정이 남음 |
| 충돌 뒤 최신 내용을 읽지 못함 | 없음. 선택이 남고 다시 적용할 수 있음 |
| 비공개 저장소, 동의하지 않음 | 없음. GitHub는 기본 정보 1건만 받음 |
| 비공개 저장소를 공개된 프로그램에 적용 | 취소하면 없음. 묻는 사이 범위가 넓어지면 저장하지 않고 새 범위로 다시 물음. 확인하면 고른 열과 `source_private` |
| 비공개 프로그램에 적용한 뒤 수정 화면에서 넓힘 | 적용할 때는 묻지 않고 `source_private`만 더 바뀜. 회원 공개, 전체 공개로 넓힐 때마다 묻고 `visibility`만 바뀜 |
| 주소 겹침 + 비공개 | 두 번 모두 확인한 뒤에만 `github_url`, `source_private` |
| 관리자가 회원의 프로그램을 | 고른 열만. `owner_id` 그대로. GitHub는 관리자의 토큰만 받음. 소유자만 볼 수 있는 저장소는 실패. 소유자는 관리자의 작업을 볼 수 없음 |
| 회원이 남의 프로그램을 | 버튼이 없고, 주소로 열면 권한 없음 화면 |
| ModelDock 실패(`partial`) | 비교에 5개만 나오고 고른 버전만 |

`ImportRequest`, `StartedImport`, `ImportDetail`과 화면의 타입, 계약 4.1, 4.2, 4.5의 항목 이름과 `null` 허용이 같다.

## 3단계 완료 조건 (PRD 12장, 가짜 GitHub와 ModelDock)

**11개 모두 통과.** 실제 서비스로만 알 수 있는 부분은 오른쪽에 적었다.

| 상황 | 결과 | 시험 | 실제 서비스로만 확인 가능 |
|---|---|---|---|
| README가 있는 공개 저장소 | 통과 | `import` 1번, `test_public_repository` | 한국어 초안의 품질, 실제 모델이 형식을 지키는지 |
| README나 릴리스가 없음 | 통과 | `stage3-scenarios` 1번, `test_missing_optional_information` | 모델이 없는 내용을 지어내지 않는지(G-11) |
| 없는 저장소, 권한 없는 비공개 | 통과 | `import` 2번, `private-source` 4번 | |
| GitHub 외 주소 | 통과 | `test_other_address_makes_no_request`, `test_start_errors` | |
| GitHub 호출 한도 초과 | 통과 | `stage3-scenarios` 2번, `test_rate_limit*` | 실제 한도 헤더 |
| 비공개, 동의하지 않음 | 통과 | `private-source` 1, 2번 | |
| ModelDock 중단, 시간 초과, 잘못된 JSON | 통과 | `stage3-scenarios` 3번(실제로 10초를 기다림), `test_every_modeldock_failure_can_be_registered_by_hand` | |
| README의 지시, 스크립트 | 통과 | `stage3-scenarios` 4번: 모델이 속았다고 가정해도 이름, 버전, 공개 범위, 상태는 그대로이고 스크립트는 실행되지 않음 | 실제 모델이 지시에 속는지 |
| 다른 회원의 비공개 저장소 | 통과 | `private-source` 4번, `test_other_members_token_is_never_used` | 실제 토큰의 권한 |
| 하루 횟수를 다 씀 | 통과 | `import` 6번, `import-limits` | |
| 다시 정리 후 일부만 선택 | 통과 | `reimport-check` | |

## 실행한 명령

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `uv run ruff check`, `ruff format --check`, `mypy` | 0 | 통과 |
| `uv run pytest -q` | 0 | 1,363개 통과 (5분 15초) |
| `npx tsc --noEmit` | 0 | 오류 없음 (새 시험 포함) |
| `npx vitest run` | 0 | 파일 24개, 시험 693개 통과 |
| `E2E_CHANNEL=chrome npx playwright test` (8099) | 0 | 183개 중 181개 통과, 2개는 위 결함(예상된 실패) (12.5분) |

E2E 전체는 두 번 실행했다. 첫 실행은 161개 통과, 20개 실패였다.
- 1개는 위 결함이다.
- 나머지 19개는 로그인이 실패해서다. 하나는 요청 기록에서 `429`를 확인했다(IP마다 15분에 100번). 새 시험이 시험마다 관리자로 로그인한 탓이라 파일마다 한 번으로 바꿨고, 두 번째 실행에서는 나오지 않았다. 제품 결함이 아니다. E2E를 더 늘리면 다시 닿을 수 있다.

## 바꾼 파일

- 새 시험: `frontend/e2e/reimport-check.spec.ts`(9개), `frontend/e2e/stage3-scenarios.spec.ts`(4개). 너비마다 실행
- `frontend/e2e/server.py`, `README.md`: 저장소 이름의 `bare`, `throttled`, `tricky`와, DB의 행을 시험에 알려 주는 `/__rows`를 더함

## 확인하지 못한 것

- 위 표 오른쪽의 항목, 화면 낭독기, Chrome 외 브라우저, 실제 휴대폰
- 앱으로 바꾸는 종류 변경은 화면에서 보지 않았다(서버 시험에는 있음).
- 정리하는 사이 GitHub 주소를 다른 저장소로 바꾼 경우 `저장소 이름이 바뀌었습니다.`가 틀린 말이 되는 한계는 두 구현 보고서에 있다. 재현하지 않았다.

## 정리

이번 실행의 `portal_e2e_8099` 데이터베이스, 임시 폴더 6개, 로그, `test-results/8099`를 지웠다. 8099와 18099에서 기다리는 프로세스는 없다. 시작하기 전부터 있던 MariaDB 컨테이너와 임시 폴더 59개, 내가 만들지 않은 `portal_e2e_8121`은 그대로 두었다.
