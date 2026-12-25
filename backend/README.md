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

## 검사

시험은 위의 개발용 DB 서버에서 임의 이름의 데이터베이스를 만들어 쓰고 지운다. `.env`는 필요 없다.
다른 서버를 쓰려면 `TEST_DB_HOST`, `TEST_DB_PORT`, `TEST_DB_ROOT_PASSWORD`를 정한다.

```bash
uv run ruff check
uv run ruff format --check
uv run mypy
uv run pytest
```
