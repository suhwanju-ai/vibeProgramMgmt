# 이슈 #18 백엔드 결과

- 작성일: 2026-12-26, 리뷰 반영 2026-12-27. 브랜치 `feat/18-import` (커밋하지 않음)
- 범위: `backend/`, 3단계 계약, TRD 7장. 마이그레이션과 의존성 변경 없음

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/services/importer.py` (새 파일) | 작업 시작, 취소, 30일 정리, 회원용 문구, 작업자 `ImportWorker` |
| `app/routers/imports.py` (새 파일) | `POST /api/imports`, `GET /api/imports/{id}` |
| `app/access.py` | `find_own_import`: 본인 작업만. 남의 작업, 없는 작업, 30일이 지난 작업은 모두 `404` |
| `app/services/draft.py` | `make_draft`에 필수 인자 `before_retry`. 형식 오류로 다시 보내기 직전에 부른다 |
| `app/services/users.py` | 정지할 때 같은 트랜잭션에서 작업 취소 |
| `app/services/cleanup.py` | 하루 한 번 정리에 30일이 지난 작업 추가 |
| `app/main.py` | 작업자 시작과 종료. `create_app(..., run_imports=True)` |
| `app/errors.py`, `app/inputs.py`, `app/logs.py`, `app/services/programs.py` | `IMPORT_IN_PROGRESS`, 입력 형식, 로그의 `error_code`, 주소 정리 함수 공개 |
| `tests/test_imports.py` (새 파일) | 시험 44개 |
| `tests/conftest.py`, `tests/test_app.py`, `tests/test_draft.py` | 작업자를 끈 앱, 새 인자 |
| `backend/README.md` | 자동 정리 작업의 운영 안내 |

## 완료 조건 (서버)

| 조건 | 시험 |
|---|---|
| 작업 ID를 바로 받음 | `test_public_repository`(응답할 때 외부 호출 0건) |
| 저장 전에는 프로그램이 바뀌지 않음 | `test_public_repository` |
| 상태, 실패, 다시 시도 | `test_rate_limit_keeps_retry_at`, `test_failed_job_can_be_started_again`, `test_modeldock_failure_is_partial`, `test_every_error_code_has_a_message` |
| 재시작하면 `INTERRUPTED` | `test_restart`, `test_close_does_not_wait_for_long_requests` |

2초마다 확인하기, 빈 항목 채우기, 버튼은 화면 담당이다.

## #16, #17에서 넘어온 항목

| 항목 | 처리 |
|---|---|
| 보내기 직전에 공개 여부 확인 | 동의하지 않은 작업은 1번 요청을 한 번 더 한다. 비공개로 바뀌었으면 읽은 내용을 버리고 `awaiting_consent`, 확인하지 못하면 `failed`. 둘 다 ModelDock 호출 0건 |
| `SecretUnreadableError` | `GITHUB_TOKEN_INVALID`. GitHub 호출 0건 |
| `retry_at` | 작업에 저장 |
| 다시 요청하기 전의 취소 확인 | `before_retry`가 작업이 아직 `summarizing`인지 확인하고, 아니면 멈춘다. 이어서 공개 여부도 다시 확인한다(리뷰 m1) |
| `description`, `install_guide`의 `null` | 초안에서는 계약 4.1대로 `null`(확인되지 않음)로 준다. **저장할 때 화면이 빼거나 `""`로 보내야 한다.** `null`을 보내면 `422`인 것과 `""`는 저장되는 것을 시험했다 |

## 동작 방식

- **DB 연결:** 외부 요청 중에는 잡지 않는다. GitHub와 ModelDock의 응답 시점에 쓰는 연결이 0개임을 시험했다.
- **상태 변경:** 지금 상태를 조건으로 한 `UPDATE`만 쓴다. 바뀐 행이 없으면 취소된 것으로 보고 결과를 버린다. 작업자는 회원 행을 잠그지 않는다.
- **주인 없는 작업:** 처리 중인 작업의 ID를 메모리에 둔다. 서버를 시작한 뒤 첫 작업을 가져가기 전에, 진행 중인데 처리하는 스레드가 없는 작업을 `INTERRUPTED`로 끝낸다. 예상하지 못한 오류 뒤에는 같은 방법으로 `INTERNAL_ERROR`로 끝낸다. DB 오류로 이마저 실패하면 성공할 때까지 새 작업을 가져가지 않고 5초마다 다시 한다.
- **시작할 때 DB가 없어도** 서버는 뜬다. 위 정리는 작업자 스레드가 한다.
- `remaining_today`는 항상 `null`(#19), `program_id`는 `null`만 받는다(#21).

## 화면과 E2E를 가짜 GitHub, ModelDock으로 실행하기

운영 코드에 주소를 바꾸는 설정이나 시험용 경로를 넣지 않았다. 계약 9.4의 방법을 쓴다.

- **GitHub:** 시험용 실행 파일(`frontend/e2e/server.py`)이 `create_app` 앞에서 `app.services.github.API`를 가짜 서버 주소로 바꾼다. 요청할 때마다 읽는 값이라 이것으로 충분하다.

  ```python
  from app.services import github
  github.API = f"http://127.0.0.1:{port}"
  ```

- **ModelDock:** 가짜 서버를 `http://127.0.0.1:포트`에 띄우고 관리자 화면이나 `PUT /api/admin/integrations`로 저장한다. 내부 주소라 `http`를 쓸 수 있고 키는 없어도 된다.
- 가짜 GitHub가 답할 경로: `/repos/{o}/{r}`(두 번 온다. ModelDock에 다시 요청하면 세 번), `/languages`, `/readme`(일반 텍스트), `/releases/latest`, `/git/trees/{branch}`. 뒤의 네 개는 `404`여도 진행한다. 압축하지 않은 `200`이어야 한다.
- 가짜 ModelDock은 `POST /v1/chat/completions`에 `{"choices": [{"message": {"content": "<초안 JSON>"}, "finish_reason": "stop"}]}`로 답한다. 저장소 이름이 사용자 메시지에 들어 있어 이름으로 경우를 고를 수 있다.
- `읽는 중`과 `정리하는 중`을 화면에서 보려면 가짜 서버가 2초보다 오래 기다렸다 답해야 한다.
- 이 방법으로 앱을 실제 HTTP로 실행해 성공, 없는 저장소, 호출 한도, 비공개, ModelDock 중단, 느린 응답을 확인했다. 작업 중에 본 `frontend/e2e/server.py`의 변경도 같은 방법을 쓴다. Playwright는 실행하지 않았다.

