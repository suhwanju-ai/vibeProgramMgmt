# 이슈 #15 백엔드 결과

- 작성일: 2026-12-26, 브랜치 `feat/15-integrations` (커밋하지 않음)
- 범위: `backend/`와 `TRD.md`(계약 9.5). 마이그레이션 없음
- 계약 변경: 없음. 계약에 없어 정한 것은 아래 '정한 것'에 적었다

## 만든 것

| 위치 | 내용 |
|---|---|
| `app/routers/integrations.py` | `GET`, `PUT /api/admin/integrations`, `POST /api/admin/integrations/modeldock/test`. 모두 `CurrentAdmin`을 받는다. 관리자용 문구와 1분 10회 제한도 여기 있다 |
| `app/services/settings.py` | 설정 읽기(한 번의 조회)와 저장, 주소가 다르면 키를 다시 받는 검사. `quota_bytes`를 `services/files.py`에서 옮김 |
| `app/services/modeldock.py` | `complete`(요청 한 번, 오류 변환, 1MB와 전체 시간 제한)와 연결 시험. `complete`는 #17이 쓴다 |
| `app/inputs.py` | ModelDock 주소, 모델, 키, 한도의 입력 규칙 |
| `app/errors.py` | `modeldock`, `limits` 안의 오류는 안쪽 항목 이름으로 답한다 |
| `pyproject.toml`, `uv.lock` | 실행 `httpx` 0.29, 개발 `respx` 0.23 |
| `tests/conftest.py` | 모든 시험에 respx를 건다. 모의하지 않은 `httpx` 요청은 실패한다 |
| `tests/test_integrations.py` | 시험 136개(시험 담당이 더한 2개 포함) |
| `TRD.md` | 계약 9.5의 일곱 항목 |

## 동작

- **전체 시간 제한:** httpx의 읽기 제한은 조각마다 새로 센다. 요청을 다른 스레드에서 보내고 정한 시간까지만 기다린 뒤 소켓을 닫는다. DNS 조회와 연결도 포함한다. 늦게 연결되면 키를 보내기 전에 끊는다.
- **동시 저장:** `modeldock.base_url` 행을 먼저 잠근다. 이 잠금을 빼면 동시 저장 시험 2개가 실패하는 것을 보고 되돌렸다.
- **키를 복호화할 수 없을 때:** 연결 시험은 서버를 부르지 않고 `MODELDOCK_AUTH`로 답한다.

## 정한 것

- 연결 단계의 시간 초과(IP마다 10초, 또는 연결 중에 전체 시간이 지남)는 `MODELDOCK_TIMEOUT`이 아니라 `MODELDOCK_UNAVAILABLE`이다. '모델을 불러오는 중'이라는 문구가 맞지 않기 때문이다.
- IP로 해석될 수 있는 숫자 이름은 `https`에서도 거절한다. 계약은 `http`만 적었지만 `https://2852039166`은 `169.254.169.254`다. `127.1`처럼 마지막 마디가 숫자인 이름도 같다.
- 한글 도메인은 `xn--` 형식으로만 받고, 끝에 점이 붙은 이름은 거절한다. 마디가 63자를 넘거나 틀린 `xn--` 이름도 `422`다.
- IPv4를 담은 IPv6(`::a.b.c.d`, NAT64, 6to4, Teredo)도 안쪽이 링크 로컬이면 거절한다.
- 주소 끝의 `/v1`은 여러 번 있으면 모두 뗀다. 저장된 주소를 다시 저장할 때 다른 주소가 되지 않게 한다.
- 다른 시험이 진행 중이어서 거절된 요청과 `422`는 1분 10회에 세지 않는다.

## 알아 둘 것

- 사설 인증 기관의 인증서를 쓰는 ModelDock에는 연결할 수 없다(`MODELDOCK_UNAVAILABLE`). Q-4의 답이 그런 서버라면 인증서를 더하는 방법을 정해야 한다.
- 자동 정리 횟수는 저장만 한다. 적용은 #19다. 용량 한도는 바로 적용된다.

## 실행한 명령과 결과 (`backend/`)

| 명령 | 결과 |
|---|---|
| `uv run ruff check`, `uv run ruff format --check`, `uv run mypy` | 통과 |
| `uv run pytest -q` | 936 passed in 203.13s (리뷰 반영 뒤) |

실제 ModelDock과 화면으로는 확인하지 않았다.
