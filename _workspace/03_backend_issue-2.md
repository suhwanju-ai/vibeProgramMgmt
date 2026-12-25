# 이슈 #2 백엔드 결과

- 작성일: 2026-12-25, 브랜치 `feat/2-signup` (커밋하지 않음)
- 범위: `backend/`. API 계약 변경 없음, 마이그레이션 없음

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/routers/auth.py` | `POST /api/auth/signup` (계약 3.2) |
| `app/services/users.py` | `create_user`. 가입과 `create-admin`이 함께 씀 |
| `app/inputs.py` | 계약 2.7의 이메일, 새 비밀번호, 이름 규칙과 UX 3.4 문구, 정의하지 않은 항목을 막는 `RequestModel` |
| `app/security.py` | `hash_password`(argon2-cffi 25.1 기본값, Argon2id) |
| `app/cli.py` | `python -m app.cli create-admin` (계약 4) |
| `app/errors.py` | `_field_message`를 명령에서도 쓰려고 `field_message`로 이름만 바꿈 |
| `tests/test_signup.py`, `tests/test_cli.py` | 새 시험 46개 |

## 완료 조건

| 조건 | 확인 |
|---|---|
| 가입하면 승인 대기 | `member`, `pending`으로 저장되고 쿠키와 세션이 없음. 글자 수 경계값, 공백, NFC, 문구 시험 |
| 이미 있는 이메일도 같은 202, 계정 유지 | 상태 3종에서 본문과 헤더가 같고 행이 그대로임. 동시 가입 8건은 모두 202, 계정 1개 |
| 첫 관리자는 명령으로만 | 가입 요청의 `role`, `status`는 422. 명령은 비밀번호를 인자로 받지 않음 |

## 이미 있는 이메일의 처리

먼저 조회하지 않고, 항상 해시한 뒤 `INSERT`한다. 고유 색인 오류(1062)면 조용히 끝낸다. 그래서 동시 가입에도 안전하고 두 경우가 같은 일을 한다.
Linux 컨테이너에서 60번씩 잰 중앙값은 새 이메일 84.0ms, 있는 이메일 76.9ms(표준편차 14.4, 16.4)다. 원인은 확인하지 않았으나 커밋과 롤백의 차이로 보인다. 새 이메일은 한 번 보내면 '있는 이메일'이 되어 같은 이메일로 반복해 잴 수 없으므로, 지연을 따로 넣지 않았다.

## 실행한 명령과 결과 (`backend/`에서, MariaDB 12.3)

| 명령 | 결과 |
|---|---|
| `uv lock --check` | 통과 |
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 39 files already formatted |
| `uv run mypy` | Success: no issues found in 38 source files |
| `uv run pytest` | 143 passed in 12.21s |
| `docker compose -f ../deploy/compose.dev.yaml down -v` | 컨테이너, 볼륨, 네트워크 삭제 확인 |

Linux 컨테이너(`python:3.14-slim`)에서 가상 터미널로 실제 실행한 결과: 첫 `create-admin`은 종료 코드 0, 같은 이메일로 다시 하면 1. 비밀번호는 화면에 나오지 않음. 터미널이 없으면 비밀번호를 받지 않고 1로 끝남. Uvicorn을 띄운 가입 요청은 202.
Windows의 실제 콘솔에서는 명령을 실행하지 않았다(입력을 대신한 시험만 있음).

## 정한 것과 다른 점

- 항목을 아예 보내지 않으면 `필수 항목입니다.`, `null`이나 숫자 같은 다른 형식이면 `입력값이 올바르지 않습니다.`로 답한다(#1의 일반 문구). UX 3.4의 `...을 입력해 주세요.`는 빈 문자열일 때 나온다. 화면은 항상 문자열을 보내므로 보이지 않는다.
- 짝이 없는 서로게이트(`"\ud800"`)는 422로 막는다. 막기 전에는 500이 났다. 다음 입력 항목도 `inputs.py`의 `_nfc`를 거치게 할 것.
- `create-admin`은 잘못된 값이면 끝내지 않고 다시 묻는다. 취소하면 종료 코드 1이다.
- TRD 4장에 없는 파일 `inputs.py`, `services/users.py`를 추가했다.

## #3에서 할 일

- 횟수 제한: `signup` 함수 첫 줄에 넣으면 '입력 검사를 통과한 요청'만 센다(계약 2.5). 그 전까지 가입에는 제한이 없다. 해시 한 번이 메모리 64MiB를 쓰므로 #3 전에는 외부에 열지 말 것.
- Origin 검사는 아직 없다. 넣으면 `tests/test_signup.py`의 요청에 `Origin` 헤더가 필요하다.
- 로그인 비밀번호는 규칙이 다르므로(1~128자) `inputs.py`에 따로 추가한다.

## 리뷰 반영 (`04_reviewer_issue-2.md`, `04_tester_issue-2.md`)

| 지적 | 고친 내용 | 확인 |
|---|---|---|
| Critical: 긴 이메일에 서버가 멈춤 | 모든 항목에서 길이를 NFC와 정규식보다 먼저 검사 | 40KB 이메일이 실제 Uvicorn에서 0.03초에 422(리뷰 때 9.0초). 항목마다 긴 입력 시험 추가 |
| 본문 크기 제한 없음 | `BodyLimitMiddleware`(`main.py`). 64KiB를 넘으면 읽기를 멈추고 `422 VALIDATION_ERROR`, `fields`는 `{}` | 경계값, `Content-Length` 없는 끝없는 본문, 한도 변경, 깊이 중첩된 JSON 시험 |
| Major: 동시 해시 무제한 | `security.py`의 `BoundedSemaphore(4)`. 넘는 요청은 기다림 | 20개를 함께 실행해 최대 4개. 가입 80개를 동시에 보내면 모두 202, 최대 메모리 365MiB(리뷰 때 2,665MiB), 가장 느린 응답 2.2초 |
| Minor 1: 보이지 않는 문자 | 이메일은 보이지 않는 문자를 모두 거절. 이름은 제어·서식·줄 구분 문자를 거절하고, 보이는 글자가 하나도 없어도 거절(U+3164 한글 채움 문자 포함) | 시험 추가 |
| 시험 참고 2: Windows에서 파이프 입력에 멈춤 | 묻기 전에 터미널인지 확인하고 종료 코드 1 | 실제 프로세스로 실행하는 시험 추가 |

- 이름에 쓸 수 있는 UX 3.4 문구가 둘뿐이라, 보이는 글자와 서식 문자가 섞인 이름(`홍\u200b길동`)도 `이름을 입력해 주세요.`로 답한다.
- 이모지 결합 문자(U+200D)도 서식 문자라 가족 이모지 같은 결합 이모지는 이름에 쓸 수 없다. 화면은 이 검사를 하지 않으므로 서버의 422가 입력란에 나온다.
- 로그인(#3)의 비밀번호 검증도 `security.py`에서 `with _hash_slots:` 안에 둘 것. 자리를 기다리는 요청은 스레드(최대 40개)를 차지하므로, 몰리면 다른 API도 기다릴 수 있다.
- 파일 올리기(2단계)는 `async def`에서 `request.stream()`을 읽기 전에 `request.state.max_body_bytes`에 자기 한도를 넣는다. FastAPI의 `max_body_size`는 응답을 일반 텍스트 413으로 바꿔 오류 형식이 깨지므로 쓰지 않았다.
- 계약에는 64KiB 한도가 없다. `backend/`만 고치라는 지시라 계약 파일은 그대로 두었다. 2.4의 422 설명에 '본문 64KiB 초과(`fields`는 `{}`)'를 더하기를 권한다.
- 하지 않은 것(요청 범위 밖): 리뷰의 가입 여부 노출 설계 문제(#3 전에 결정 필요), Minor 3(`create-admin`의 DB 오류 문구).

마지막 실행 결과(MariaDB 12.3): `uv lock --check`, `ruff check` 통과, `ruff format --check` 40개 통과, `mypy` 39개 통과, `pytest` 166 passed. 끝난 뒤 컨테이너와 볼륨을 삭제했다.
