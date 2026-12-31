# 이슈 #26 웹사이트 접속 점검과 장애 알림 (백엔드)

기준: `01_backend_api-contract_s6.md` 6~9장, TRD 8.6. 브랜치 `feat/26-site-checks`, 커밋하지 않음.

## 구현

- 마이그레이션 `0022`(`program_site_checks`). 사용자의 개발 DB에는 적용하지 않았다.
- `app/services/site_client.py`: 주소 분류, 이름 찾기, 검사한 IP로 보내는 요청. SSRF 방어는 모두 여기에 있다.
- `app/services/site_checks.py`: 상태 계산, 허용과 취소, 점검(`SiteChecker`). #30의 `background.py`에 넣었다.
- `app/services/alerts.py`: `site_down`, `site_blocked`, `down_sites`.
- `app/access.py`: `can_approve_site`, `ApprovableProgramId`(401, 403, 404 순서).
- API: 상세의 `site_check`, 목록의 `alerts.site_down`, `attention=site_down|site_blocked`, `/api/me/alerts`의 `down_sites`, `PUT`/`DELETE /api/programs/{id}/site-check/approval`.
- `frontend/e2e/server.py`: 가짜 DNS와 사이트, `POST /__site_check`.

## 계약에서 바꾼 것 (계약 파일을 먼저 고침)

- 6.4 인터넷 끊김. 원래 규칙(한 차례의 공인 사이트가 3개 이상이고 모두 연결되지 않으면 버림)은 두 경우에 틀렸다. 정말 멈춘 사이트 3개가 2분 간격으로 자기들끼리만 점검되면 영영 장애가 되지 않고, 점검 시각이 흩어져 한 차례에 1~2개뿐이면 끊긴 때에 장애로 바뀐다. 모두 연결되지 않으면 정상이던 다른 사이트를 앞당겨 점검하고, 그것도 안 되며 서로 다른 곳(이름과 IP가 모두 다름)이 3곳 이상일 때만 버린다. TRD 8.6도 고쳤다.
- 6.1 다음 점검 시각에서 1시간 넘게 지나 점검하면 그 전의 실패는 세지 않는다. IP가 여럿이면 IPv4부터 3개까지 시도한다.
- 6.2 `off`여도 허용은 관리자에게 보이고 취소할 수 있다. 취소하면 바로 다시 점검한다.
- 6.3 막는 IPv6 형식을 더했다: `64:ff9b:1::/48`, `::ffff:0:a.b.c.d`, Teredo, ISATAP.

응답 형식은 그대로다.

## 남는 한계

- 함께 점검한 것과 정상인 다른 공인 사이트를 합쳐 3곳보다 적으면, 인터넷이 끊긴 때 정상이던 사이트가 장애로 바뀐다. 이미 장애이거나 실패가 세어진 사이트는 앞당겨 보지 않는다.
- 서로 다른 3곳 이상이 함께 멈추고 연결되는 다른 공인 사이트가 없으면 새로 장애가 되지 않는다. 한 서버의 이름 여러 개라도 DNS까지 실패하면 같다.
- 공인 IP를 쓰는 사내 장비는 허용 없이 점검된다. 필수 확장이 없는 사내 CA의 인증서는 `TLS_FAILED`다.
- 상태를 껐다가 다시 '운영 중'으로 바꾸면 다음 점검(약 1분)까지 앞의 결과가 보인다.

## 완료 조건 (백엔드)

시험 파일은 `tests/test_site_client.py`(C), `tests/test_site_checks.py`(S)다.

