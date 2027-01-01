# 에이전트 팀 구조 — 프로그램 관리 포털

생성일: 2027-01-01 · 스캔 대상: `.claude/agents/`(6개), `.claude/skills/`(8개)

이 문서는 포털을 **개발하는** Claude Code 하네스를 설명합니다. 포털 자체의 구조는 [시스템 아키텍처](system-architecture.md)에 있습니다.

## 하네스 그룹

### 포털 개발 — 활성

- 관련 에이전트: backend-implementer-agent, frontend-implementer-agent, ui-ux-reviewer-agent, tester-agent, reviewer-agent, devops-agent
- 관련 오케스트레이터 스킬: portal-dev-orchestrator
- 근거: 오케스트레이터가 에이전트 6개를 모두 이름으로 부르고, `CLAUDE.md`의 라우팅 표가 이 스킬을 가리킵니다. 스킬 이름이 모두 `portal-`로 시작합니다. 다른 그룹이나 잔재로 보이는 파일은 없습니다.

## 에이전트 목록

| 이름 | model | 역할 요약 | 사용 스킬(skills:) | 소속 그룹 |
|---|---|---|---|---|
| backend-implementer-agent | opus | API 계약 작성, FastAPI와 MariaDB 구현 | portal-backend-implement, portal-github-import | 포털 개발 |
| frontend-implementer-agent | opus | 승인된 UX 스펙으로 React 화면 구현 | portal-react-implement | 포털 개발 |
| ui-ux-reviewer-agent | opus | 구현 전 UX 스펙 작성. 코드는 쓰지 않음 | portal-react-implement | 포털 개발 |
| tester-agent | opus | 완료 조건별 시험 작성과 실행 | portal-test | 포털 개발 |
| reviewer-agent | opus | 권한 누출, 비밀 값, 입력 처리 리뷰 | portal-code-review | 포털 개발 |
| devops-agent | opus | 설치, 서비스, 백업과 복원 스크립트 | portal-deploy | 포털 개발 |

## 스킬 목록

| 이름 | 유형 | 역할 요약 | 소속 그룹 |
|---|---|---|---|
| portal-dev-orchestrator | 오케스트레이터 | 단계와 이슈를 순서대로 진행하고 에이전트를 부름 | 포털 개발 |
| portal-issues | 기타(이슈 관리) | PRD와 TRD의 기능을 GitHub 이슈로 등록하고 동기화 | 포털 개발 |
| portal-backend-implement | 구현 | 백엔드 구현 규칙 | 포털 개발 |
| portal-react-implement | 구현 | 화면 구현 규칙 | 포털 개발 |
| portal-github-import | 구현 | GitHub 자동 정리와 ModelDock 규칙 | 포털 개발 |
| portal-deploy | 구현 | 설치와 백업 스크립트 규칙 | 포털 개발 |
| portal-test | 기타(시험) | 시험 작성과 실행 규칙 | 포털 개발 |
| portal-code-review | 리뷰 | 리뷰 기준 | 포털 개발 |

`portal-issues`에는 이슈 목록 `references/catalog.json`과 동기화 스크립트 `scripts/sync_issues.py`가 딸려 있습니다.

## 요청별 시작점

`CLAUDE.md`의 라우팅입니다.

| 요청 | 스킬 |
|---|---|
| 구현, 수정, 재실행, "#N 진행해" | portal-dev-orchestrator |
| 이슈 등록과 동기화, 진행 상황, PRD 변경 반영 | portal-issues |
| 리뷰, 보안 점검만 | portal-code-review |
| 시험만 | portal-test |

## 오케스트레이터별 실행 흐름

### portal-dev-orchestrator

실행 방식은 서브에이전트 호출과 파일 계약입니다. 고칠 때는 새로 띄우지 않고 `SendMessage`로 같은 에이전트에 보냅니다.

**단계 목록**:

