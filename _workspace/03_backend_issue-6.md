# 이슈 #6 백엔드 결과

- 작성일: 2026-12-25, 브랜치 `feat/6-github-token` (커밋하지 않음)
- 범위: `backend/`. API 계약 변경 없음, 마이그레이션 없음(테이블은 #1에서 만듦), 새 의존성 없음

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/security.py` | `SecretBox`(MultiFernet 암호화와 복호화), `SecretUnreadableError`, `SecretBoxDep` |
| `app/services/github_tokens.py` | 저장, 삭제, 3단계가 쓸 `load_requester_token` |
| `app/routers/me.py` | `PUT`, `DELETE /api/me/github-token` (계약 3.11, 3.12) |
| `app/inputs.py` | 토큰 형식 검사와 UX 3.4 문구 |
| `README.md` | 암호화 키 교체 방법 |
| `tests/test_github_token.py` | 새 시험 28개 |

## 완료 조건 (백엔드)

| 조건 | 확인 |
|---|---|
| 본인 토큰 등록, 교체, 삭제 | 형식 경계값, 처음 등록 8건을 동시에 보내도 모두 200이고 1행. 남의 토큰은 관리자도 바꾸거나 지울 수 없음 |
| MultiFernet 암호화, 응답은 등록 여부와 끝 4자리 | 저장된 암호문 확인, 키 교체 전후 복호화. 관리자의 회원 목록과 상태 변경 응답에 토큰 정보 없음(K-8) |
| 로그에 남지 않음 | 정상, 422 4종, 암호화 중 예외, DB 오류에서 로그와 응답에 원문이 없음. 끝 4자리도 로그에 없음 |

## 3단계에서 쓰는 방법

- **GitHub 토큰:** `load_requester_token(session, box, requested_by=job.requested_by)`. 결과는 `SecretStr`, 등록하지 않았으면 `None`이다. 프로그램 소유자의 ID를 넘기면 G-7을 어긴다. 함수는 ID가 누구 것인지 알 수 없으므로 부르는 쪽의 시험이 필요하다(관리자가 회원의 프로그램을 다시 정리하는 경우).
- **읽을 수 없는 토큰:** `SecretUnreadableError`를 `GITHUB_TOKEN_INVALID`로 바꿔 작업을 `failed`로 끝내고 다시 등록하도록 안내할 것을 권한다. 토큰이 없는 것처럼 계속하면 비공개 저장소가 '없는 저장소'로 잘못 안내된다.
- **ModelDock 키:** 같은 `SecretBox`의 `encrypt`, `decrypt`를 쓴다. 라우터는 `box: SecretBoxDep`, 작업자는 `app.state.secret_box`로 받는다.
- `get_secret_value()`는 요청 헤더를 만들 때만 부른다. DB를 읽은 뒤 트랜잭션을 끝내고 GitHub를 부른다.

## 키 교체와 읽을 수 없는 행

- 새 키를 앞에 두고 다시 시작하면 이전 토큰도 읽힌다. 새로 저장하는 값만 새 키를 쓴다.
- `GET /api/me`, 로그인, 교체, 삭제는 복호화하지 않는다. 그래서 키를 잃어도 동작하고, 교체하면 복구된다. 그 전까지 화면에는 '등록됨'으로 보인다.
- **결정 필요:** 저장된 값을 새 키로 다시 암호화하는 명령은 TRD에 없어 만들지 않았다. 그래서 회원이 모두 토큰을 교체하기 전에는 이전 키를 빼기 어렵다. 필요하면 ModelDock 키까지 함께 다루도록 3단계에서 `app.cli`에 더하기를 권한다(`MultiFernet.rotate`).

## 실행한 명령과 결과 (`backend/`에서, MariaDB 12.3)

| 명령 | 결과 |
|---|---|
| `uv lock --check` | 통과 |
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 54 files already formatted |
| `uv run mypy` | Success: no issues found in 53 source files |
| `uv run pytest` | 386 passed in 85.23s |
| `docker compose -f ../deploy/compose.dev.yaml down -v` | 컨테이너, 볼륨, 네트워크 삭제 |

토큰 읽기와 삭제의 회원 조건, 동시 등록 처리, 이전 키 복호화를 하나씩 망가뜨리면 시험이 실패하는 것을 확인하고 되돌렸다. 실제 Uvicorn과 브라우저로는 확인하지 않았다.

## 정한 것과 다른 점

- 계약 2.1의 NFC는 토큰에 적용하지 않는다. ASCII만 받으므로 정상 토큰에는 차이가 없고, NFC로 바꾸면 ASCII가 되는 특수 문자(예: 켈빈 기호)는 거절된다.
- 512자를 넘어도 글자 수 문구 대신 형식 오류 문구를 쓴다(UX 3.4). `token` 항목이 아예 없으면 다른 API처럼 `필수 항목입니다.`다.
- 토큰 등록에는 횟수 제한이 없다(계약 2.5에 없음).
- TRD 4장에 없는 파일 `services/github_tokens.py`를 추가했다. GitHub를 부르는 3단계의 `services/github`와 나눴다.
