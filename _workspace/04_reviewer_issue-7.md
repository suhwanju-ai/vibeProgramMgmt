# 이슈 #7 코드 리뷰

- 작성일: 2026-12-25, 브랜치 `feat/7-program-crud` (커밋하지 않은 변경분과 새 파일)
- 기준: 이슈 #7, TRD 5.1·6.5·7.2·8·11, 2단계 API 계약 2~4장, UX 스펙 3.6
- 결과: Critical 0, Major 0, Minor 4. 서버의 권한 누출, 덮어쓰기, 되살린 입력이 다른 회원에게 보이는 경로는 찾지 못했다.
- 1번은 이번에 고친 계약과 다르고 잘못된 태그가 DB에 남으므로 병합 전에 고치기를 권한다.

## Minor

1. **[Minor] `backend/app/inputs.py`의 `_check_items`(`any(map(_is_control, item))`) — 폭 없는 문자 일부가 태그에 저장된다.** 계약 3.3은 `422`다.
   - 재현(실제 MariaDB): `tags: ["React\ufe0f"]`를 등록하면 `201`이다. 그 뒤 다른 요청이 `["React"]`를 보내면 응답이 `["React\ufe0f"]`다. U+034F, U+180B, U+E0100도 같다. U+3164, U+115F, U+FFA0, U+2800은 `201`이고 `React`와 다른 태그가 된다. U+200B는 `422`로 맞다.
   - 결과: 한 회원의 이상한 표기가 다른 회원의 태그에 나오거나, 같아 보이는 태그가 둘 생긴다(#11의 태그 필터에서 갈라짐).
   - 원인: `_is_control`은 Cc, Cf, Zl, Zp만 본다. 위 문자는 `BLANK_PATTERN`에만 있고, 이 목록은 항목 전체가 안 보일 때만 쓰인다.
   - 고칠 방향: 태그는 `BLANK_PATTERN`에 걸리는 글자가 하나라도 있으면 거절한다. U+FE0F가 든 이모지 태그도 거절된다.

2. **[Minor] `frontend/src/page-notice.ts`의 `usePageNotice`, `frontend/src/pages/HomePage.tsx` — 삭제 알림의 프로그램 이름이 다음 회원에게 보인다.**
   - 재현(임시 시험): 탭 1에서 회원 A가 비공개 프로그램을 지우고 홈에 있다. 탭 2에서 B로 로그인한다. 탭 1이 회원 정보를 다시 조회하면 `B님, 안녕하세요` 아래에 `{A의 프로그램} 프로그램을 삭제했습니다.`가 남는다.
   - 원인: 알림이 `useState`에 있어 캐시를 비워도 남고, 홈은 `RequireMember`와 달리 회원 ID로 다시 만들지 않는다.
   - 고칠 방향: 알림에 회원 ID를 묶어 다르면 숨기거나, 홈의 회원 화면에 회원 ID를 `key`로 준다.

3. **[Minor] `frontend/src/features/programs/ProgramForm.tsx`의 `useMutation.onSuccess` → `program.ts`의 `storeSavedProgram` — 늦게 온 저장 응답이 다음 회원의 캐시에 들어간다.**
   - 재현(임시 시험): A의 `PATCH`가 진행 중일 때 다른 탭의 로그인으로 화면이 B로 바뀐다. 그 뒤 응답이 오면 A의 비공개 프로그램이 B의 상세 캐시에 저장된다.
   - 결과: B가 같은 탭에서 그 상세 주소를 열면 다시 조회해 404를 받을 때까지 받아 둔 내용이 보일 수 있다(이 부분은 코드로 판단). 주소를 알아야 하고 시간도 짧다.
   - 고칠 방향: 캐시에 넣기 전에 지금 회원이 `memberId`와 같은지 확인한다(`updateGithubToken`과 같은 방법).

4. **[Minor] `frontend/e2e/server.py`의 `DB_NAME` — 같은 DB 서버에서 e2e를 두 번 동시에 돌리면 서로의 데이터베이스를 지운다.**
   - 재현 조건(코드로 확인, 실행하지 않음): `E2E_PORT`만 다르게 두 번 실행한다. 이름이 `portal_e2e`로 고정이라 나중 실행이 앞 실행의 DB를 지운다. 포트가 같으면 `reuseExistingServer: false`가 막는다.
   - 고칠 방향: 이름에 포트를 넣거나(`portal_e2e_8099`) README에 동시에 돌리지 말라고 적는다.

## 확인한 것

| 항목 | 방법과 결과 |
|---|---|
| 볼 수 있는 조건, 정지된 소유자, 관리자 | `visible_to` 하나만 쓴다. 권한 표 시험이 계약 2.1, 2.2의 모든 행을 다루고 없는 ID와 404 본문이 같다. 쓰기는 회원 행을 잠근 뒤 권한을 다시 확인한다 |
| 소유권 | `owner_id`는 받지 않는다(`422`). 응답에 회원 ID와 이메일이 없다 |
| 주소 | `javascript:`, 사용자 정보, `\`, 공백, 제어 문자가 든 주소를 거절한다. GitHub 주소는 뽑은 이름으로 다시 만든다. 서버는 접속하지 않는다 |
| Markdown | 원문을 저장한다(계약대로). 이번 화면은 글자로만 보여 주고 링크나 HTML로 만들지 않는다 |
| 본문 한도 | 512KiB는 `POST /api/programs`와 `PATCH /api/programs/{id}`에만 적용된다. 아주 깊은 JSON과 태그 10만 개도 500이 나지 않는다 |
| 동시성 | 행을 잠근 뒤 `updated_at`을 비교하고 1ms 이상 늘린다. 수정 2개와 삭제 2개를 동시에 8번 실행: 200, 204, 404만 나왔고 삭제는 매번 하나만 성공했다 |
| 되살린 입력 | 회원 ID와 경로로 묶어 메모리에만 둔다. 다른 회원의 로그인, 다른 탭에서의 변경, 직접 로그아웃에서 버린다. 기준 시각도 함께 살린다 |
| e2e의 DB | 지우는 이름은 고정된 `portal_e2e`뿐이다. `DB_NAME`, `DB_HOST` 환경 변수와 `.env`는 쓰지 않는다. `TEST_DB_HOST`로 다른 서버를 가리켜도 그 이름만 지운다 |
| API와 화면 타입 | `ProgramDetail`과 `Program`의 항목과 `null` 여부가 같다 |

## 실행한 명령

- 저장소: `tsc --noEmit` 통과, `vitest run` 201개 통과, `ruff check`와 `mypy` 통과, `pytest tests/test_programs.py tests/test_program_access.py` 139개 통과(3399의 MariaDB, 시험마다 임의 이름 DB)
- 추가 재현 시험은 저장소 밖의 사본에서 실행했다. 제품 코드는 고치지 않았다.

## 미확인

- Playwright e2e와 백엔드 전체 시험은 실행하지 않았다(시험 담당과 `portal_e2e`가 겹침).
- 회원 확인(`assertSameMember`)과 요청 사이에 쿠키가 바뀌면 다른 회원의 이름으로 등록될 수 있다. 코드 주석에 적힌 알려진 한계다(#6 리뷰 1번).
- 파일과 목록의 권한은 해당 API가 생기는 #10, #11에서 다시 봐야 한다.
