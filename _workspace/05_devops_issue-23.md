# 이슈 #23 배포 결과

- 작성일: 2026-12-27, 브랜치 `feat/23-deploy` (커밋하지 않음)
- 범위: `deploy/`, `.env.example`. 앱 코드, 마이그레이션, TRD는 바꾸지 않음
- 이 컴퓨터(Windows 11, Docker Desktop 29.1.3)에서만 확인함. 실제 서버에는 배포하지 않음

## 만든 것

| 파일 | 내용 |
|---|---|
| `deploy/Dockerfile` | Node 24로 화면 빌드, uv 0.14.0으로 잠긴 의존성 설치, Python 3.14 실행 이미지. `caddy` 이미지도 여기서 만듦 |
| `deploy/Dockerfile.dockerignore` | 허용 목록 방식. `.env`와 시험 파일은 이미지에 들어가지 않음 |
| `deploy/compose.yaml` | db, app, caddy. 사용법은 파일 맨 위에 적음 |
| `deploy/Caddyfile` | HTTPS, HSTS, 앱으로 전달 |
| `.env.example` | `CADDY_TLS`, `HSTS_MAX_AGE` 추가. Compose가 고정하는 값에 `(운영 고정)` 표시 |

## 완료 조건

| 조건 | 확인한 결과 |
|---|---|
| Compose로 세 개가 뜨고 마이그레이션 실행 | 빈 볼륨에서 `up -d --wait` 25초(이미지 빌드 제외). `alembic current`는 `0012 (head)`, `alembic check`는 차이 없음. DB에 연결하지 못하면 앱은 1로 끝남 |
| 일반 사용자 | 실행 중인 프로세스의 UID: db 999, app 10001, caddy 1000. 앱은 자기 코드를 고칠 수 없음 |
| MariaDB 포트 | db의 3306과 app의 8000은 호스트에 연결되지 않음(`docker inspect`) |
| CSP, HSTS | Caddy를 거친 HTML에 TRD 11장의 CSP 하나와 `max-age=31536000`. API 응답에도 HSTS가 붙음 |
| `/docs`, `/openapi.json` | 꺼짐. 상태 코드는 404가 아니라 200이고 내용은 포털의 `index.html`(계약 2.8). `/api/docs`는 404 |
| 필수 환경 변수 | `PUBLIC_ORIGIN`, `ENCRYPTION_KEYS`, `DB_PASSWORD`를 하나씩 비우면 Compose가 컨테이너를 만들지 않음. 앱만 실행해도 1로 끝나고, 잘못된 키 값은 출력되지 않음 |
| `.env.example`만 커밋 | `deploy/.env`는 `.gitignore`에 걸림 |

## 클라이언트 IP

같은 Docker 네트워크에서 IP가 다른 컨테이너 A, B로 로그인 실패를 보냈다.

| 요청 | 결과 |
|---|---|
| A가 Caddy로 7번, `X-Forwarded-For`를 매번 바꿈 | 401 5번 뒤 429 |
| 이어서 A가 앱에 직접 4번, 헤더를 매번 바꿈 | 모두 429. Caddy가 A의 실제 IP를 넘겼고 직접 보낸 헤더는 무시됨 |
| B가 Caddy로 | 401. A와 따로 셈 |
| B가 헤더에 A의 IP를 넣음(직접, Caddy) | 모두 401. A로 세지 않음 |

## 그 밖에 확인한 것

- `create-admin`(가상 터미널), HTTPS 로그인과 `__Host-session` 쿠키, `Origin`이 없으면 403.
- 500MB(524,288,000바이트) 올리기 201, 내려받은 SHA-256 일치, 로그인하지 않으면 404. 1바이트 넘으면 413. 올리는 동안 앱 메모리는 약 101MB.
- `down` 뒤 다시 `up`: 로그인, 파일, Caddy 루트 인증서가 그대로임.
- 앱 종료 1초, DB 종료 0.7초, 모두 종료 코드 0. 처리 중인 작업이 없는 상태에서 쟀다.
- 이미지의 CA 인증서로 GitHub에 HTTPS 연결 200. `Asia/Seoul` 시간대 있음.
- 컨테이너 로그에 관리자 비밀번호, 암호화 키, DB 비밀번호, 세션 토큰이 없음. (정정: 이때 MariaDB root 비밀번호는 로그에 있었다. 아래 재작업 M1)
- `CADDY_TLS`에 메일 주소를 넣은 설정은 `caddy validate`만 통과. 인증서는 받아 보지 않음.

## 정한 것과 TRD 12.1과 다른 점

