# 이슈 #25 시험 결과

- 작성일: 2026-12-29, 브랜치 `feat/25-final-check` (커밋 전 작업 파일)
- 환경: Windows 11, Ryzen 7 6800H, 메모리 16GB, 개발용 MariaDB 12.1.2(3399), 설치된 Chrome
- 제품 코드는 고치지 않음

## 결론

맡은 완료 조건 3개는 통과. 새 결함은 없다. K-28은 실제로 재현되는 위험이며, **외부에 공개한다면 그 전에 고쳐야 한다.**

| 완료 조건 | 결과 | 근거 |
|---|:---:|---|
| 자동 정리 시나리오 11개 | 통과(대역) | 1절. 실제 GitHub와 ModelDock은 부르지 않음 |
| 360px, 1280px 전체 흐름 | 통과 | 2절. Playwright 211개 |
| 프로그램 500개, 95%가 1초 안 | 통과 | 3절. 가장 느린 조합의 p95 98.9ms |
| TRD 11장 위협 점검 | 판정하지 않음 | reviewer 담당(`04_reviewer_issue-25.md`) |

## 1. 자동 정리 시나리오 (PRD 12장)

`I`=`test_imports.py`, `G`=`test_github.py`, `D`=`test_draft.py`, `P`=`test_private_source.py`, `R`=`test_reimport.py`, **`S`=`test_import_scenarios.py`(새로 만듦)**. 모두 이번에 실행해 통과했다.

| # | 상황 | 백엔드 시험 | 화면 시험 (`frontend/e2e`) |
|---|---|---|---|
| 1 | README가 있는 공개 저장소 | `I::test_public_repository` | `import` |
| 2 | README나 릴리스가 없음 | **`S::test_repository_without_readme_and_release`**, `G::test_missing_optional_information`, `D::test_empty_repository` | `stage3-scenarios` |
| 3 | 없는 저장소, 권한 없음 | `G::test_unreadable_repository`, `I::test_failed_job_can_be_started_again` | `import` |
| 4 | GitHub 외 주소 | `G::test_other_address_makes_no_request`, `I::test_start_errors` | `import` |
| 5 | GitHub 호출 한도 초과 | `I::test_rate_limit_keeps_retry_at`, `G::test_rate_limit` | `stage3-scenarios` |
| 6 | 비공개, 동의하지 않음 | `I::test_private_repository_waits_for_consent`, `I::test_repository_made_private_while_reading` | `private-source` |
| 7 | ModelDock 중단, 시간 초과, 잘못된 JSON | `I::test_every_modeldock_failure_can_be_registered_by_hand` | `stage3-scenarios`, `import-limits` |
| 8 | 모델을 속이는 README, 스크립트 | **`S::test_readme_that_tricks_the_model`**, `D::test_material_cannot_close_the_tag` | `stage3-scenarios` |
| 9 | 다른 회원의 비공개 저장소 | `P::test_other_members_token_is_never_used` | `private-source` |
| 10 | 하루 횟수를 다 씀 | `I::test_default_limit_is_20`, `I::test_parallel_starts_never_exceed_the_limit` | `import` |
| 11 | 다시 정리 후 일부만 선택 | `R::test_only_chosen_items_change` | `reimport`, `reimport-check` |

2번과 8번은 요청부터 저장까지 이어서 보는 백엔드 시험이 없어 더했다. 8번은 요청 본문에 `tools`가 없는 것도 확인한다(reviewer가 시험을 찾지 못한 항목).

**대역으로 알 수 없는 것**
- 실제 GitHub의 응답 형식과 호출 한도, 실제 토큰의 권한과 SSO
- 실제 ModelDock의 속도와 요약 품질
- 실제 모델이 속는지. 시험은 속은 답이 와도 정해진 항목 안에만 담기는 것까지 본다.

## 2. 전체 흐름

새 시험 `frontend/e2e/full-flow.spec.ts`. 너비마다 약 22초이며, 조작은 모두 화면에서 하고 앞 단계의 결과를 다음 단계가 쓴다.

1. 가입, 승인 전 로그인 거부, 관리자 승인, 분류 추가, ModelDock 연결 시험과 저장
2. 로그인, GitHub 토큰 등록, 비공개 저장소 정리(동의 전에는 모델 요청 0), 초안을 고쳐 아이콘·스크린샷·설치 파일과 함께 등록
3. 비공개일 때 방문자에게 404, 전체 공개로 바꿀 때 확인, 방문자의 검색·필터·상세·내려받기(내용 일치)
4. 다시 정리해 한 항목만 적용(나머지 값은 그대로), 웹사이트와 앱을 직접 등록
5. 비밀번호 재설정 링크, 정지와 해제, 관리자의 수정과 삭제, 분류 삭제 뒤 '분류 없음'
6. 회원의 삭제(사용 용량 0), 로그아웃

주요 화면마다 가로 넘침이 없는지, 끝에서 스크립트 오류와 CSP 위반이 없는지 확인한다.

**HTTPS 확인(P-R):** 같은 흐름을 실제 Caddy 2.11.9(SHA-256 확인) 뒤에서 두 너비로 한 번 더 실행해 통과. 파일 올리기와 내려받기 포함.
- 쿠키: `__Host-session`, `HttpOnly`, `Secure`, `Path=/`, `SameSite=lax`
- HSTS `max-age=31536000`, CSP는 TRD의 문자열과 같음, `/docs`와 `/openapi.json`은 화면만 나옴
- 운영과 다른 점: 앱은 `app.serve`가 아니라 E2E 서버를 `COOKIE_SECURE=true`로 띄움(가짜 GitHub가 필요함). Caddy는 `127.0.0.1`에만 묶고 HTTP 이동을 끔. 인증서는 Caddy 내부 발급이며 검사를 건너뜀
- 임시 설정으로 한 번 한 확인이라 저장소에 남는 자동 시험은 아니다. reviewer의 m2(CSP 시험), m3(HSTS 시험)은 그대로 남아 있다.

