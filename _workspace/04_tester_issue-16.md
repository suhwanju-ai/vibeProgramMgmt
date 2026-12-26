# 이슈 #16 시험: GitHub 주소 검사와 저장소 읽기

- 작성일: 2026-12-26, 브랜치 `feat/16-github-read`(커밋하지 않은 변경)
- 결론: **완료 조건 네 항목 모두 통과.** 결함은 찾지 못했다. 제품 코드는 고치지 않았다.
- 실제 GitHub와 실제 토큰은 쓰지 않았다. respx 모의와 `127.0.0.1`의 가짜 GitHub(TLS)만 썼다.

## 완료 조건

임시 시험은 저장소 밖의 복사본에서 가짜 GitHub 서버에 실제 소켓과 TLS로 요청한 것이다.

| 완료 조건 | 판정 | 근거 (`tests/test_github.py`) |
|---|---|---|
| GitHub 외 주소는 외부 호출 없이 거절 | 통과 | `test_other_address_makes_no_request`(14가지), `test_redirect_to_other_host` |
| 기본 정보, README, 언어, 릴리스, 폴더 구조, 의존성 파일 3개까지 읽음 | 통과 | `test_reads_everything`, `test_dependency_files_are_shallow_first`, `test_every_dependency_file_name`(새로 더함). 임시 시험 `test_realistic` |
| README나 릴리스가 없어도 진행 | 통과 | `test_missing_optional_information`, `test_optional_failures_are_blank`. 임시 시험 `test_empty_repo` |
| TRD 7.3의 오류 코드로 변환, 한도 초과는 `retry_at` | 통과 | `test_status_codes`, `test_rate_limit`, `test_429_without_headers`, `test_token_and_limit_errors_stop_later_requests`, `test_optional_information_is_retried_once`(새로 더함). 임시 시험 `test_errors` |

`retry_at`은 `GithubError`에 담기는 것까지 확인했다. 작업에 저장하는 일은 #18이다.

## 실제 응답과 비슷한 자료로 확인한 것 (임시 시험 25개)

응답 형식은 알고 있는 GitHub REST 형식을 따라 만든 것이고, 실제 응답을 받아 둔 것이 아니다.

- `owner`, `license`, `permissions`, 비공개 `parent`까지 든 기본 정보. `parent`의 값을 잘못 쓰지 않는다
- 조각 전송, `charset=utf-8`, 평소의 `X-RateLimit-*` 헤더
- 폴더 구조의 `[slug]`, 빈칸, `%20`, `#`, 한글 경로, 심볼릭 링크, 서브모듈, `/`가 든 기본 브랜치
- 빈 저장소(언어 `{}`, README와 릴리스 404, 폴더 구조 409)
- 이름이 바뀐 저장소(`301` 뒤 `/repositories/{id}`)가 비공개이고 동의가 없으면 요청 2번에서 멈춤
- 오류 10가지를 기본 정보와 릴리스 요청에서 각각 확인. SSO 403, 502, 연결 끊김 포함
- 응답이 늦은 README는 다시 받아 읽음. 믿을 수 없는 인증서이면 요청(토큰)을 보내지 않음

## 더한 시험 (15개)

일부러 망가뜨린 코드를 있던 시험이 놓친 곳만 더했다.

| 시험 | 있던 시험이 놓친 것 |
|---|---|
| `test_every_dependency_file_name` | 대상 이름 6개를 하나씩 빼도 통과했다. 딱 1MB인 파일도 함께 본다 |
| `test_optional_information_is_retried_once` | README와 의존성 파일을 다시 시도하지 않아도 통과했다 |
| `test_time_limits` | 연결 5초, 응답 20초, 다시 시도 전 1초를 바꿔도 통과했다 |

복사본에서 26가지로 망가뜨렸다. 더하기 전에는 12가지를 놓쳤고, 더한 뒤에는 26가지 모두 시험이 실패한다. 동의 검사, 리디렉션 호스트 검사, `..` 경로 검사는 처음부터 잡혔다.

## 실행한 명령

종료 코드는 명령마다 따로 받았다.

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `uv run --frozen pytest -q` (`backend/`, MariaDB 12.3) | 0 | 1051 passed. 시험을 더하기 전이다. `modeldock.py`를 쓰는 #15의 시험을 포함한다 |
| `uv run --frozen pytest -q tests/test_github.py` | 0 | 130 passed. 더한 뒤 |
| `uv run --frozen ruff check`, `ruff format --check`, `mypy` | 0 | 통과. 더한 뒤 |
| 복사본에서 임시 시험 | 0 | 25 passed |

더한 뒤에 전체 시험을 다시 돌리지는 않았다. 바뀐 파일은 `tests/test_github.py`뿐이다.

## 다음 이슈에서 볼 것

- 계약 7.3의 '저장된 토큰을 복호화할 수 없음'은 이 코드에 없다. #18의 작업자가 `SecretUnreadableError`를 `GITHUB_TOKEN_INVALID`로 바꿔야 한다.
- README의 첫 글자가 BOM이면 그대로 남는다. 결함으로 보지 않았다. #17에서 모델에 보낼 때 알아 두면 된다.

## 확인하지 못한 것

- 실제 GitHub의 응답. 특히 `/`가 든 기본 브랜치를 조각마다 인코딩한 주소(`git/trees/release/1.x`)를 실제 GitHub가 받는지
- 화면과 전체 흐름. 이 이슈에는 엔드포인트와 화면이 없다
