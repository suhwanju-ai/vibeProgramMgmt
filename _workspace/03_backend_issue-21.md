# 이슈 #21 백엔드 결과

- 작성일: 2026-12-27. 브랜치 `feat/21-reimport` (커밋하지 않음)
- 범위: `backend/`와 3단계 계약. 마이그레이션과 의존성 변경 없음

## 계약 변경

| 위치 | 바꾼 것 | 까닭 |
|---|---|---|
| 4.2 이어 보기 | 진행 중 작업이 지금 화면의 것인지 판단할 때, 다시 정리는 `program_id`만 본다. 전에는 주소도 같아야 했다 | 저장소 이름이 바뀌면 작업의 주소가 달라진다. UX 스펙 7.1과 G-14에 이미 있는 내용이다. API 동작은 그대로다 |
| 4.2 `program_id` | 저장된 주소가 없는 프로그램도 주소가 다른 것과 같은 `422`, 형식이 틀린 ID는 `fields.program_id`의 `입력값이 올바르지 않습니다.` | 빠져 있던 경우를 적음 |
| 4.5 확인이 필요한 때 (리뷰 M1) | 소유자가 아닌 회원이 비공개 저장소의 작업으로 저장하면, 저장한 뒤의 공개 범위가 `private`이어도 `confirm_private_source: true`가 필요하다. 2.1에 이때의 문구를 더함 | 관리자만 읽을 수 있는 저장소의 내용이 소유자에게 확인 없이 보였다 |

TRD 8.2도 같게 고치고, 8.3에 `program_id`의 `404`, `403`, `422`를 한 줄 더했다.

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/routers/imports.py` | `POST /api/imports`가 `program_id`를 받음 |
| `app/services/importer.py` | `start_import`가 회원 행 → 프로그램 행 순으로 잠그고 대상(`404`, `403`) → 주소(`400`, `422`) → 진행 중 → 횟수 순으로 검사. 권한은 `access.find_editable_program` |
| `app/services/programs.py` | `_check_private_source`가 요청한 회원과 소유자를 비교(M1). 문구는 `비공개 저장소에서 정리한 내용입니다. 저장하면 이 프로그램의 소유자도 볼 수 있습니다.` |
| `app/inputs.py` | 더 쓰지 않는 `NotYetAllowed` 삭제 |
| `tests/test_reimport.py` | 시험 38개 |
| `tests/test_imports.py` | `program_id`를 거절하던 경우를 뺌 |
| `tests/test_private_source.py` | 관리자가 비공개 작업으로 회원의 프로그램을 고치는 경우에 확인을 더함 |

동의와 토큰은 #18과 #20의 코드를 고치지 않고 시험만 더했다.

## 확인한 것

| 내용 | 시험 |
|---|---|
| 고른 항목만 바뀌고, 정리만으로는 바뀌지 않음 | `test_only_chosen_items_change`, `test_partial_draft_can_be_applied`, `test_renamed_repository` |
| `404`, `403`이 주소 오류와 `409`보다 먼저 | `test_program_is_checked_first`, `test_only_the_saved_address` |
| 관리자는 본인 토큰만, 없으면 토큰 없이 | `test_admin_never_uses_the_owners_token`, `test_repository_only_the_owner_can_see` |
| 비공개 저장소의 동의와 공개 확인, 다시 정리하면 새 동의 | `test_consent_and_publishing` |
| 관리자가 회원의 비공개 프로그램에 비공개 초안을 넣으면 `409`, 확인하면 `200`. 소유자 본인과 공개 저장소의 작업은 묻지 않음 (M1) | `test_admin_confirms_showing_private_content_to_the_owner`, `test_own_private_program_is_not_asked`, `test_admin_with_a_public_repository_is_not_asked`, `test_shown_program_keeps_the_usual_message`, `test_conflicts_come_before_the_owner_confirmation` |
| 정리하는 사이의 수정은 `EDIT_CONFLICT`, 다시 읽으면 같은 초안을 적용 | `test_edit_conflict_keeps_the_draft` |
| 대기, 요약, 동의 대기 중 삭제: 작업은 끝나고 `program_id`는 `null`, `PATCH`는 `404` | `test_deleted_*` |
| 관리자가 정리하는 사이에 회원으로 바뀜: 작업은 보이지만 `PATCH`는 `404`나 `403` | `test_admin_demoted_while_the_job_runs` |
| 시작과 동시에 삭제하거나 주소를 고침 | `test_start_waits_for_the_program_row`, `test_parallel_delete_and_start` |

코드를 일부러 틀리게 고친 7가지를 `test_reimport.py`가 모두 잡았다: 프로그램 행을 잠그지 않음, 볼 수만 있어도 허용, `program_id`를 저장하지 않음, 대소문자를 구분, 주소를 먼저 검사, 주소를 비교하지 않음, 소유자의 토큰을 씀.

## 검사

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `uv run ruff check` | 0 | 통과 |
| `uv run ruff format --check` | 0 | 통과 |
| `uv run mypy` | 0 | 통과 |
| `uv run pytest` | 0 | 1,370개 통과 (5분 12초, M1 반영 뒤) |

## 알아둘 것

- 정리하는 사이에 누가 프로그램의 GitHub 주소를 바꿔도 작업은 유효하다. 다시 읽은 뒤에는 옛 저장소의 초안을 적용할 수 있고, 비교 화면에는 옛 주소가 '새 초안'으로 보인다. 화면의 안내는 이름 변경과 주소 수정 두 경우를 모두 말한다. 드물고 사용자가 골라야 바뀌므로 서버에서 막지 않았다.
- 동의를 기다리는 사이에 프로그램이 지워져도 동의할 수 있고 작업은 끝까지 간다. 적용만 `404`다.
- M1의 확인은 `import_job_id`로만 판단한다. 관리자가 초안을 손으로 옮겨 적거나 ID를 빼고 보내면 서버는 알 수 없다(#20의 한계와 같음).
