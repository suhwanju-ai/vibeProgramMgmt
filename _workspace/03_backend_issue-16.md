# 이슈 #16 백엔드 결과

- 작성일: 2026-12-26, 브랜치 `feat/16-github-read` (커밋하지 않음)
- 범위: `backend/`만. 화면, 엔드포인트, 마이그레이션, 의존성 변경 없음
- 계약 변경: 없음. 계약에 없어 정한 것은 아래 '정한 것'에 적었다

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/services/github.py` | `read_repository`, `read_contents`, 오류 변환. `parse_github_url`은 그대로 |
| `app/services/outbound.py` | 외부 요청의 전체 시간 제한. #15의 `modeldock.py`에 있던 코드를 옮겨 함께 쓴다 |
| `app/services/modeldock.py` | 위 함수를 쓰도록 바꿈. 동작은 같다 |
| `tests/test_github.py` | 시험 115개 |

## 쓰는 방법

```python
repository = read_repository(job.github_url, token)                        # 요청 1번
contents = read_contents(repository, token, consented=job.consented_at is not None)
```

- **#18 작업자:** `read_repository` 뒤에 `repository.is_private`와 `repository.github_url`(이름이 바뀌었으면 새 주소)을 기록한다. `contents`가 `None`이면 `awaiting_consent`다. 비공개인데 동의가 없으면 `read_contents`가 아무것도 요청하지 않는다.
- **#18 오류:** `GithubError`의 `code`와 `retry_at`을 작업에 그대로 저장한다. `load_requester_token`의 `SecretUnreadableError`를 `GITHUB_TOKEN_INVALID`로 바꾸는 일은 **작업자가 해야 한다**. DB에서 토큰을 읽는 쪽이 작업자이기 때문이다.
- **#17 초안:** 이름은 `repository.name`이다. `release_tag`, `homepage`, `topics`는 다듬지 않은 값이므로 계약 6.1의 규칙은 #17에서 적용한다. `languages`는 많이 쓴 순서다. `tree`는 모든 단계의 경로이고 폴더는 `/`로 끝난다. 상위 2단계로 줄이는 일도 #17이 한다.
- 두 함수 모두 오래 걸리므로 DB 연결을 돌려준 뒤에 부른다.

## 완료 조건

| 조건 | 시험 |
|---|---|
| GitHub 외 주소는 외부 호출 없이 거절 | `test_other_address_makes_no_request` |
| 기본 정보부터 의존성 파일 3개까지 읽음 | `test_reads_everything`, `test_dependency_files_are_shallow_first` |
| README나 릴리스가 없어도 진행 | `test_missing_optional_information`, `test_optional_failures_are_blank` |
| 오류 코드와 `retry_at` | `test_status_codes`, `test_rate_limit`, `test_429_without_headers`, `test_token_and_limit_errors_stop_later_requests` |

## 정한 것

- **전체 시간:** 시도 한 번이 DNS 조회, 연결, 리디렉션을 포함해 20초다. TRD의 '응답 제한 20초'를 더 엄격하게 읽었다.
- **경로 조작:** `.`, `..`, 빈 조각이 있는 파일 경로와 브랜치는 요청하지 않는다. httpx가 `..`을 풀어 버리므로, 조작한 폴더 구조가 회원의 토큰으로 동의하지 않은 저장소를 읽게 할 수 있다.
- **크기:** 문서에 없는 기본 정보, 언어, 릴리스는 폴더 구조와 같은 8MB까지 받는다. 배포 파일이 많은 릴리스는 1MB를 넘을 수 있다. 크기를 넘은 응답은 다시 받지 않는다.
- **`private`가 참이나 거짓이 아닌 응답:** 공개로 보지 않고 `GITHUB_UNAVAILABLE`이다.
- **대기 시각:** 이미 지났거나 하루보다 긴 값은 틀린 값으로 보고 60초 뒤로 한다.
- **다시 시도:** 2, 3번 요청도 JSON 형식이 틀리면 한 번 더 한다. 다른 호스트로 가는 리디렉션과 표에 없는 4xx는 다시 하지 않고 `GITHUB_UNAVAILABLE`이다.

## 알아 둘 것

- 읽기 전체의 시간 제한은 문서에 없어 두지 않았다. 기본 정보를 읽은 직후 GitHub가 계속 응답하지 않으면 최대 약 3분(4개 요청 × 41초), 폴더 구조까지 읽은 뒤 의존성 파일이 응답하지 않으면 최대 약 5분까지 걸린다.
- 소유자 이름에 `_`가 있는 GitHub Enterprise 관리 계정은 TRD 7.2의 규칙 때문에 거절된다.

## 실행한 명령과 결과 (`backend/`)

| 명령 | 결과 |
|---|---|
| `uv run ruff check` | 통과 (종료 코드 0) |
| `uv run ruff format --check` | 통과 (0) |
| `uv run mypy` | 통과 (0) |
| `uv run pytest -q` | 1051 passed in 207.45s (0) |

실제 GitHub로는 확인하지 않았다.
