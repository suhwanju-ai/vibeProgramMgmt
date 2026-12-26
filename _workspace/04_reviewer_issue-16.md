# 이슈 #16 리뷰

- 작성일: 2026-12-26, 브랜치 `feat/16-github-read`의 커밋 전 변경분과 새 파일
- 기준: 이슈 #16, 3단계 계약 5.2, 7장, 9장, TRD 7.2, 7.3
- 결과: **Critical 0, Major 0, Minor 1.** 병합을 막을 문제는 없다.
- 방법: 코드 읽기, 저장소 밖의 임시 스크립트로 무작위 입력과 조작한 응답을 보내는 시험, 관련 자동 시험 실행. 실제 GitHub는 부르지 않았다.

## Minor

**[Minor] m1. `backend/app/services/github.py:368`: 특정한 틀린 `Location`이면 `GithubError`가 아니라 `ValueError`가 빠져나온다.**

- 재현: `302`와 `Location: :https://a]/`를 돌려주도록 모의한다. `read_repository`와 `read_contents` 모두 `ValueError: Invalid IPv6 URL`을 던진다. `follow_redirects=False`여도 httpx가 다음 요청을 미리 만들면서 `urljoin`을 부르고, 그 예외는 `httpx.InvalidURL`이 아니다. 시험에 있는 `https://[::1`은 `InvalidURL`이라 통과한다.
- 영향: 다시 시도하지 않고 작업이 `GITHUB_UNAVAILABLE` 대신 `INTERNAL_ERROR`가 된다. 2, 3번 요청에서는 그 정보만 비우지 못하고 작업 전체가 실패한다. `read_repository`의 `ValueError`는 '주소가 틀림'이라는 뜻이므로 #18이 잘못 해석할 수도 있다. `Location`은 저장소 주인이 아니라 GitHub가 정하므로 실제로 일어날 가능성은 낮다. 토큰은 새지 않는다.
- 같은 문제가 `backend/app/services/modeldock.py:109`에도 있다. `probe`에서 재현했고, 연결 시험이 500이 된다. #15부터 있던 것으로 이번 변경이 만든 문제는 아니다.
- 고칠 방향: 두 곳의 `UnicodeError`를 `ValueError`로 바꾼다(`UnicodeError`는 `ValueError`의 하위 형식이다). 이 `Location`을 `test_redirect_to_other_host`에 더한다.

## 결정이 필요한 것 (지적 수에 넣지 않음)

- **읽는 도중 비공개로 바뀐 저장소:** 1번 요청 때 공개였던 저장소가 바로 뒤 비공개로 바뀌면, 요청한 회원의 토큰으로 동의 없이 내용을 읽고 #18이 ModelDock으로 보낸다. 계약 7.2는 1번에서만 확인하므로 구현은 계약과 같다. 막으려면 #18이 `summarizing`으로 넘기기 직전에 1번 요청을 한 번 더 한다. 코드로만 판단했다.

## 확인했고 문제가 없던 것

- **토큰의 비밀:** `Authorization`은 `https://api.github.com`에만 간다. 예외에는 코드만 있고 라이브러리 예외는 `from None`으로 끊는다. 앱 로그는 예외 문구를 남기지 않고 `httpx`의 INFO 로그도 꺼져 있다. 자료의 `repr`에 값이 없다. 줄바꿈이나 한글이 든 토큰도 `GITHUB_UNAVAILABLE`로 끝난다.
- **SSRF와 리디렉션:** 무작위 `Location` 20만 개 중 허용된 것은 모두 `https`, `api.github.com`, 기본 포트였다. 3회 제한, 상대 주소, 사용자 정보, 빈 값도 맞다. `trust_env=False`다.
- **경로 조작:** 무작위 경로 20만 개 중 `/repos/a/b/contents/`를 벗어나거나 쿼리가 생긴 것이 없었다. 브랜치도 같은 함수를 쓴다. 응답의 `full_name`은 주소와 같은 규칙으로 다시 검사한다. 심볼릭 링크와 서브모듈은 뺀다.
- **비공개 동의:** 비공개이고 동의가 없으면 첫 요청 전에 `None`을 돌려준다. `private`가 참이나 거짓이 아니면 공개로 보지 않는다. 동의 여부는 기본값이 없는 이름 인자라 빠뜨릴 수 없다.
- **크기와 시간:** 압축을 풀지 않고 받으면서 1MB와 8MB에서 멈춘다. 20초는 DNS, 연결, 리디렉션을 포함한다. 늦게 연결되면 토큰을 보내기 전에 닫는다. 7.8MB 폴더 구조(10만 개)의 해석은 0.5초였다.
- **조작한 응답:** 항목의 형식을 무작위로 바꾼 JSON 10만 개와 깨진 HTTP 응답 12가지에서, m1 외에 처리하지 못한 예외가 없었다.
- **오류 변환:** 계약 7.3의 표와 모두 같다. 예외는 토큰 복호화 실패이며, 구현 보고서대로 #18의 작업자가 맡는다. **#18에서 빠지지 않게 확인해야 한다.**
- **`outbound.py`로 옮긴 것:** 옮긴 코드를 줄마다 비교했다. 스레드 이름, 끊는 순서, `MODELDOCK_TIMEOUT`과 `MODELDOCK_UNAVAILABLE`의 구분이 이전과 같다.
- **완료 조건:** 네 가지 모두 구현과 시험이 있다.
- **계약과 화면 타입:** 이번 변경에 API 응답과 화면이 없어 해당하지 않는다.

## 실행한 시험 (`backend/`)

| 명령 | 결과 |
|---|---|
| `pytest -q tests/test_github.py` | 115 passed |
| `pytest -q tests -k "modeldock or probe or integration"` | 136 passed |

## 미확인

- 실제 GitHub의 응답(이름이 바뀐 저장소, 큰 저장소, 한도 초과)
- 전체 시험, `ruff`, `mypy`는 다시 실행하지 않았다. 구현 보고서에는 모두 통과로 적혀 있다.