- **Caddy 이미지를 한 단계 더 빌드한다.** 공식 이미지는 root로 실행되므로 폴더 주인만 바꾸고 UID 1000으로 실행한다. db도 `user: mysql`로 시작부터 일반 사용자다.
- **app과 caddy의 권한을 줄였다.** `cap_drop: ALL`(caddy는 `NET_BIND_SERVICE`만 남김), `no-new-privileges`.
- **DB 접속 정보, `DATA_DIR`, `COOKIE_SECURE`, `FORWARDED_ALLOW_IPS`는 `compose.yaml`이 고정한다.** `.env.example`의 개발용 값을 그대로 복사해도 운영이 틀어지지 않는다. 외부 DB를 쓰려면 `compose.yaml`을 고쳐야 한다(P-C).
- **DB에도 `stop_grace_period: 30s`를 주었다.** 이 컴퓨터에서는 지정하지 않은 컨테이너의 종료 대기가 1초였다.
- **HTTP/3을 껐다.** 443/udp를 열지 않는데 Caddy가 지원한다고 알리기 때문이다.
- **HSTS는 처음부터 켜져 있다.** P-B는 신뢰되는 인증서를 확인한 뒤 켜라고 했다. 브라우저는 신뢰하지 않는 인증서로 받은 HSTS를 무시하므로 결과가 같다고 보았다. 끄려면 `HSTS_MAX_AGE=0`.

## 넘기는 것

- **서버 이름:** HSTS는 같은 이름의 다른 포트에도 적용된다. 같은 서버 이름에서 http로 쓰는 다른 서비스가 있으면 브라우저에서 열리지 않으므로 포털 전용 이름이 필요하다. Q-3과 함께 정한다.
- **#24 README:** Caddy 루트 인증서 설치. 꺼내는 명령은 `docker compose -f deploy/compose.yaml exec -T caddy cat /data/caddy/pki/authorities/local/root.crt`. `.env`의 `DB_PASSWORD`는 DB를 처음 만들 때만 적용되므로 나중에 바꾸는 방법도 필요하다.
- **TRD:** 12.2에 `CADDY_TLS`, `HSTS_MAX_AGE`를 더하고 12.1의 예시를 맞추기를 권한다.

## 확인하지 못한 것

- 실제 서버(Linux)와 80, 443 포트. 시험에서는 `127.0.0.1:18080`, `18443`으로 바꿔 열었다.
- 다른 기기에서 접속할 때 실제 클라이언트 IP가 들어오는지. 위 표는 컨테이너끼리의 결과다. 운영 서버에서 다시 확인해야 한다.
- 공개 도메인의 인증서 자동 발급.
- 실제 브라우저 화면. curl로만 보았고, 루트 인증서는 이 컴퓨터에 설치하지 않았다.
- `host.docker.internal`로 ModelDock 연결. 이름이 풀리는 것만 보았다.
- 이미지 변환 2개가 동시에 돌 때 2GB로 충분한지, 자동 정리나 메일 처리 중에 30초 안에 끝나는지.
- 앱 코드를 바꾸지 않아 pytest, Vitest, Playwright는 다시 실행하지 않았다.

## 정리

임시 프로젝트 `portal23test`의 컨테이너, 볼륨, 네트워크, 이미지와 임시 `.env`를 지웠다. 다른 컨테이너와 볼륨은 건드리지 않았다. Docker 빌드 캐시에는 이번 빌드의 층이 남아 있다.

## 재작업 (`04_reviewer_issue-23.md`, `04_tester_issue-23.md`)

위 내용과 다르면 이 절이 맞다. 위에서 앱 코드와 TRD를 바꾸지 않았다고 한 것, pytest를 실행하지 않은 것도 이 절로 바뀌었다.

