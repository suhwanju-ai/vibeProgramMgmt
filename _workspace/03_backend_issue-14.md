# 이슈 #14 백엔드 결과

- 작성일: 2026-12-26, 브랜치 `feat/14-categories` (커밋하지 않음)
- 범위: `backend/`. 마이그레이션과 새 의존성 없음
- 계약 변경: 없음. 7.2와 3.8의 문구 그대로다

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/routers/admin.py` | `POST`, `PATCH`, `DELETE /api/admin/categories`. 모두 `CurrentAdmin`을 받는다. `PATCH`는 본문보다 대상(`404`)을 먼저 확인한다 |
| `app/services/categories.py` | 추가, 수정, 삭제 트랜잭션 |
| `app/access.py` | `lock_admin`: 관리자 행을 잠그고 아직 활성 관리자인지 다시 확인 |
| `app/inputs.py` | `CategoryName`, `SortOrder`. 수정에서 생략한 항목용 `not_sent`를 `routers/programs.py`에서 옮김 |
| `app/services/programs.py` | 프로그램 수정이 분류를 프로그램보다 먼저 잠근다(아래) |
| `app/db.py`, `app/services/users.py` | `DUPLICATE_ENTRY` 상수를 `db.py`로 옮김 |
| `tests/test_admin_categories.py` | 시험 31개 |

## 동시 요청

| 경우 | 처리 |
|---|---|
| 같은 이름을 동시에 추가하거나 같은 이름으로 수정 | 미리 조회하지 않고 고유 색인에 맡긴다. 하나만 성공하고 나머지는 `422` |
| 프로그램을 저장하는 중에 그 분류를 삭제 | 삭제가 저장을 기다린 뒤 그 프로그램도 '분류 없음'으로 바꾼다 |
| 분류를 삭제하는 중에 그 분류로 저장 | 저장이 삭제를 기다린 뒤 `422`, `없는 분류입니다. 다시 골라 주세요.` |
| 권한 확인 뒤 관리자가 정지되거나 강등됨 | 트랜잭션 안에서 다시 확인해 `401` 또는 `403` |

삭제는 분류, 그 분류의 프로그램 순으로 잠근다. 프로그램 수정은 프로그램, 분류 순이어서 서로 교착 상태가 날 수 있었다. 수정이 회원, 분류, 프로그램 순으로 잠그게 바꿨다. 이 변경을 빼면 해당 시험이 실패하는 것을 보고 되돌렸다.

## 알아 둘 것

- `sort_order`를 생략한 추가 두 개가 동시에 오면 같은 순서를 받을 수 있다. 이때 목록은 이름순이다. 분류가 하나도 없을 때의 첫 값은 0이다.
- `sort_order`는 JSON 정수만 받는다. `"10"`, `10.0`, `true`는 `422`다. 화면은 숫자로 보내야 한다.
- `information_schema.innodb_trx`는 0.1초 안에 다시 읽으면 이전 결과를 준다. 새 시험은 0.15초마다 읽는다. `test_programs.py`의 `test_edit_waits_for_a_running_edit`은 0.05초마다 읽고 시간 초과를 확인하지 않아, 최대 10초를 기다린 뒤 통과할 수 있다. 이번에는 고치지 않았다.

## 실행한 명령과 결과 (`backend/`)

| 명령 | 결과 |
|---|---|
| `uv run ruff check`, `uv run ruff format --check`, `uv run mypy` | 통과 |
| `uv run pytest -q` | 796 passed in 222.99s |

실제 Uvicorn과 `/admin/categories` 화면으로는 확인하지 않았다.
