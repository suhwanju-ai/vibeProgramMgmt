# 이슈 #7 프로그램 등록, 수정, 삭제 (화면)

- 작성일: 2026-12-25, 브랜치 `feat/7-program-crud` (커밋하지 않음)
- 기준: 2단계 UX 스펙(approved) 1.1의 #7 행, 2단계 API 계약. 계약 변경 요청 없음

## 만든 것 (`frontend/`)

| 위치 | 내용 |
|---|---|
| `src/features/programs/` | `program.ts`(API, 형식, 표시하는 말), `program-form.ts`(검사, 보낼 값, 충돌 비교), `ProgramForm`, `ItemsField`, `ConflictAlert`, `DeleteProgram` |
| `src/pages/` | `NewProgramPage`, `EditProgramPage`, `ProgramPage`(상세 기본형). 모두 열 때 받는다. 홈에 `프로그램 등록` 버튼 |
| `src/components/` | `Field`, `TextAreaField`, `SelectField`, `ChoiceGroup`, `StatusNotice`, `heading-focus`. `TextField`에 `필수`와 글자 수 |
| `src/features/auth/` | `form-draft.ts`(로그인이 끝났을 때 입력 보관), `OpenToAll`(방문자도 보는 화면), 404일 때 로그인 재확인 |
| `src/page-notice.ts` | 화면을 옮기며 한 번 보여 주는 알림 |
| `playwright.config.ts`, `e2e/` | 전체 흐름 시험. 실행 방법은 `e2e/README.md` |

## 완료 조건 (화면)

| 조건 | 시험 |
|---|---|
| 세 종류를 각각 등록 | `programs.test.tsx` 등록 3개. 종류에 맞는 항목만 보냄 |
| 삭제 전 확인 | 같은 파일 '삭제' 6개, e2e |
| 남의 프로그램은 거절 | `can_edit: false`면 버튼 없음, 수정 주소는 403, 볼 수 없으면 404, 서버의 403을 표시. 실제 거절은 서버가 한다 |
| http와 https만, 409 | `program-form.test.ts` 주소 12개, '동시 수정 충돌' 4개 |

## 다음 이슈에서 알아야 할 것

- **#8, #14:** `ProgramInput`, `fieldLabels`, `toFormValues`, `cleanValues`, `fieldSchemas`에 항목을 더하면 수정분 계산과 충돌 비교에도 들어간다. `describeValue`(`ConflictAlert.tsx`)에 표시 방법도 더한다. 지금 등록하면 공개 범위는 서버 기본값 `private`이다.
- **#9:** `ApiError`는 아직 `details`를 버린다. `DUPLICATE_GITHUB_URL`은 문구만 보여 준다.
- **#10:** 되살림 안내에 `파일은 다시 골라 주세요.`를 더하고, 설치 파일이 있을 때 웹사이트를 고르면 바로 알리는 것(6.4)을 만든다. 삭제 확인의 파일 수는 이미 있다.
- **#11, #13:** 목록 조회의 키는 `["programs", …]`로 시작해야 저장과 삭제 뒤에 다시 부른다. 목록 화면은 `OpenToAll` 아래에 두고 `useRecheckMember`를 부른다. `/my/programs`로 갈 이동은 지금 모두 `/`다.
- **#12:** Markdown `미리보기`(D-10)는 `SafeMarkdown`이 필요해 만들지 않았다. 1.1의 표에 맡을 이슈가 없으므로 #12에 넣어야 한다.

## 스펙과 다른 점, 정한 것

- 등록 응답을 잃었을 때 '내 프로그램에서 확인' 대신 `다시 누르면 하나 더 등록될 수 있습니다.`를 쓴다. 확인할 화면이 아직 없다(#13에서 바꿈).
- 최신 내용을 받지 못한 충돌에서 `다시 시도`는 저장을 다시 보낸다. 기준 시각이 이전 것이라 다시 `EDIT_CONFLICT`가 나고 그때 최신 내용을 받는다.
- 충돌 비교에서 태그의 순서와 대소문자, 서버가 정리하는 GitHub 주소의 차이는 같은 것으로 본다.
- `ConfirmDialog`의 '위험하지 않은 확인에는 주 버튼'은 쓰는 곳이 없어 만들지 않았다.
- 로그인 직후 다음 화면의 파일을 받는 동안 비어 보이지 않게 `GuestOnly`가 불러오는 중 화면을 그린다.

## 실행한 명령과 결과

| 명령 | 결과 |
|---|---|
| `npx tsc --noEmit` | 종료 코드 0 (`e2e/`, `playwright.config.ts` 포함) |
| `npx vitest run` | 파일 10개, 시험 201개 통과 (새 시험 66개) |
| `npx vite build` | 성공, 크기 경고 없음. 가장 큰 JS 317.74 kB(gzip 100.36) |
| `E2E_CHANNEL=chrome npm run test:e2e` | 3개 통과(준비, 360px, 1280px). 작업 폴더의 백엔드와 MariaDB 12.3에 실제로 연결 |

저장소에 넣지 않은 임시 Playwright 시험으로 두 너비에서 더 확인했다: 웹사이트와 앱 등록, 99자 이름과 30자 태그에서 가로 스크롤 없음, 창 두 개의 실제 충돌과 유지, 링크와 뒤로 가기의 나가기 확인, 쿠키를 지운 뒤 저장하면 로그인 화면으로 이동.

확인하지 않은 것: 실제 한글 입력기(조합 중 Enter는 이벤트로만 시험), 화면 낭독기, 200% 확대, Playwright에 딸린 Chromium(설치된 Chrome으로 실행).

## 리뷰 반영 (04_reviewer_issue-7.md)

- **Minor 2:** 알림에 `memberId`를 함께 두고, 지금 로그인한 회원과 같을 때만 보여 준다(`page-notice.ts`). 홈과 상세에 모두 적용된다.
- **Minor 3:** `storeSavedProgram`은 저장을 보낸 회원이 지금 회원과 다르면 캐시에 넣지 않는다(`session.ts`의 `isCurrentMember`). 같은 문제가 있던 늦은 삭제 응답도 새 회원의 화면을 옮기거나 알림을 남기지 않게 했다.
- **Minor 4:** 데이터베이스는 `portal_e2e_<포트>`, 로그인 정보와 결과는 `test-results/<포트>`로 나눴다. `server.py`는 포트를 먼저 차지하므로 같은 포트로 겹쳐 실행하면 데이터베이스를 지우기 전에 멈춘다. `npm run test:e2e`는 함께 쓰는 `dist/`를 다시 만들므로 동시에 실행할 때는 한 번만 빌드하고 `npx playwright test`를 쓴다(`e2e/README.md`).
- Minor 1은 백엔드 몫이라 손대지 않았다.

| 명령 | 결과 |
|---|---|
| `npx tsc --noEmit` | 종료 코드 0 |
| `npx vitest run` | 파일 10개, 시험 204개 통과 (새 시험 3개. 두 검사를 무력화하면 3개 모두 실패함을 확인) |
| `E2E_CHANNEL=chrome npm run test:e2e` | `vite build` 성공, 3개 통과 |
| `E2E_PORT` 8097과 8098로 동시에 `npx playwright test` | 각각 3개 통과 |
| 이미 쓰는 포트로 `server.py` 실행 | 종료 코드 1, 데이터베이스를 만들지 않음 |

이전 이름의 `portal_e2e`가 개발용 MariaDB에 남아 있다. 이제 쓰지 않으므로 지워도 된다.