| 지적 | 고친 내용 | 확인 |
|---|---|---|
| M1 root 비밀번호가 로그에 남음 | 필수 값 `DB_ROOT_PASSWORD`, `MARIADB_ROOT_HOST=localhost`. 앱에는 빈 값으로 덮어 넘기지 않음 | 빈 볼륨에서 `GENERATED ROOT PASSWORD` 0줄, `.env`의 비밀 값 모두 0줄. root 계정은 `root@localhost`뿐. 앱에서 root로 접속하면 1045. 값을 비우면 컨테이너 0개 |
| m1 HSTS | 기본값 그대로(켜짐). 계약 P-B와 `.env.example`에 `caddy-data`를 잃을 때의 위험과 `HSTS_MAX_AGE=0`을 적음 | 문서만 |
| m2 IPv6 | 포트를 `0.0.0.0`에만 엶 | `compose config`의 출력만. IPv6로 접속하는 시험은 하지 않음 |
| m3 Caddyfile | 이미지에 복사하고 마운트를 없앰 | 파일을 고치고 안내된 명령을 실행하면 caddy만 다시 만들어지고 새 헤더가 나옴 |
| m4 종료 | `--timeout-graceful-shutdown 10` | 느린 올리기 중에 `stop app`: 10.1초, 종료 코드 0, 앱의 종료 처리까지 실행됨. 올리던 요청은 500 |
| m5 버전 | `node:24.24-slim`, `python:3.14.11-slim`, `caddy:2.11` | Docker Hub에 있는 태그로 다시 빌드함 |
| D-1 http 주소 | `config.py`: `COOKIE_SECURE=true`이고 localhost, 127.0.0.0/8, `[::1]`이 아닌 `http`면 시작하지 않음 | 새 시험 6개. 운영 이미지에서도 문구를 내고 멈춤 |
| D-2 다른 포트 | `.env.example`에 `ports`도 바꾸라는 안내 | 문서만 |
| D-3 매번 다시 만듦 | 원인은 빌드마다 달라지는 provenance 정보(이미지 ID가 바뀜). 안내 명령 앞에 `BUILDX_NO_DEFAULT_ATTESTATIONS=1`을 붙임 | 같은 파일로 다시 실행하면 세 개 모두 `Running`. Compose 5.0.0에서는 `provenance: false`와 `.env`에 적는 방법이 듣지 않았음 |

TRD 12.1, 12.2를 만든 것에 맞췄다. 12.1의 YAML은 `compose.yaml`에서 주석을 뺀 것과 같다(비교함). '확정' 항목은 바꾸지 않았다.

### 시험 코드의 변경

- `test_env_example_lists_every_setting`이 실패하고 있었다. 첫 작업에서 `.env.example`에 더한 값 때문이며, 그때 pytest를 실행하지 않아 몰랐다. Compose만 읽는 값 3개를 시험에 적었다.
- D-1 때문에 시험의 `PUBLIC_ORIGIN`을 `http://testserver`에서 `http://localhost`로 바꿨다(`conftest.py`, `test_login.py`, `test_password_reset.py`).

### 다시 실행한 결과

| 명령 | 결과 |
|---|---|
| `ruff check`, `ruff format --check`, `mypy`, `uv lock --check` | 통과 |
| `pytest` | 1,397개 통과 (4분 41초). 그 뒤 `test_config.py`의 줄 모양만 바꾸고 그 파일을 다시 실행해 55개 통과 |
| `playwright test files` | 5개 통과. e2e 설정이 새 검사에 걸리지 않는지 보려고 이 파일만 실행 |

완료 조건 4개를 빈 볼륨에서 다시 확인했다. `0012 (head)`, UID 999·10001·1000, 3306과 8000은 호스트에 연결되지 않음, CSP와 HSTS, `/docs`와 `/openapi.json`에 API 문서 없음, 필수 값이 없으면 시작하지 않음. 속인 `X-Forwarded-For`의 결과도 같다(A는 5번 뒤 429, B는 401).

### 남은 점

- 올리는 중에 앱이 멈추면 `/data/tmp`에 받다 만 파일이 남고, 바로 다시 시작해도 있었다. 앱의 정리 작업이 24시간이 지난 `tmp/` 파일을 지우므로 따로 할 일은 없다(코드로 확인, 기다려 보지는 않음).
- IPv6만 쓰는 사용자는 접속할 수 없다. 서버 이름에 AAAA 기록을 두지 않는다. #24 README에 적을 것.
- 기본 이미지의 버전을 고정했으므로 보안 수정은 `Dockerfile`의 버전을 올려야 들어온다.
- 위의 '확인하지 못한 것'은 그대로다. 전체 Playwright는 다시 실행하지 않았다.
- `portal23test`와 개발용 DB(`portal-dev`)의 컨테이너, 볼륨, 네트워크, 임시 이미지와 `.env`를 지웠다. 빌드 캐시는 남아 있다.

## Docker 없는 구조로 변경 (2026-12-28)

**위 내용은 모두 폐기된 Docker 구성의 기록이다.** 사용자가 Docker를 쓰지 않고 Windows 서버에 직접 설치하기로 정했다. `Dockerfile`, `Dockerfile.dockerignore`, `compose.yaml`, `compose.dev.yaml`을 지웠다. 위에서 계속 쓰는 것은 `http` 주소 검사(`config.py`)와 그 시험뿐이다.

### 만든 것

