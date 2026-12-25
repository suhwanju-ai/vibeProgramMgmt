# 이슈 #3 백엔드 결과

- 작성일: 2026-12-25, 브랜치 `feat/3-login` (커밋하지 않음)
- 범위: `backend/`, `.env.example`. API 계약은 리뷰 반영에서 2.4, 2.5, 3.7을 고침(맨 아래). 마이그레이션 없음, 새 의존성 없음

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/routers/auth.py` | 로그인, 로그아웃 추가. 가입에 횟수 제한 |
| `app/routers/me.py` | `GET /api/me`. `github_token`은 기존 테이블에서 끝 4자리와 시각만 읽음 |
| `app/services/sessions.py` | 쿠키, 세션 만들기·찾기·지우기, 비밀번호 확인 |
| `app/security.py` | 비밀번호 검증, 토큰, `OriginMiddleware`, `RateLimiter`, `client_ip` |
| `app/access.py` | `CurrentMember`, `CurrentAdmin` |
| `app/outputs.py` | 밀리초까지 쓰는 응답 시각 `UtcTime` |
| `app/config.py` | `FORWARDED_ALLOW_IPS` 검사 |
| `tests/test_login.py`, `tests/test_rate_limit.py` | 새 시험. 기존 시험은 `Origin` 헤더를 보내게 고침 |

## 완료 조건

| 조건 | 확인 |
|---|---|
| 로그인, 로그아웃, 승인 대기 차단 | 승인 대기와 정지는 비밀번호가 맞을 때만 403이고 세션이 생기지 않음. 틀리면 없는 이메일과 상태, 헤더, 문구가 같음 |
| 쿠키 속성, DB에는 SHA-256만 | 속성 전체와 저장된 해시 비교. 개발용 `session` 쿠키도 확인 |
| Origin이 다르면 403 | 없음, `null`, 다른 포트, 헤더 2개 등 8가지를 POST, PUT, PATCH, DELETE, OPTIONS와 없는 경로에서 확인 |
| 로그인, 가입 횟수 제한 | 로그인 실패 20개를 동시에 보내면 5개만 검증하고 15개는 429. 가입 12개를 동시에 보내면 5개만 202 |

세션은 7일과 30일 경계, 매 요청의 회원 상태 확인, 로그인 중 정지·비밀번호 변경도 시험했다.

## 동작 방식

- **횟수:** 검증하기 전에 자리를 먼저 차지하고, 비밀번호가 틀린 것이 아니면 돌려준다. 그래서 동시 요청도 한도를 넘지 못한다. 대신 검증 중인 요청도 잠깐 한도에 들어가므로, 한 IP에서 50개를 넘게 동시에 로그인하면 맞는 비밀번호도 429가 될 수 있다.
- **메모리:** 만료된 기록은 요청 때마다 지우고, 규칙마다 대상 20,000개까지만 기억한다. 넘으면 가장 오래된 대상부터 잊는다.
- **IPv6:** 한 사람이 /64 전체를 쓸 수 있어 /64 단위로 센다.
- **해시:** 검증도 `_hash_slots` 안에서 하고, 기다리는 동안 DB 연결을 잡지 않는다. 예외로, 로그인 중 비밀번호 해시가 바뀐 드문 경우에는 회원 행을 잠근 채 한 번 더 검증한다.
- **`last_seen_at`:** 1분 간격으로만 쓴다. 그래서 7일 만료가 최대 1분 빠를 수 있다.
- **만료된 세션:** 그 회원이 다시 로그인할 때 지운다. 다시 오지 않는 회원의 행은 남지만 쓸 수 없다.

## #23(배포)에서 할 일

클라이언트 IP는 Uvicorn이 `FORWARDED_ALLOW_IPS`에 있는 주소에서 온 `X-Forwarded-For`만 받아들여 정한다.

1. Compose 네트워크에 `subnet`과 `ip_range`를 정하고, Caddy에 `ip_range` 밖의 고정 IP(`ipv4_address`)를 준다. `ip_range`가 없으면 다른 컨테이너가 그 IP를 먼저 받을 수 있다(확인 중 실제로 발생).
2. `FORWARDED_ALLOW_IPS`에 그 IP만 쓴다. `*`, 컨테이너 이름, `0.0.0.0/0`이면 서버가 시작되지 않는다. 기본값은 `127.0.0.1,::1`이라, 설정을 빠뜨리면 모든 사용자가 Caddy의 IP로 한도를 함께 쓴다.
3. 환경 변수로만 정한다. `--forwarded-allow-ips` 옵션은 이 검사를 거치지 않는다. `--no-proxy-headers`도 쓰지 않는다.
4. 앱 포트를 외부에 열지 않고, Caddy 앞에 다른 프록시가 없으면 `trusted_proxies`를 설정하지 않는다.
5. Docker가 Caddy에 실제 클라이언트 IP를 넘기는지 운영 서버에서 확인한다(IPv6, Docker Desktop, rootless는 게이트웨이 IP로 바뀔 수 있음).

## #4~#6에서 쓰는 방법

- 권한: `user: CurrentMember` 또는 `user: CurrentAdmin`. 회원 ID는 접속 로그에 자동으로 남는다.
- 횟수: `RateRule`을 만들고 `limiter.acquire((RESET_EMAIL, email), (RESET_IP, ip))`. 한도를 모두 확인한 뒤 함께 세며, 찼으면 `Retry-After`가 있는 429를 던진다. `limiter: RateLimiterDep`, `ip: ClientIpDep`로 받는다.
- 재설정 토큰: `new_token`, `hash_token`을 쓸 수 있다.
- 정지와 비밀번호 재설정: 한 트랜잭션에서 **회원 행을 먼저 잠그거나 고친 뒤** 세션을 지운다. 로그인도 회원 행을 잠그므로, 이 순서라야 지운 뒤에 새 세션이 끼어들지 않는다.
- 시험: `client`는 `Origin`을 보낸다. 로그인 쿠키(`Secure`)를 쓰려면 `test_login.py`처럼 `base_url="https://testserver"`가 필요하다. 가입은 IP마다 5회까지이므로 더 보내려면 `client=(ip, 포트)`를 바꾼다.

## 실행한 명령과 결과 (`backend/`에서, MariaDB 12.3)

| 명령 | 결과 |
|---|---|
| `uv lock --check` | 통과 |
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 45 files already formatted |
| `uv run mypy` | Success: no issues found in 44 source files |
| `uv run pytest` | 241 passed in 32.35s |
| `docker compose -f ../deploy/compose.dev.yaml down -v` | 컨테이너, 볼륨, 네트워크 삭제 확인 |

실제 Caddy 2와 Linux 컨테이너의 Uvicorn으로도 확인했다(HTTP, 고정 IP).

- Caddy를 거쳐 `X-Forwarded-For`를 매번 바꿔 보내도 5회 뒤 429.
- 이어서 앱에 직접 보내도, 헤더를 바꿔도 같은 IP로 세어 429.
- 다른 IP의 클라이언트는 따로 5회를 쓸 수 있음.
- `Origin`이 없으면 403.

없는 이메일과 틀린 비밀번호의 응답 시간은 재지 않았다. 같은 설정의 해시를 한 번씩 검증하는지만 시험했다. HTTPS와 실제 브라우저의 쿠키 동작도 확인하지 않았다.

## 정한 것과 다른 점

- TRD 12.2에 없는 환경 변수 `FORWARDED_ALLOW_IPS`를 추가했다(Uvicorn이 원래 읽는 이름). TRD 표에도 더하기를 권한다.
- TRD 4장은 세션을 `security.py`에 두지만, DB를 쓰는 부분은 `services/sessions.py`로 나눴다.
- `OPTIONS`도 Origin 검사를 받는다(계약 2.3의 'GET, HEAD 외 모든 요청').
- 개발 환경의 `/docs`에서 보내는 변경 요청은 Origin이 `PUBLIC_ORIGIN`(Vite 주소)과 달라 403이다.
- 해시 설정을 나중에 올리면, 아직 다시 해시하지 않은 회원과 없는 이메일의 응답 시간이 달라진다. 설정을 바꿀 때 고려할 것.
- 가입 후 로그인으로 이메일 가입 여부를 알 수 있는 점은 이슈의 결정대로 두었다.

## 리뷰 반영 (`04_reviewer_issue-3.md`, `04_tester_issue-3.md`)

| 지적 | 고친 내용 | 시험 |
|---|---|---|
| Major: 비밀번호가 맞는 로그인은 제한이 없음 | IP마다 로그인 시도 15분에 100회. 맞아도(승인 대기, 정지 포함) 세고 되돌리지 않음. 기존 실패 한도는 그대로 | 상태 3종에서 실패 10회 뒤 맞는 로그인 100개를 10개씩 동시에 보내면 90개만 처리, 나머지 429. 다른 IP는 가능 |
| Major: 해시를 기다리는 요청이 스레드를 모두 차지 | 기다리는 요청은 최대 16개, 5초. 넘으면 `429 RATE_LIMITED`, `Retry-After: 5`. 로그인과 가입에 적용. 해시가 쓰는 스레드는 40개 중 최대 20개 | 30개를 동시에 보내면 14개는 바로 거절. 시간 초과도 확인. 거절 뒤 세마포어가 모두 반환됨 |
| 시험 참고 1: 검증이 해시 제한 안에 있는지 시험이 없음 | 해시, 검증, 둘을 섞은 경우를 모두 시험 | `verify_password`에서 제한을 빼면 5개가 실패하는 것을 확인하고 되돌림 |

- 거절된 요청은 어느 횟수에도 세지 않는다. 바쁜 상태에서 로그인 101번, 가입 6번이 거절된 뒤에도 한도가 그대로인 것을 시험했다.
- 비밀번호는 맞았는데 설정이 바뀌어 다시 해시할 자리만 없으면 로그인은 성공시키고, 다시 해시하는 일은 다음 로그인으로 미룬다.
- 계약: 2.5에 새 한도와 '비밀번호 처리 대기'를 더하고 2.4의 `RATE_LIMITED` 설명을 고쳤다. 새 비밀번호 저장(3.7)도 같은 해시를 쓰므로 오류 표에 429를 더했다. 오류 코드는 늘지 않았다.
- **#4에서 할 일:** `confirm`은 토큰을 소모하기 전에 `hash_password`를 부른다. `HashBusyError`는 그대로 두면 429가 된다. 먼저 센 횟수가 있으면 `RateHit.release()`로 돌려준다.
- TRD 6.4의 표에는 새 한도가 없다. 더하기를 권한다.
- 남은 점: 여러 IP에서 몰리면 다른 사람의 로그인과 가입도 429를 받을 수 있다. 다른 API가 쓸 스레드는 남는다. 리뷰의 부하 측정은 다시 하지 않았다.
- 하지 않은 것(요청 범위 밖): 리뷰의 Minor 1~3.

마지막 실행 결과(MariaDB 12.3): `uv lock --check`, `ruff check` 통과, `ruff format --check` 45개 통과, `mypy` 44개 통과, `pytest` 254 passed. 끝난 뒤 컨테이너와 볼륨을 삭제했다.
