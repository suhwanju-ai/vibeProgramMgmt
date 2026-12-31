# 이슈 #28 시험 결과

- 작성일: 2026-12-31, 브랜치 `feat/28-favorites-stats`(커밋 전 작업 파일)
- 환경: Windows 11, 개발용 MariaDB 12.1.2(3399), 설치된 Chrome
- 제품 코드는 고치지 않음

## 결론

완료 조건 11개 모두 통과. 제품 결함은 찾지 못했다.

`U`=`backend/tests/test_usage.py`, `E`=`frontend/e2e/favorites-stats.spec.ts`(새로 만듦, 시험 6개를 360px과 1280px에서 실행)

| # | 완료 조건 | 결과 | 근거 |
|---|---|:---:|---|
| 1 | 추가와 해제, 여러 번 눌러도 같음 | 통과 | `U::test_favorite_twice_keeps_the_first_time`, `E` 키보드 |
| 2 | 최근에 추가한 순서, 방문자 401 | 통과 | `U::test_favorites_are_listed_latest_first`, `U::test_errors`, `E` 키보드·방문자 |
| 3 | 비공개나 정지면 빠지고 되돌리면 나옴 | 통과 | `U::test_hidden_favorites_disappear_and_come_back`, `E` 볼 수 없게 되면 |
| 4 | 볼 수 없는 것과 없는 것의 응답이 같음 | 통과 | `U::test_access_table`, `E` 볼 수 없게 되면 |
| 5 | 24시간에 조회 1, 소유자와 관리자 제외 | 통과 | `U::test_views_once_a_day_per_person`(시계를 바꿈), `E` 조회와 다운로드 |
| 6 | 이어받기도 다운로드 1, 이미지와 304 제외 | 통과 | `U::test_downloads_once_a_day_per_file`, `U::test_images_and_hidden_files_are_not_counted`, `E` 조회와 다운로드 |
| 7 | 통계는 소유자와 관리자만 | 통과 | `U::test_stats_are_for_the_owner_and_admins`, `E` 조회와 다운로드 |
| 8 | 동시 조회를 모두 셈, 실패해도 정상 | 통과 | `U::test_concurrent_views_are_all_counted`, `U::test_failed_count_does_not_fail_the_request`, `U::test_first_count_gives_up_on_a_long_lock`, `E` 동시에 |
| 9 | `updated_at`과 최근 수정순이 그대로 | 통과 | `U`의 조회·다운로드·즐겨찾기 시험, `E` 키보드·조회와 다운로드 |
| 10 | 500개에서 95%가 1초 이내 | 통과 | 아래 성능 |
| 11 | 360px과 키보드만으로 사용 | 통과 | `E` 키보드(Tab, Enter, Space, 초점 유지, 44px, 가로 넘침 없음), 통계 화면 |

`E`는 그 밖에 서버 오류 때 별을 되돌리는 것, 보던 중 비공개가 된 프로그램, 마지막 쪽이 비었을 때를 본다. 서버 오류(500)만 브라우저에서 만든 답이고 나머지는 실제 서버의 답이다. API 응답, 백엔드 모델, 화면 타입의 `is_favorite`, `stats` 필드가 같다.

## 실행한 검사

`E2E_CHANNEL=chrome cmd //c "scripts\build\check.bat -E2E"`

| 회차 | ruff·mypy·tsc | pytest | Vitest | Playwright |
|---|:---:|---|---|---|
| 1 | 통과 | 1549 통과 | 820 통과 | 166 통과, **23 실패**, 36 실행 안 됨 |
| 2 (시험을 고친 뒤) | 통과 | 1549 통과 | 820 통과 | **225 통과** |

2회차 전후로 `backend`와 `frontend`의 파일 내용이 같은 것을 해시로 확인했다.

성능: `uv run python -m tests.measure_list --rounds 100`. 가장 느린 조합의 p95는 하나씩 33.2ms, 동시에 10개 154.5ms.

## 1회차 실패의 원인

모두 시험 쪽 문제였다.

| 원인 | 고친 것 |
|---|---|
| 목록에 `is_favorite`, `stats`가 늘었음(계약대로) | `admin-screens-check`의 기대값 |
| 사이드바에 `즐겨찾기`가 늘었음(스펙대로) | `admin-categories`의 링크 수 7 → 1280px만 8 |
| 상세의 조회 알림(`POST …/views`)을 저장 요청으로 잘못 잡음 | `duplicate-url`에서 제외 |
| 별 버튼의 이름에 든 '종류'가 `getByLabel("종류")`에 걸림 | `program-list-conditions`를 `exact`로 |
| 새 시험이 관리자를 더 만들어, '마지막 관리자' 시험이 기본 관리자를 정지시킴. 뒤의 로그인이 이어서 실패 | 새 시험이 기본 관리자로 로그인 |

고친 뒤 부분 실행에서, 회원이 100명을 넘으면 첫 100명에서 찾던 시험이 실패하는 것도 드러났다. `duplicate-url`, `program-list-conditions`, `program-detail-check`가 이메일로 찾게 하고, 새 시험이 만드는 회원 수를 줄였다.

## 사용자 서버(8000)와 `frontend/dist`

- 8000 서버는 멈추지 않았다. 두 번의 검사 동안(약 10분, 15분) 새 화면이 옛 백엔드와 함께 제공됐다.
- 1회차 뒤 되돌리는 명령이 잘못되어 `dist`가 최대 24초(16:13:19~16:13:43) 동안 없었다. 바로 복구했고, 2회차는 끊김 없이 되돌렸다.
- 지금 `dist`는 시작 전 사본과 같고 8000의 첫 화면은 200이다.

## 확인하지 못한 것

- 운영 버전 MariaDB 12.3에서의 마이그레이션과 동작
- 화면 낭독기, 실제 휴대폰, 200% 확대, Chrome 외 브라우저
- 실제로 24시간이 지난 뒤(백엔드 시험에서 시계를 바꿔 확인), HTTPS(Caddy) 뒤에서의 방문자 IP 구분
