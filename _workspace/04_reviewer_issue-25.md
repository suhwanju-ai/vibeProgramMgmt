# 이슈 #25 리뷰: TRD 11장 위협 표 점검

- 대상: 저장소 전체, `main`의 병합 커밋 `4ea4c9b`와 같은 코드. 변경분 리뷰가 아니다.
- 결과: **Critical 0, Major 0, Minor 3.** 위협 표 7행은 모두 충족. 그 밖의 요구 3개는 구현을 찾았으나, CSP와 HSTS는 시험이 부족해 '부분'이다.
- **외부에 공개하기 전에 정할 것 1개:** 동시 올리기 제한(m1). Q-3의 답에 달려 있다.
- 방법: 코드와 시험을 읽었다. pytest와 E2E는 실행하지 않았다. 아래의 백엔드 시험은 '있고, 그 내용을 확인한다'는 뜻이며 **이번에 통과를 확인한 것이 아니다.** 통과 여부는 tester의 결과를 본다.

## 1. 위협 표

줄 번호의 기준 폴더: `access.py`, `services/`, `routers/` 등은 `backend/app/`, `test_*.py`는 `backend/tests/`, `*.tsx`와 `*.ts`는 `frontend/src/`.

### 1행. 다른 회원의 비공개 정보 열람: 충족

| 필요한 방어 | 구현 | 시험 |
|---|---|---|
| 6.5의 조건 하나로 판단 | `access.py:77-88`(`visible_to`). 목록과 개수 `services/programs.py:83,107`, 겹치는 주소 `:328-350`, 상세 `access.py:104-114`, 파일 `:145-154`가 모두 이 조건을 쓴다 | `test_program_access.py:117`(상세, 목록 조건, 개수), `test_files.py:139`, `test_duplicate_url.py:78,104,136` |
| 볼 수 없으면 404 | `access.py:104-127`. 볼 수 없으면 404, 볼 수 있지만 고칠 수 없으면 403 | `test_program_access.py:121-134`가 없는 ID의 응답과 같은지 비교. `:161`, `:270` |
| 자동 정리 작업은 본인만 | `access.py:178-191`. 관리자에게도 404 | `test_imports.py:1036`, `test_private_source.py:369` |
| 권한 표 전체를 자동 시험 | 읽기 7행, 쓰기 7행 | `test_program_access.py:193`이 빠진 행이 없는지 확인 |

- 정지된 소유자라는 사실은 관리자에게만 보인다(`access.py:96-101`, 시험 `test_program_access.py:291,328`).
- 분류 목록에는 프로그램 수를 넣지 않아 비공개 프로그램이 드러나지 않는다(`routers/categories.py:15-16`).
- 화면: 로그인한 사람이 바뀌면 이전 사람의 캐시를 버린다(`features/auth/session.ts:80-84,111-117`).

### 2행. README와 모델 출력의 스크립트: 충족

| 필요한 방어 | 구현 | 시험 |
|---|---|---|
| `SafeMarkdown` | `components/SafeMarkdown.tsx:9-21`(허용 목록), `:48-64`(링크), `:110-121`(HTML 버림, 한도를 넘으면 원문). 주소는 `external-url.ts:1-12`, 서버는 `inputs.py:175-191` | `SafeMarkdown.test.tsx:12-96`: 태그 7가지, 나쁜 링크 19가지, 이미지 5가지. **실행해서 통과** |
| CSP | `spa.py:10-13,32-34` | 3절 참고 |

- `dangerouslySetInnerHTML`, `innerHTML`, `eval`은 `frontend/src`에 없다.
- 빌드된 `frontend/dist/index.html`에 인라인 스크립트가 없어 CSP와 맞는다.

### 3행. README의 지시로 모델을 속임: 충족

| 필요한 방어 | 구현 | 시험 |
|---|---|---|
| 자료 구분 | `services/draft.py:32-43,349-365`. 호출마다 새 임의값으로 자료를 감싼다 | `test_draft.py:165`: README, 설명, 태그, 경로, 의존성 파일로 구분을 닫으려는 시도 |
| 도구 없음 | `services/modeldock.py:63-69`. 요청 본문에 `tools`가 없다 | 본문에 `tools`가 없는지 직접 확인하는 시험은 찾지 못함(코드로 확인) |
| 정해진 형식만 저장 | `draft.py:211-226,276-287` | `test_draft.py:228,242,462` |
| 사용자가 확인 후 저장 | `services/importer.py:375-382`는 초안만 저장하고 `programs`를 바꾸지 않는다. 화면은 양식만 채우거나(`features/imports/fill.ts:66-109`) 고른 항목만 적용한다(`Comparison.tsx:270-293`) | `features/imports/`의 시험. **실행해서 통과** |

모델이 속아 틀린 글을 쓰는 것 자체는 막을 수 없다. 저장 전에 사람이 확인하는 것이 마지막 방어다.

### 4행. SSRF: 충족

