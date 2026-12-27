# 이슈 #22 회원 관리와 프로그램 관리 (화면)

- 작성일: 2026-12-27, 브랜치 `feat/22-admin-screens` (커밋하지 않음)
- 기준: 4단계 UX 스펙(approved)과 4단계 API 계약. 열린 질문은 모두 권장 기본값. 계약 변경 요청 없음

## 만든 것 (`frontend/`)

| 위치 | 내용 |
|---|---|
| `src/pages/MembersPage.tsx`, `AdminProgramsPage.tsx`, `src/routes.tsx`, `components/MemberNav.tsx` | `/admin/members`, `/admin/programs`와 메뉴 |
| `src/features/admin/members.ts` | 회원 목록의 조건과 조회, 상태 변경, 재설정 링크. 응답을 잃으면 이메일로 찾아 ID를 비교한다 |
| `src/features/admin/MemberList.tsx`, `MemberTable.tsx` | 승인 대기 안내, 검색과 상태, 회원 표(1080px 미만은 쌓음) |
| `src/features/admin/MemberStatusDialog.tsx`, `ResetLinkDialog.tsx` | 승인, 가입 거절, 정지, 정지 해제의 확인. 재설정 링크의 확인과 링크 창 |
| `src/features/programs/ProgramTable.tsx`, `DeleteListedProgram.tsx` | 프로그램 관리의 표와 목록에서 삭제 |
| `src/features/programs/use-program-deletion.ts`, `DeleteProgramDialog.tsx`, `DeleteProgram.tsx` | 상세와 목록이 함께 쓰는 삭제. 상세에서 남의 것을 지우면 `/admin/programs`로 간다 |
| `ProgramList.tsx`, `ProgramFilters.tsx`, `conditions.ts`, `program.ts` | 범위 `admin`과 조건 `owner_id` |
| `badges.tsx`, `ProgramCard.tsx`, `pages/ProgramPage.tsx` | 정지된 회원 표시 |
| `src/components/Dialog.tsx`, `ConfirmDialog.tsx`, `StatusNotice.tsx` | 대화 상자의 틀을 나눔, 확인 버튼의 종류, 미리 두는 알림 자리 |
| `src/components/use-list-notice.ts`, `use-last-page.ts` | 조건이 바뀌면 사라지는 목록 알림, 처리해서 빈 쪽이면 마지막 쪽으로 이동 |
| `src/api/errors.ts` | `LAST_ADMIN`, `MAIL_CONFIGURED`에 오류 번호를 붙이지 않음 |
| `members-page.test.tsx`, `admin-programs-page.test.tsx`, `e2e/admin-members.spec.ts` | 새 시험 |
| `e2e/server.py` | 너비마다 이름이 같은 대기 회원 둘과, 이름 50자·이메일 254자 회원 하나를 준비 |

재설정 링크는 링크 창의 상태에만 둔다. 요청의 결과로 돌려주지 않으므로 변경 요청 캐시에도 남지 않는다.

## 앞 단계의 시험에서 바꾼 것

- 메뉴가 늘어 기대값을 고침: `admin-categories.spec.ts`(링크 수), `admin-integrations.spec.ts`(첫 링크), `categories-page.test.tsx`, `integrations-page.test.tsx`. `conditions.test.ts`, `programs.test.tsx`는 `owner_id`, `owner.suspended`, 삭제 뒤 갈 곳에 맞춤
- `import.spec.ts`, `private-source.spec.ts`, `reimport.spec.ts`: 관리자 로그인을 시험마다에서 파일마다 한 번으로 바꿈. 시험 내용과 서버의 한도는 그대로다. 이유는 아래 '실행한 명령과 결과'에 있다.

## 스펙에 없어 정한 것

- 결과 알림은 쪽만 바꾸면 남고, 검색이나 조건이 바뀌면 지운다. 처리해서 마지막 쪽으로 저절로 옮길 때 알림이 사라지지 않게 하기 위해서다.
- 응답을 잃은 뒤 찾은 목록에 그 회원이 없으면 '확인하지 못했다'로 다룬다.
- 상태 변경이 실패해도 회원과 프로그램 목록을 다시 부른다.
- 목록에서 지울 때 응답을 잃었고 다시 불러 보니 없으면 `이미 삭제된 프로그램입니다.`로 알린다. 상세의 삭제와 같은 규칙이다.

## 알려진 한계

- 화면 낭독기, 200% 확대, Firefox와 Safari, 실제 휴대폰은 확인하지 않았다.
- 복사 기능이 없는 환경(HTTPS가 아닌 내부망)은 실제 주소로 열어 보지 않았다. 버튼을 숨기는 것은 Vitest로, 초점을 받으면 링크 전체가 선택되는 것은 E2E로 확인했다.
- `LAST_ADMIN`, `MAIL_CONFIGURED`, 응답을 잃은 경우, 쪽이 비는 경우는 Vitest의 가짜 응답으로만 확인했다.
- E2E의 로그인은 여전히 한 주소에서 15분에 100번이라는 한도를 함께 쓴다. 시험을 더할 때는 파일마다 한 번만 로그인해야 한다. 짧은 시간에 끝나는 빠른 컴퓨터에서는 한도에 더 가까워진다.

## 실행한 명령과 결과

E2E는 작업 폴더에 있던 백엔드 #22 코드(커밋 전)로 실행했다. 백엔드가 그 뒤에 바뀌었으면 다시 실행해야 한다.

| 명령 | 결과 |
|---|---|
| `npx tsc --noEmit` | 종료 코드 0 (마지막 수정 뒤) |
| `npx vitest run` | 종료 코드 0, 파일 26개, 시험 743개 통과. 그 뒤에는 `e2e/`만 고쳤다 |
| `E2E_CHANNEL=chrome npm run test:e2e` 첫 번째 | **종료 코드 1.** 187개 중 179개 통과, 5개 실패, 3개 실행 안 됨 |
| `E2E_CHANNEL=chrome npm run test:e2e` 두 번째 | 종료 코드 0, 187개 통과, 12.6분 (360px, 1280px) |

첫 번째 실패는 1280px의 `reimport` 3개, `stage3-scenarios` 1개, `visibility` 1개다. 다섯 기록 모두 `/api/auth/login`이 429 `RATE_LIMITED`를 돌려주었다. 새 시험이 로그인을 6번 더해 한도를 넘었다. 로그인 횟수를 줄인 뒤 전체를 다시 실행했다.

360px, 768px, 1080px, 1280px의 화면을 찍어 모양을 확인했다.
