# 이슈 #2 시험 결과

- 작성일: 2026-12-25, 브랜치 `feat/2-signup` (커밋 전 작업 트리)
- 결과: **완료 조건 3개 모두 통과.** 실패한 시험 없음
- 방법: 무시되지 않는 파일만 임시 폴더에 복사해 잠금 파일로 새로 설치하고 실행했다. 브라우저 시험 뒤 체크섬으로 원본이 복사본과 같음을 확인했다.
- 환경: Windows 11, Node v24.12.0, MariaDB 12.3(전용 컨테이너, 포트 3397), 설치된 Chrome. `PUBLIC_ORIGIN=http://localhost:8123`
- 제품 코드와 저장소의 시험 코드는 고치지 않았다. 컨테이너, 볼륨, 서버, 받은 이미지는 지웠다.

## 완료 조건

| 완료 조건 | 결과 | 직접 확인한 것 | 저장소의 시험 |
|---|---|---|---|
| 1. 이메일, 비밀번호(10~128자), 이름으로 가입하면 승인 대기 | 통과 | 빌드한 화면을 실제 백엔드로 띄워 360px, 1280px에서 가입. 202, DB는 `member`, `pending`, 쿠키와 세션 없음. 9자와 129자는 화면에서 막고 요청을 보내지 않음 | `test_signup_creates_pending_member`, `test_accepted_limits`, `test_rejected_values`, `signup.test.tsx` |
| 2. 이미 있는 이메일도 같은 202, 계정 유지 | 통과 | 승인 대기 회원과 활성 관리자의 이메일로 다시 가입. 상태, 본문, 헤더(`date` 제외), 화면 글이 새 가입과 같고 `users` 전체 행이 그대로임 | `test_existing_email_gets_same_response_and_is_unchanged`, `test_concurrent_signups_create_one_account` |
| 3. 첫 관리자는 `create-admin`으로만 | 통과 | 아래 표. 가입 요청에 `role: admin`을 넣으면 422이고 행이 생기지 않음. `app/`에서 `admin` 역할을 넣는 곳은 `cli.py`뿐임 | `test_cli.py`, `test_rejected_values` |

### `create-admin` 실제 터미널 실행

Windows는 ConPTY, Linux는 `python:3.14-slim`의 pty로 실행했다. Linux의 의존성은 잠금 파일이 아니라 pip으로 설치했다.

| 경우 | 종료 코드 | 결과 |
|---|---|---|
| 새 이메일 (Windows, Linux) | 0 | `admin`, `active`, Argon2id. 이메일은 소문자로 저장 |
| 이미 있는 이메일 (Windows, Linux) | 1 | `이미 있는 이메일입니다.` 계정 유지 |
| 잘못된 이메일, 빈 이름, 짧은 비밀번호, 확인 불일치 (Windows) | 0 | 다시 물은 뒤 만듦 |
| 비밀번호 입력 중 Ctrl+C (Windows) | 1 | `취소했습니다.` 계정 없음 |
| 터미널 없음 (Linux) | 1 | 비밀번호를 받지 않고 멈춤 |
| `--password 값`, 명령 없음 (Windows) | 2 | 사용법 출력 |

터미널에서 실행한 모든 경우에 비밀번호가 화면과 프로세스 인자에 없었다.

## 실행한 명령

| 명령 | 결과 |
|---|---|
| `uv sync --locked`, `uv lock --check` | 통과 |
| `uv run ruff check` / `ruff format --check` / `mypy` | 통과 / 39개 파일 / 38개 파일 |
| `uv run pytest -q` (`TEST_DB_PORT=3397`) | 143 통과, 0 실패 |
| `npm ci` | 성공, 취약점 0 |
| `npx tsc --noEmit` | 종료 코드 0 |
| `npx vitest run` | 41 통과, 0 실패 |
| `npm run build` | 성공 |
| 임시 Playwright 스크립트(저장소에 넣지 않음) | 확인 50개 통과, 0 실패 |

## 경계: 계약, 백엔드, 화면

- 항목 `email`, `password`, `name`이 계약 3.2, OpenAPI의 `SignupRequest`(추가 항목 금지), 화면이 실제로 보낸 본문에서 같다. 202의 `message`도 계약과 같다.
- 실제 422의 `fields`는 해당 입력란에 나온다. 화면이 모르는 키(`role`)는 양식 위 알림에 나온다.
- DB를 멈추면 500 `INTERNAL_ERROR`이고 알림에 응답의 `request_id`가 오류 번호로 나온다. 입력값은 남고, DB를 되돌린 뒤 다시 보내면 202다.
- 브라우저가 보낸 `Origin`은 `PUBLIC_ORIGIN`과 같다(#3의 검사에 대비).
- 가로 스크롤과 외부 요청이 없고, CSP 위반도 없었다. 콘솔에는 일부러 낸 422, 500 기록만 있었다.
- 서버 로그에 시험에 쓴 이메일, 이름, 비밀번호가 없었다.
- 같은 입력 52개를 화면 규칙과 서버 규칙에 넣어 비교했다. 46개가 일치했고 6개는 아래 참고 1이다.

## 참고 (실패 아님)

1. **보이지 않는 특수 문자의 판정 차이.** JavaScript와 Python이 공백으로 보는 글자가 다르다. `U+0085`, `U+001C`는 화면을 통과하고 서버가 422로 막으며 문구는 입력란에 나온다. `U+FEFF`는 화면만 막는다. 그래서 API로 직접 보내면 이름이 `U+FEFF` 하나인 계정, 즉 이름이 비어 보이는 계정을 만들 수 있다. `U+200B`만 있는 이름은 화면과 서버가 모두 받는다.
2. **Windows에서 터미널 없이 실행하면 멈춘다.** 입력을 파이프로 넣으면 `getpass`가 콘솔 입력을 기다린다(20초 뒤 강제 종료). 비밀번호는 새지 않는다. Linux에서는 1로 끝난다.
3. `--password 값`을 넣으면 argparse의 오류 문구에 그 값이 그대로 나온다. 값은 사용자가 이미 명령줄에 쓴 것이다.

## 실행하지 않은 것

- 응답 시간으로 가입 여부를 알 수 있는지: 재려던 스크립트가 실행되지 않아 직접 재지 못했다. 수치는 백엔드 보고에만 있다. 해시를 똑같이 하는 것은 저장소 시험이 확인한다.
- 횟수 제한, Origin 검사, 로그인: #3 범위.
- 화면 낭독기, 모바일 기기, Chrome 외 브라우저, Node 26.
- 저장소의 `playwright test`: `frontend/e2e/`에 시험이 아직 없다.
