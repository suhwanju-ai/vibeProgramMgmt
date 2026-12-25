---
name: portal-backend-implement
description: 포털 백엔드(FastAPI, SQLAlchemy, Alembic, MariaDB) 구현 규칙. API, DB 스키마와 마이그레이션, 인증, 세션, 권한, 파일 업로드를 만들거나 고치고 API 계약서를 쓸 때 반드시 사용. 화면은 portal-react-implement, GitHub·ModelDock 연동은 portal-github-import를 함께 본다.
---

# 백엔드 구현

TRD.md가 설계 기준이다. 해당 이슈에 적힌 TRD 절을 먼저 읽고, 라이브러리 API는 최신 문서(context7)로 확인한다.

## API 계약서
엔드포인트마다 메서드와 경로, 권한, 요청·응답 JSON 예시, 오류 코드(TRD 8.1)를 적는다. 화면 담당이 코드를 보지 않고 작업할 수 있어야 한다.

## 반드시 지킬 것 (이유)
- 권한 판단은 `access.py`에만 둔다. 목록, 상세, 파일, 중복 확인이 다르게 판단하면 비공개 정보가 샌다.
- 볼 수 없으면 404, 볼 수 있지만 고칠 수 없으면 403.
- 엔드포인트는 `def`(파일 올리기만 `async def`), Uvicorn 작업자 1개. 작업자 스레드와 횟수 제한이 프로세스 메모리를 쓴다.
- 읽고 나서 쓰는 한도 확인은 회원 행을 `FOR UPDATE`로 잠근다. 동시 요청이 한도를 넘지 않게 한다.
- 트랜잭션 안에서 외부 API를 부르지 않는다.
- ID는 UUIDv7, 시각은 UTC `DATETIME(3)`, 입력 문자열은 trim + NFC.
- 마이그레이션 하나에는 작은 변경만. MariaDB DDL은 되돌릴 수 없다.
- 비밀번호, 키, 토큰, 요청 본문은 로그에 남기지 않는다.

## 확인
`ruff check`, `ruff format --check`, `mypy`, `pytest`를 실행하고 결과를 산출물에 적는다.