| 조건 | 근거 |
|---|---|
| 1 대상 | S `test_off`, `test_only_websites_are_checked`, `test_suspended_owner_leaves_the_count` |
| 2 장애 판단 | S `test_down_after_three_failures...`, C `test_status`, `test_certificate`, `test_unfinished_answers_are_cut` |
| 3 건수 | S `test_only_editors_see_the_state`, `down_sites()` |
| 4 상세, 주소 변경 | S `test_changing_the_address_hides_the_old_result`, `test_record_of_another_address_is_ignored` |
| 5 막을 주소 | C `test_classify`, `test_name_pointing_inside_gets_no_request`, `test_ip_in_the_address`, `test_loopback_in_disguise` |
| 6 검사한 IP, 리디렉션 | C `test_connects_to_the_checked_ip_only`, `test_redirect_is_not_followed` |
| 7 허용 | S `test_approv*`, `test_link_local_cannot_be_approved`, `test_only_admins_approve` |
| 8 큰 응답, 끝나지 않는 응답 | C `test_endless_body_is_not_read`, `test_unfinished_answers_are_cut`, S `test_sites_are_checked_four_at_a_time` |
| 9 인터넷 끊김 | S `test_outage_*`, `test_other_servers_are_looked_for`, `test_one_server_with_many_names_is_reported`, `test_sites_failing_together_are_reported` (위 한계 있음) |
| 10 수정일, 속도 | S `test_checking_changes_nothing_else`, `measure_list` |
| 11 메일 없음 | S `test_checking_changes_nothing_else`. 화면은 `03_frontend_issue-26.md` |

## 시험

시험은 외부 네트워크에 연결하지 않는다. `conftest.py`가 DNS를 막고, 실제 소켓은 127.0.0.1에만 쓴다. 시험 중에 원인 예외가 서로를 가리키면 `_causes`가 끝나지 않는 결함을 찾아 고쳤다. 기존 시험은 새 항목과 테이블 수의 기대값만 고쳤다.

| 명령 (`backend/`) | 결과 |
|---|---|
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 118 files already formatted |
| `uv run mypy` | Success: no issues found in 117 source files |
| `uv run pytest -q` | 2048 passed in 399.58s (test-26의 시험 포함) |
| `uv run python -m tests.measure_list` | 가장 느린 조합의 p95 212.5ms(동시 10개): 통과 |
| `playwright test site-checks` (`frontend/`) | 13 passed (준비 1개 포함) |

- `measure_list.py`는 점검 기록을 넣고 `BACKGROUND_CHECKS=true`로 잰다. 꺼 두면 접속 장애 조건이 빠져 0개만 잰다. 다음 확인이 30일 뒤라 외부로 요청하지 않는다.

## 확인하지 못한 것

- 실제 인터넷 사이트와 실제 DNS의 점검, IPv6으로만 되는 사이트, 실제 사내 사이트.
- 제한 시간은 0.3초와 0.8초로 줄여 시험했다. 실제 10초를 채워 보지는 않았다.
- 실제로 인터넷을 끊어 보는 것. DNS 실패를 모의했다.
- 운영 버전 MariaDB(12.3)에서의 마이그레이션. 3399(12.1.2)에서만 확인했다.
- `site-checks` 말고 다른 e2e는 이번에 다시 실행하지 않았다.

## 리뷰 반영 (`04_reviewer_issue-26.md`)

| 지적 | 처리 |
|---|---|
| M-1 같은 서버의 이름 3개 | 고침. 이름이 같거나 IP가 겹치면 한 곳으로 센다. 제한 시간에 끊긴 점검도 찾은 IP를 남긴다. 다른 정상 사이트는 연결되거나 3곳이 될 때까지 3개씩 최대 40개를 본다 |
| m-2 TLS에서 멈춤 | 고침. TCP가 연결됐으면 연결된 것이다 |
| m-4 600 이상 | 고침. 장애는 `404`, `410`, `500`~`599`다 |
| m-1, m-5, m-6 | 계약 6.3, 6.4와 TRD 8.6의 한계를 고쳤다 |
| m-3 엄격한 인증서 확인 | 그대로 두고 계약, TRD, `backend/README.md`에 한계로 적었다 |

`measure_list`는 다시 실행하지 않았다. 목록 조회는 바뀌지 않았다.
