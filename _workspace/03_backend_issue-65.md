# 이슈 #65 AI 초안에 사용법 더하기 (백엔드)

기준: `01_backend_api-contract_f27.md`. 브랜치 `feat/65-usage-reanalyze`, 커밋하지 않음. 마이그레이션 없음.

## 구현

- `app/services/draft.py`: `ModelDraft`와 `Draft`에 `usage_guide`를 더했다. README 초안과 GitHub 자동 정리가 같은 코드를 쓰므로 둘 다 채워진다. 검증과 다듬기는 `install_guide`와 같다.
- 지시문에 상세 소개, 주요 기능, 설치 방법, 사용법에 각각 무엇을 쓰는지 적고, 되풀이하지 않게 했다.
- 예전에 저장한 초안은 키가 없어도 읽히고 `null`로 답한다.
- `TRD.md` 7.4, 7.5, 8.3을 맞췄다.

## `max_tokens`는 4,000 그대로

- 느린 서버: 이미 README 요청이 120초를 넘긴 적이 있다. 상한을 올리면 더 긴 답을 허용해 시간 초과가 늘 수 있다. 시간 초과는 다시 요청하지 않고 이름만 있는 `partial`이 된다.
- 문맥이 짧은 서버: 입력과 `max_tokens`의 합이 문맥 길이를 넘으면 요청을 거절할 수 있다(`MODELDOCK_REJECTED`).
- 대신 지시문에서 답 전체를 3,000자 안으로 쓰게 했다. 3,000자가 4,000토큰에 들어간다는 것은 어림값이며 실제 모델로 재지 않았다. 넘쳐서 잘리면 기존처럼 '더 짧게'라고 한 번 다시 요청한다.
- 이 변경은 이미 있던 시간 초과를 고치지 않는다. 항목이 늘어 답이 길어질 수도 있다. 계속되면 관리자 설정의 제한 시간을 늘리거나 입력 길이 상한을 줄인다.

## 시험

늘어난 시험 5개: 10,000자 초과와 틀린 형식(각각 재요청, 두 번 실패), 키가 없는 예전 초안 읽기. 기존 시험에도 `usage_guide`를 넣어 다듬기, 글자 null, 최대 길이 저장, `partial`을 함께 본다.

| 명령 (`backend/`) | 결과 |
|---|---|
| `uv run ruff check` | All checks passed! |
| `uv run ruff format --check` | 91 files already formatted |
| `uv run mypy app` | Success: no issues found in 42 source files |
| `uv run --env-file ../.env pytest -q` | 1513 passed in 254.84s |

전체 시험을 시작한 뒤 `draft.py`의 주석 한 줄을 줄였고, 초안 관련 시험 파일 5개를 다시 돌려 323 passed를 확인했다.

## 남은 것

- 실제 ModelDock으로 답의 질, 길이, 걸리는 시간을 확인하지 않았다.
- `PRD.md` 8.2의 모델 답 예시에는 `usage_guide`가 없다. 범위 밖이라 고치지 않았다.
