# 이슈 #18 자동 정리 영역 (화면)

- 작성일: 2026-12-26, 브랜치 `feat/18-import` (커밋하지 않음)
- 기준: 3단계 UX 스펙(approved) 1.2의 #18, 4장, 5장, 3단계 API 계약 4장, 5장, 6.3. 계약 변경 요청 없음

## 만든 것 (`frontend/`)

| 위치 | 내용 |
|---|---|
| `src/features/imports/import-job.ts` | API 형식, 시작과 조회, 2초 확인, `retry_at` 문구 |
| `src/features/imports/fill.ts` | 채울 항목과 결과 목록을 정하는 함수, 고친 항목의 표시 없애기 |
| `src/features/imports/use-import.ts` | 시작, 이어 보기(`?import`), 채우기, 초점 |
| `src/features/imports/ImportPanel.tsx`, `ImportFailure.tsx`, `NewTabLink.tsx` | 영역, 실패 안내, 등록 버튼 위의 한 줄 |
| `src/features/imports/KeepFocusInPlace.tsx` | 결과가 와도 입력 중인 칸이 화면에서 밀리지 않게 함 |
| `src/features/programs/ProgramForm.tsx` | 영역을 넣고 등록 화면의 GitHub 주소를 맨 위로 옮김. 로그인이 끝났을 때 채운 작업과 표시도 남김 |
| `src/components/Field.tsx` 등 입력 컴포넌트, `ItemsField.tsx` | `자동 작성` 배지와 `aria-describedby` |
| `src/features/settings/GithubTokenPanel.tsx`, `src/api/errors.ts` | 토큰 설명 문장 삭제, `IMPORT_IN_PROGRESS`에 오류 번호를 붙이지 않음 |
| `import-draft.test.ts`, `imports.test.tsx`, `e2e/import.spec.ts` | 새 시험 |
| `e2e/server.py`, `e2e/README.md` | 가짜 GitHub. 저장소 이름의 `missing`, `private`으로 경우를 고른다. ModelDock은 시험이 띄운다 |

요청에는 `github_url`만 넣는다. `import_job_id`(#20)와 `program_id`(#21)는 보내지 않는다.

## 스펙과 다르거나 스펙에 없어 정한 것

- 4.8의 `그 정리 보기(새 탭)` 링크는 만들지 않았다. 갈 화면(`/programs/:id/reimport`)과 다시 정리용 작업이 #21에서 생긴다. **#21에서 더해야 한다.**
- 4.5의 '남아 있는 값이 어느 작업에서 왔는지 기억하기'(G-12)는 만들지 않았다. 쓰는 곳이 #20뿐이다. **#20에서 더해야 한다.**
- 초점이 있는 입력란이 앞에서 채운 뒤 손대지 않은 값이면, 값과 배지를 그대로 두고 `이미 입력해 그대로 둔 항목`에 넣는다.
- 사용자가 입력한 항목은 초안에 값이 없어도 `이미 입력해 그대로 둔 항목`에 넣는다.
- 상태 확인이 끊김, 60초 지남은 화면에만 보이고 낭독하지 않는다. 4.4의 '단계가 바뀔 때만'을 따랐다.
- 시작 요청이 거절되면 초점을 영역 제목으로 옮기지 않고 누른 버튼에 둔다.
- 다른 작업 때문에 막힌 안내(4.8) 중에도 주소 입력란과 `자동 정리` 버튼은 쓸 수 있다.

## 리뷰·시험 반영 (2026-12-27)

- **M1**: GitHub 주소는 작업마다 그 작업을 처음 읽었을 때 한 번만 채운다(`use-import.ts`의 `addressJobId`). 로그인이 끝났을 때 이 값도 양식과 함께 남긴다. 주소를 지운 것 말고는 입력이 없는 양식도 남기도록 `ProgramForm.tsx`의 조건을 고쳤다. 이때도 돌아오면 '입력하던 내용을 되살렸습니다' 안내가 나온다.
  - 새로고침하면 양식이 비므로 `?import`의 작업 주소를 다시 채운다. 전과 같다.
- **시험의 낮음 1**: 상태 확인이 `404`면 로그인한 회원을 다시 확인한다(`import-job.ts`, `fetchProgram`과 같은 방식). `?import`에는 이전 회원의 작업 ID가 남아 새 회원에게 '찾을 수 없습니다' 안내가 나올 수 있다.
- **계약 5.1의 새 전이**(`summarizing`에서 `awaiting_consent`나 GitHub 오류의 `failed`): 화면은 지금 상태만 보고 그리므로 제품 코드는 고치지 않고 시험만 더했다.
- 더한 시험 9개. M1과 회원 확인의 7개는 고치기 전 코드에서 모두 실패한다. 새 전이의 2개는 있던 동작의 확인이다.

## 남은 것

- 화면 낭독기, 200% 확대, 실제 한글 입력기, Firefox와 Safari, 실제 휴대폰은 확인하지 않았다. 조합 중인 글자는 초점이 있는 칸을 채우지 않는 것으로 막는다.
- `INTERRUPTED`와 호출 한도의 화면은 Vitest로만 확인했다. 실제 GitHub와 ModelDock은 쓰지 않았다.

## 실행한 명령과 결과

종료 코드는 명령마다 파이프 없이 따로 받았다. E2E는 작업 폴더의 백엔드 #18 코드로 실행했다.

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `npx tsc --noEmit` | 0 | 오류 없음 |
| `npx vitest run` | 0 | 파일 22개, 시험 615개 통과 |
| `npx vite build` | 0 | |
| `E2E_PORT=8118 E2E_CHANNEL=chrome npx playwright test` | 0 | 113개 통과 (360px, 1280px). 새 전이의 시험을 더하기 전에 실행했고, 그 뒤 제품 코드는 그대로다 |
| `E2E_PORT=8118 E2E_CHANNEL=chrome npx playwright test import.spec` | 0 | 마지막에 다시 실행. 7개 통과 |
