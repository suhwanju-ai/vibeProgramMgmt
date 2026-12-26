# 이슈 #13 내 프로그램 (화면)

- 작성일: 2026-12-26, 브랜치 `feat/13-my-programs` (커밋하지 않음)
- 기준: 2단계 UX 스펙(approved) 1.1, 2, 4, 5.5, 6.6, 7.1, 9장, 2단계 API 계약 4.6, 4.7, 6. 계약 변경 요청 없음

## 만든 것 (`frontend/`)

| 위치 | 내용 |
|---|---|
| `src/pages/MyProgramsPage.tsx`, `routes.tsx` | `/my/programs`. `RequireMember` 아래. 제목과 등록 버튼 → 저장 공간 → 목록 |
| `src/features/programs/ProgramList.tsx` | `ProgramsPage.tsx`에 있던 목록을 옮겨 두 화면이 함께 쓴다. `scope`(`all`, `mine`)로 API, 주소, 빈 목록 문구가 갈린다 |
| `conditions.ts`, `program.ts` | `visibility` 조건, `GET /api/me/programs`. `/`에서는 주소의 `visibility`를 읽지 않는다 |
| `ProgramFilters.tsx`, `ProgramCard.tsx` | 내 프로그램에서만 `공개 범위` 선택과 `수정` 링크 |
| `MemberNav.tsx` | 메뉴 두 번째에 `내 프로그램` |
| `src/pages/my-programs-page.test.tsx`, `e2e/my-programs.spec.ts` | 시험 |

9.2의 저장 공간 표시는 #10의 `StorageUsage`를 그대로 쓴다. 화면을 열 때 `GET /api/me`로 새로 받는다.

## #13까지 미뤄 둔 것 (스펙 1.1)

| 스펙 | 바꾼 것 |
|---|---|
| 5.5 | 삭제한 뒤 본인 프로그램이면 `/my/programs`, 아니면 `/` |
| 6.6 | 돌아갈 화면이 없을 때 등록의 `취소`는 `/my/programs` |
| 7.1 | 등록 응답을 잃으면 `다시 누르기 전에 내 프로그램에서 확인해 주세요.`와 `내 프로그램 열기(새 탭)` |

## 스펙과 다르거나 스펙에 없어 정한 것

- **삭제 뒤 이동(5.5):** 표는 '관리자는 `/`'이지만, 관리자도 본인 프로그램을 지우면 `/my/programs`로 간다. 표의 `/`는 `is_owner`가 없을 때의 동작(G-5)이고 지금 계약에는 `is_owner`가 있다.
- 카드의 등록자 자리에서 이름만 빼고 수정한 날짜는 남겼다. `수정` 링크는 그 오른쪽에 있고 초점 순서는 이름 → 태그 → 수정이다.
- 공개 범위 선택은 상태와 분류 사이에 둔다. 순서는 등록 양식과 같이 비공개부터다.
- 1280px에서는 선택이 하나 늘어 `정렬`이 다음 줄로 내려간다. 태그 입력란을 더 좁히지 않으려고 그대로 두었다.

## 남은 것

- 메뉴의 `분류 관리`는 #14에서 더한다.
- 화면 낭독기, 200% 확대, Firefox와 Safari는 확인하지 않았다.

## 실행한 명령과 결과

| 명령 | 결과 |
|---|---|
| `npx tsc --noEmit` | 종료 코드 0 |
| `npx vitest run` | 파일 17개, 시험 462개 통과 |
| `E2E_PORT=8113 E2E_CHANNEL=chrome npm run test:e2e` | 95개 통과 (360px, 1280px). 작업 폴더의 백엔드 #13 변경과 함께 실행 |

E2E는 세 공개 범위의 본인 프로그램이 모두 나오고 남의 전체 공개 프로그램은 나오지 않는 것, 관리자에게도 본인 것만 나오는 것, 파일을 올리고 지울 때 저장 공간이 바뀌는 것, 가로 스크롤이 없는 것을 확인한다. 화면 캡처도 두 너비에서 보았다.