## 3. 성능

`backend/tests/measure_list.py`. 일반 pytest에는 들어가지 않는다. 실행법은 `backend/README.md`에 적었다.

- 자료: 프로그램 500개, 회원 31명, 분류 8개, 태그 40개, 아이콘과 스크린샷 기록
- 서버: 운영 시작 명령(`app.serve`)과 실제 HTTP. DB와 요청하는 쪽이 모두 같은 PC
- 요청: 목록, 쪽, 100개씩, 이름순, 분류, 종류와 상태, 태그, 한국어 검색, 조건 섞기, 내 프로그램 검색. 방문자·회원·관리자로 47조합, 조합마다 100번(방문자는 내 프로그램 제외)

| 조건 | 요청 | p50 | p95 | 최대 | 가장 느린 조합의 p95 |
|---|---:|---:|---:|---:|---:|
| 한 번에 1개 | 4,700 | 10.1ms | 15.8ms | 88.2ms | 22.4ms |
| 동시에 10개 | 4,700 | 60.9ms | 77.6ms | 169.2ms | 98.9ms |
| Caddy HTTPS, 1개 | 4,700 | 10.9ms | 16.8ms | 2,072.8ms | 22.8ms |
| Caddy HTTPS, 10개 | 4,700 | 61.6ms | 77.9ms | 2,217.5ms | 87.3ms |

- Caddy의 최대 2초는 서버의 시간이 아니라 시험 환경 때문으로 본다. Caddy를 `127.0.0.1`에만 묶어 `localhost`가 IPv6를 먼저 시도하다 실패한다. Caddy 없이 같은 조건의 연결만 재도 2,029~2,055ms였다(`127.0.0.1`은 0~1ms).
- 기준을 1ms로 낮추면 종료 코드 1로 실패하는 것을 확인했다.
- 재지 않은 것: 실제 서버 사양, 사내망의 지연, 운영 버전 MariaDB 12.3.4, 화면이 그려지는 시간.

## 4. K-28: 동시에 많이 올리기

**재현됨. 계약에 적힌 알려진 위험이라 실패하는 시험은 넣지 않았다.**

- 방법: 파일 한도 20MB, 회원 용량 100MB로 `app.serve`를 띄우고, 한 회원이 20MB 설치 파일 40개를 동시에 보내며 마지막 1바이트를 남겨 둠
- 결과: `tmp/`에 파일 40개, **763MB(용량 한도의 7.6배)**. 그동안 화면의 사용 용량은 0. 100초 동안 서버가 끊지 않음
- 마지막 바이트를 보내면 5개만 저장(정확히 100MB), 35개는 `QUOTA_EXCEEDED`, `tmp/`는 0. 최종 용량 한도는 지켜진다.
- 그동안 상태 확인은 200, 목록 요청은 58ms로 정상
- 기본값(파일 500MB, 용량 2GB)이면 같은 방식의 40개로 약 20GB다(계산). 디스크를 실제로 채워 보지는 않았다.

| 상황 | 심각도 | 할 일 |
|---|---|---|
| 내부 전용 | Minor | 운영 README의 디스크 항목에 위험을 적는다. 지금은 없음 |
| 외부 공개 | Major | 공개 전에 회원당 동시 올리기 수와 올리는 시간을 제한하는 이슈를 처리한다 |

## 5. 실행한 명령

| 명령 | 결과 |
|---|---|
| `uv run --frozen pytest -q` | 1,431개 통과, 254초 (새 시험을 넣기 전 1,429개 통과, 232초) |
| `ruff check`, `ruff format --check`, `mypy` | 통과 |
| `npx tsc --noEmit` | 통과 |
| `npx vitest run` | 파일 27개, 시험 744개 통과 |
| `npx vite build` 뒤 `E2E_CHANNEL=chrome npx playwright test` | 211개 통과, 13.3분 |
| `python -m tests.measure_list` | 종료 코드 0 |

`full-flow.spec.ts`는 처음 두 번 실패했다. 원인은 모두 시험 코드였다(이름이 겹치는 입력란, 설정을 되돌리는 요청의 빠진 항목, 화면이 바뀌기 전의 조작).

## 6. 남은 일과 확인하지 못한 것

- **P-S:** 실제 ModelDock과 실제 저장소 5개 이상의 품질 확인 기록이 없다. Q-4의 답과 관리자가 넣는 키가 필요하다. #25의 완료 조건은 아니다.
- **Q-3(외부 공개 여부):** 답에 따라 K-28의 처리가 달라진다.
- 서비스로 설치한 실제 서버에서의 흐름, 다른 브라우저, 실제 휴대전화는 확인하지 않았다.

## 7. 바꾼 파일과 정리

- 새 파일: `backend/tests/test_import_scenarios.py`, `backend/tests/measure_list.py`, `frontend/e2e/full-flow.spec.ts`
- 고친 파일: `backend/README.md`(성능 측정 방법 추가)
- 지운 것: 임시 폴더 `D:\portal-t25-tmp`(Caddy 포함), DB `portal_e2e_8125`·`portal_e2e_8126`, `frontend/test-results/8125`·`8126`. 측정용 DB는 스크립트가 지웠다.
- 개발 DB(3399)는 켜 두었고 3306은 건드리지 않았다. `frontend/dist`는 새로 빌드한 상태다.