| 필요한 방어 | 구현 | 시험 |
|---|---|---|
| GitHub 주소를 새로 조립 | `services/github.py:104-124`(소유자와 이름만 꺼냄), `:169-178`(경로 인코딩), `:346-379`(정해진 주소, 프록시 환경 변수 무시, 다른 호스트로의 이동 거부) | `test_github.py:104,147,274,299,530`(나쁜 `Location` 16가지) |
| ModelDock 주소는 관리자만 | `routers/integrations.py:132-170`(모두 `CurrentAdmin`) | `test_integrations.py:681` |

- 관리자가 넣어도 링크 로컬 주소(`169.254.169.254`와 숫자·IPv6 표기)는 거부하고, http는 내부 주소에만 허용한다(`inputs.py:372-421`, 시험 `test_integrations.py:323,343`). 이동 응답은 따라가지 않는다(`modeldock.py:92-93`).
- ModelDock이 내부망에 있을 수 있어 관리자는 내부 주소를 넣을 수 있다. TRD가 정한 범위다.

### 5행. 비공개 코드 유출: 충족

| 필요한 방어 | 구현 | 시험 |
|---|---|---|
| 본인 토큰만 사용 | `services/github_tokens.py:39-53` | `test_private_source.py:224`, `test_imports.py:334`, E2E `private-source.spec.ts:261` |
| 전송 전 동의 | `services/importer.py:338-382`. 동의가 없으면 내용을 읽기 전에 멈추고, 읽는 사이 비공개로 바뀌었는지도 본다. 다시 시도할 때는 `:384-394` | `test_imports.py:230,239,251,270`, `test_private_source.py:61,96,136`, E2E `:193,222,238` |
| 공개 범위 확인 | `services/programs.py:272-302`. 비공개 출처 표시는 지워지지 않는다(`:206-208`) | `test_private_source.py:302,387,435,468`, E2E `:350,387,455` |
| 원문을 저장하지 않음 | `importer.py:396-412`는 결과만 기록. `github.py:69-101`은 원문을 `repr`에서 뺌 | `test_imports.py:726`(작업 행과 로그에 README가 없음) |

### 6행. 키와 토큰 유출: 충족

| 필요한 방어 | 구현 | 시험 |
|---|---|---|
| 암호화 저장 | `security.py:97-129`, `github_tokens.py:16-30`, `services/settings.py:152-161` | `test_github_token.py:89,119,279`, `test_integrations.py:122` |
| 응답에 끝 4자리만 | `routers/me.py:35-38`, `routers/integrations.py:51-54`. 짧은 키는 끝자리도 숨긴다(`settings.py:38`) | `test_integrations.py:393,698`, `test_github_token.py:320` |
| 로그 제외 | `logs.py:16-39,76-79`(정한 항목만, 예외는 종류와 위치만), `errors.py:113-145`, `config.py:89`, `db.py:36`, `main.py:73-82`(쿼리 문자열 제외) | `test_github_token.py:320`, `test_integrations.py:698`, `test_imports.py:726`, `test_app.py:170,252,265,342`, `test_config.py:91,177` |

- 저장된 ModelDock 키는 주소를 바꾸면 새 주소로 보내지 않는다(`settings.py:52-63`, 시험 `test_integrations.py:377,400`).
- Git 전체 기록에서 GitHub 토큰, `sk-` 키, AWS 키, 개인 키 형식을 찾았고 나온 것이 없다. 환경 파일은 `.env.example`만 커밋됐다.
- 설치 스크립트: 비밀 값은 표준 입력이나 환경 변수로 넘겨 명령줄에 나오지 않는다(`deploy/windows/common.ps1:65-74,402`). `portal.env`는 앱 계정과 관리자만 읽고 Caddy는 비밀 값이 없는 `caddy.env`만 받는다(`:163-187,321-324`).

### 7행. 악성 파일: 충족

| 필요한 방어 | 구현 | 시험 |
|---|---|---|
| 형식 검사 | `services/storage.py:23,38-53,159-176`(확장자와 파일 앞부분) | `test_files.py:443,480` |
| 이미지 다시 저장 | `storage.py:178-265`. WebP로 새로 만들고, 픽셀 수와 구조를 먼저 검사 | `test_files.py:266,281,492,671,681,738` |
| 설치 파일은 다운로드만 | `routers/files.py:94-106`. `octet-stream`, `attachment`, `nosniff` | `test_files.py:1022,1036,1045` |

- 저장 이름은 서버가 만든 UUID다(`services/files.py:113`, 시험 `test_files.py:514,529`).
- 설치 파일의 악성 코드는 검사하지 않는다. 화면이 그 사실, 등록자, SHA-256을 보여 준다(`ProgramDownloads.tsx:60-66,98-100`). TRD 9.1이 정한 범위다.

## 2. 그 밖의 요구

| 요구 | 구현 | 시험 | 판정 |
|---|---|---|---|
| HTML에 정해진 CSP | `backend/app/spa.py:10-13`. TRD의 문자열과 똑같은지 코드로 비교해 확인 | `test_app.py:296`은 앞부분만 확인 | **부분** (구현 충족, 시험 부족: m2) |
| 운영에서 HSTS | `deploy/windows/Caddyfile:19`, 기본 1년 `common.ps1:302` | 자동 시험 없음. `04_tester_issue-23.md:180`에 실제 Caddy의 수동 확인 기록 | **부분** (구현 충족, 시험 부족: m3) |
| 운영에서 `/docs`, `/openapi.json` 끔 | `backend/app/main.py:151-159`. `serve.py:21`이 `COOKIE_SECURE=true`로 고정하고 `config.py:117-130`이 https와 `false`의 조합을 막음 | `test_app.py:333`, `test_serve.py:11`, `test_config.py:99` | **충족** |

