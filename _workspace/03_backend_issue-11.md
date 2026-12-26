# 이슈 #11 백엔드 결과

- 작성일: 2026-12-26, 브랜치 `feat/11-list` (커밋하지 않음)
- 범위: `backend/`. 마이그레이션과 새 의존성 없음
- 계약 변경: 1장 표에서 `GET /api/categories`의 이슈를 #14에서 #11로 옮김. 목록의 분류 필터에 필요하다. 응답 형식은 7.1 그대로다

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/services/programs.py` | `list_programs`. 조건, 개수, 정렬, 쪽 나누기 |
| `app/routers/programs.py` | `GET /api/programs`, `ProgramItem` |
| `app/routers/categories.py` | `GET /api/categories` |
| `app/inputs.py` | `SearchText`, `TagFilter` |
| `tests/test_program_list.py` | 시험 47개 |

`access.py`는 바꾸지 않았다. `visible_to`를 목록과 `total`에 똑같이 쓴다. `GET /api/me/programs`(#13)와 분류 관리자 API(#14)는 만들지 않았다.

## 확인한 것

| 항목 | 확인 |
|---|---|
| 권한 표 | 계약 2.1의 모든 행과 공개 범위 3종을 조건 없이, 그리고 `q`, `type`, `status`, `category_id`, `tag`, `owner_id`, `sort`로 확인. 항목, `total`, `can_edit`가 맞음 |
| 정보 노출 | 볼 수 없는 프로그램의 이름이나 태그로 찾은 응답이 없는 이름으로 찾은 응답과 같음. 쪽을 나누거나 마지막 쪽을 넘겨도 `total`이 같음 |
| 검색 특수문자 | `%`, `_`, `\`, `/`, `'`를 일반 문자로 처리. 대소문자 구분 없음, NFD 입력도 찾음 |
| 쪽 이동 | 수정 시간이나 이름이 같으면 ID순. 겹치거나 빠지지 않음. 아주 큰 `page`도 빈 목록 |
| 조회 수 | 프로그램이 1개일 때와 11개일 때 같음. 본문 같은 긴 열은 읽지 않으며, 실수로 읽으면 오류가 남 |
| 속도 | 프로그램 500개(본문 3만 자, 태그 10개씩)에서 조건 6가지를 40번씩 불러 95%가 41ms 이내. 개발 PC에서 한 번 쟀고 시험으로 남기지 않음 |

권한 조건 제거, `total`에서만 권한 조건 제거, 특수문자 처리 제거, ID 정렬 제거, 아이콘 조건 제거를 하나씩 넣으면 시험이 실패하는 것을 보고 되돌렸다.

## 계약에 없어 정한 것

- `tag`에는 등록할 때의 태그 규칙(1~30자, 보이지 않는 문자 거절, 대소문자만 다르면 합친 뒤 10개까지)을 그대로 쓴다. 어긋나면 `422`이고 문구도 같다.
- `type=`, `status=`, `category_id=`, `tag=`처럼 값이 비면 `422`다. 비워도 되는 것은 `q`뿐이다.
- 형식이 틀린 `category_id`는 등록 양식의 '없는 분류입니다…'가 아니라 `입력값이 올바르지 않습니다.`로 답한다.

## 실행한 명령과 결과 (`backend/`)

| 명령 | 결과 |
|---|---|
| `uv run ruff check`, `uv run ruff format --check`, `uv run mypy` | 통과 |
| `uv run pytest -q` | 749 passed in 198.05s |

실제 Uvicorn과 화면으로는 확인하지 않았다.
