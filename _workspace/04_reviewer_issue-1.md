# 이슈 #1 코드 리뷰

- 작성일: 2026-12-25, 브랜치 `feat/1-skeleton` (커밋하지 않은 변경분)
- 기준: 이슈 #1, TRD 2~5·11·12.2·12.4장, API 계약 1단계
- 결과: Critical 0, Major 1, Minor 8. #1의 엔드포인트에서 지금 일어나는 심각한 문제는 없다. Major는 #3이 시작되기 전에 정해야 한다.

## Major

**[Major] `backend/app/db.py:43-67` — 한 요청이 DB 연결을 2개 잡아, 동시 요청이 많으면 연결 풀이 막힌다**

- 문제: 읽기는 `SessionDep`, 쓰기는 `run_transaction`으로 나눴다. `SessionDep`으로 조회하면 그 연결은 요청이 끝날 때까지 반납되지 않고, `run_transaction`이 두 번째 연결을 기다린다. 풀은 최대 20개(10 + 기본 추가 10), 스레드는 기본 40개다.
- 재현 조건: #3에서 로그인 확인을 `SessionDep`으로 하고 엔드포인트가 `run_transaction`을 쓰면, 그런 요청이 20개 이상 겹칠 때 서로 기다린다. 실제 `db.py`의 두 함수와 같은 크기의 풀로 시험했다(DB는 SQLite, 대기 시간은 3초로 줄임). 동시 10개와 19개는 모두 200, 30개는 16개가 500이었다. 실제 설정에서는 30초 기다린 뒤 500이 된다.
- 지금은 상태 점검만 있어 일어나지 않는다. #3~#6의 모든 변경 API가 이 방식을 따르게 되므로 먼저 정해야 한다.
- 고칠 방향: 로그인 확인은 짧은 세션을 따로 열어 바로 닫거나, `run_transaction` 전에 읽기 세션의 연결을 반납한다. 정한 규칙을 `db.py` 설명에 적는다.

## Minor

