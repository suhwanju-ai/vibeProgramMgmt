---
name: portal-issues
description: 프로그램 관리 포털의 PRD·TRD 기능 목록을 GitHub 이슈로 등록·동기화하고 진행 상태를 관리한다. "이슈 등록해줘", "이슈 동기화", "PRD 바뀐 거 이슈에 반영", "다음 작업 뭐야", "진행 상황 알려줘", "#7 상태", "blocked 표시해줘" 같은 요청이나 PRD.md·TRD.md의 요구를 추가·변경·삭제했을 때 반드시 사용. 코드 구현 요청 자체는 portal-dev-orchestrator가 처리한다.
---

# 이슈 관리

저장소: `suhwanju-ai/vibeProgramMgmt` (비공개)

## 역할 분담
- **요구 내용**은 PRD.md와 TRD.md가 기준이다. 이슈는 그 요약이므로 어긋나면 문서를 따른다.
- **진행 상태**(열림, 닫힘, 라벨, 댓글)는 GitHub 이슈가 기준이다. 별도의 상태 파일을 만들지 않는다. 두 곳에 적으면 어긋난다.
- 이슈·PR 쓰기는 오케스트레이터(메인 세션)만 한다. 서브에이전트가 각자 쓰면 중복과 충돌이 생긴다.

## PRD·TRD 동기화
1. 바뀐 요구를 `references/catalog.json`에 반영한다. 항목 키(F01 등)는 재사용하지 않는다. 키로 이슈를 찾기 때문이다.
2. 미리보기: `uv run .claude/skills/portal-issues/scripts/sync_issues.py`
3. 생성·변경 목록을 사용자에게 보여 주고 확인받는다.
4. 반영: 같은 명령에 `--apply` (기존 이슈 본문까지 고치려면 `--apply --update`)

스크립트는 `<!-- portal-feature:키 -->` 구역만 고친다. 사람이 구역 밖에 쓴 글, 댓글, 체크한 항목은 남는다.
catalog에서 지운 항목의 이슈는 자동으로 닫지 않는다. 사용자에게 닫을지 묻는다.
PRD의 요구 번호가 catalog에 없으면 스크립트가 멈춘다.

## 상태 관리
| 상황 | 처리 |
|---|---|
| 다음 작업 | 가장 낮은 마일스톤에서, 선행 이슈가 모두 닫혔고 `blocked`가 아닌 것 중 번호가 가장 작은 것 |
| 착수 | 댓글에 브랜치 이름을 남긴다 |
| 답변 대기 | `blocked` 라벨과, 무엇을 기다리는지 댓글 |
| 완료 | 확인한 완료 조건만 체크한다. 닫는 것은 PR 병합(`Closes #N`)에 맡긴다 |
| 구현 중 버그 | 같은 이슈 범위면 댓글, 다른 기능이면 새 이슈(`bug`) |

조회 예: `gh issue list -R suhwanju-ai/vibeProgramMgmt --state open --json number,title,milestone,labels`

## 확인이 필요한 질문과 관련 이슈
| 질문 | 관련 단계 |
|---|---|
| Q-5 메일 서버 | 1단계 (F04) |
| Q-4 ModelDock 주소·모델·문맥 길이 | 3단계 (F15, F17) |
| Q-3 운영 장소와 외부 접속 | 4단계 (F23) |

API 키와 토큰 값은 이슈, 댓글, PR, 커밋에 적지 않는다.
