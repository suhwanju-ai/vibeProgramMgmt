# 이슈 #7 백엔드 결과

- 작성일: 2026-12-25, 브랜치 `feat/7-program-crud` (커밋하지 않음)
- 범위: `backend/`. 마이그레이션과 새 의존성 없음

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/access.py` | `visible_to`(볼 수 있는 조건), `can_edit`, `find_visible_program`, `find_editable_program`, `lock_member`, `CurrentViewer`, `EditableProgram` |
| `app/routers/programs.py` | `POST /api/programs`, `GET`, `PATCH`, `DELETE /api/programs/{id}` |
| `app/services/programs.py` | 종류별 검사와 비우기, 태그, `updated_at`, `EDIT_CONFLICT`, 삭제 |
| `app/services/github.py` | `parse_github_url`(TRD 7.2 그대로) |
| `app/inputs.py` | 계약 3.3~3.5 입력 규칙과 3.8 문구 |
| `app/main.py` | 프로그램 등록과 수정만 본문 512KiB |
| `tests/test_program_access.py`, `tests/test_programs.py` | 권한 표 전체와 기능 시험 |

## 완료 조건 (백엔드)

| 조건 | 확인 |
|---|---|
| 세 종류를 각각 등록 | 종류별로 맞는 항목만 남는지 시험 |
| 삭제 전 확인 | 화면 담당. 서버는 바로 지운다 |
| 남의 프로그램 수정, 삭제 거절 | 계약 2.2 표의 모든 행을 공개 범위 3개와 함께 시험. 볼 수 없으면 없는 ID와 같은 404 |
| http, https만 저장, 동시 수정 409 | 틀린 주소 18종, 소유자와 관리자 5명의 동시 수정에서 1명만 성공, 먼저 시작한 수정을 기다린 뒤 409 |

읽기 표(계약 2.1)의 21칸은 상세 응답과, 목록처럼 쓴 `visible_to` 조회와 개수로 확인했다. 목록과 파일 API는 아직 없으므로 #10, #11에서 같은 표로 다시 시험해야 한다.

## 계약에서 고친 것 (3.3, 3.8)

- 태그는 중복을 합친 뒤 개수를 센다. 제어 문자와 폭 없는 문자가 든 태그는 `422`다. DB가 이런 글자를 무시해, 한 회원이 저장한 이상한 표기가 다른 회원의 같은 태그에도 나올 수 있기 때문이다. 폭 없는 문자로 이어 붙인 이모지도 거절된다.
- `category_id`의 `""`는 `null`, UUID가 아닌 값은 '없는 분류'다.
- 필수 항목의 `null`은 빈 값과 같은 문구다.
- 접속 주소 필요, 없는 분류, 설치 파일 검사는 다른 입력 오류가 없을 때 한다.

## 다음 이슈에서 할 일

- **#10**
  - 삭제는 이미 같은 트랜잭션에서 `stored_name`을 `deleted_files`에 적는다. 실제 파일을 지우는 정리 작업은 #10이 만든다.
  - 올리기를 저장할 때 소유자 행 → 프로그램 행(`find_editable_program(..., for_update=True)`) 순서로 잠근다. 그러지 않으면 삭제와 겹칠 때 외래 키 오류로 500이 난다. 관리자가 올리면 관리자와 소유자 행을 ID순으로 함께 잠그므로 `lock_member` 대신 `recheck_member`를 쓴다.
  - 저장 중에 프로그램이 지워졌으면(404) 이미 옮긴 파일도 지운다. `deleted_files`에 없는 파일은 정리되지 않는다.
  - 프로그램 행을 잠근 뒤 종류를 다시 본다. 그사이 `website`로 바뀌었으면 설치 파일을 거절한다(K-16의 반대 방향).
  - `describe_program`의 `icon`, `screenshots`, `installers`는 고정된 빈 값이다. `ProgramFileItem` 형식은 만들어 두었다.
  - `GET /api/files/{id}`는 `ProgramFile`을 `Program`과 조인하고 `visible_to(viewer)`를 넣는다.
- **#9:** `confirm_duplicate`는 받기만 하고 쓰지 않는다. 확인은 `EDIT_CONFLICT` 검사 뒤에 `visible_to`로 한다.
- **#11:** `items`와 `total` 모두 `where(visible_to(viewer))`를 쓴다. **#13**은 `owner_id`로 거르고 `can_edit`를 쓴다.
- **#14:** 분류 삭제는 프로그램 저장과 잠금 순서가 반대라 교착 상태가 날 수 있다. `run_transaction`으로 다시 시도하게 한다.

## 실행한 명령과 결과 (`backend/`, MariaDB 12.3)

| 명령 | 결과 |
|---|---|
| `uv lock --check`, `uv run ruff check`, `uv run ruff format --check`, `uv run mypy` | 통과 |
| `uv run pytest` | 535 passed in 118.04s |

권한 조건, 두 행의 잠금, 삭제 기록, 1ms 증가, 태그 동시 등록을 하나씩 망가뜨리면 시험이 실패하는 것을 확인하고 되돌렸다. 실제 Uvicorn과 브라우저로는 확인하지 않았다.

쓰지 않게 된 태그 행은 지우지 않는다(TRD와 계약에 없음). 화면에는 나오지 않는다.
