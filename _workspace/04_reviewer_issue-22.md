# 이슈 #22 리뷰

- 작성일: 2026-12-27, 브랜치 `feat/22-admin-screens`의 커밋 전 변경분과 새 파일
- 기준: 이슈 #22, PRD M-1, M-2, TRD 6장, 8.2, 12.4, 4단계 계약, 4단계 UX 스펙(approved)
- 결과: **Critical 0, Major 0, Minor 1.** 코드로는 완료 조건 두 개를 충족한다. 실제 동작은 시험 담당의 E2E 결과로 확정한다.
- 병합을 막는 지적은 없다.
- 방법: 코드 읽기(API 응답과 화면 타입은 양쪽을 함께 읽음), `tsc --noEmit`(종료 코드 0), `vitest run`(26개 파일, 743개 통과). m1은 저장소 밖 복사본에서 Vitest로 재현했다. 저장소의 코드는 고치지 않았고 Playwright와 pytest는 실행하지 않았다.

## Minor

**[Minor] m1. `frontend/src/components/use-list-notice.ts:14`: 뒤로 갔다가 앞으로 오면 지난 결과 알림이 다시 나온다.**

- 재현 (Vitest로 확인)
  1. `/admin/members`에서 상태를 `승인 대기`로 바꾸고 한 명을 승인한다. `…가입을 승인했습니다.`가 나온다.
  2. 브라우저의 뒤로 가기를 누른다. 조건이 달라져 알림이 사라진다.
  3. 앞으로 가기를 누르면 같은 알림이 다시 나온다.
- 원인: 조건이 다르면 숨기기만 하고 지우지 않는다. `change()`를 거치지 않는 이동에서는 `clear()`가 불리지 않는다. `/admin/programs`의 삭제 알림도 같은 훅을 쓴다.
- 영향: UX 3.5의 '조건을 바꾸면 지운다'와 다르고, 방금 다시 처리한 것처럼 보일 수 있다. 데이터는 바뀌지 않는다.
- 고칠 방향: `scope`가 달라지면 저장한 알림을 버린다. 위의 재현을 시험으로 더한다.

## 확인한 것

| 기준 | 결과 |
|---|---|
| `q`의 권한 | `CurrentAdmin`이 먼저 판단한다. 방문자 401, 회원 403이며 있는 회원, 없는 회원, 틀린 `q`에 같은 답이다(`test_permission`) |
| `q`의 입력 | `autoescape`로 `%`, `_`, `\`를 일반 문자로 다룬다. 이름과 이메일만 찾고 100자를 넘으면 422. 접속 로그는 `scope["path"]`만 남겨 검색한 이메일이 들어가지 않는다 |
| `owner.suspended` | 목록, 내 프로그램, 상세, 등록·수정 응답이 모두 `access.owner_suspended`를 거친다. 관리자가 아니면 늘 `false`이고, 수정하는 사이에 정지되어도 같다. `DUPLICATE_GITHUB_URL`에는 넣지 않았다 |
| `owner_id` | 화면은 `admin` 범위에서만 읽는다. 관리자용 목록 API를 따로 만들지 않아 권한 조건이 한 벌이다 |
| 재설정 링크 | 컴포넌트 상태에만 있다. 변경 요청은 `created`나 `gone`만 돌려줘 캐시에 남지 않는다. 기다리는 동안 사람이 바뀌면 버리고, `RequireMember`의 `key`가 화면을 새로 만든다. 누를 수 있는 링크가 아니다. API 응답은 `no-store`다 |
| 계약과 타입 | `Member`, `Program.owner`, `ProgramItem`, `ResetLink`가 서버 응답과 같다. TRD 8.2에 더한 두 내용도 코드와 같다 |
| `ConfirmDialog`, `Dialog` | 처음 초점, Esc, 휴대폰 뒤로 가기, 처리 중 닫기 막기가 그대로다. 확인 버튼의 기본값은 여전히 위험 버튼이라 앞 단계 화면은 바뀌지 않는다 |
| `StatusNotice` | 앞 단계가 쓰는 모양과 역할이 같다. `NoticeRegion`만 새로 더했다 |
| `ProgramList` | `/`와 `/my/programs`의 카드, 빈 화면, 버튼이 그대로다. 표, 알림 자리, 삭제는 `admin`에서만 그린다 |
| `DeleteProgram` | 요청과 결과 판단은 그대로 옮겼다. 갈 곳과 문구가 바뀐 것은 UX 5장(D-20)대로다 |

### 앞 단계 시험

약해진 확인은 없다.

| 파일 | 판단 |
|---|---|
| `admin-categories.spec.ts` | 관리자의 링크 수 5 → 7. 메뉴 둘이 늘었다 |
| `admin-integrations.spec.ts` | 첫 링크가 `회원 관리`로 바뀌었다. 화면 안에 보이는지, 초점, Esc 확인은 그대로다 |
| `import`, `private-source`, `reimport.spec.ts` | 관리자 로그인만 `beforeAll`로 옮겼다. `expect`는 지우지 않았고 `E2E_ORIGIN`은 `baseURL`과 같은 값이다. 설정 되돌리기는 `afterEach`에 남아 있다 |
| `programs.test.tsx`, `categories-page`, `integrations-page`, `conditions.test.ts` | 스펙이 바꾼 값에 맞췄고 확인을 더했다 |
| 백엔드 `test_programs.py`, `test_program_list.py` | `owner`를 통째로 비교하는 것을 유지하고 `suspended`를 더했다 |

## 미확인

- E2E와 백엔드 시험 전체의 통과 여부. 백엔드 1,391개와 E2E 187개 통과는 구현자의 기록이다.
- E2E 로그인 한도(한 주소에서 15분에 100번)의 여유. 구현자의 첫 실행은 이 한도 때문에 실패했다. 시험 담당이 로그인을 더하면 429가 다시 날 수 있다.
- 화면 낭독기, 200% 확대, HTTPS가 아닌 실제 주소에서의 링크 복사.
