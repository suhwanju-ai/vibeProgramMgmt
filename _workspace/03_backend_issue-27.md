# 이슈 #27 버전별 변경 이력과 이전 파일 보관 (백엔드)

기준: `01_backend_api-contract_s6.md` 3장, 4장, 9장. 브랜치 `feat/27-versions`, 커밋하지 않음. #30과 #26은 문서만 반영했고 코드는 없다.

## 구현

- 마이그레이션 `0016`(`program_versions`), `0017`(`program_files.version_id`). 사용자의 개발 DB에는 적용하지 않았다.
- `app/services/versions.py`: 이력 읽기, 새 버전, 고치기, 보관 정리. 한도는 `KEPT_VERSIONS = 5`(지금 버전 포함).
- `app/routers/versions.py`: `GET`, `POST /api/programs/{id}/versions`, `PATCH .../versions/{version_id}`.
- `app/access.py`: `find_program_version`, `EditableVersionId`. #30과 #26에서 쓸 `can_see_checks` 등은 만들지 않았다.
- 상세에 `version_count`, `previous_installer_count`, `next_removed_version`. `installers`는 지금 버전의 것만.
- `app/services/files.py`: 설치 파일은 저장하는 순간의 지금 버전에 붙고, 10개 한도와 정렬 순서는 버전마다 센다. 용량, 웹사이트 전환 확인, 프로그램 삭제, 백업은 모든 버전을 본다.
- `PATCH /api/programs/{id}`의 `version`은 지금 버전의 기록도 함께 고친다.

## 파일을 잃지 않게 한 것

- 새 버전 만들기는 디스크를 건드리지 않는다. 기록, 이름, 파일 정리가 한 트랜잭션이라 실패하면 모두 되돌아간다. 디스크에서는 `FileCleaner`가 24시간 뒤에 지운다.
- 시험한 것: 정리한 직후와 커밋할 때의 실패, 교착 상태 뒤의 재시도, 겹친 이름과 충돌로 거절될 때, 같은 파일을 직접 지우는 요청과 겹칠 때, 올리는 중에 새 버전이 생길 때, 23.9시간과 24.1시간의 정리, 다른 프로그램의 파일. 남아야 하는 파일은 내용까지 비교했다.

## 계약에서 바꾼 것 (4.3, 4.4)

요청과 응답의 형식은 그대로다.

- 검사 순서: 입력 형식(`422`) → `EDIT_CONFLICT` → 겹치는 이름(`422`). 이름을 먼저 보면 두 번 누른 요청이 `409`가 아니라 '이미 있는 버전입니다'가 된다. `PATCH /api/programs/{id}`의 버전 확인도 충돌 뒤에 한다.
- 지금 버전의 첫 기록은 `released_at`이 `null`이고, 이름은 보낸 표기로 바뀌며, `updated_at`도 바뀐다.
- 이름이 같은지는 DB의 정렬 규칙이 정하므로 전각과 반각도 같다고 본다. 화면이 '첫 기록'인지 미리 볼 때 대소문자만 무시하면 전각에서 안내가 다를 수 있다.

## 문서

- `PRD.md` 3, 4, 5.3(G-7), 5.8~5.10(새 절), 6, 9, 10, 13.3장. `TRD.md` 3, 4, 5.2, 6.5, 7.3, 7.7과 7.8(새 절), 8.2, 8.5와 8.6(새 절), 9, 11, 12.1~12.3, 15장.
- TRD의 `BACKGROUND_CHECKS`, 7.7, 7.8, 8.6과 `0018`~`0021`의 표와 열은 #30, #26에서 만들 것이다. 지금 코드에는 없다.
- `catalog.json`: 마일스톤 `6`, N01·N02·N05를 6단계로. N05의 제목은 '저장소 변경 알림'. 선행은 N05 ← N02, N01 ← N05. `sync_issues.py`의 요구 번호 확인만 오프라인으로 통과시켰다. `V-`, `R-`, `W-`는 이 스크립트가 세지 않는 번호라 `reqs`는 N03, N04처럼 비웠다.
- `sync_issues.py --apply --update`는 이미 있는 이슈의 제목과 본문만 고친다. #26, #27, #30의 마일스톤과 라벨(`next-version` → `feature`, `backend`, `frontend`)은 따로 바꿔야 한다.

## 시험

새 시험은 `tests/test_versions.py` 59개다. 기존 시험은 테이블 수, 상세의 새 항목, 웹사이트 전환 문구의 기대값만 고쳤다.

| 명령 (`backend/`) | 결과 |
|---|---|
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 104 files already formatted |
| `uv run mypy` | Success: no issues found in 103 source files |
| `uv run pytest -q` | 1694 passed in 372.31s |

## 확인하지 못한 것

- 화면과 함께 쓰는 것. 화면은 다른 작업에서 만들고 있다.
- 운영 버전 MariaDB(12.3)에서의 마이그레이션. 3399의 12.1.2에서만 확인했다.
- `backup.ps1`과 `restore.ps1`을 실제로 돌린 백업과 복원. 백업 코드는 `program_files` 전체를 읽으므로 바꾸지 않았다.
- `measure_list.py`는 다시 재지 않았다. 목록의 조회는 바꾸지 않았다.