## 검사

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `uv run ruff check` | 0 | 통과 |
| `uv run ruff format --check` | 0 | 통과 |
| `uv run mypy` | 0 | 통과 |
| `uv run pytest` | 0 | 1,243개 통과 (4분 37초) |

첫 요청 전의 공개 여부 재확인, 다시 요청하기 전의 확인, 정지할 때의 취소를 하나씩 빼면 시험이 실패하는 것도 확인했다.

## 계약에서 바꾼 것

넘어온 항목 때문에 `01_backend_api-contract_s3.md`에 더했다. API의 형식은 그대로다.

- 5.1: `summarizing → awaiting_consent`, `summarizing → failed`(GitHub 오류) 전이
- 5.2: 다시 요청하기 직전의 확인, DB 오류로 끝내지 못한 작업의 처리
- 5.3: `INTERRUPTED` 처리는 작업자가 첫 작업을 가져가기 전에 한다. 시작 직후 잠깐 `409`가 날 수 있다
- 7.2: ModelDock으로 보내기 직전마다 1번을 다시 요청함. GitHub 호출이 작업마다 하나, 다시 보내면 하나 더 늘어난다

TRD는 7.3에 재확인을 한 문장으로, 7.1의 그림에 새 전이 두 개를 더했다.

## 리뷰 반영 (2026-12-27)

| 지적 | 처리 |
|---|---|
| m1 | 다시 보내기 직전에도 첫 요청과 똑같이 처리한다. 비공개로 바뀌었으면 `awaiting_consent`, 확인하지 못하면 `failed`이고 다시 보내지 않는다. 동의한 작업은 GitHub를 다시 부르지 않는다. 시험: `test_visibility_is_checked_before_the_retry`, `test_consented_job_is_sent_again_without_a_check` |
| m2 | 코드는 그대로 두고 계약 5.3을 맞췄다. DB가 늦게 떠도 서버가 뜨고, 정리 전에는 새 작업을 가져가지 않으므로 안전하다 |
| M1 | 화면 담당의 몫이라 다루지 않았다 |

## 알아 둘 것

- **화면에서** `정리하는 중` 다음에 `awaiting_consent`나 GitHub 오류의 `failed`가 올 수 있다. 상태 값과 응답 형식은 그대로다.
- **공개로 확인한 직후 비공개로 바뀌는 짧은 틈**은 남는다. 외부 상태라 없앨 수 없다.
- **#19를 병합하기 전에는** 회원의 하루 횟수 제한이 없다(계약 1.3).
- **서버 프로세스는 하나여야 한다**(TRD 3장). 같은 DB에 두 개를 띄우면 나중 서버가 앞 서버의 작업을 중단시킨다. README에 적었다.
- `tests/test_app.py`의 한 시험은 개발용 `portal` DB에 연결한다. 개발용 작업을 건드리지 않게 이 시험에서는 작업자를 껐다.
