# 백엔드

[uv](https://docs.astral.sh/uv/)와 Windows용 MariaDB 프로그램이 필요하다. 명령은 `backend/`에서 실행한다.

## 준비

```bash
uv sync
powershell -ExecutionPolicy Bypass -File ../deploy/dev-db.ps1 start
cp ../.env.example ../.env   # 안의 설명대로 개발용 값을 채운다
mkdir ../data                # DATA_DIR
```

`dev-db.ps1`은 설치된 MariaDB의 프로그램 파일만 빌려 `127.0.0.1:3399`에 개발용 서버를 따로 띄운다. 관리자 권한이 필요 없고, 이미 돌고 있는 MariaDB 서비스와 그 데이터는 건드리지 않는다. 데이터는 저장소의 `.dev-db/`에 있다. `stop`은 멈추고 `delete`는 데이터까지 지운다. 컴퓨터를 다시 켜면 `start`를 다시 실행한다. 프로그램 폴더가 `C:\Program Files\MariaDB 12.1`이 아니면 `-MariaDbDir`로 준다.

## 실행

```bash
uv run --env-file ../.env alembic upgrade head
uv run --env-file ../.env python -m app.cli create-admin   # 첫 관리자. 이메일, 이름, 비밀번호를 묻는다
uv run --env-file ../.env uvicorn app.main:create_app --factory --reload
```

`../frontend/dist`에 빌드한 화면이 있으면 함께 제공한다. `COOKIE_SECURE=false`이면 `/docs`가 열린다.

### 리버스 프록시와 클라이언트 IP

횟수 제한은 클라이언트 IP로 센다. Uvicorn은 `FORWARDED_ALLOW_IPS`에 있는 주소에서 온 요청의 `X-Forwarded-For`만 믿는다. 운영에서는 다음을 지킨다.

- `python -m app.serve`가 `FORWARDED_ALLOW_IPS`를 `127.0.0.1`로 고정한다. Caddy가 같은 서버에 있기 때문이다. 이름, `*`, `0.0.0.0/0`을 쓰면 서버가 시작되지 않는다.
- 이 값은 환경 변수로만 준다. `--forwarded-allow-ips` 옵션은 검사를 거치지 않고, `--no-proxy-headers`는 이 기능을 끈다.
- 앱은 `127.0.0.1`에서만 듣는다. 앱 포트(8000)를 외부에 열지 않는다.
- Caddy는 기본 설정이 클라이언트가 보낸 `X-Forwarded-For`를 버린다. 앞에 다른 프록시가 없으면 `trusted_proxies`를 설정하지 않는다.

### 회원 승인과 정지

관리자로 로그인해 회원 관리(`/admin/members`)에서 승인, 가입 거절, 정지, 정지 해제를 한다. 마지막 활성 관리자는 정지할 수 없다. 관리자가 모두 로그인할 수 없으면 서버에서 위의 `create-admin`을 다른 이메일로 실행한다.

### 암호화 키 교체

`ENCRYPTION_KEYS`는 GitHub 토큰을 암호화한다. 백업에 들어가지 않으므로 따로 안전하게 보관한다.

1. 새 키를 맨 앞에 두고 쉼표로 이전 키를 이은 뒤 서버를 다시 시작한다. 새로 저장하는 값은 새 키로 암호화된다.
2. 이미 저장된 값은 다시 암호화하지 않으므로 이전 키를 남겨 둔다. 1에서 다시 시작한 뒤 등록하거나 교체한 토큰만 새 키를 쓴다.
3. 이전 키를 빼면 그 키로 저장한 토큰은 쓸 수 없다. 화면에는 계속 '등록됨'으로 보이며, 회원이 토큰을 교체하면 다시 쓸 수 있다. 빼기 전에 남은 수를 확인한다(시각은 UTC).

```sql
SELECT COUNT(*) FROM github_tokens WHERE updated_at < '1에서 다시 시작한 시각';
```

키가 유출됐으면 저장된 토큰도 유출된 것으로 보고, 회원에게 GitHub에서 토큰을 폐기하고 새로 등록하도록 알린다.

### 올린 파일

- `DATA_DIR`의 `files/`에 저장된 파일, `tmp/`에 올리는 중인 파일이 있다. 두 폴더는 처음 올릴 때 생기며 같은 디스크에 있어야 한다.
- 지운 파일은 기록만 바로 없어지고, 24시간이 지난 뒤 서버가 시작할 때나 하루에 한 번 하는 정리에서 디스크에서 지워진다.
- 로그의 `file cleanup failed`와 `file cleanup skipped`는 지우지 못했다는 뜻이다. 1시간 뒤에 다시 한다. `unrecorded file left`는 DB 오류로 기록 여부를 확인하지 못해 남긴 파일이다. `program_files`와 `deleted_files`에 그 이름이 없으면 직접 지운다.

### 자동 정리 작업

- `POST /api/imports`가 만든 작업을 `IMPORT_WORKERS`개(기본 2)의 스레드가 처리한다. 진행 중인 작업을 메모리로 구분하므로 Uvicorn 작업자는 1개여야 한다. 같은 DB에 서버를 두 개 띄우면 나중 서버가 앞 서버의 작업을 중단시킨다.
- 서버를 다시 시작하면 읽거나 정리하던 작업은 `INTERRUPTED`로 끝나고, 기다리던 작업은 이어서 처리한다.
- 로그의 `import job`에 작업 ID, 상태, 오류 코드, 걸린 시간이 남는다. `import job crashed`는 예상하지 못한 오류이고, `import worker failed`가 이어지면 DB 연결을 확인한다.
- 회원의 하루 횟수는 한국 시간 0시부터 만든 작업을 모두 센 것이다(실패와 취소 포함). 메모리가 아니라 DB에서 세므로 서버를 다시 시작해도 그대로다. 한도는 관리자 화면에서 바꾸고 다음 요청부터 적용된다. 관리자는 제한이 없다.
- 비공개 저장소의 작업은 `awaiting_consent`에서 멈추고, 회원이 `POST /api/imports/{id}/consent`로 동의하면 처음부터 다시 읽는다. 서버를 다시 시작해도 그대로 기다린다.
- 만든 지 30일이 지난 작업은 하루에 한 번 하는 정리에서 지운다.

### 비밀번호 재설정 메일

- `SMTP_HOST`가 있으면 링크를 메일로 보내고, 없으면 관리자가 `POST /api/admin/users/{id}/reset-link`로 만든다. 둘을 함께 쓸 수는 없다.
- 메일은 활성 회원에게만 보낸다. 승인 대기나 정지 회원이 메일을 받지 못했다고 하면 회원 상태를 먼저 확인한다. 응답과 로그에는 보내지 않은 사실이 나오지 않는다.
- 메일은 응답 뒤에 보내므로 실패해도 요청한 사람은 알 수 없다. 로그에서 `password reset mail failed`(회원 ID와 오류 종류), `mail job failed`, `mail queue is full`을 확인한다. 다시 보내지 않는다.
- 메일 서버가 오래 멈추면 `SMTP_HOST`를 비우고 다시 시작해 관리자 링크로 바꾼다.
- 사설 인증서를 쓰는 메일 서버는 `SSL_CERT_FILE`에 CA 묶음 파일 경로를 준다. 기본 CA를 대신하므로 공용 CA도 함께 넣는다.

## 검사

시험은 위의 개발용 DB 서버에서 임의 이름의 데이터베이스를 만들어 쓰고 지운다. `.env`는 필요 없다.
다른 서버를 쓰려면 `TEST_DB_HOST`, `TEST_DB_PORT`, `TEST_DB_ROOT_PASSWORD`를 정한다.

```bash
uv run ruff check
uv run ruff format --check
uv run mypy
uv run pytest
```
