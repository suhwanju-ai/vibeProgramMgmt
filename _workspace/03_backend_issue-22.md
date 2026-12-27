# 이슈 #22 백엔드 결과

- 작성일: 2026-12-27. 브랜치 `feat/22-admin-screens` (커밋하지 않음)
- 범위: `backend/`. 계약(`01_backend_api-contract_s4.md`)대로이며 바꾼 것이 없다. 마이그레이션, 의존성, 오류 코드 변경 없음

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/routers/admin.py`, `app/services/users.py` | `GET /api/admin/users`의 `q`. 이름 또는 이메일, `status`와 '그리고' [K-52] |
| `app/access.py` | `owner_suspended`. 관리자에게만 실제 값을 주고 나머지는 항상 `false` |
| `app/routers/programs.py`, `app/services/programs.py` | 목록, 내 프로그램, 상세, 등록·수정 응답의 `owner.suspended` [K-53]. 목록은 기존 조인에서 함께 읽는다 |
| `README.md` | '회원 승인과 정지'의 curl 절차를 화면 안내로 바꿈 |

`DUPLICATE_GITHUB_URL`의 `owner`는 계약대로 이름만 준다. 본인 정지(K-54)는 서버에서 바꾸지 않았다.

## 시험

| 확인한 것 | 시험 |
|---|---|
| `q`: 이름, 이메일, 대소문자, `%` `_` `\`, NFD, 공백, `status`, 쪽과 `total`, 100자 초과 | `test_admin_users.py`의 `test_search`, `test_search_with_status_and_pages`, `test_search_length` |
| 방문자 401, 회원 403. 있는 회원, 없는 회원, 틀린 `q` 모두 같은 답 | `test_permission` (`q` 추가) |
| 정지 전후 관리자만 `false`→`true`→`false`. 방문자·회원·소유자는 `true`를 볼 수 없음 | `test_only_admin_sees_that_the_owner_is_suspended`, 두 `test_read_table` |
| 소유자가 수정하는 사이에 정지되어도 응답은 `false` | `test_suspension_during_a_request_is_not_revealed` |
| 관리자의 '내 프로그램'은 `false` | `test_admins_own_programs_are_not_suspended` |
| 목록의 조회 수가 항목 수에 따라 늘지 않음 | `test_query_count_does_not_grow` (그대로 통과) |
| API로 `LAST_ADMIN` | 이미 있음: `test_last_active_admin`, `test_parallel_suspensions_leave_one_admin` |

`owner`를 통째로 비교하던 기존 시험의 기대값에 `suspended`를 더했다(계약 6.1의 의도한 변경).

코드를 일부러 틀리게 고친 세 가지(관리자 확인을 뺌, 이메일을 소문자로 바꾸지 않음, 이메일의 `%`·`_`를 일반 문자로 보지 않음)를 시험이 모두 잡았다.

## 검사

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `uv run ruff check` | 0 | 통과 |
| `uv run ruff format --check` | 0 | 통과 |
| `uv run mypy` | 0 | 통과 |
| `uv run pytest` | 0 | 1,391개 통과 (5분 2초) |

MariaDB 개발 컨테이너는 켜 두었다. 화면과 함께 돌리는 Playwright는 실행하지 않았다.

## 남은 일

- TRD 8.2에 `owner.suspended`와 회원 목록의 `status`, `q`를 반영한다(계약 6.3). 여기서는 고치지 않았다.
