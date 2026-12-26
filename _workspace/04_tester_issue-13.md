# 이슈 #13 시험: 내 프로그램

- 작성일: 2026-12-26, 브랜치 `feat/13-my-programs`(커밋하지 않은 변경)
- 결론: **완료 조건 통과. 찾은 결함 없음.**

## 완료 조건

| 완료 조건 | 판정 | 근거 |
|---|---|---|
| `/my/programs`에 본인 것이 공개 범위와 관계없이 나온다 | 통과 | 화면(실제 백엔드, 360px과 1280px): `내 프로그램에 본인 것만 공개 범위와 관계없이 모인다`. 비공개, 회원 공개, 전체 공개 3개가 모두 나오고 남의 전체 공개는 나오지 않는다. 관리자도 본인 것만 나온다 |
| | | API(MariaDB): `test_only_my_programs_in_every_visibility` 등 `test_my_programs.py` 16개. 방문자, 틀린 쿠키, 정지된 회원은 `401` |

## API와 화면의 경계

계약 3.2, 4.7과 `ProgramItem`(백엔드), `program.ts`(화면)를 함께 읽었다. 항목 12개와 `items`, `total`, `page`, `size`의 이름, 형식, `null` 여부가 같다. 화면이 보내는 쿼리(`q`, `type`, `status`, `visibility`, `category_id`, `tag`, `sort`, `page`)도 모두 서버가 받는 이름과 값이고 `owner_id`는 보내지 않는다.

## 더한 시험

이전 회원의 목록이 캐시에서 새는 경우다. 셋 다 지금 코드에서 통과한다.

| 시험 | 확인 | 일부러 망가뜨렸을 때 |
|---|---|---|
| `my-programs-page.test.tsx` `끝난 뒤 다른 회원이 로그인하면…` | 세션이 끝나고 다른 회원이 로그인한 뒤, 새 목록이 오지 않은 동안에도 이전 카드가 나오지 않음 | 캐시를 지우는 두 곳(`replaceSession`, `GET /api/me` 재확인)을 모두 빼면 실패. 한 곳만 빼면 다른 곳이 막아 통과 |
| `my-programs-page.test.tsx` `조건을 바꾸는 사이 회원이 바뀌면…` | 새 조건의 목록을 기다리며 보여 주던 이전 카드가 사라짐 | `RequireMember`의 `key`를 빼면 실패 |
| `e2e/my-programs.spec.ts` `다른 탭에서 회원이 바뀌면…` | 쿠키를 함께 쓰는 다른 로그인 뒤 정렬 변경과 뒤로 가기에서 새 회원의 것만 나옴 | 확인하지 않음 |

망가뜨린 코드는 저장소 밖의 복사본에서만 썼다.

## 실행한 명령

| 명령 | 결과 |
|---|---|
| `uv run --frozen pytest -q` (`backend/`, MariaDB) | 765 passed |
| `npx tsc --noEmit` | 종료 코드 0 |
| `npx vitest run` | 파일 17개, 시험 464개 통과 |
| 복사본에서 `npx vite build` 뒤 `E2E_PORT=8131 E2E_CHANNEL=chrome npx playwright test` | 97개 통과 |

E2E에 쓴 복사본의 `frontend/src`, `frontend/e2e`, `backend/app`, `backend/tests`가 끝난 뒤의 작업 폴더와 같은 것을 확인했다.

## 확인하지 못한 것

- 화면 낭독기, 200% 확대, 실제 휴대폰, Firefox와 Safari
- 저장 공간 90%와 100% 표시는 `files.test.tsx`의 기존 Vitest로만 확인했다
