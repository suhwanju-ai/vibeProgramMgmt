# 이슈 #8 시험 결과

- 작성일: 2026-12-26, 브랜치 `feat/8-visibility` (커밋 전 작업 트리)
- 결과: **완료 조건 4개 모두 통과. 제품 결함은 찾지 못했다.** 단, 3번은 지금 있는 기능까지만이다. 다운로드, 자동 정리, 분류, ModelDock 칸은 기능이 아직 없어 시험할 수 없다.
- 제품 코드는 고치지 않았다. 시험만 더했다.
- 환경: Windows 11, `deploy/compose.dev.yaml`의 MariaDB 12.3, 설치된 Chrome. e2e는 임시 폴더에 복사해 `npm ci`로 설치하고 포트 8123, 8124에서 실행했다.

## 완료 조건

| 완료 조건 | 결과 | 시험 |
|---|---|---|
| 1. 세 값을 정할 수 있고 기본은 비공개 | 통과 | `test_minimal_program`, `test_program_defaults_to_private`, `test_changing_visibility_changes_who_can_read`(새로), `programs.test.tsx`의 '공개 범위', `visibility.spec.ts`(새로) |
| 2. `access.py` 한곳에서 판단, 404와 403 | 통과 | `test_read_table`, `test_write_table`. `backend/app` 전체에서 `visibility`, `owner_id`, `can_edit`를 찾아 읽음: 라우터와 서비스에 공개 범위 비교가 없고 `is_owner` 표시 값만 라우터에서 계산 |
| 3. PRD 3장 권한 표와 정지된 소유자 | 통과(있는 기능까지) | 아래 표 |
| 4. 선택 화면의 관리자 안내 | 통과 | `programs.test.tsx` '공개 범위' 첫 시험(문구, 묶음 설명 연결, 다른 값을 골라도 남음), `visibility.spec.ts`(360px, 1280px에서 보임) |

## PRD 3장 표와 시험 비교

보기는 `READ_TABLE`, 수정과 삭제는 `WRITE_TABLE`이다. 기대 값이 PRD와 모두 같다.

| PRD 행 | 방문자 | 회원 | 소유자 | 관리자 | 시험 |
|---|---|---|---|---|---|
| 전체 공개 보기 | 200 | 200 | 200 | 200 | `test_read_table` |
| 회원 공개 보기 | 404 | 200 | 200 | 200 | `test_read_table` |
| 비공개 보기 | 404 | 404 | 200 | 200 | `test_read_table` |
| 새 프로그램 등록 | 401 | 201 | 201 | 201 | `test_who_can_create`(새로. 관리자 칸이 비어 있었다) |
| 수정, 삭제 | 401 | 403(볼 수 있음), 404(비공개) | 200, 204 | 200, 204 | `test_write_table` |
| 본인 GitHub 토큰 | 401 | O | O(회원과 같음) | O | `test_github_token.py` |
| 회원 관리 | 401 | 403 | 403(회원과 같음) | O | `test_admin_users.py`의 `test_permission` 등 |
| 다운로드 | | | | | **없음: #10** |
| GitHub 자동 정리, 다시 정리 | | | | | **없음: 자동 정리 이슈** |
| 분류 관리 / ModelDock 설정 | | | | | **없음: #14 / 해당 이슈** |

정지된 소유자(PRD에는 없고 TRD 6.5, 계약 2장에 있음): 방문자와 다른 회원은 세 범위 모두 보기 404, 다른 회원의 수정·삭제 404, 방문자의 수정·삭제 401, 관리자는 모두 가능. 정지된 본인은 방문자와 같다.

- 목록(#11)과 파일(#10)은 API가 없어 `visible_to` 조건만 DB 조회로 확인했다. 두 이슈에서 HTTP로 다시 시험해야 한다.

## 경계: 화면과 API

`visibility.spec.ts`: 소유자가 화면에서 비공개(기본값) → 회원 공개 → 전체 공개 → 비공개로 바꾸고, 그때마다 방문자, 다른 회원, 관리자가 실제 브라우저로 상세를 연다. API 상태 코드와 화면을 함께 확인한다.

| 화면에서 고른 값 | 방문자 | 다른 회원 | 관리자 |
|---|---|---|---|
| 비공개 (등록 때와 되돌린 뒤) | 404 화면 | 404 화면 | 보임, 배지, `수정` |
| 회원 공개 | 404 화면 | 보임, 배지, `수정` 없음 | 보임, 배지, `수정` |
| 전체 공개 | 보임, 배지 없음 | 보임, 배지, `수정` 없음 | 보임, 배지, `수정` |

- 계약, 백엔드의 `Visibility`, 화면의 `visibilities`는 `public`, `members`, `private`로 같다.
- 문구는 UX 스펙 3.2, 6.3과 같고, 배지는 5.1대로 로그인한 사람에게만 보인다. 카드의 배지는 #11에서 만든다.

## 더한 시험

| 파일 | 이유 |
|---|---|
| `backend/tests/test_program_access.py`: `test_changing_visibility_changes_who_can_read` | API로 공개 범위를 정하거나 바꾸는 백엔드 시험이 없었다(DB에 직접 넣은 값으로만 확인) |
| 같은 파일: `test_who_can_create` 4개 | 등록 행의 관리자 칸이 비어 있었다 |
| `frontend/e2e/visibility.spec.ts` (360px, 1280px) | 화면의 변경이 다른 사람에게 미치는지 보는 시험이 없었다. 기존 e2e는 소유자만 본다 |

시험이 잘못을 잡는지 임시 복사본에서 일부러 고장 내 확인했다. 6가지 모두 실패로 잡혔다: 정지된 소유자 조건 제거, 방문자에게 회원 공개 노출, 회원에게 회원 공개 숨김, 관리자의 수정 막음, 403을 404로 바꿈, 화면이 항상 `private`를 보냄(e2e).

## 실행한 명령

| 명령 | 결과 |
|---|---|
| `uv run ruff check` / `ruff format --check` / `mypy` | 통과 / 통과 / 통과 |
| `uv run pytest -q` | 542 통과, 0 실패 (더하기 전 537) |
| `npx tsc --noEmit` | 종료 코드 0 |
| `npx vitest run` | 218 통과, 0 실패 |
| `E2E_PORT=8123 E2E_CHANNEL=chrome npm run test:e2e` | 5 통과, 0 실패 |

## 참고 (낮음, 막을 일 아님)

- `ProgramPage.tsx`의 상태 배지 `className`이 빈칸으로 시작한다. 동작에는 영향이 없다.
- `visibility.spec.ts`는 실행마다 너비별로 한 번씩 가입한다. 가입 한도가 IP 1시간 5회(서버를 다시 켜면 초기화)라 한 실행에서 `--repeat-each=3` 이상이면 실패한다.

## 실행하지 않은 것

- 화면 낭독기, 200% 확대, 실제 휴대폰, Chrome 외 브라우저, HTTPS의 `__Host-session` 쿠키.
- 정지된 소유자의 조합은 pytest로만 확인했다(브라우저로는 하지 않음).
