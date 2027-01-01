# 이슈 #79 F26 AI 도움말: 백엔드

계약: `01_backend_api-contract_f26.md`. 마이그레이션, 새 의존성, 새 환경 변수는 없다.

## 만든 것
| 파일 | 내용 |
|---|---|
| `backend/app/services/help.py` (새로) | 문서 읽기와 변환, 절 고르기, 메시지, 답 다듬기, 자리(`HelpDesk`) |
| `backend/app/routers/help.py` (새로) | `POST /api/help` |
| `backend/app/access.py` | `can_read_operator_guide` (관리자만) |
| `backend/app/inputs.py` | `HelpQuestion`, `HelpAnswerText` |
| `backend/app/main.py` | 시작할 때 문서를 읽음. 못 읽으면 오류 로그를 남기고 도움말만 503. `create_app(documents=...)` |
| `backend/app/serve.py` | `--check`가 안내 문서도 확인 |
| `backend/app/services/draft.py` | `_UNWANTED`를 `UNWANTED`로 이름만 바꿈(도움말이 함께 씀). 동작은 같음 |
| `deploy/ubuntu/common.sh`, `deploy/windows/common.ps1` | 안내 문서 2개를 `app.new/documents/`로 복사 |
| `backend/tests/test_help.py` (새로), `test_serve.py`, `test_deploy_ubuntu.py` | 시험 |

## 계약과 관련해
- 응답의 모양은 바뀌지 않았다. 계약에는 모르는 항목의 오류 문구와, 실제로 잰 문서 크기만 고쳤다.
- 절의 점수: 처음에는 제목의 가중치도 흔한 정도로 나눴더니 "백업은 어떻게 하나요?"가 '백업' 절을 고르지 못했다. 제목에 있는 조각은 나누지 않고 3점으로 고쳤다.

## 확인한 결과
- `ruff check`, `ruff format --check`, `mypy`: 통과
- `pytest` 전체: 2151 통과, 32 건너뜀(Ubuntu의 bash가 필요한 시험). DB는 127.0.0.1:3399만, ModelDock은 모두 모의
- 두 빌드 함수를 내려받기와 빌드만 대역으로 바꿔 실제로 실행: `app.new/documents/`에 원본과 같은 두 파일이 생김. Windows 쪽 결과물의 백엔드가 그 문서를 읽는 것까지 확인

## 확인하지 않은 것
- 실제 ModelDock의 답의 품질, 걸리는 시간(60초 안인지), 문맥 길이(Q-4). 관리자 질문은 문서만 약 14,000자다.
- 실제 `install`/`update`의 실행과 설치된 서버의 `documents/` 권한. Ubuntu 전용 시험 32개
- 화면과의 연결, Playwright
