# 이슈 #20 백엔드 결과

- 작성일: 2026-12-27. 브랜치 `feat/20-private-consent` (커밋하지 않음)
- 범위: `backend/`와 3단계 계약. 마이그레이션과 의존성 변경 없음

## 계약 변경 (확인 필요)

| 위치 | 바꾼 것 | 까닭 |
|---|---|---|
| 4.5 `source_private` 기록 | 수정에서는 `true`를 `false`로 되돌리지 않는다. 전에는 저장할 `github_url`이 공개 작업의 주소와 같으면 `false`였다 | 비공개 저장소로 만든 프로그램의 주소를 공개 저장소로 고친 뒤 다시 정리해 한 항목만 적용하면, 비공개 저장소의 글이 남은 채 확인이 풀린다. 이슈의 완료 조건에 어긋난다 |
| 4.4 | 정리 도중 비공개로 바뀐 작업에는 '아직 읽거나 보내지 않았다'가 맞지 않음을 적음. 응답 항목은 더하지 않음 | 이슈의 댓글. 문구는 UX 스펙 4.6에서 고쳐졌다 |
| 9.5 | TRD에 반영할 것에 위 변경을 더함 | |

- 대가: 저장소를 나중에 공개로 바꾼 프로그램도 범위를 넓힐 때마다 계속 묻는다. 되돌릴 방법은 없다.
- 이 길은 `program_id`를 여는 #21부터 실제로 쓸 수 있다. 지금 막아 두었다.

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/services/importer.py` | `consent_import`. 회원 행 → 작업 행 순으로 잠그고 `awaiting_consent`일 때만 `queued`로 바꾼다 |
| `app/routers/imports.py` | `POST /api/imports/{id}/consent` |
| `app/access.py` | `find_import_to_save`(저장에 쓸 수 있는 작업), `find_own_import`의 `for_update` |
| `app/services/programs.py`, `app/routers/programs.py`, `app/inputs.py` | `import_job_id`, `confirm_private_source`, `source_private` 기록과 확인 |
| `app/errors.py` | `IMPORT_NOT_AWAITING_CONSENT`, `PRIVATE_SOURCE_CONFIRM_REQUIRED` |
| `tests/test_private_source.py` | 아래 시험 63개 |
| `tests/test_programs.py`, `README.md` | 이제 받는 두 항목을 '모르는 항목' 시험에서 뺌, 동의 대기의 운영 안내 한 줄 |

## 완료 조건 (서버)

| 조건 | 시험 |
|---|---|
| 동의 전에는 읽지도 보내지도 않음 | `test_consent_starts_over_and_sends`(동의 전 외부 호출은 저장소 기본 정보 1건뿐), #18의 비공개 시험 |
| 본인 토큰으로 볼 수 없으면 안내, 남의 토큰을 쓰지 않음 | `test_other_members_token_is_never_used`(토큰 없음, 권한 없는 토큰), `test_access_lost_between_waiting_and_consent` |
| 공개 범위를 넓힐 때 다시 확인 | `test_only_widening_asks`(9가지 조합), `test_confirmation_is_not_remembered` |

## 우회할 수 있는 길

| 길 | 결과 |
|---|---|
| 좁혔다가 넓힘, 한 단계씩 넓힘 | 매번 묻는다. 지금 저장된 범위와 비교한다 |
| 수정할 때 `import_job_id`를 뺌 | 프로그램에 남은 `source_private`로 판단하므로 넓힐 때 묻는다 |
| 공개 저장소의 작업 ID를 대신 보냄 (수정) | 표시가 풀리지 않는다(위 계약 변경) |
| 이미 공개한 프로그램에 비공개 초안을 더함 | 범위가 같거나 좁아져도 `private`이 아니면 묻는다 |
| 남의 작업, 다른 프로그램의 작업, 새 등록에서 만든 작업으로 수정 | 모두 같은 `422` |
| 관리자가 회원의 프로그램을 넓힘 | 똑같이 묻는다 |
| **새 등록에서 `import_job_id`를 빼거나 다른 공개 작업의 ID를 보냄** | **서버는 알 수 없다.** 초안을 손으로 옮겨 적은 것과 같다. 화면이 계약 4.5의 규칙대로 보내야 막힌다 |
| **이미 공개한 프로그램에 비공개 초안을 더하면서 `import_job_id`를 뺌** | **위와 같다** |

## 동시성

- 두 번 누름: 8건이 모두 `202`이고 작업은 하나다.
- 동의와 새 작업: 하나만 성공한다. 동의가 먼저면 새 작업이 `409`, 새 작업이 먼저면 동의가 `409`다.
- 정지가 먼저면 동의는 `401`, 동의가 먼저면 정지가 그 작업을 취소하고 외부 호출이 없다.

## 검사

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `uv run ruff check` | 0 | 통과 |
| `uv run ruff format --check` | 0 | 통과 |
| `uv run mypy` | 0 | 통과 |
| `uv run pytest` | 0 | 1,332개 통과 (4분 56초) |

코드를 일부러 틀리게 고친 11가지를 `test_private_source.py`가 모두 잡았다: 회원 행을 잠그지 않음, 취소된 작업에 동의, 묻지 않은 작업에 동의, 이미 동의한 작업을 다시 `queued`로, 작업의 `program_id`나 상태를 보지 않음, 공개 작업으로 표시를 지움, 새 비공개 내용을 묻지 않음, 넓히지 않아도 물음, `is_private`를 모르면 공개로 봄, 관리자의 토큰을 씀.

## 화면 담당에게

- 동의 응답은 `POST /api/imports`와 같은 `{id, status, remaining_today}`다. 이미 동의한 작업이면 `status`가 `succeeded`처럼 끝난 상태일 수 있다.
- `import_job_id`가 틀리면 다른 항목의 `422`나 `GITHUB_URL_INVALID`보다 먼저 답한다. 형식이 틀린 항목(이름 없음 등)이 있으면 그것이 먼저다.
- `frontend/e2e/server.py`는 고칠 것이 없다. 이름에 `private`가 든 저장소는 비공개로 답하고, 동의한 뒤에는 나머지 자료도 준다. ModelDock이 설정되지 않은 서버라면 동의한 작업은 `partial`로 끝나며, `partial`도 공개 확인의 대상이다. Playwright는 실행하지 않았다.
