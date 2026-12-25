# 이슈 #3 로그인, 로그아웃, 화면 틀

- 작성일: 2026-12-25
- 브랜치: `feat/3-login` (커밋하지 않음)
- 기준: UX 스펙(approved) 1·3·4·5·9장, API 계약 2.4·2.5·3.3~3.5

## 만든 것

| 위치 (`frontend/src`) | 내용 |
|---|---|
| `features/auth/session.ts` | `GET /api/me`로 로그인 상태를 정한다. `loading`, `visitor`(401), `member`, `unknown`(연결 실패, 5xx) |
| `features/auth/guards.tsx` | `GuestOnly`(가입, 로그인), `RequireMember`(회원 화면) |
| `features/auth/next-path.ts` | 로그인 뒤 이동할 `next` 검사 |
| `features/auth/LoginForm.tsx`, `login.ts`, `pages/LoginPage.tsx` | `/login`, 승인 대기 안내, 정지, 횟수 제한과 다시 시도할 시각 |
| `components/AppShell.tsx`, `MemberNav.tsx`, `Brand.tsx`, `LoadingScreen.tsx` | 방문자 막대, 회원 사이드바(768px 이상), 위쪽 막대와 아래쪽 탭(768px 미만), 로그아웃 |
| `pages/HomePage.tsx` | 방문자, 회원, 오류 |
| `features/auth/fields.ts`, `api/field-errors.ts`, `components/SubmitButton.tsx` | 가입 양식에서 꺼내 로그인과 함께 쓰는 부분 |
| `test-utils.tsx` | 시험용 API와 화면 열기 |

#2에서 미룬 것도 넣었다: 로그인 링크, 안내 버튼 `로그인 화면으로`, 로그인한 회원을 `/signup`에서 내보내기.

## 다음 이슈에서 알아 둘 것

- 로그인한 사람이 바뀌면 `replaceSession`만 쓴다. 진행 중인 조회를 취소하고 이전 캐시를 버린다.
- 로그인한 뒤의 이동은 `GuestOnly`가 한다. 양식은 회원 정보만 바꾼다.
- 어떤 요청이든 로그인 중에 `UNAUTHENTICATED`를 받으면 `/login?next=…`로 옮기고 알린다. `GET /api/me`의 401은 공개 화면에서는 방문자로 바꾸기만 한다.
- `next`는 같은 출처의 경로만 받는다. `//`, `/\`, `/.//`, `blob:`, `/login`, `/signup`은 `/`로 보낸다. `next`를 만들 때 주소의 `#` 뒤는 넣지 않는다(재설정 토큰이 섞일 수 있음).
- 비밀번호나 토큰을 보내는 `useMutation`에는 `gcTime: 0`을 준다.

## 스펙과 다른 점, 미룬 것

없는 화면(404)으로 가는 링크는 넣지 않았다.

| UX 스펙 | 지금 | 넣을 이슈 |
|---|---|---|
| 5.2 링크 `비밀번호를 잊으셨나요?` | 없음 | #4 |
| 3.1 로그인한 회원이 `/reset-password`를 열 때의 틀, 비밀번호 변경 알림 | 없음 | #4 |
| 3.1 메뉴 `내 설정` | `홈`만 있음 | #6 (`MemberNav.tsx`의 `menu`에 추가) |
| 4장 회원 홈의 GitHub 토큰 패널 | 없음. 등록할 화면이 없어 패널 전체를 뺐다 | #6 |
| 1장 `/my/settings` 보호 | `RequireMember`는 만들고 시험했지만 쓰는 경로가 없음 | #6 |

스펙에 없어 정한 것:

- 로그인 상태를 확인하지 못했을 때(`unknown`) 위쪽 막대에는 브랜드만 둔다. 방문자로 단정하지 않기 위해서다.
- `INVALID_CREDENTIALS`, `ACCOUNT_PENDING`, `ACCOUNT_SUSPENDED`에는 오류 번호를 붙이지 않는다(5.2의 '`message`').
- 아래 안전 영역을 쓰려고 `index.html`에 `viewport-fit=cover`를 넣었다.

## 실행한 명령과 결과

| 명령 | 결과 |
|---|---|
| `npx tsc --noEmit` | 종료 코드 0 |
| `npx vitest run` | 파일 6개, 시험 92개 통과 (새 시험 51개) |
| `npx vite build` | 성공, JS 495.96 kB(gzip 155.87) |

브라우저 확인: 빌드 결과를 TRD 11장 CSP와 임시 API로 띄우고 설치된 Chrome을 Playwright로 조작했다(스크립트는 저장소에 넣지 않음).

- 360px에서 홈(방문자, 회원, 오류), 로그인, 로그인 오류 3종, 승인 대기, 404, 로그아웃 실패와 성공을 확인했다. 가로 스크롤이 없었다. 180px의 로그인과 회원 홈, 768px과 1280px의 회원 홈도 같다.
- `/login?next=//evil.example`에서 로그인하면 `/`로 갔다. 회원이 `/signup`을 열면 `/`로 갔다. 로그아웃 알림은 새로고침하면 나오지 않았다.
- CSP 위반과 외부 요청은 없었다. 콘솔에는 임시 API가 돌려준 401, 403, 429, 500 기록만 있었다.

확인하지 않은 것: 실제 백엔드와 쿠키 연결(응답 형식은 `backend/app/routers/me.py`를 읽어 맞는 것만 확인), 실제 화면 낭독기, 모바일 기기의 화면 키보드와 안전 영역.

## 참고

- 계약 변경 요청은 없다.
- `openapi-typescript`는 아직 넣지 않았다. 형식은 계약을 보고 직접 적었다.

## 리뷰 반영 (Minor 1)

다른 탭에서 로그인한 사람이 바뀐 것을 `GET /api/me`로 알게 되면(`id`가 다르거나 세션이 끝남), 새 상태를 보여 주기 전에 나머지 캐시를 버린다.

- `session.ts`: 쓰지 않는 조회는 지우고, 열려 있는 화면의 조회는 비운 뒤 새 세션으로 다시 부른다. 같은 사람이면 그대로 둔다.
- `guards.tsx`: `RequireMember` 아래의 화면은 회원 `id`가 바뀌면 새로 그려 입력하던 내용도 버린다. 공개 화면의 입력은 버리지 않는다.
- 시험 3개 추가: 사람이 바뀜, 세션이 끝남, 같은 사람.

다시 실행한 결과: `tsc --noEmit` 종료 코드 0, `vitest run` 파일 6개·시험 95개 통과, `vite build` 성공(JS 496.18 kB, gzip 155.95). 브라우저 확인은 다시 하지 않았다.
