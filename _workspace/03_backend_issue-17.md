# 이슈 #17 백엔드 결과

- 작성일: 2026-12-26, 브랜치 `feat/17-draft` (커밋하지 않음)
- 범위: `backend/`만. 엔드포인트, 작업자, 화면, 마이그레이션, 의존성 변경 없음
- 계약 변경: 없음. 계약에 없어 정한 것은 아래 '정한 것'에 적었다

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/services/draft.py` | `make_draft`, 지시문과 자료 만들기, 입력 줄이기, `ModelDraft`, 결과 읽기, 다시 요청, GitHub 기본 정보 초안 |
| `app/inputs.py` | `is_blank`, `clean_tag`를 더해 저장 규칙과 초안이 같은 문자 판단을 쓴다. 기존 규칙의 동작은 같다 |
| `tests/test_draft.py` | 시험 |

`services/modeldock.py`와 `services/github.py`는 바꾸지 않았다.

## 쓰는 방법 (#18)

```python
result = make_draft(repository, contents, modeldock_settings, secret_box)
job.draft = result.draft.model_dump()
job.error_code = result.error_code        # None이면 succeeded, 있으면 partial
```

- ModelDock 미설정과 실패는 예외가 아니라 `error_code`로 준다. `partial`에도 초안이 있어야 하기 때문이다. 키를 복호화할 수 없으면 `MODELDOCK_AUTH`다.
- `modeldock_settings`는 `read_settings`의 결과를 그대로 넘긴다. 주소, 모델, 키가 한 번의 조회로 읽힌 값이다.
- `contents`가 `None`(동의 필요)이면 부르지 않는다. DB 연결을 돌려준 뒤에 부른다.
- 걸리는 시간은 최대 `timeout_seconds` × 2에 답을 읽는 시간을 더한 값이다. 제한 시간은 요청마다 새로 센다(계약 8장).
- `Draft`의 항목은 계약 4.1의 `draft`와 같으므로 응답 형식으로도 쓸 수 있다.

## 완료 조건

| 조건 | 시험 |
|---|---|
| `ModelDraft` 검증, 한 번만 다시 요청 | `test_bad_answer_is_asked_again_once`, `test_two_bad_answers_leave_github_information`, `test_other_failures_are_not_asked_again` |
| TRD 7.4 순서로 줄이기 | `test_input_is_reduced_in_order`, `test_reduced_input_uses_the_whole_limit`, `test_basic_information_fits_the_smallest_limit` |
| 확인되지 않은 항목은 비움 | `test_unconfirmed_items_stay_empty` |
| 지시문은 자료로만, 도구 없음 | `test_material_cannot_close_the_tag`, `test_succeeded_draft`(요청 본문의 항목이 정확히 5개) |
| 초안을 그대로 저장할 수 있음 | `test_any_answer_can_be_saved`(무작위 문자 300회), 모든 초안 시험이 `ProgramCreate`로 확인 |
| 조작한 답의 처리 시간 | `test_hostile_answers_are_bounded`(1MB에 가까운 답 17가지) |

## 정한 것

- **초안의 항목이 하나도 없는 JSON 객체(`{}` 등)** 는 건너뛰고 다음 객체를 찾는다. 끝까지 없으면 형식 오류다. 빈 초안이 `succeeded`가 되는 일을 막는다. 항목이 있고 값이 모두 비었으면 `succeeded`다.
- **JSON 찾기:** 생각 밖의 첫 초안 객체를 쓴다. 깨진 객체의 안쪽은 보지 않고 형식 오류로 한 번 다시 요청한다(D-1). 앞글에 쓴 `{답}` 같은 괄호는 건너뛴다. 문자열 안의 줄바꿈을 그대로 쓴 답도 읽는다.
- **생각 표시:** `<think>`와 `<thinking>`을 대소문자 구분 없이, 여러 번 나와도 건너뛴다(D-3). 여는 표시가 없으면 닫는 표시 앞을 모두 생각으로 본다. 올바른 JSON의 문자열에 든 표시는 값으로 둔다(리뷰 m1). 닫히지 않은 생각은 형식 오류다.
- **글자로 쓴 빈 값:** 모델이 쓴 `null`, `none`, `n/a`, `없음`, `확인되지 않음`은 앞뒤 공백, 대소문자, 끝의 마침표와 상관없이 '확인되지 않음'으로 본다(D-2). GitHub 토픽에는 적용하지 않는다.
- **비어 있는 값:** 모델의 빈 문자열, 보이지 않는 문자만 있는 값, 배열 자리의 `null`은 형식 오류가 아니라 '확인되지 않음'으로 본다.
- **1MB를 넘거나 `choices`가 없는 응답**도 형식 오류이므로 한 번 다시 요청한다.
- **저장소 기본 정보**에 언어와 릴리스 태그도 넣는다. 가장 작은 입력 상한(2,000자)에 들어가도록 값마다 길이를 막았다(설명 350자, 홈페이지 200자, 토픽과 언어 각 250자, 릴리스 100자).
- **의존성 파일을 없앤 뒤 자리가 남으면** README를 4,000자보다 길게 남긴다. 폴더 구조는 되살리지 않는다.
- 이모지의 ZWJ처럼 저장 규칙이 허용하는 서식 문자는 소개 글에 그대로 둔다(태그에서는 없앤다).

## 알아 둘 것

- **종류가 `website`인데 홈페이지가 없으면** 사용자가 접속 주소를 넣어야 저장된다(2단계 규칙). 초안의 값이 틀린 것이 아니므로 종류를 비우지 않았다.
- **남긴 것:** 리뷰 m2(큰 의존성 파일 하나 때문에 다른 자료가 빠짐)는 계약을 바꿔야 해서 고치지 않았다.
- **다시 요청하기 전에 작업이 취소됐는지 확인하지 않는다.** 첫 요청 중에 회원을 정지하면 두 번째 요청은 나갈 수 있다. 계약 5.2는 `summarizing`으로 바꿀 때만 확인하므로 계약과 같다. 막으려면 #18에서 확인 함수를 인자로 더한다.
- 지시문은 TRD 7.4에 K-49의 한 줄만 더했다. 항목별 개수와 글자 수(예: 태그 30자)는 지시문에 없어 첫 답이 한도를 넘을 수 있고, 다시 요청할 때 알려 준다. 실제 모델로 품질을 볼 때 확인한다.
- K-49의 줄은 TRD 7.4에도 들어 있고, 코드의 지시문과 같다.

## 실행한 명령과 결과 (`backend/`)

| 명령 | 결과 |
|---|---|
| `uv run ruff check` | 통과 (종료 코드 0) |
| `uv run ruff format --check` | 통과 (0) |
| `uv run mypy` | 통과 (0) |
| `uv run pytest -q` | 1199 passed in 216.32s (0) |

실제 ModelDock과 GitHub로는 확인하지 않았다.
