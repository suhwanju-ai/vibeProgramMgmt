# 이슈 #19 시험 결과

- 작성일: 2026-12-27, 브랜치 `feat/19-import-limits` (커밋하지 않음)
- 판정: 완료 조건 4개 **모두 통과**. 막는 결함 없음, 낮음 1건
- GitHub와 ModelDock은 모두 가짜를 썼다. 제품 코드는 고치지 않았다.

## 완료 조건

| 조건 | 판정 | 근거 |
|---|---|---|
| ModelDock 실패, 미설정이면 `partial`로 직접 등록 | 통과 | 서버: `test_every_modeldock_failure_can_be_registered_by_hand`(14가지), `test_not_configured_can_be_registered_by_hand`, `test_unreadable_key_can_be_registered_by_hand`. 화면까지: 500으로 답하는 ModelDock은 새 `import-limits.spec.ts`, 미설정은 `import.spec.ts`. 둘 다 실제로 등록했다 |
| 하루 20회(한국 시간, 설정 가능), 동시에 하나 | 통과 | `test_default_limit_is_20`, `test_changed_limit_applies_to_the_next_request`, `test_day_changes_at_midnight_in_korea`, `test_parallel_starts_make_one_job`, `test_parallel_starts_never_exceed_the_limit`. 화면은 아래 '날짜가 바뀔 때' |
| 다 쓰면 만들지 않고 남은 횟수 안내 | 통과 | `test_default_limit_is_20`, `import.spec.ts`, 새 시험 '다른 탭이 마지막 한 번을 쓰면' |
| 관리자는 제한 없음 | 통과 | `test_admin_has_no_daily_limit`, `import.spec.ts`(한도 0에서 관리자가 시작, 횟수 표시 없음) |

## 경계: 서버의 값과 화면

실제 서버, MariaDB 12.3, 빌드한 화면, Chrome에서 `GET /api/me`의 값과 화면의 글을 비교했다. 360px과 1280px 모두 같은 결과다. '일회용'은 확인한 뒤 지운 시험이며 저장소에 없다.

| 경우 | 결과 | 시험 |
|---|---|---|
| 틀린 주소 | 줄지 않음 | `import-limits.spec.ts` |
| 시작 뒤 실패, 다시 시도 | 각각 1회 줄고 일치 | 위와 같음 |
| 동의 대기 | 1회 줄고 일치 | 위와 같음 |
| 동의 대기 중 새로 시작 | 앞 작업은 `cancelled`, 쓴 횟수는 돌아오지 않음. 취소된 작업을 열면 취소 안내와 `다시 시도` | 위와 같음 |
| 다른 탭이 마지막 한 번을 씀 | `429`, 0회로 바뀜, `Retry-After`는 다음 한국 시간 0시까지, 동의 대기 작업은 그대로 | 위와 같음 |
| 날짜가 바뀔 때, 화면을 연 채 다시 누름 | 0회 안내가 보여도 새로고침 없이 시작됨 | 일회용 |
| 날짜가 바뀔 때, 창으로 돌아옴 | 횟수가 돌아오고 `0회입니다` 안내가 사라짐 | 일회용 |
| 화면을 연 뒤 한도가 0이 됨 | `429`와 '내일 다시 하거나' 문구(스펙 G-11에서 받아들인 것). 작업은 0개. 창으로 돌아오면 버튼이 없어지고 사용할 수 없다는 안내 | 일회용 |
| 화면을 연 뒤 한도가 바뀜 | **불일치. 아래 결함** | 일회용 |

날짜가 바뀌는 것은 시계를 바꾸지 않고, 작업의 `created_at`을 오늘 한국 시간 0시의 1밀리초 전으로 옮겨 만들었다. 정확히 0시인 작업은 오늘 것으로 세는 것도 확인했다. 실제로 0시를 넘기며 확인하지는 않았다.

계약 4.2와 4.6, 백엔드의 `StartedImport`와 `Imports`, 화면의 `StartedImport`와 `ImportQuota`는 필드와 `null` 규칙이 같다.

## 결함

### 낮음: 화면을 연 사이에 한도가 바뀌면 남은 횟수와 한도가 맞지 않는다

1. 한도 20에서 회원이 등록 화면을 연다(`오늘 20회 중 20회 남음`).
2. 관리자가 한도를 50으로 바꾼다.
3. 회원이 화면을 떠나지 않고 `자동 정리`를 누른다.

- 화면: `오늘 20회 중 49회 남음`. 서버: `{"remaining_today":49,"daily_limit":50}`
- 5로 줄이면 `오늘 20회 중 4회 남음`(서버는 `daily_limit` 5)
- 창으로 돌아오거나 화면을 다시 열면 `오늘 50회 중 49회 남음`으로 바로잡힌다. 서버가 막는 횟수는 정확하고 표시만 틀린다.
- 원인: `POST /api/imports`는 `remaining_today`만 주고 `updateRemainingImports`(`frontend/src/features/auth/session.ts`)는 그 값만 바꾼다. 같은 흐름의 `assertSameMember`가 시작 직전에 `me`를 새로 읽지만 결과를 버린다.
- 고칠지는 오케스트레이터가 정한다. 실패하는 시험은 저장소에 넣지 않았다.

## 더한 시험

`frontend/e2e/import-limits.spec.ts` 3개(너비마다). `import.spec.ts`처럼 끝나면 한도를 20으로 되돌린다.

## 실행한 명령

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `uv run ruff check`, `ruff format --check`, `mypy` | 0 | 통과 |
| `uv run pytest -q` | 0 | 1,270개 통과 (4분 54초) |
| `npx tsc --noEmit` | 0 | 오류 없음 (새 시험 포함) |
| `npx vitest run` | 확인 안 함 | 파일 22개, 시험 624개 통과, 실패 0 (종료 코드는 기록하지 못함) |
| `npm run build` | 확인 안 함 | 빌드 완료 메시지 확인 |
| `E2E_CHANNEL=chrome npx playwright test` (8099) | 0 | 123개 통과 (5분 24초). 새 시험 6개 포함 |

첫 실행에서 모두 통과했고 재시도는 없었다.

## 확인하지 못한 것

- 실제 GitHub와 ModelDock, 실제 0시, 화면 낭독기, Chrome 외 브라우저
- 회원 정지로 취소된 작업의 화면은 #18에서 확인했고 이번에 다시 하지 않았다. 정지된 회원의 작업이 횟수에 드는 것은 서버 시험(`cancelled`도 셈)으로만 확인했다.

## 정리

일회용 시험, `portal_e2e_8099` 데이터베이스, 이번에 생긴 임시 폴더, `test-results/8099`를 지웠다. 8099 포트를 쓰는 프로세스는 없다. 시작하기 전부터 있던 것은 그대로 두었다: MariaDB 컨테이너 `portal-dev-db-1`(실행 중), `portal_e2e_8119` 데이터베이스, 앞선 E2E가 남긴 임시 폴더 `portal-e2e-*`.
