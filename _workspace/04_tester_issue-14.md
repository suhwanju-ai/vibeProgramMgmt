# 이슈 #14 시험: 분류 관리

- 작성일: 2026-12-26, 브랜치 `feat/14-categories`(커밋하지 않은 변경)
- 결론: **완료 조건 두 항목 모두 통과.** 결함은 Low 1건이다.

## 완료 조건

| 완료 조건 | 판정 | 근거 |
|---|---|---|
| 관리자가 분류를 추가, 수정, 삭제한다 | 통과 | 화면(실제 백엔드, 360px과 1280px): `admin-categories.spec.ts`. API(MariaDB): `test_add_edit_delete`, `test_duplicate_name`, `test_invalid_input`, `test_permission`(방문자 `401`, 회원 `403`) |
| 삭제한 분류의 프로그램은 '분류 없음'이 된다 | 통과 | 화면: 같은 E2E에서 회원의 비공개 프로그램 상세가 `분류 없음`이 된다. API: `test_deleted_category_leaves_programs`(`category: null`, `updated_at` 그대로) |

## 결함

**[Low] 강등된 관리자의 화면이 403으로 바뀔 때 초점이 `body`로 빠진다.**

- 재현: 관리자로 `/admin/categories`를 연다. 역할이 회원으로 바뀐 뒤 어느 행의 `삭제`를 누른다. 대화 상자가 프로그램 수를 세기 전에 `GET /api/me`를 다시 확인하고, 화면이 `이 페이지를 볼 권한이 없습니다`로 바뀐다.
- 결과: `document.activeElement`가 `BODY`다. Chrome 360px과 1280px에서 확인했다(`GET /api/me`의 `role`만 바꿔 답하게 함).
- 원인: 경로가 그대로라 `AppShell`이 초점을 옮기지 않는다. `PageHeading`에는 이런 때 쓰는 `focusOnMount`가 있는데 `RequireAdmin`의 `ForbiddenPage`는 쓰지 않는다.
- 영향: 키보드와 낭독기 사용자가 바뀐 것을 바로 알기 어렵다. 권한은 새지 않는다. 역할을 바꾸는 화면이나 API가 아직 없어 드물다.
- 고치지 않았고, 이 초점을 확인하는 시험도 넣지 않았다.

## API와 화면의 경계

계약 7장, `CategoryItem`·`CategoryCreate`·`CategoryUpdate`(백엔드), `Category`·`NewCategory`·`CategoryInput`(화면)을 함께 읽었다. 항목의 이름과 형식이 같다. 화면은 순서를 숫자로 보내고, 추가에서 비우면 보내지 않으며, 수정에서는 바뀐 것만 보낸다. `category_id`는 ID 또는 `null`로 보내고 `category: {id, name} | null`로 받는다. 오류의 `fields` 이름도 같다.

## 더한 시험

| 시험 | 확인 | 일부러 망가뜨렸을 때 |
|---|---|---|
| `test_admin_categories.py` `test_right_is_checked_on_every_request` (2) | 화면을 연 뒤 강등되거나 정지되면 같은 쿠키의 다음 요청부터 `403`, `401` | 확인하지 않음 |
| `test_admin_categories.py` `test_program_leaves_a_category_being_deleted` (2) | 분류를 지우는 중에 프로그램을 그 분류에서 빼거나 다른 분류로 옮겨도 둘 다 성공 | `run_transaction`의 다시 시도를 끄면 `500`으로 실패 |
| `categories-page.test.tsx` `화면을 연 뒤 회원으로 강등되었을 때` (2) | 거절된 이유를 알림. 다시 확인하면 403 화면이 되고 메뉴가 빠지며 삭제 요청은 나가지 않음 | `RequireAdmin`을 열어 두면 실패 |
| `programs.test.tsx` `저장된 분류가 양식을 연 사이에 지워져도…` | 다른 항목만 보내 저장됨 | 확인하지 않음 |
| `programs.test.tsx` `분류가 지워지고 다른 곳에서 수정도 됐으면…` | 충돌 알림에 `분류: 분류 없음`이 나오고 지워진 ID를 보내지 않음 | `ConflictAlert`의 분류 처리를 빼면 실패 |

분류를 떠나는 저장과 분류 삭제가 겹치면 교착 상태가 나고 다시 실행해 해결된다. 결과는 맞지만 `services/categories.py`의 "서로 엇갈리지 않는다"는 설명은 이 경우에 틀리다.

## 고친 시험

`test_programs.py`의 `test_edit_waits_for_a_running_edit`은 지적대로 잠금 대기를 보지 못해도 10초 뒤 그냥 넘어갔다.

- `test_programs.py`만 5번 실행했을 때는 모두 0.2초 안에 끝나 10초 대기를 재현하지 못했다. 같은 코드를 쓰는 `test_files.py`의 `test_admin_upload_waits_for_the_owner_row`는 10.05초가 걸리고 통과했다. 그래서 둘 다 고쳤다.
- `test_admin_categories.py`의 `wait_for_lock`을 `test_programs.py`로 옮겨 세 파일이 함께 쓴다. 0.15초마다 읽고, 10초 안에 대기를 보지 못하면 실패한다.
- 서버 전체가 아니라 이 시험 DB의 대기만 센다. 같은 MariaDB에서 시험을 함께 실행해도 다른 실행의 대기를 보고 넘어가지 않는다(리뷰의 Minor 2).
- 프로그램 행의 잠금을 빼면 `test_edit_waits_for_a_running_edit`이 실패한다.

망가뜨린 코드는 저장소 밖의 복사본에서만 썼다.

## 실행한 명령

| 명령 | 결과 |
|---|---|
| `uv run --frozen pytest -q` (`backend/`, MariaDB) | 800 passed |
| `uv run --frozen ruff check`, `ruff format --check`, `mypy` | 통과 |
| `npx tsc --noEmit` | 종료 코드 0 |
| `npx vitest run` | 파일 18개, 시험 504개 통과 |
| 복사본에서 `npx vite build` 뒤 `E2E_PORT=8143 E2E_CHANNEL=chrome npx playwright test` | 저장소의 시험 101개 통과. 초점을 보려고 복사본에만 둔 임시 시험 2개도 통과 |

E2E에 쓴 복사본의 `frontend/src`, `frontend/e2e`, `backend/app`, `backend/tests`가 임시 시험을 빼면 작업 폴더와 같은 것을 확인했다.

## 확인하지 못한 것

- 화면 낭독기, 200% 확대, 실제 휴대폰, Firefox와 Safari
- 실제로 역할을 바꾼 관리자의 화면. 서버 쪽은 DB에서 역할을 바꿔, 화면 쪽은 응답을 바꿔 따로 확인했다
