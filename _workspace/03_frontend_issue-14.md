# 이슈 #14 분류 관리 (화면)

- 작성일: 2026-12-26, 브랜치 `feat/14-categories` (커밋하지 않음)
- 기준: 2단계 UX 스펙(approved) 1.1, 2, 6.1, 6.3, 10, 12장, 2단계 API 계약 3.3, 3.8, 7장. 계약 변경 요청 없음

## 만든 것 (`frontend/`)

| 위치 | 내용 |
|---|---|
| `src/pages/CategoriesPage.tsx`, `routes.tsx`, `features/auth/guards.tsx` | `/admin/categories`. 새 `RequireAdmin`이 회원에게 403 화면을 보여 준다 |
| `src/features/admin/` | 추가 양식, 목록과 행 수정, 삭제 확인, API와 입력 검사(`category-admin.ts`) |
| `src/components/MemberNav.tsx` | 관리자에게만 네 번째 메뉴 `분류 관리`. 사이드바는 앞에 구분선 |
| `src/features/programs/CategorySelect.tsx`, `category.ts` | 목록 조건의 분류 선택을 떼어 내 등록·수정 양식과 함께 쓴다 |
| `ProgramForm.tsx`, `program-form.ts`, `program.ts`, `ConflictAlert.tsx` | 양식의 `분류`(`category_id`), 충돌 비교에 분류 추가 |
| `src/pages/categories-page.test.tsx`, `programs.test.tsx`, `e2e/admin-categories.spec.ts` | 시험 |

목록의 분류 조건(#11)과 상세의 분류 표시(#12)는 이미 있어 동작을 바꾸지 않았다.

## 스펙에 없어 정한 것

- 수정에 성공하면 `생산성 분류를 저장했습니다.`, 바뀐 것이 없으면 보내지 않고 `바뀐 내용이 없습니다.`를 알린다.
- 수정이 `404`이거나 고치는 동안 다른 곳에서 지워졌을 때도 `이미 삭제된 분류입니다.`를 알리고 목록 제목으로 초점을 옮긴다.
- 삭제 응답을 잃으면 목록을 다시 받아 확인한다. 없어졌으면 `이미 삭제된 분류입니다.`, 남아 있으면 대화 상자에 오류를 보여 준다.
- 프로그램 수를 세기 전에 `GET /api/me`를 다시 확인한다. 만료된 쿠키로 조회하면 공개 프로그램만 세기 때문이다.
- 행을 저장하는 동안 다른 행의 `수정`은 동작하지 않는다.
- 지워졌거나 이름을 모르는 분류가 양식에 골라져 있으면 `알 수 없음`으로 보인다(목록 조건과 같음).

## 남은 것

- 행을 고치거나 추가할 이름을 쓰다가 다른 화면으로 가면 묻지 않고 버린다. 스펙 10장은 다른 행으로 옮길 때만 묻는다.
- 화면 낭독기, 200% 확대, Firefox와 Safari는 확인하지 않았다.

## 실행한 명령과 결과

| 명령 | 결과 |
|---|---|
| `npx tsc --noEmit` | 종료 코드 0 |
| `npx vitest run` | 파일 18개, 시험 500개 통과 |
| `npx vite build` 뒤 `E2E_PORT=8115 E2E_CHANNEL=chrome npx playwright test` | 101개 통과 (360px, 1280px). 작업 폴더의 백엔드 #14 변경과 함께 실행 |

E2E는 추가, 이름 중복, 이름과 순서 수정, 삭제를 실제 API로 하고, 회원의 비공개 프로그램이 삭제 뒤 상세에서 `분류 없음`이 되는 것을 확인한다. 회원의 403, 고르는 사이 지워진 분류, 50자 이름의 가로 스크롤도 본다.
