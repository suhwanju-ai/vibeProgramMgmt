# 이슈 #1 프런트엔드 골격

- 작성일: 2026-12-25
- 브랜치: `feat/1-skeleton` (커밋하지 않음)
- 기준: 이슈 #1, TRD 2·4·10·11장, UX 스펙(approved), API 계약 2장

## 만든 것

| 위치 | 내용 |
|---|---|
| `frontend/package.json`, `package-lock.json` | TRD 2장 라이브러리, `engines.node >=24` |
| `frontend/vite.config.ts` | 개발 주소 `http://localhost:5173`(고정), `/api/` 프록시, 자산 내장 끔, Vitest 설정 |
| `frontend/src/index.css` | UX 스펙 2장 토큰, 직접 제공하는 글꼴 |
| `frontend/src/brand.ts` | 포털 이름. 화면과 `index.html` 제목이 함께 쓴다 |
| `frontend/src/api/` | `client.ts`(fetch 래퍼), `errors.ts`(`ApiError`, 공통 문구), `query-client.ts` |
| `frontend/src/components/` | `AppShell`, `PageHeading`, `MessageScreen`, `ErrorScreen`, 버튼 모양 |
| `frontend/src/pages/` | 임시 홈, 404, 403(연결된 경로 없음), 화면 멈춤 |
| `frontend/src/features/*`, `frontend/e2e/` | 빈 폴더(`.gitkeep`) |

## 다음 이슈와 백엔드에서 알아야 할 것

- 빌드 결과는 `frontend/dist`다. 자산은 `/assets/`, 아이콘은 `/favicon.svg`다. `/` 경로 기준으로 빌드한다.
- 개발할 때 백엔드의 `PUBLIC_ORIGIN`은 `http://localhost:5173`이어야 한다. 프록시 대상은 기본 `http://127.0.0.1:8000`이며 환경 변수 `BACKEND_URL`로 바꾼다.
- 실패한 요청은 항상 `ApiError`다. 서버 코드 외에 화면이 붙이는 코드가 두 개 있다: `NETWORK_ERROR`(연결 실패), `INVALID_RESPONSE`(계약 형식이 아닌 응답).
- 조회는 연결 실패와 5xx만 한 번 다시 시도한다. 변경 요청은 다시 보내지 않으며, 오프라인일 때 보류했다가 보내는 TanStack Query 기본 동작도 껐다.
- 경로가 바뀌면 `AppShell`이 h1로 초점을 옮긴다. 경로가 그대로인 안내 상태(신청 완료 등)의 초점 이동은 그 화면에서 처리해야 한다.

## 실행한 명령과 결과

환경: Windows 11, Node v24.12.0, npm 11.6.2. `node_modules`를 지우고 `npm ci`로 다시 설치한 뒤 실행했다.

| 명령 | 결과 |
|---|---|
| `npm ci` | 성공, 취약점 0 |
| `npx tsc --noEmit` | 종료 코드 0 |
| `npx vitest run` | 종료 코드 0, 파일 3개, 시험 18개 통과 |
| `npx vite build` | 종료 코드 0, JS 345.52 kB(gzip 108.89), CSS 90.68 kB(gzip 30.14), `dist` 전체 4.2 MB(대부분 나눠 받는 한글 글꼴) |

첫 `vitest run`은 1개 실패했다. 시험용 fetch 대역이 `DOMException`을 응답으로 다룬 시험 코드 문제였고, 고친 뒤 통과했다.

브라우저 확인(Playwright Chromium, 저장소에 넣지 않은 임시 스크립트):

- 빌드 결과를 TRD 11장 CSP로 띄워 홈(360px, 1280px)과 404(360px)를 열었다. 콘솔 메시지와 외부 요청이 없고, 가로 스크롤이 없으며, Noto Sans KR이 적용됐다.
- 개발 서버에서 `/api/health` 요청이 임시 서버로 전달되고 `Origin`이 `http://localhost:5173`으로 유지됐다. 실제 백엔드와는 연결해 보지 않았다.

## TRD, UX 스펙과 다른 점

- TRD 2장 버전은 모두 그대로 쓸 수 있었다. 바꾼 버전은 없다.
- TRD에 없는 jsdom은 29.1.1이다. 최신 31.3은 Node 24.15 이상을 요구하는데 이 PC는 24.12다. Node 26으로 바꾸면 올릴 수 있다.
- 임시 홈에 가입·로그인 버튼과 `지금은 가입과 로그인을 할 수 있습니다.`를 넣지 않았다. 해당 화면이 아직 없어 404로 가기 때문이다. #2, #3에서 더한다.
- 사이드바, 아래쪽 탭, `GET /api/me` 확인은 세션이 생기는 #3에서 더한다.
- 위쪽 막대의 배경은 UX 스펙에 없어 `surface`로 했다.

## 아직 하지 않은 것

- `SafeMarkdown`: 쓰는 화면이 2단계부터라 라이브러리만 설치했다.
- `frontend/tools/`의 `openapi-typescript`(TRD 10장): 백엔드의 OpenAPI 문서가 나온 뒤 #2에서 추가하기를 권한다.
- Playwright 설정과 e2e 시험: `@playwright/test`만 설치했다. 지금 `playwright test`를 실행하면 시험이 없어 실패한다.
- `RATE_LIMITED`의 `오후 3:20 이후…` 문구: `ApiError.retryAfterSeconds`까지만 제공한다. 양식이 생기는 #2에서 만든다.
- Node 26에서는 실행해 보지 않았다.