| 파일 | 내용 |
|---|---|
| `deploy/dev-db.ps1` | 개발·시험용 MariaDB의 `start`, `stop`, `delete`. 설치된 12.1의 프로그램 파일만 빌려 `127.0.0.1:3399`에 따로 띄움. 데이터는 `.dev-db/`(Git 제외) |
| `deploy/windows/install.ps1`, `update.ps1`, `uninstall.ps1` | 관리자 권한이 필요한 설치, 업데이트, 제거. 공통 함수는 `common.ps1` |
| `deploy/windows/tools.psd1` | 받는 프로그램의 버전과 SHA-256 |
| `deploy/windows/Caddyfile`, `PortalApp.xml`, `PortalCaddy.xml` | Caddy와 WinSW 설정 |
| `backend/app/serve.py` | 설정 읽기, 마이그레이션, Uvicorn을 한 프로세스에서 실행. 시험은 `test_serve.py` |

### 정한 것

- **WinSW 2.15.0**을 쓴다. Ctrl+C를 보내고 정한 시간만큼 기다리며, 로그를 크기로 나누고, Caddy 문서도 권한다. NSSM은 오래 갱신되지 않았다. MariaDB는 스스로 서비스로 실행되므로 필요 없다.
- **전용 MariaDB 12.3.4**를 `127.0.0.1:3307`에 새로 설치한다. 서버에 이미 있는 MariaDB는 건드리지 않는다.
- 재시작은 WinSW가 아니라 Windows 서비스의 복구 설정(5초, 10초, 1분)이 한다.
- `DB_HOST`의 기본값을 `db`(Compose의 이름)에서 `127.0.0.1`로 바꿨다.
- `DB_ROOT_PASSWORD`를 `.env.example`에서 뺐다. root 비밀번호는 관리자만 읽는 `config\db-root.txt`에 있다.

### 확인한 것

이 컴퓨터에서 관리자 권한 없이 확인했다. `install.ps1`과 같은 함수를 같은 순서로 불러 임시 폴더에 설치하고, 서비스 대신 일반 프로세스로 실행했다. 포트는 3397, 18000, 18080, 18443이다.

| 항목 | 결과 |
|---|---|
| 받기와 빌드 | 5개 모두 SHA-256 일치. 해시를 틀리게 바꾸면 멈춤. 화면 빌드와 의존성 설치까지 45초 |
| 듣는 주소 | DB와 앱은 `127.0.0.1`만 |
| 빈 DB에서 시작 | 마이그레이션 뒤 `/api/health` 200. 다시 시작해도 데이터가 남음 |
| 헤더 | HTTPS 응답에 HSTS, 화면에 CSP. http는 https로 308 |
| `/docs`, `/openapi.json` | API 문서 없음(화면을 줌). `/api/docs`는 404 |
| 필수 값 | `PUBLIC_ORIGIN`, `ENCRYPTION_KEYS`, `DB_PASSWORD`가 비면, 또는 외부 `http` 주소면 시작하지 않음 |
| 속인 `X-Forwarded-For` | 매번 다른 값을 보내도 6번째 로그인부터 429 |
| 로그인과 파일 | `__Host-session`, 다른 Origin은 403, 500MB 올리기 4.6초, 받은 파일의 해시 일치 |
| 종료(Ctrl+C) | 올리는 중에 멈춰도 201로 끝난 뒤 종료 코드 0(6.4초). 할 일이 없으면 0.5초 |
| 비정상 종료 | Python을 강제로 끝내면 부모도 0이 아닌 값으로 끝남(서비스 재시작의 조건) |
| 로그의 비밀 값 | 암호화 키, DB·root 비밀번호, 세션, 로그인 비밀번호 모두 0건 |
| 폴더 권한 | `portal.env`는 앱만, `db-root.txt`는 어느 서비스도 읽지 못함. 포털 서비스가 없어 다른 서비스의 SID로 대신해 임시 폴더에서 확인 |
| 관리자 권한 검사 | 권한 없이 실행하면 세 스크립트 모두 아무것도 하지 않고 멈춤 |

