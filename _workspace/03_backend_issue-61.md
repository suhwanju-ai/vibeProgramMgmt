# 이슈 #61 README.md로 초안 만들기 (백엔드)

기준: `01_backend_api-contract_f25.md`. 브랜치 `feat/61-readme-draft`, 커밋하지 않음. 마이그레이션 없음.

## 구현

| 파일 | 내용 |
|---|---|
| `app/routers/imports.py` | `POST /api/imports/readme` (`def`, 로그인한 회원) |
| `app/services/importer.py` | `ImportWorker.summarize_readme`: 요청한 스레드에서 작업 생성, ModelDock 호출, 완료 처리. 작업 생성(진행 중 확인, 횟수, 동의 대기 취소)은 `_add_job`으로 뽑아 `start_import`와 함께 쓴다. README용 문구 `README_MESSAGES` |
| `app/services/draft.py` | `make_readme_draft`. `_ask_model`은 저장소 대신 '보낼 글을 만드는 함수'를 받게 바꿔 GitHub와 함께 쓴다. `ModelDraft` 검증, 재요청, 자료 구분자도 같은 코드다. 이름은 코드 블록 밖의 첫 `# 제목`에서 배지, 링크, 강조, HTML 태그를 빼고 만든다 |
| `app/inputs.py`, `app/main.py` | README 입력 규칙, 이 경로만 본문 512KiB |

작업자는 오류가 나거나 처음 시작할 때 주인 없는 `summarizing` 작업을 `failed`로 바꾼다. README 작업이 여기에 걸리지 않게, 저장하기 전에 진행 중 목록에 넣는다.

## 계약에 더한 것 (계약 파일도 고침)

- 진행 중인 것이 README 작업이면 409 `IMPORT_IN_PROGRESS`에 `error.details`가 없다. ID를 주면 GitHub 패널이 초안 없는 작업을 이어서 보려고 한다.
- 초안은 `import_jobs.draft`에도 저장하지 않는다.
- 화면에서 요청을 취소해도 서버는 답이 올 때까지 계속한다. 그동안 새 자동 정리는 409이고, 횟수는 돌려주지 않는다.
- 기다리는 사이에 정지되면 401, 예상하지 못한 오류는 500이고 작업은 `failed`(`INTERNAL_ERROR`)다.
- 응답의 `draft`에는 `version`, `website_url`이 `null`로 들어 있다.

## 리뷰 반영 (Major 1)

- README 요청은 서버 전체에서 동시에 4건까지다(`README_SLOTS`). 작업을 만들기 전에 기다리지 않고 자리를 잡고, 없으면 429 `RATE_LIMITED`, `Retry-After: 30`으로 답한다. 작업도 횟수도 쓰지 않고 동의 대기 작업도 그대로다. 관리자도 같다.
- 자리는 성공, 거절, 오류 어느 경우에도 돌려준다.
- 자리를 409와 하루 횟수보다 먼저 확인한다. 자리가 다 찼으면 진행 중인 작업이 있는 회원도 429를 받는다.

## 시험

새 파일 `tests/test_readme_draft.py` 76개(respx, 실제 ModelDock 호출 없음). 기존 시험은 고치지 않았다.
성공과 등록, ModelDock 실패 전부, 입력과 본문 한도, 횟수 공유, 409와 동시 요청, 기다리는 동안 DB 연결 0개, 정지, 작업자와의 간섭, 오류 뒤 정리, 로그에 원문·답·키 없음, 제목 뽑기, 입력 자르기를 본다.

## 실행한 명령과 결과 (`backend/`, 3399 개발 DB)

| 명령 | 결과 |
|---|---|
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 91 files already formatted |
| `uv run mypy` | Success: no issues found in 90 source files |
| `uv run pytest` | 1508 passed in 255.75s (작업 전 1432) |

## 남은 것

- 리뷰 Minor 1(README를 정리하는 중에 앱을 멈추면 종료가 최대 30초 늦어짐)은 고치지 않았다.
- 앞단 프록시(Caddy)의 응답 제한이 ModelDock 제한 시간보다 짧은지는 확인하지 않았다.
- 실제 ModelDock과 화면을 이은 확인은 하지 않았다.
- `PRD.md`, `TRD.md`에는 F25가 없다. 고치지 않았다.