1. **`backend/app/errors.py:78-79` — 검사 함수의 `ValueError` 문구를 모두 응답에 넣는다.** 검사 함수 안에서 `int(v)`처럼 라이브러리가 던진 오류도 나간다. 재현: `{"a":"typed-value"}` → `"invalid literal for int() with base 10: 'typed-value'"`. 입력값을 되돌려 주지 않는다는 계약 2.4에 어긋난다. 비밀번호와 토큰 검사(#2, #6)에서 위험하다. 전용 예외만 그대로 보여 주고 나머지는 일반 문구로 바꾼다. 또 `ctx`에 `error`가 없는 `value_error`(예: Pydantic `EmailStr`)가 오면 `KeyError`로 500이 될 수 있다(코드로만 확인).
2. **`backend/app/config.py:79` — `COOKIE_SECURE`와 `PUBLIC_ORIGIN`의 조합을 검사하지 않는다.** 재현: `https://` 주소에 `COOKIE_SECURE=false`를 넣어도 시작된다. 운영에서 이렇게 두면 `/docs`와 `/openapi.json`이 열리고 #3의 쿠키에 `Secure`가 빠진다. 반대로 `localhost`가 아닌 `http://`에 `true`면 로그인 쿠키가 저장되지 않는다. 첫 번째 조합은 시작을 막는다.
3. **`.gitignore` — 빠진 항목이 있다.** `git check-ignore`로 확인: `prod.env`, `deploy/backup.sql`, `frontend/test-results/`, `frontend/playwright-report/`가 무시되지 않는다. DB 덤프에는 이메일과 비밀번호 해시가, Playwright 기록에는 쿠키가 들어갈 수 있다. `*.env`, `*.sql`, `*.sql.gz`, 두 폴더를 추가한다. `.env`, `.env.*`, `deploy/.env`, `data/`는 무시된다.
4. **`backend/app/spa.py:25-30` — Windows에서만 일부 주소가 500이다.** 재현: `/a%3Cb`, `/a%7Cb`, 5,000자 경로. `OSError(22)`를 처리하지 않는다. 운영(Linux)에서는 해당하지 않는 것으로 보이나 실행해 보지 않았다. `OSError`도 `index.html`로 넘기면 된다.
5. **`backend/app/errors.py:15` — `ErrorCode`에 `@unique`가 없다.** 값이 (상태, 문구)라서 나중에 상태와 문구가 같은 코드를 더하면 조용히 별칭이 되어 응답의 `code`가 다른 이름으로 나간다. 지금은 겹치는 값이 없다.
6. **`frontend/src/api/client.ts:5` — zod가 CSP 위반 기록을 남길 수 있다.** zod 4.6은 객체를 처음 검사할 때 `new Function`을 시도한다(`zod/v4/core/util.js:219-229`). 첫 API 오류 응답이나 첫 양식 검사 때 콘솔에 기록이 남을 수 있고 기능은 정상이다. 구현 보고서의 "콘솔 메시지 없음"은 API를 부르지 않는 화면에서 확인한 것이다. `z.config({ jitless: true })`를 시작할 때 호출한다. 브라우저에서 재현하지는 않았다.
7. **`backend/app/models.py:173` — `Program.updated_at`만 `onupdate`가 없다.** `GithubToken`, `Setting`에는 있다. #7에서 직접 갱신하지 않으면 목록 순서와 `EDIT_CONFLICT` 판단이 틀린다. 일부러 뺀 것이면 이유를 주석으로 남긴다.
8. **HSTS와 DB TLS의 담당이 정해지지 않았다.** TRD 11장은 운영에서 HSTS를 요구하는데 앱에는 없다(구현 보고서에도 적혀 있음). TRD 12.1은 네트워크를 거치는 DB에 TLS를 요구하지만 12.2에 설정할 변수가 없다. #23에 적어 둔다.

## 확인한 것

| 항목 | 방법과 결과 |
|---|---|
| 스키마 | TRD 5.2와 마이그레이션의 `CREATE TABLE`을 스크립트로 비교(주석과 공백 제외). 12개 테이블의 열, 제약, 색인, 정렬 규칙, 가상 열이 모두 같음. 모든 테이블에 엔진과 정렬 규칙을 명시함 |
| 모델 | 마이그레이션과 눈으로 대조. CHECK와 내림차순 색인은 마이그레이션에만 있으며 모델 파일에 이유가 적혀 있음 |
| DB 연결 | TRD 5.1의 시간대, 엄격 모드, `READ COMMITTED`, 풀 값, 1205·1213 2회 재시도와 같음 |
| 환경 변수 | TRD 12.2의 모든 이름과 기본값이 같음. 필수 값과 형식을 검사하고, 오류에 입력값을 숨기도록 설정됨 |
| 경로 탈출 | `..`, `%2e%2e`, `%2f`, `%5c`, 이름이 비슷한 옆 폴더, 드라이브 경로, 절대 경로, 널 문자를 보냄. 바깥 파일이 나온 경우 없음 |
| 로그 | 쿼리, 본문, 쿠키, 헤더, 예외 문구를 남기지 않음. DB 오류의 매개변수도 숨김 |
| CSP, `/docs` | TRD 11장 문구와 같음. `COOKIE_SECURE=true`면 문서가 꺼짐 |
| API와 화면 타입 | `errors.py`의 응답과 `client.ts`의 `errorEnvelope`, 계약 2.4를 함께 읽음. 일치함 |
| 정적 검사 | `uv lock --check`, `ruff check`, `ruff format --check`, `mypy`, `tsc --noEmit` 통과. `vitest run` 18개 통과 |

## 미확인

- `pytest`, 마이그레이션 적용, 상태 점검의 실제 동작: 컨테이너가 필요해 실행하지 않았다. tester 결과를 따른다.
- Linux와 Docker 이미지, Python 이미지 안에서의 동작
- 잠금 파일은 있으나 아직 커밋되지 않았다(완료 조건 1).