시험하다가 고친 것: 서비스 계정의 권한은 서비스를 만든 뒤에만 줄 수 있어 순서를 바꿨다. uv의 `--env-file`이 `\`를 지우므로 첫 관리자 명령과 `DATA_DIR`에 `/`를 쓴다.

### 전체 시험

| 명령 | 결과 |
|---|---|
| `ruff check`, `ruff format --check`, `mypy`, `uv lock --check` | 통과 |
| `pytest`, 개발용 DB(12.1.2) | 1,398개 통과 |
| `pytest`, 운영 버전(12.3.4) | 1,398개 통과 |
| `tsc --noEmit` | 통과 |
| `vitest run` | 744개 통과 |
| `E2E_CHANNEL=chrome npm run test:e2e` | 209개 통과 (12.5분) |

`test_db.py`의 버전 확인을 `12.3.`에서 `MariaDB`로 느슨하게 했다. 개발용 DB가 설치된 12.1.2이기 때문이다. 운영 버전으로는 위처럼 따로 실행했다.

### 확인하지 못한 것

`install.ps1`, `update.ps1`, `uninstall.ps1`은 **끝까지 실행한 적이 없다.** 문법 검사와 관리자 권한이 필요 없는 함수만 확인했다. 관리자 권한이 있는 시험용 Windows에서 다음을 확인해야 한다.

1. 서비스 등록, `NT SERVICE\` 계정으로 시작, 특권을 뺀 상태에서 세 서비스가 동작하는지
2. 그 계정으로 `portal.env` 등 실제 폴더 권한이 맞는지
3. 강제 종료 뒤 자동 재시작, 서버를 켤 때 자동 시작
4. WinSW가 보내는 종료 신호와 로그 나누기. 위 결과는 같은 방식의 신호를 직접 보낸 것이다
5. 방화벽 규칙, 80과 443 포트, 다른 기기에서 접속할 때의 실제 클라이언트 IP
6. 업데이트와 제거, 데이터를 남긴 뒤 재설치
7. 공개 인증서 자동 발급(Q-3), Windows Server

Windows를 끌 때는 운영체제가 30초를 다 기다리지 않을 수 있다.

### 알릴 것

- **UAC 창:** `WinSW test`를 권한 없이 실행했다가 WinSW가 스스로 권한을 요청해 사용자 화면에 UAC 창이 떴다. 승인되지 않았고 설치되거나 바뀐 것은 없다. 그 뒤로는 권한을 요청하지 않는 `status`만 썼다.
- **`host.docker.internal`:** 허용 목록(`inputs.py`, TRD 7.4)을 그대로 두었다. 포털은 Docker를 쓰지 않지만 Docker Desktop이 있는 컴퓨터에서는 이 이름이 여전히 풀릴 수 있어 죽은 코드라고 할 수 없다. 빼려면 `inputs.py`, `test_integrations.py`, TRD 7.4, 계약 s3을 함께 고친다.
- `DATA_DIR`이 없어도 서버는 시작하고 올리기만 실패한다. 전부터 그랬고 설치 스크립트는 폴더를 만든다.

### #23의 새 완료 조건 (제안)

- [ ] 깨끗한 Windows에서 `install.ps1` 한 번으로 세 서비스가 시작되고 마이그레이션이 끝까지 적용된다
- [ ] 서비스는 전용 저권한 계정으로 실행되고, `portal.env`는 관리자와 앱 계정만 읽는다
- [ ] DB와 앱은 `127.0.0.1`에서만 듣고, 외부에는 Caddy의 80, 443만 열린다
- [ ] 필수 환경 변수가 없으면 앱이 시작되지 않는다
- [ ] CSP와 HSTS가 있고 `/docs`, `/openapi.json`에 API 문서가 나오지 않는다
- [ ] 프로세스를 강제로 끝내거나 서버를 다시 켜면 자동으로 시작되고, 서비스를 멈추면 진행 중인 요청을 마친 뒤 끝난다
- [ ] 속인 `X-Forwarded-For`로 횟수 제한을 피할 수 없고, 다른 기기의 실제 IP로 센다

### #24에 넘기는 것

- 스크립트는 `deploy/windows/backup.ps1`, `restore.ps1`(PowerShell 5.1, UTF-8 BOM), 예약은 작업 스케줄러. root 비밀번호는 `config\db-root.txt`에서 읽어 `MYSQL_PWD`로 넘긴다.
- README: 설치·업데이트·제거, 첫 관리자(`install.ps1` 머리말의 명령), 루트 인증서(`C:\Portal\caddy\pki\authorities\local\root.crt`) 설치, `portal.env`를 고친 뒤 `update.ps1` 실행.
- `caddy\` 폴더도 백업 대상인지 정한다. 잃으면 HSTS 때문에 새 루트 인증서를 설치할 때까지 접속할 수 없다.
- `DB_PASSWORD`를 바꾸는 방법과 MariaDB 버전을 올리는 방법(`mariadb-upgrade`)은 스크립트에 없다.

## 재작업 (M2, M3, m7~m11, W-1~W-7)

위 절과 다르면 이 절이 맞다.

| 지적 | 고친 내용 | 확인 |
|---|---|---|
| M2 미리 만든 폴더 | 폴더를 잠긴 권한으로 만든다. 주인이 관리자·SYSTEM이 아니거나, 다른 계정에 읽기·실행 말고 다른 권한이 있거나, 링크거나, `.portal` 표시 없이 내용이 있으면 멈춘다. 재설치는 `tools`, `services`, `build`, `app*`를 지우고 새로 받는다. `update.ps1`, `uninstall.ps1`도 같은 검사를 한다 | 일반 사용자 소유, `Users` 수정 권한(상속 전용 포함), 정션은 거절. 읽기 권한은 허용. 심어 둔 `uv.exe`, `npm.cmd`는 실행 전에 지워짐 |
| m9 위쪽 폴더, `..` | 드라이브 바로 아래의 폴더만 받는다. 드라이브 자체도 다른 계정이 하위 폴더를 지우거나 권한을 바꿀 수 있으면 멈춘다. NTFS, ReFS만 | `X:\a\Portal`, `X:\..`, `X:\` 거절. 이 컴퓨터의 `C:\`, `D:\`는 통과 |
| M3, W-1 안내 | 실패하면 상태에 맞는 안내를 낸다. 재설치에는 `-DeleteData`를 쓰지 말라고 한다. `Select-String` 오류를 고쳤다 | 내려받기 실패 뒤 같은 명령으로 재설치되고 설정·루트 인증서(해시), 회원, 파일이 그대로 |
| M3, W-5 `-DeleteData` | 폴더 이름을 입력받는다. 자동 실행은 `-Force`. 표시를 마지막에 지워 중간에 멈춰도 다시 실행할 수 있다 | 틀린 답과 입력 없음은 아무것도 지우지 않음. 잠긴 파일로 멈춘 뒤 다시 실행하면 지워짐 |
| W-2 UTF-8 콘솔 | 프로세스를 시작할 때만 콘솔 입력 인코딩을 ASCII로 바꾼다. 제안된 `BaseStream`만으로는 BOM이 그대로 붙었다(.NET이 시작할 때 먼저 씀) | `chcp 65001`에서 `install.ps1`, `dev-db.ps1` 성공 |
| W-3, m7 | 설정 검사, 내려받기, 빌드, 새 앱의 설정 검사(`app.serve --check`)를 멈추기 전에 한다 | 틀린 설정 5가지와 내려받기 실패 모두 세 서비스의 PID가 그대로이고 200 |
| W-4 | 앱과 같게 읽고(등호 옆 빈칸, 따옴표, 설명), 비었으면 멈춘다. 끝에 `curl.exe`로 HTTPS와 인증서를 확인한다 | 빈칸이 있는 값이 적용됨. Caddy가 뜨지 않으면 실패로 끝남 |
| W-6 | 남은 설정과 다른 `-PublicOrigin`, `-CaddyTls`, `-DbPort`를 주면 멈춘다. 마지막 줄은 실제 주소 | 거절 확인 |
| W-7 | PID 파일과 맞지 않는 서버가 3399에 있으면 `stop`, `delete`가 아무것도 지우지 않고 실패 | 확인 |
| m8 | `tools.psd1`에 예외를 적고, 오류 문구에 그 DB를 만든 버전의 저장소로 설치하라고 알림 | 거절 확인 |
| m10 | `workers=1` | `WEB_CONCURRENCY=2`를 준 시험 추가 |
| m11 | 12.1 이상인지 숫자로 비교. 운영 버전(12.3.4)은 배포 전에 따로 실행(TRD 13장) | pytest |

참고 사항 중 셋도 반영했다: `npm ci --ignore-scripts`, `python-dotenv`를 직접 의존성으로(잠긴 버전은 그대로), `mariadb-install-db`가 설치한 사람에게 준 권한 제거(실제로 있었음).

**확인 방법:** 저장소의 사본에서 실제 스크립트 셋을 처음부터 끝까지 실행했다. 관리자 검사, 서비스 명령, 방화벽만 대역으로 바꾸고, 믿는 계정에 내 계정을 더했다. 설치 폴더는 임시 폴더를 `subst`로 붙인 `X:\Portal`이다. WinSW는 실행하지 않았다.

**확인하지 못한 것:** 위 절의 목록 그대로다. 여기에 관리자 권한에서의 폴더 주인 설정과 검사, 공개 인증서일 때와 IP 주소일 때의 마지막 HTTPS 확인이 더해진다. `curl.exe`가 필요하다(Windows Server 2019 이상에 기본 포함).

**남은 점:** 마이그레이션이 실패하면 앱이 꺼진 채 남고 이전 버전으로 되돌리지 않는다. 업데이트로 도구의 버전이 바뀌면 이전 폴더가 `tools\`에 남는다(재설치하면 지워짐). 서버에 일반 계정을 두지 말라는 안내는 #24 README에 적는다.

**시험:** `ruff check`, `ruff format --check`, `mypy`, `uv lock --check` 통과. `pytest` 1,400개 통과(개발용 DB 12.1.2). 화면 코드는 바뀌지 않아 Vitest와 Playwright는 다시 실행하지 않았고, 12.3.4로도 다시 실행하지 않았다.

## 설치 확인 (2027-01-01)

기준은 main `75378fa`(마이그레이션 0022, 5·6단계 포함)이다. **남은 완료 조건 4개는 아직 통과가 아니다.** 이 컴퓨터에는 관리자 권한이 없어 실제 서비스, 방화벽, 재부팅을 확인하지 못했다. 관리자 권한이 있는 시험용 Windows에서 `verify.ps1`을 실행해야 한다.

### 방법

- 저장소 사본에서 실제 `install.ps1`, `update.ps1`, `uninstall.ps1`, `backup.ps1`, `restore.ps1`을 끝까지 실행했다. 설치 폴더는 임시 폴더를 `subst`한 `X:\Portal`, 포트는 DB 3397, 앱 18000, Caddy 18080/18443이다.
- **대역으로 바꾼 것:** 관리자 검사, 서비스 명령(`New-Service`, `sc.exe` 등), 방화벽 명령, 서비스 계정(이 컴퓨터에 있는 다른 서비스 3개의 SID로 대신). 믿는 계정에 내 계정을 더했고 사본의 Caddyfile은 `127.0.0.1`에서만 듣게 했다. WinSW는 실행하지 않았다. 설치가 만든 WinSW XML의 명령을 그대로 일반 프로세스로 띄우고, 멈출 때 Ctrl+C를 보냈다.
- 대역은 부른 명령을 적었다. 계정 `NT SERVICE\이름`, 권한 `SeChangeNotifyPrivilege`, 복구 5초·10초·1분, 방화벽 TCP 80과 HTTPS 포트가 스크립트의 의도대로 넘어갔다. Windows가 받아들이는지는 모른다.

### 확인한 것

| 항목 | 결과 |
|---|---|
| 새 설치 | 1분 45초. 다섯 프로그램 모두 SHA-256을 통과. 화면 빌드 성공, 빈 DB에서 `0022`까지 |
| HTTPS | `/api/health` 200, HSTS `max-age=31536000`, 화면에 CSP. http는 308. 루트 인증서를 주지 않으면 거절 |
| `/docs`, `/openapi.json`, `/redoc` | `index.html`과 같은 내용(API 문서 없음). `/api/docs`는 404 |
| 실제 Chrome으로 화면 17개 | CSP 위반, 화면 오류, 다른 서버로 간 요청 0건. 일부러 넣은 인라인 스크립트는 막힘 |
| 듣는 주소 | DB와 앱은 `127.0.0.1`만 |
| 첫 관리자 | README의 명령을 실제 콘솔(ConPTY)에서 끝까지 입력해 생성. 짧은 비밀번호는 다시 묻고 입력은 보이지 않음 |
| 파일 | 설치 파일, 아이콘, 버전별 파일, 200MB 올리기와 받기의 해시 일치. 로그인하지 않으면 비공개 파일은 404 |
| 속인 `X-Forwarded-For` | 매번 바꿔도 6번째 로그인부터 429 |
| 백그라운드 점검 | `BACKGROUND_CHECKS=true`. 앱에 `repository`와 `site` 스레드가 있음. 대상 프로그램을 만들지 않았고, 그때 본 앱의 연결은 `127.0.0.1`뿐 |
| 중지(Ctrl+C) | 할 일이 없으면 약 1초. 올리는 중이면 201로 끝낸 뒤 4.5초에 종료. 모두 코드 0 |
| 업데이트 | 40초. 데이터 유지 |
| 백업 → 제거 → 빈 설치 → 복원 | 복원한 쪽의 프로그램, 버전, 파일 17개의 해시, 회원, 분류가 원본과 같음. `verify-files` 문제 0개. 옮긴 키로 ModelDock 키가 복호화됨. 비어 있지 않은 포털에는 복원을 거절 |
| 데이터를 남긴 재설치, `-DeleteData` | 데이터와 루트 인증서가 그대로. 확인 입력이 없으면 지우지 않고, `-Force`면 모두 지움 |
| 비밀 값 | 암호화 키, DB·root·관리자 비밀번호, ModelDock 키가 로그, 백업, `verify.ps1`의 결과에 0건 |
| 관리자 검사 | 고치지 않은 스크립트는 `verify.ps1`까지 여섯 모두 권한이 없으면 바로 멈춤 |
| `pytest`, MariaDB 12.3.4(3397의 임시 인스턴스), Python 3.14.11 | **2,067개 통과** (7분 54초). `ruff check`, `ruff format --check`, `uv lock --check` 통과. `mypy`, Vitest, Playwright 시험은 실행하지 않음 |

### 고친 것

설치, 업데이트, 백업, 복원 스크립트에서 5·6단계 때문에 생긴 결함은 찾지 못했다. `.env.example`, 복사하는 파일 목록, Caddyfile(CSP는 앱이 붙임), 종료 대기 시간은 지금 코드와 맞는다.

| 파일 | 내용 |
|---|---|
| `deploy/windows/verify.ps1` (새 파일) | 아래 |
| `deploy/windows/common.ps1` | `Wait-Https`의 curl 인자를 `Get-CurlArguments`로 뺌. `verify.ps1`이 함께 쓰며 동작은 같음 |
| `README.md` | 설치 확인 방법, 포털이 프록시를 쓰지 않는다는 것, 웹사이트가 모두 장애로 보일 때 찾을 로그 문구 |
| `TRD.md` 12.1 | `verify.ps1` 한 문장 |

### `verify.ps1`

```powershell
powershell -ExecutionPolicy Bypass -File C:\Portal\app\deploy\windows\verify.ps1
powershell -ExecutionPolicy Bypass -File C:\Portal\app\deploy\windows\verify.ps1 -TestRestart
```

- 읽기만 한다. 서비스 상태·계정·특권·복구 설정, 프로세스의 실제 계정, 폴더 권한, 방화벽, 듣는 주소, DB 버전, HTTPS를 보고 `$HOME\portal-verify-날짜-시각.txt`를 남긴다. 실패가 있으면 1로 끝난다.
- `-TestRestart`를 줄 때만 DB, 앱, Caddy를 하나씩 강제로 끝내 회복을 기다리고, 처리 중인 요청이 있을 때 앱을 멈춰 본다.
- 다른 기기의 실제 IP와 재부팅은 사람이 할 순서를 결과 파일에 적는다. 재부팅한 뒤 다시 실행하면 자동 시작을 스스로 판정한다.
- **시험한 범위:** 위의 예행 설치에서 대역으로 끝까지 실행했다. 계정이 다름, 복구 설정이 다름, 앱 포트를 연 방화벽 규칙, `portal.env`와 `app\`에 더한 다른 계정의 권한을 모두 실패로 잡았다. 강제 종료한 것은 실제 프로세스지만 다시 띄운 것은 Windows가 아니라 대역이다. 80 대신 18080을 써서 듣는 포트 항목은 예상대로 실패로 나왔다. 실제 서비스와 방화벽을 읽는 부분, 재부팅 뒤의 판정은 확인하지 못했다.

### 확인하지 못한 것

1. 남은 완료 조건 4개 전부: 실제 서비스 등록과 시작, `NT SERVICE\` 계정과 그 권한으로 동작, 실제 방화벽, 다른 기기의 실제 IP, 강제 종료와 재부팅 뒤의 자동 시작, WinSW가 보내는 종료 신호
2. 80과 443 포트, 공개 인증서 발급, Windows Server
3. WinSW 자체(`PortalApp.exe`)만 죽는 경우. 아래의 Python이 남아 8000 포트를 잡고 있으면 다시 시작한 앱이 실패를 되풀이할 수 있다. 추측이며 `-TestRestart`는 Python을 끝내므로 이 경우는 보지 않는다
4. 백그라운드 점검이 실제 외부 사이트와 GitHub에 요청하는 것(일부러 하지 않음)

### 알릴 것과 정리

- 시험 중 대역의 순서가 잘못돼 실제 `New-NetFirewallRule`과 `Remove-NetFirewallRule`이 한 번 이상 불렸다. 추가는 권한이 없어 거부됐고, 바로 확인하니 `PortalCaddy` 규칙은 없었다. 대역을 고친 뒤 다시 실행했다.
- 띄운 프로세스와 3397의 임시 DB를 끝내고 `X:`를 없앴다. 3306, 3399, 8000은 그대로다. 세션의 임시 폴더(`scratchpad\v23`)에 시험용 백업, 로그, 가상 환경이 남아 있다.