1. 시작 전 확인: `git status`, 대상과 선행 이슈, 3399의 개발용 DB, Node와 Python 버전
2. 마일스톤마다 한 번
   1. T001: backend-implementer-agent가 API 계약을 씁니다.
   2. T002: ui-ux-reviewer-agent가 계약을 읽고 UX 스펙을 씁니다.
   3. **승인 ①**: 사용자가 두 문서를 승인하면 UX 스펙을 `approved`로 바꿉니다.
3. 이슈마다 반복
   1. `main`에서 `feat/{이슈번호}-{짧은-영문}` 브랜치를 만듭니다.
   2. T003(백엔드)과 T004(화면)를 병렬로 합니다. 이슈의 라벨에 있는 것만 하며, T004는 UX 스펙이 승인된 뒤에만 합니다.
   3. `deploy` 이슈이면 T003, T004 대신 devops-agent가 맡습니다.
   4. T005(시험)와 T006(리뷰)을 병렬로 합니다.
   5. Critical, Major는 구현자에게 돌려보내고 다시 시험합니다. 2회 뒤에도 남으면 사용자에게 보고합니다.
   6. 시험 결과를 확인하고 `Closes #N`이 있는 PR을 만듭니다. **병합은 사용자가 합니다.**
4. **승인 ②**: 마일스톤이 끝나면 완료 조건을 보고하고 다음 단계를 묻습니다.
5. **승인 ③**: 실제 서버 배포는 항상 승인받은 뒤에만 합니다.

**호출 구조 (Mermaid)**: 구현과 검증은 참여자를 줄이려고 둘씩 묶었습니다.

```mermaid
sequenceDiagram
    actor U as 사용자
    participant O as portal-dev-orchestrator
    participant X as ui-ux-reviewer-agent
    participant I as 구현 에이전트
    participant V as tester, reviewer

    U->>O: 단계 시작 또는 이슈 번호
    O->>I: T001 API 계약, backend
    I-->>O: 01_backend_api-contract
    O->>X: T002 UX 스펙
    X-->>O: 02_ui-ux-reviewer_ux-spec
    Note over U,O: 승인 1 - 계약과 UX 스펙
    loop 이슈마다
        par T003 backend
            O->>I: backend 구현
        and T004 frontend
            O->>I: frontend 구현, UX 스펙 승인 뒤
        end
        I-->>O: 03 구현 보고
        par T005 시험
            O->>V: tester
        and T006 리뷰
            O->>V: reviewer
        end
        V-->>O: 04 시험, 리뷰 보고
        opt Critical 또는 Major, 최대 2회
            O->>I: SendMessage로 재작업
            I-->>O: 수정
            O->>V: 다시 시험
        end
        O-->>U: PR. 병합은 사용자
    end
    Note over U,O: 승인 2 - 마일스톤 완료
    Note over U,O: 승인 3 - 실제 서버 배포 전
```

`deploy` 이슈에서는 그림의 구현 에이전트가 devops-agent입니다.

### 산출물

| 파일 | 작성자 |
|---|---|
| `_workspace/01_backend_api-contract_s{N}.md` | backend |
| `_workspace/02_ui-ux-reviewer_ux-spec_s{N}.md` | ui-ux-reviewer |
| `_workspace/03_backend_issue-{번호}.md`, `_workspace/03_frontend_issue-{번호}.md` | 구현자 |
| `_workspace/04_tester_issue-{번호}.md`, `_workspace/04_reviewer_issue-{번호}.md` | tester, reviewer |
| `_workspace/05_devops_issue-{번호}.md` | devops |

## 코드와 다른 점

하네스 문서가 지금의 코드를 따라가지 못한 곳입니다. 고치지 않고 기록만 합니다.

| 파일 | 적힌 내용 | 지금 |
|---|---|---|
| `devops-agent.md`, `portal-deploy` | Windows 서버 설치만 설명 | 운영 서버는 Ubuntu(`deploy/ubuntu`) |
| `portal-dev-orchestrator` | Node 26 LTS | 개발은 24 이상(`frontend/package.json`), 서버가 받는 버전은 26.15.1 |
| `portal-react-implement` | 통계 카드를 만들지 않음 | `StatCards.tsx`가 있고 두 화면이 씀 |
