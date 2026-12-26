# 이슈 #17 시험: ModelDock 호출과 초안 생성

- 작성일: 2026-12-26, 브랜치 `feat/17-draft`(커밋하지 않은 변경)
- 결론: 완료 조건 2, 3, 4 통과. **조건 1은 조건부 통과**이며 결함 D-1(중간)이 남아 있다. 제품 코드는 고치지 않았다.
- 실제 ModelDock과 GitHub는 쓰지 않았다. ModelDock은 respx로 모의하고, GitHub 자료는 직접 만든 값이다. 모델의 답은 흔한 형식을 본떠 만든 것이고 실제 모델에서 받은 것이 아니다.

## 완료 조건

| 완료 조건 | 판정 | 근거 (`tests/test_draft.py`) |
|---|---|---|
| 1. `ModelDraft` 검증, 한 번만 다시 요청 | 조건부 통과 | `test_bad_answer_is_asked_again_once`, `test_two_bad_answers_leave_github_information`(각 23가지), `test_other_failures_are_not_asked_again`. 예외는 D-1 |
| 2. TRD 7.4 순서로 줄이기 | 통과 | `test_input_is_reduced_in_order`, `test_reduced_input_uses_the_whole_limit`, `test_basic_information_fits_the_smallest_limit`, `test_saved_limit_is_used`(새로 더함) |
| 3. 확인되지 않은 항목은 비움 | 통과 | `test_unconfirmed_items_stay_empty`. 글자로 쓴 "null"은 D-2 |
| 4. 지시문은 자료로만, 도구 없음 | 통과 | `test_material_cannot_close_the_tag`, `test_succeeded_draft`(요청 항목 5개, 지시문의 세 규칙) |

조건 4는 요청의 구조만 확인했다. 실제 모델이 README의 지시를 따르지 않는지는 확인하지 못했다. 지시문은 지금 TRD 7.4와 글자까지 같다(구현 보고의 "TRD에 K-49 줄이 없다"는 이제 맞지 않다).

## 초안 저장 (`POST /api/programs`, MariaDB 12.3)

값이 있는 항목만 보내고, 초안에 없는 필수 값(상태, 비어 있는 종류와 한 줄 소개, 웹사이트의 접속 주소)을 채우면 **모두 201**이다. 무작위 500회(모델 초안과 GitHub 초안 250회씩), 까다로운 값 16가지, 모든 항목이 최대 길이인 이모지 초안을 확인했다.

#18이 알아야 할 것:

- 초안을 `null`까지 그대로 보내면 `description`과 `install_guide`에서 422다. `null`은 빼거나 `""`로 바꿔야 한다.
- 종류가 `website`인데 `homepage`가 없으면 422(`웹사이트는 접속 주소가 필요합니다.`)다. 사용자가 주소를 넣어야 한다. 구현 보고에 적힌 대로다.
- `ｃｌｉ`와 `cli`처럼 DB의 정렬 규칙에서 같은 태그는 저장할 때 하나로 합쳐진다. 오류는 아니다.

## 결함

### D-1 (중간) 깨진 답의 안쪽 객체를 초안으로 받아들임

바깥 JSON이 깨지면 `_find_object`가 다음 `{`부터 다시 읽는다. 안쪽 객체에 `description` 같은 항목이 있으면 다시 요청하지 않고 `succeeded`가 되며, 엉뚱한 값이 들어가고 나머지는 빈다.

| 모델의 답 (`finish_reason: "stop"`) | 결과 |
|---|---|
| `{"summary": "사진", "features": [{"name": "정리", "description": "날짜별로 나눔"}],}` | 요청 1번, 오류 없음, `summary=None`, `description="날짜별로 나눔"` |
| `{"summary": "사진 정리", "description": "설정은 "{"tags": []}" 입니다", "tags": ["사진"]}` | 요청 1번, 오류 없음, 모델 항목이 모두 빔 |
| `{"items": [{"summary": "중첩"}, ` | 요청 1번, 오류 없음, `summary="중첩"` |

기대: 형식 오류로 보고 한 번 다시 요청한다. 재현은 `test_bad_answer_is_asked_again_once`의 `BAD_ANSWERS`에 `(reply('<위의 답>'), "JSON 객체가 없음")`을 넣으면 된다. 실패하는 시험은 저장소에 넣지 않았다.

### D-2 (낮음) 글자로 쓴 "null"과 "없음"이 값으로 남음

`"install_guide": "null"`이면 설치 방법에 `null`이 들어간다. `"program_type": "null"`은 형식 오류라 두 번 반복되면 초안 전체가 `partial`이 된다. 지시문의 예시가 따옴표 안에 `또는 null`을 쓰므로 나올 수 있다. 계약에는 규칙이 없어 결정이 필요하다. 적어도 `"null"`은 빈 값으로 보기를 권한다.

### D-3 (낮음) 다른 모양의 생각 표시

`<thinking>`, `<THINK>`, `<think>` 블록 두 개, 코드 블록 안의 `<think>`는 떼지 않는다. 생각 안에 초안 모양의 JSON이 있으면 그것이 초안이 된다. 계약은 `<think>...</think>`만 말한다. 쓸 모델이 정해지면 확인한다.

## 실제와 비슷한 답

한 번에 바르게 읽음: 그대로, 코드 블록(언어 표시 유무, CRLF, `~~~`), `<think>`(안에 JSON과 코드 블록 포함), 빈 `<think>`, 여는 표시 없는 `</think>`, 앞뒤 설명, BOM, 배열로 감싼 답, `\u` 이스케이프.
다시 요청함: 23곳에서 자른 JSON × `finish_reason` 3가지, 끝 쉼표, `{"result": {...}}`로 감싼 답, 앞 설명이 있고 값에 `</think>`가 든 답.

## 더한 시험 (10개)

일부러 망가뜨린 코드 28가지를 있던 시험으로 돌려 8가지를 놓쳤다. 그중 7가지를 이제 잡는다.

- `BAD_ANSWERS`에 4가지(두 시험에서 8개): 태그 길이, 기술 스택 개수와 길이, 설치 방법 길이
- `test_saved_limit_is_used`: 관리자가 정한 상한을 두 요청에 모두 쓴다
- `test_drafts_are_saved_by_the_api`: 실제 API와 DB에 저장한다
- `test_succeeded_draft`에 지시문의 규칙 확인을 더했다(개수는 그대로)

남은 하나는 폴더 구조와 의존성 파일을 글에 쓰는 순서다. 요구가 아니라서 더하지 않았다.

## 명령과 결과 (`backend/`, 시험을 더한 뒤)

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `uv run ruff check` | 0 | 통과 |
| `uv run ruff format --check` | 0 | 통과 |
| `uv run mypy` | 0 | 통과 |
| `uv run pytest -q` | 0 | 1166 passed (더하기 전 1156 passed, 0) |

하지 않은 것: 실제 모델의 품질과 지시 무시 여부, 작업자와 화면을 거친 흐름(#18), Playwright(화면 변경 없음).
