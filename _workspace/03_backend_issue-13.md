# 이슈 #13 백엔드 결과

- 작성일: 2026-12-26, 브랜치 `feat/13-my-programs` (커밋하지 않음)
- 범위: `backend/`. 마이그레이션과 새 의존성 없음
- 계약 변경: 없음. 4.7 그대로다

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/routers/me.py` | `GET /api/me/programs`. 회원 ID는 로그인한 본인에게서만 얻는다 |
| `app/services/programs.py` | `list_programs`에 `visibility` 조건 추가 |
| `app/routers/programs.py` | 공개 목록은 `visibility=None`을 넘김. 동작은 그대로(`visibility` 쿼리는 계속 무시) |
| `tests/test_my_programs.py` | 시험 16개 |

목록 조회와 응답 형식은 #11의 `list_programs`, `describe_item`을 그대로 쓴다. `access.py`는 바꾸지 않았고, `visible_to`에 소유자 조건을 더해 거른다.

## 확인한 것

| 항목 | 확인 |
|---|---|
| 완료 조건 | 공개 범위 3종이 모두 나오고, 남이 공개한 것은 나오지 않음 |
| 관리자 | 본인 것만 나옴. 등록한 것이 없으면 빈 목록 |
| `owner_id` | 보내도 무시. 관리자가 남의 ID를 넣어도 본인 것만 나옴 |
| 오류 | 방문자, 틀린 쿠키, 정지된 회원은 `401`. 형식이 틀린 쿼리는 `422`이고 `fields`의 키는 쿼리 이름 |
| 필터 | `q`, `type`, `status`, `category_id`, `tag`, `visibility`가 '그리고'로 묶임. 하나씩 빼면 그 조건만 다른 프로그램이 더 나옴 |
| 정렬, 쪽 | `updated`, `name`, `page`, `size`, `total` |
| 응답 형식 | 같은 프로그램에 대해 `GET /api/programs`의 응답과 같음 |

소유자 조건 제거와 `visibility` 조건 제거를 하나씩 넣으면 시험이 실패하는 것을 보고 되돌렸다.

값이 빈 `visibility=`는 다른 선택 조건처럼 `422`다. 화면은 고르지 않은 조건을 빼고 보낸다(계약 4.6).

## 실행한 명령과 결과 (`backend/`)

| 명령 | 결과 |
|---|---|
| `uv run ruff check`, `uv run ruff format --check`, `uv run mypy` | 통과 |
| `uv run pytest -q` | 765 passed in 225.29s |

실제 Uvicorn과 `/my/programs` 화면으로는 확인하지 않았다.
