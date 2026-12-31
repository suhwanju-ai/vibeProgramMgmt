# 이슈 #28 즐겨찾기, 조회수와 다운로드 통계 (백엔드)

기준: `01_backend_api-contract_s5.md` 2장, 3장, 5장, 6장. 브랜치 `feat/28-favorites-stats`, 커밋하지 않음. #29는 만들지 않았다.

## 구현

- 마이그레이션 `0013`(`program_favorites`), `0014`(`program_stats`). 사용자의 개발 DB에는 적용하지 않았다.
- `app/services/usage.py`: 즐겨찾기 추가와 해제, 통계 읽기, 세기.
- `app/access.py`: `can_see_stats`를 더했다. `find_visible_file`은 소유자를 확인할 수 있게 프로그램도 함께 준다.
- API: `PUT`·`DELETE /api/programs/{id}/favorite`, `GET /api/me/favorites`, `POST /api/programs/{id}/views`. 상세와 모든 목록에 `is_favorite`, `stats`. `GET /api/files/{id}`가 다운로드를 센다.
- `PRD.md` 3, 4, 5.6(새 절), 6, 9, 10, 13.3장과 `TRD.md` 5.2, 6.5, 8.2, 9.2장에 반영했다. PRD 2.2는 그대로다.

## 계약에서 바꾼 것

계약 6장의 '횟수'. 요청과 응답은 그대로다. `INSERT ... ON DUPLICATE KEY UPDATE` 한 문장은 행이 이미 있어도 외래 키 때문에 프로그램 행의 잠금을 기다린다(3399에서 확인, 기본 50초). `UPDATE`를 먼저 하고 행이 없을 때만 `INSERT`하며, 잠금은 한 번에 1초, 모두 3번까지만 기다린다.

## 알아 둘 것

- 다운로드는 보내기 전에 세므로 범위가 틀린 요청(`416`)이나 디스크에 파일이 없는 경우(`500`)도 1로 셀 수 있다.
- 누가 봤는지는 DB에 남기지 않지만, 접속 로그에는 다른 요청처럼 경로와 회원 ID가 남는다(TRD 12.4). TRD 8.2에 적었다.
- 백업은 DB 전체를 덤프하므로 스크립트를 바꿀 것이 없다(코드로 확인, 백업을 실행하지는 않음).

## 시험

새 시험은 `tests/test_usage.py` 36개다. 응답을 통째로 비교하던 시험 2개와 테이블 수를 고쳤고, `measure_list.py`에 즐겨찾기와 통계 자료를 더했다.

| 명령 (`backend/`) | 결과 |
|---|---|
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 95 files already formatted |
| `uv run mypy` | Success: no issues found in 94 source files |
| `uv run pytest -q` | 1549 passed in 338.11s |
| `PYTHONUTF8=1 uv run python -m tests.measure_list --rounds 20` | 통과. 가장 느린 조합의 p95는 하나씩 37.7ms, 동시에 10개 217.5ms |

전체 시험을 하는 동안 `usage.py`의 모듈 설명 글만 고쳤고, 그 뒤 `test_usage.py` 36개와 정적 검사를 다시 통과시켰다.

## 확인하지 못한 것

- 화면과 함께 쓰는 것. 화면은 다른 작업에서 만들고 있다.
- 운영 버전 MariaDB(12.3)에서의 마이그레이션. 12.1.2에서만 확인했다.
