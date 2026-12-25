# 백엔드

[uv](https://docs.astral.sh/uv/)와 Docker가 필요하다. 명령은 `backend/`에서 실행한다.

## 준비

```bash
uv sync
docker compose -f ../deploy/compose.dev.yaml up -d --wait
cp ../.env.example ../.env   # 안의 설명대로 개발용 값을 채운다
mkdir ../data                # DATA_DIR
```

## 실행

```bash
uv run --env-file ../.env alembic upgrade head
uv run --env-file ../.env python -m app.cli create-admin   # 첫 관리자. 이메일, 이름, 비밀번호를 묻는다
uv run --env-file ../.env uvicorn app.main:create_app --factory --reload
```

`../frontend/dist`에 빌드한 화면이 있으면 함께 제공한다. `COOKIE_SECURE=false`이면 `/docs`가 열린다.

### 리버스 프록시와 클라이언트 IP

횟수 제한은 클라이언트 IP로 센다. Uvicorn은 `FORWARDED_ALLOW_IPS`에 있는 주소에서 온 요청의 `X-Forwarded-For`만 믿는다. 운영에서는 다음을 지킨다.

- `FORWARDED_ALLOW_IPS`에 Caddy 컨테이너의 고정 IP만 쓴다. 고정 IP는 Docker 네트워크의 `ip_range` 밖에서 고른다. 컨테이너 이름, `*`, `0.0.0.0/0`을 쓰면 서버가 시작되지 않는다.
- 이 값은 환경 변수로만 준다. `--forwarded-allow-ips` 옵션은 검사를 거치지 않고, `--no-proxy-headers`는 이 기능을 끈다.
- 앱 포트(8000)를 외부에 열지 않는다.
- Caddy는 기본 설정이 클라이언트가 보낸 `X-Forwarded-For`를 버린다. 앞에 다른 프록시가 없으면 `trusted_proxies`를 설정하지 않는다.

### 비밀번호 재설정 메일

- `SMTP_HOST`가 있으면 링크를 메일로 보내고, 없으면 관리자가 `POST /api/admin/users/{id}/reset-link`로 만든다. 둘을 함께 쓸 수는 없다.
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
