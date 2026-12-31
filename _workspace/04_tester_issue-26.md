# 이슈 #26 웹사이트 접속 점검: 시험

- 대상: `D:\projects\VibeProgramMgmt-26`, `feat/26-site-checks`의 커밋 전 변경분. 제품 코드는 고치지 않았다.
- 시험하는 사이에 리뷰 지적의 수정으로 제품 코드가 바뀌어(마지막 `site_checks.py` 02:02:24), 그 전의 결과는 버리고 모두 다시 실행했다. 그 뒤의 수정은 '마지막 확인'에서 봤다. 다시 실행한 처음과 끝에 `backend`, `frontend`의 해시가 같았다.

## 결론

**완료 조건 11개 가운데 10개 통과, 1개(9번 인터넷 끊김)는 조건부 통과다. 고쳐야 할 결함은 남지 않았다. T-2를 받아들일지는 사용자가 정한다.**

## 마지막 확인 (`site_client.py` 03:00:33)

시험하는 처음과 끝에 `backend`, `frontend`의 해시가 같았다.

| 명령 | 결과 |
|---|---|
| `uv run ruff check`, `ruff format --check`, `uv run mypy` | 통과 |
| `uv run pytest -q` (둘로 나눔) | 1116 + 951 = 2067 passed |
| `npx playwright test site-checks` | 13 passed(준비 1개 포함) |

나머지(전체 e2e, Vitest, tsc, build, `measure_list`, 실제 10초)는 아래 02:02:24 코드의 결과다. 그 뒤 제품 코드에서 바뀐 것은 T-1의 주석과 T-3의 주소 분류뿐이라 다시 실행하지 않았다.

## 결함

| ID | 상태 | 내용 |
|---|---|---|
| T-1 | 해결 | `site_checks.py:35`의 E501 |
| T-2 | **사용자 확인** | 공인 사이트 3개 중 1개가 이미 `down`(502)이고 점검 시각이 어긋나 있으면, 인터넷이 끊긴 뒤 9분째에 나머지 2개도 `down`이 된다. 계약 6.4의 한계 1에 적혀 있으나 완료 조건 9에는 없는 예외다 |
| T-3 | 해결 | 6to4 안의 ISATAP에 담긴 사내, 링크 로컬 주소를 `PUBLIC`으로 분류했다. H `test_every_wrapper_is_opened`에 이 형식을 더했다 |
| T-4 | 해결 | T-3을 고치던 중간본이 공인 IPv4를 담은 6to4까지 `INTERNAL`로 분류했다 |

T-2의 재현: `site`, `a`를 정상으로 점검하고, `b`를 502로 3번 점검해 `down`으로 만든 뒤, DNS를 모두 실패하게 하고 1분마다 30번 점검한다.

## 완료 조건

H는 새 `tests/test_site_checks_hostile.py`, S는 `test_site_checks.py`, C는 `test_site_client.py`, E는 `e2e/site-checks.spec.ts`다.

| # | 조건 | 결과 | 근거 |
|---|---|---|---|
| 1 | 운영 중인 것만, 상태와 정지 | 통과 | S `test_off`, `test_suspended_owner_leaves_the_count`, H `test_site_turned_off_while_checking` |
| 2 | 3번 실패, 1번 성공, 응답 판단 | 통과 | S `test_down_after_three_failures...`, C `test_status`, `test_certificate`, H `test_certificate_error_becomes_down` |
| 3 | 건수와 `total`, 드러나지 않음 | 통과 | S `test_only_editors_see_the_state`, E |
| 4 | 상세의 상태, 시각, 이유와 주소 변경 | 통과 | S `test_changing_the_address...`, H `test_address_changed_there_and_back_while_checking`, E |
| 5 | 사설, 루프백, 링크 로컬, 담은 IPv6 | 통과 | C `test_classify` 등, H `test_every_wrapper_is_opened`(9형식), `test_other_spellings_get_no_request` |
| 6 | 검사한 IP로만, 리디렉션 | 통과 | H `test_name_changed_after_the_check`, `test_real_redirect_is_not_followed`, `test_real_proxy_setting_is_ignored`(실제 소켓과 함정 서버) |
| 7 | 허용 | 통과 | S `test_approv*`, `test_link_local_cannot_be_approved`, H의 허용 시험 6종, E |
| 8 | 큰 응답, 끝나지 않는 응답 | 통과 | H `test_hanging_and_endless_sites_do_not_stop_the_others`. 실제 10초로도 쟀다(아래) |
| 9 | 인터넷 끊김 | **조건부** | S `test_outage_*`, H `test_outage_with_three_public_sites`. T-2의 경우는 만족하지 않는다 |
| 10 | `updated_at`, 최근 수정순, 속도 | 통과 | S `test_checking_changes_nothing_else`, `measure_list` p95 251.2ms |
| 11 | 메일 없음, 360px, 색 없이 | 통과(낭독기는 역할과 이름만) | S `test_checking_changes_nothing_else`, E 360px, Vitest `site-checks.test.tsx` |

실제 10초: 헤더를 끝없이 보내는 사이트 3개와 TLS에 답하지 않는 사이트 2개가 각각 10.00~10.01초에 끊겼고, 함께 점검한 정상 사이트 5개는 모두 `up`이 됐다. 저장소 밖의 임시 시험이다.

## 실행한 것 (02:02:24 코드)

| 명령 | 결과 |
|---|---|
| `uv run ruff check` | 실패 1개 (T-1, 지금은 해결) |
| `uv run ruff format --check`, `uv run mypy` | 통과 |
| `uv run pytest -q` (파일을 둘로 나눔) | 1115 + 933 = 2048 passed |
| `uv run python -m tests.measure_list` | 통과, 가장 느린 p95 251.2ms |
| `npx tsc --noEmit`, `npx vite build` | 통과 |
| `npx vitest run --maxWorkers=4` | 파일 35개, 992 passed |
| `npx playwright test` (넷으로 나눔, Chrome, 포트 8126) | 44 + 91 + 111 + 49 passed(나눌 때마다 준비 1개 포함), 1 skipped(360px 전용 시험의 1280px). 목록의 293개를 모두 실행 |

전체 pytest 뒤에 새 시험 파일을 한 번 더 고쳤다(아래). 그 뒤에는 `test_site_*` 3개 파일만 다시 실행했다: 273 passed.

## 시험이 외부로 연결을 시도한 일

`test_hanging_and_endless_sites_do_not_stop_the_others`의 처음 판과 임시 시험이 `site.example`을 8.8.8.8로 둔 채 실제 소켓을 열어, 8.8.8.8의 80번 포트로 연결을 십여 번 시도했다. 임시 시험에서 잰 것은 모두 연결되지 않고 시간 초과로 끝났다. 리뷰어가 이 파일을 실행한 때도 같았을 것이다. 지금은 루프백만 열리게 고쳤고, 소켓 연결을 가로채는 확인에서 `test_site_*` 3개 파일의 외부 연결은 0건이다.

## 확인하지 못한 것

- `check.bat`은 이 worktree에 없어 실행하지 않았다. 같은 단계를 직접 실행했다.
- 실제 인터넷 끊김, 실제 외부와 사내 사이트, IPv6만 되는 사이트
- 운영 버전 MariaDB 12.3, 개발 DB의 마이그레이션 0022
- 실제 화면 낭독기와 휴대폰
