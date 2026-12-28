# 프로그램 관리 포털

기준 문서: PRD.md(무엇을), TRD.md(어떻게). 화면 참고: program-portal-mockup.html
이슈: https://github.com/suhwanju-ai/vibeProgramMgmt/issues (진행 상태의 기준)

## 하네스 라우팅
| 요청 | 스킬 |
|---|---|
| 구현, 수정, 재실행, "#N 진행해" | `portal-dev-orchestrator` |
| 이슈 등록·동기화, 진행 상황, PRD 변경 반영 | `portal-issues` |
| 리뷰, 보안 점검만 | `portal-code-review` |
| 시험만 | `portal-test` |

에이전트: `.claude/agents/` (backend, ui-ux-reviewer, frontend, reviewer, tester, devops)

## 공통 규칙
- 요구의 '확정' 항목은 Kenneth 확인 없이 바꾸지 않는다.
- 이슈마다 브랜치와 PR을 만들고, PR 병합은 사용자가 한다.
- 키, 토큰, `.env`는 커밋·이슈·로그에 넣지 않는다.

## 하네스 변경 이력
| 날짜 | 내용 |
|---|---|
| 2026-12-25 | 초기 구축: 에이전트 6, 스킬 8, GitHub 이슈 관리 |
| 2026-12-28 | Docker를 쓰지 않음: Windows 서버 직접 설치, 개발 DB는 3399 전용 인스턴스 |
