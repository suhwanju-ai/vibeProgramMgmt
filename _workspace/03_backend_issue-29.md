# 이슈 #29 의견과 개선 요청 접수 (백엔드)

기준: `01_backend_api-contract_s5.md` 2장, 4장, 5장, 6장. 브랜치 `feat/29-feedback`, 커밋하지 않음.

## 구현

- 마이그레이션 `0015`(`feedback`). 3399의 시험용 DB(MariaDB 12.1.2)에서 적용과 되돌리기를 확인했다. 사용자의 개발 DB에는 적용하지 않았다.
- `app/access.py`: `feedback_visible_to`, `find_visible_feedback`, `can_respond_to_feedback`, `can_delete_feedback`. 본문을 검사하기 전에 `401`, `404`, `403`으로 답하고, 쓰기 트랜잭션에서 다시 확인한다. `box=all`의 `403`도 여기서 정한다.
- `app/services/feedback.py`, `app/routers/feedback.py`: `POST /api/programs/{id}/feedback`, `GET /api/feedback`, `PATCH`·`DELETE /api/feedback/{id}`
- `app/inputs.py`: `kind`, `body`, `status`, `reply`의 규칙과 문구
- `PRD.md` 3, 4, 5.7(새 절), 6, 9, 10, 13.3장과 `TRD.md` 4, 5.2, 6.4, 6.5, 8.4장(새 절)

## 계약에 더한 것

- G-18(4.2, 4.4): `body`와 `reply`의 `\r\n`, `\r`을 `\n`으로 바꾼 뒤 글자 수를 센다. 공백이나 보이지 않는 문자뿐인 `reply`는 `null`(답변 삭제)이다.
- 6장: `PATCH`는 볼 수 있는지 확인한 뒤 의견 행만 ID로 잠그고 다시 읽는다. 요청과 응답은 그대로다.

## 알아 둘 것

- 한도(1시간 10건)는 저장에 성공한 것만 센다. 저장하지 못하면 차지한 자리를 돌려준다. 메모리에 있으므로 서버를 다시 시작하면 초기화된다.
- `kind`나 `body`를 아예 보내지 않으면 다른 API처럼 `필수 항목입니다.`다.
- 대소문자만 다른 답변도 바뀐 것으로 본다. 비교를 DB의 정렬 규칙에 맡기지 않는다.
- 병합한 뒤 개발 DB와 서버에 `alembic upgrade head`가 필요하다. 적용하기 전에는 의견 API가 `500`이다.

## 시험

새 시험은 `tests/test_feedback.py`다. `test_schema.py`의 테이블 수를 16으로 고쳤다.

| 명령 (`backend/`) | 결과 |
|---|---|
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 99 files already formatted |
| `uv run mypy` | Success: no issues found in 98 source files |
| `uv run pytest -q` | 1635 passed in 325.07s |

## 확인하지 못한 것

- 화면과 함께 쓰는 것. 화면은 다른 작업에서 만들고 있다.
- 운영 버전 MariaDB(12.3)에서의 마이그레이션. 12.1.2에서만 확인했다.
- 의견이 아주 많을 때의 목록 속도. 조회 수가 늘지 않는 것만 확인했다.
