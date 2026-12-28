---
name: portal-dev-orchestrator
description: 프로그램 관리 포털 개발 전체를 지휘한다. "1단계 개발 시작", "#7 개발해줘", "다음 이슈 진행해", "구현해줘", "이어서 해줘", "다시 구현", "재실행", "PRD 변경됐어", "F08만 다시", "리뷰 반영해서 고쳐줘", "테스트만 업데이트" 요청에 반드시 사용. 코드를 만들거나 고치는 요청은 이 스킬로 시작한다. 단순 질문이나 이슈 조회만 할 때는 사용하지 않는다.
---

# 개발 오케스트레이터

실행 모드: 서브에이전트(`Agent`) + 파일 계약. 에이전트 팀 도구(`TeamCreate`)가 있는 환경이면 같은 구성과 순서로 팀을 만들어도 된다.
이어서 고칠 때는 새로 띄우지 말고 `SendMessage`로 같은 에이전트에 보낸다. 모든 에이전트는 `model: "opus"`.

## 시작 전 확인
1. `git status`가 깨끗한지, 현재 브랜치가 무엇인지 확인한다.
2. `gh issue list`로 대상 이슈와 선행 이슈 상태를 읽는다 (선택 규칙: `portal-issues`).
3. MariaDB 시험에는 3399의 개발용 인스턴스가 필요하다(`backend/README.md`의 시작 명령). Docker는 쓰지 않는다.
4. Node는 26 LTS, Python은 3.14(`uv`)를 쓴다. 다르면 시작 전에 알린다.

## 단계 시작 (마일스톤마다 한 번)
| Task | 에이전트 | 산출물 |
|---|---|---|
| T001 API 계약 | backend-implementer-agent | `_workspace/01_backend_api-contract_s{N}.md` |
| T002 UX 스펙 | ui-ux-reviewer-agent (의존: T001) | `_workspace/02_ui-ux-reviewer_ux-spec_s{N}.md` |

**승인 ①** 두 문서를 사용자에게 요약해 보여 주고 승인받는다. 승인 후에만 UX 스펙을 `승인 상태: approved`로 바꾼다.

## 이슈 하나씩 반복
| 순서 | 내용 |
|---|---|
| 브랜치 | `main`에서 `feat/{이슈번호}-{짧은-영문}`, 이슈에 착수 댓글 |
| T003 | backend-implementer-agent: `backend` 라벨이 있을 때 |
| T004 | frontend-implementer-agent: `frontend` 라벨이 있고 UX 스펙이 approved일 때. T003과 병렬 |
| T005 | tester-agent: 완료 조건별 시험 (의존: T003, T004) |
| T006 | reviewer-agent: 변경분 리뷰 (의존: T003, T004). T005와 병렬 |
| 재작업 | Critical·Major는 해당 구현자에게 `SendMessage`, 다시 시험. 2회 뒤에도 남으면 사용자에게 보고 |
| PR | 시험 결과를 직접 확인하고 커밋, push, `gh pr create` (본문에 `Closes #N`, 시험 결과, 남은 항목) |

- `deploy` 라벨 이슈는 T003·T004 대신 devops-agent가 맡는다.
- PR 병합은 사용자가 한다. 병합 전에는 그 이슈에 의존하는 이슈를 시작하지 않는다. 독립 이슈는 `main`에서 진행해도 된다.
- 링크 도구(`link_issue`, `link_pull_request`)가 있으면 작업 중인 이슈와 PR을 스레드에 연결한다.

**승인 ②** 마일스톤의 이슈가 모두 닫히면 PRD 12장의 단계 완료 조건을 확인해 보고하고, 다음 단계로 갈지 묻는다.
**승인 ③** 실제 서버 배포는 항상 사용자 승인 후에만 한다.

## 데이터 전달
| 파일 | 작성자 |
|---|---|
| `_workspace/01_backend_api-contract_s{N}.md` | backend |
| `_workspace/02_ui-ux-reviewer_ux-spec_s{N}.md` | ui-ux-reviewer |
| `_workspace/03_{backend\|frontend}_issue-{번호}.md` | 구현자 |
| `_workspace/04_{tester\|reviewer}_issue-{번호}.md` | tester, reviewer |
| `_workspace/05_devops_issue-{번호}.md` | devops |

`_workspace/`는 지우지 않고 해당 PR에 함께 커밋한다. 계약을 바꿔야 하면 backend가 계약 파일을 먼저 고치고 frontend에 알린다.

## 재실행
| 요청 | 처리 |
|---|---|
| 다시 구현, PRD 변경 | 먼저 `portal-issues`로 차이를 동기화. 계약 파일은 `.bak`으로 백업하고 승인 ①부터 |
| F08·#N만 다시 | 그 이슈의 T003~T006만 |
| 리뷰 반영 | 최신 reviewer 보고서를 읽고 해당 구현자만 |
| 테스트만 | tester만 |

에이전트 추가·제거나 Task 의존 변경 같은 하네스 구조 변경은 청사진을 다시 보여 주고 승인받는다.

## 오류 처리
- 에이전트 실패: 1회 재시도, 또 실패하면 빠진 산출물을 명시해 보고한다.
- 문서 충돌: 기능은 PRD, 구현 방법은 TRD를 따르고 충돌 내용을 이슈 댓글에 남긴다.
- 시험 실패 상태에서는 PR을 "완료"로 보고하지 않는다.

## 시험 시나리오
1. "1단계 개발 시작해줘" → T001, T002를 만들고 승인 ①에서 멈춘다.
2. "비공개 프로그램이 검색에 노출되는지 점검해줘" → 구현 없이 reviewer와 tester만 실행한다.
3. "#18 진행해줘" (선행 #17 열림) → 시작하지 않고 선행 이슈를 알린다.
4. UX 스펙이 없는 상태의 "화면 구현해줘" → 코드를 쓰지 않고 T002부터 한다.
