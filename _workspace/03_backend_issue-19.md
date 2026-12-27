# 이슈 #19 백엔드 결과

- 작성일: 2026-12-27. 브랜치 `feat/19-import-limits` (커밋하지 않음)
- 범위: `backend/`. 마이그레이션, 의존성, 계약, TRD 변경 없음

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/services/importer.py` | `read_import_quota`(한국 시간 하루의 남은 횟수), `start_import`의 횟수 검사와 `Retry-After`. 만든 작업과 남은 횟수를 함께 돌려준다 |
| `app/services/settings.py` | `import_daily_limit` |
| `app/errors.py` | `IMPORT_DAILY_LIMIT`(429) |
| `app/routers/imports.py` | `remaining_today`에 실제 값. 관리자는 `null` |
| `app/routers/me.py` | `GET /api/me`와 로그인 응답의 `imports` |
| `tests/test_imports.py`, `tests/test_login.py` | 아래 시험 |
| `README.md` | 하루 횟수의 운영 안내 한 줄 |

## 완료 조건 (서버)

| 조건 | 시험 |
|---|---|
| ModelDock 실패, 미설정이면 `partial`로 직접 등록 | `test_every_modeldock_failure_can_be_registered_by_hand`(14가지), `test_not_configured_can_be_registered_by_hand`(주소 없음, 모델 없음, 저장한 적 없음), `test_unreadable_key_can_be_registered_by_hand`. 초안에 빈 항목만 더해 `POST /api/programs`로 실제 등록하고, 새 작업을 바로 시작하는 것까지 확인. #18의 코드는 고칠 것이 없었다 |
| 하루 20회, 설정 가능 | `test_default_limit_is_20`, `test_changed_limit_applies_to_the_next_request`, `test_every_created_job_counts_but_rejected_requests_do_not` |
| 한국 시간 기준 | `test_day_changes_at_midnight_in_korea`(23:59:59.999, 0:00, UTC 자정인 9:00), `test_retry_after_is_a_whole_day_at_midnight`, `test_midnight_passes_while_waiting_for_the_lock` |
| 동시에 하나, 동시 요청도 한도 이내 | `test_parallel_starts_make_one_job`(#18), `test_parallel_starts_never_exceed_the_limit`, `test_count_is_read_after_the_member_is_locked` |
| 다 쓰면 만들지 않고 안내 | `test_default_limit_is_20`(429, 작업 수 그대로, `me`의 남은 횟수 0, 직접 등록 가능), `test_rejected_start_keeps_the_job_waiting_for_consent` |
| 관리자는 제한 없음 | `test_admin_has_no_daily_limit`(한도 0에서도 시작, 동시에 하나는 적용) |

## 동작 방식

- 회원 행을 잠근 뒤 진행 중 확인 → 현재 시각 → 횟수 세기 → '동의 필요' 취소 → 저장을 한 트랜잭션에서 한다(계약 9.2).
- 현재 시각은 잠근 뒤 한 번만 읽어 횟수 계산과 `created_at`에 함께 쓴다. 잠금을 기다리다 0시가 지나도 센 날과 만든 날이 같다.
- 시험은 앱이 보는 시각을 바꿔 넣는다. 실제 0시를 기다리지 않는다.

## 검사

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `uv run ruff check` | 0 | 통과 |
| `uv run ruff format --check` | 0 | 통과 |
| `uv run mypy` | 0 | 통과 |
| `uv run pytest` | 0 | 1,270개 통과 (4분 32초) |

코드를 일부러 틀리게 고쳐 시험이 실패하는 것을 확인했다: 잠금 없음, 잠그기 전에 셈, 잠그기 전의 시각, UTC 날짜, 횟수를 진행 중보다 먼저 확인, `created_at`을 따로 정함, 관리자에게도 한도 적용. 잠금이 빠진 것은 `test_count_is_read_after_the_member_is_locked`가 잡는다. `test_parallel_starts_never_exceed_the_limit`은 고유 색인도 함께 막아 주므로 이것만으로는 잡지 못했다.

## 화면 담당에게

- `imports`는 항상 있고, 관리자는 `{"remaining_today": null, "daily_limit": null}`이다.
- **E2E 서버(`frontend/e2e/server.py`)는 고칠 것이 없다.** 실제 앱을 쓰고 실행할 때마다 DB를 새로 만든다. 다만 시험 회원에게도 하루 20회가 적용된다. 작업 시작 때의 `import.spec.ts`는 두 화면 크기를 합쳐 약 12회를 쓴다(코드를 읽어 센 값, Playwright는 실행하지 않음). 시험이 늘어 20회에 가까워지면 관리자 API로 한도를 올린다.

## 알아 둘 것

- **한도가 0일 때의 문구(UX 스펙 G-11):** 승인된 계약의 문구는 하나라서 한도가 0이어도 '내일 다시 하거나'로 답한다. 화면은 `daily_limit`이 0이면 버튼을 숨기므로, 화면을 연 뒤 0으로 바뀐 때만 보인다. 문구를 나누려면 계약 2.1에 더해야 한다.
- **ModelDock이 실패해 `partial`로 끝난 작업도 한 번으로 센다**(계약 2.2).
