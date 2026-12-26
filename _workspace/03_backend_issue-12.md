# 이슈 #12 백엔드 결과

- 작성일: 2026-12-26, 브랜치 `feat/12-detail`
- 결론: **빠진 것이 없어 `backend/`와 API 계약을 바꾸지 않았다.** 필요한 응답은 #7, #8, #10에서 이미 만들어졌다

## 비교한 것

기준: 계약 2.1, 3.1, 4.2, 5장, PRD D-1·D-2, TRD 9.2·10장, UX 스펙 5장

| 상세 화면에 필요한 것 | 현재 코드 | 확인하는 시험 |
|---|---|---|
| 등록자, 소개, 주요 기능, 사용법, 설치 방법, 기술 스택, 버전, 분류, 태그, OS, GitHub 주소, 날짜 | `ProgramDetail`이 계약 3.1의 항목을 모두 준다. 등록자는 이름만 | `test_minimal_program`, `test_each_type_keeps_only_its_fields`, `test_admin_cannot_edit_as_owner_and_sees_no_contact` |
| 종류별 버튼(`website_url`, `installers`, `download_url`, `store_urls`) | 종류에 맞지 않는 값은 저장할 때 비운다 | `test_each_type_keeps_only_its_fields` |
| 설치 파일의 이름, 크기, SHA-256, 날짜와 스크린샷 순서 | `icon`, `screenshots`, `installers`. 올린 순서 | `test_installer_is_stored_as_is`, `test_count_limit_and_order` |
| 이미지 보기와 내려받기 | `GET /api/files/{id}`. 권한 확인, `nosniff`, `attachment`, Range, ETag | `test_files.py`의 `test_read_table`, `test_installer_headers`, `test_image_headers`, `test_range` |
| 볼 수 없으면 404, `can_edit`, `is_owner` | `access.py`의 `visible_to`, `can_edit` | `test_program_access.py`의 `test_read_table` |

Markdown은 서버가 원문을 그대로 준다. HTML 제거와 링크 제한은 화면의 `SafeMarkdown`이 맡는다(TRD 10장). 주소 항목은 저장할 때 검사하지만, UX 스펙 3.4대로 화면에서도 다시 확인해야 한다.

## 실행한 명령과 결과 (`backend/`)

| 명령 | 결과 |
|---|---|
| `uv run pytest -q tests/test_program_access.py tests/test_programs.py tests/test_files.py` | 279 passed in 76.61s |

코드를 바꾸지 않아 ruff, mypy, 전체 pytest는 돌리지 않았다. 실제 화면과 함께는 확인하지 않았다.