## 3. 지적

**[Minor] m1. `backend/app/services/files.py:97-98`, `README.md:12`: 한 회원이 동시에 올리는 수에 제한이 없고, 그 위험이 운영 안내에 없다.**
- 재현 조건: 승인된 회원이 자기 프로그램에 500MB에 조금 못 미치는 설치 파일을 동시에 100개 보낸다. 용량은 저장할 때만 확정하고(`files.py:125`), 받는 중인 `tmp/` 파일은 세지 않는다. 남은 용량이 500MB 이상이면 모두 사전 검사를 통과하므로 용량 한도 2GB와 관계없이 약 50GB를 잠시 쓸 수 있다. `Content-Length` 없이 보내면 사전 용량 검사도 건너뛴다(`:97`).
- 영향: 디스크가 차면 같은 드라이브의 MariaDB와 로그도 쓰지 못한다. 정보는 새지 않는다. 코드로 따져 본 것이며 실제로 채워 보지는 않았다.
- 등급의 이유: 계약의 K-28, K-50, P-Q에 적힌 알려진 위험이다. P-Q의 권장값은 '내부 전용이면 그대로 두고 위험을 적는다, **외부에 공개하면 그 전에 제한한다**'이다. K-50은 다시 판단할 때를 #25로 정했다. 그런데 Q-3의 답이 없고 `README.md`에는 위험이 적혀 있지 않다.
- 고칠 방향: 지금은 README의 디스크 공간 항목에 위험을 적는다. 외부에 공개하기로 하면 **그때는 Major로 보고** 회원당 동시 올리기 제한을 별도 이슈로 먼저 처리한다.

**[Minor] m2. `backend/tests/test_app.py:296`: CSP가 약해져도 시험이 통과한다.**
- 재현 조건: `spa.py:11-12`에서 `frame-ancestors 'none'`이나 `object-src 'none'`을 지운다. 시험은 `default-src 'self';`로 시작하는지만 보므로 통과한다. `backend/tests`와 `frontend/e2e`에 CSP를 보는 다른 시험은 없다.
- 고칠 방향: TRD의 문자열 전체와 같은지 비교한다.

**[Minor] m3. `deploy/windows/Caddyfile:19`: HSTS가 빠져도 알려 주는 자동 시험이 없다.**
- 재현 조건: 이 줄을 지운다. `backend/tests`에는 `Strict-Transport-Security`를 확인하는 곳이 없고 `test_deploy_scripts.py`도 보지 않는다.
- 고칠 방향: P-R이 정한 '실제 Caddy에서 짧게 한 번 더 확인'에 HSTS와 CSP 헤더를 넣거나, `Caddyfile`에 그 줄이 있는지 확인하는 시험을 더한다.

## 4. 결함으로 세지 않은 것

- 서버에 로그인할 수 있는 다른 사용자는 `127.0.0.1`의 앱에 직접 접속해 `X-Forwarded-For`를 속이고 횟수 제한을 피할 수 있다. README가 서버에 일반 사용자 계정을 두지 말라고 안내한다. 밖에서 온 값은 Caddy가 버린다(`Caddyfile:2-3`).
- `nosniff`는 파일 응답에만 붙고 화면과 JSON에는 없다. TRD 9.2는 파일 응답에만 요구한다.

## 5. 미확인

- **실제 서비스로 설치한 서버에서의 동작.** 폴더 권한, `NT SERVICE` 계정, 특권 제거, 방화벽은 스크립트만 읽었다. #23과 #24의 보고서에도 관리자 권한으로 끝까지 실행한 기록이 없다. 6행의 '충족'은 앱과 스크립트의 코드 기준이다.
- 백엔드 시험과 E2E의 이번 통과 여부(tester가 확인).
- 사용하는 라이브러리의 알려진 취약점. 버전만 보았고 취약점 목록과 대조하지 않았다.
- 공개 인증서를 쓸 때의 HTTPS와 HSTS.

## 6. 실행한 확인

| 확인 | 결과 |
|---|---|
| Vitest: `SafeMarkdown.test.tsx`, `features/imports`, `features/auth` | 파일 8개, 시험 255개 통과 |
| `spa.py`의 CSP와 TRD 11장의 문자열 비교 | 같음 |
| `parse_github_url`에 비슷한 호스트, `@`, 내부 IP, `..` 등 나쁜 주소 6개 | 모두 거부. 정상 주소 1개는 통과 |
| Git 전체 기록의 비밀 값 형식 검색 | 없음 |
| `frontend/src`의 위험한 HTML 삽입 검색 | 없음 |

DB(3399, 3306), 서비스, WinSW, 관리자 권한은 쓰지 않았다. 이 보고서 말고는 고친 파일이 없다.
