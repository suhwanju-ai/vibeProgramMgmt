# #29 프로그램별 의견과 답변: 화면

- 기준: `02_ui-ux-reviewer_ux-spec_s5.md` 2, 5, 6장(D-22~D-26 기본값), `01_backend_api-contract_s5.md` 4장

## 만든 것
| 화면 | 내용 | 파일 |
|---|---|---|
| `/my/feedback` | 구분, 조건, 의견 목록, 답변과 상태, 삭제 | `FeedbackPage`, `FeedbackList`, `FeedbackEntry`, `ReplyForm`, `DeleteFeedbackDialog` |
| 상세 | 패널 `의견과 개선 요청` | `ProgramFeedback`, `FeedbackForm` |
| 메뉴 | `의견함`과 새 의견 수 | `MemberNav`, `AppShell`, `Icon`(`message`) |
| 프로그램 삭제 확인 | 의견도 지워진다는 문장 | `DeleteProgramDialog` |

- API 호출, 조건, 받아 둔 목록의 갱신은 `features/feedback/feedback.ts`에 모았다. 떠날 때 묻기와 입력 되살리기는 `unsent-input.tsx`다.
- 의견과 답변은 일반 글자로만 그린다. `SafeMarkdown`도 쓰지 않는다.

## 스펙에 없어 정한 것
- 보낸 답을 잃었을 때, 보내기 전의 목록을 받아 둔 적이 없고 같은 글이 있으면 새것인지 알 수 없다. 성공으로 치지 않고 `이미 보내졌을 수 있습니다. …`를 보인다.
- 의견을 쓰는 동안에는 창에 돌아와도 프로그램을 다시 부르지 않는다. 그사이 지워졌으면 화면이 404로 바뀌어 입력을 잃기 때문이다.
- 관리자가 의견을 쓰다가 그 프로그램을 지우면 떠날지 묻지 않는다.
- 상세의 `내가 남긴 의견`에는 `can_respond`가 `true`여도 답변 버튼을 두지 않는다. 답하는 곳은 의견함 하나다.
- 되살리는 답변은 고친 항목만 남긴다. 그사이 다른 사람이 바꾼 상태를 되돌리지 않는다.
- 새 의견 수를 다시 부르지 못하면 이전 수도 지운다.
- 의견 양식에서 종류만 고르고 내용이 비었으면 떠날 때 묻지 않는다.

## 확인
| 명령 | 결과 |
|---|---|
| `tsc --noEmit` | 종료 코드 0 |
| `vitest run` | 파일 32개, 시험 862개 통과 |
| `vite build` (임시 폴더로) | 성공. `frontend/dist`는 건드리지 않았다 |

설치된 Chrome에서 임시 빌드를 가짜 API 응답으로 열어 봤다.

- **360px 관리자 탭 5개:** 한 칸 66.4px, 가장 긴 `내 프로그램` 63.5px. 다섯 화면에서 각각 현재 탭(굵은 글자)일 때 모두 한 줄이다. 간격은 줄이지 않았다. 여유는 약 3px이다.
- 320px에서는 `내 프로그램`이 두 줄이 된다(지원 폭 밖).
- 탭의 `99+`가 세로로 쪼개져 이름을 가리던 것을 찾아 고쳤다.
- 360px과 1280px에서 긴 이름, 띄어쓰기 없는 400자, 2,000자 글에 가로 넘침이 없다.
- 두 폭에서 키보드로 의견을 보냈고, 저장하거나 보낸 뒤의 초점이 스펙대로다.

새 시험은 `feedback-page.test.tsx` 36개와 `feedback.test.ts` 6개다. 메뉴, 패널 순서, 삭제 문구가 바뀐 기존 시험을 고쳤다. e2e는 `admin-categories.spec.ts`와 `program-detail.spec.ts`를 고쳤고 실행하지 않았다.

## 확인하지 않은 것
- 실제 백엔드와의 연결, Playwright 시험 전체. 의견의 e2e 시험은 쓰지 않았다
- 이 PC에는 지금 Playwright 버전의 Chromium이 없다. 시험하려면 `E2E_CHANNEL=chrome`을 주거나 `npx playwright install`이 필요하다
- 화면 낭독기, 실제 휴대폰, 200% 확대

## 리뷰 결함 수정 (M-1~M-4)

위의 표와 '확인하지 않은 것'은 처음 구현 때의 기록이다. 지금 결과는 아래와 같다.

| ID | 결과 | 고친 파일 (`frontend/src/features/`) |
|---|---|---|
| M-1 | 고침. 답을 잃은 저장에 담았던 항목은 처음 값으로 되돌려도 다시 보낸다(상태도 같다). 그대로 닫거나 떠나면 목록을 다시 부른다. 보내기 전의 회원 확인에서 실패한 것은 보낸 것으로 치지 않는다 | `feedback/feedback.ts`, `feedback/ReplyForm.tsx` |
| M-2 | 고침. 주소 기록에 지운 프로그램의 ID를 두고, 쓰던 의견의 프로그램과 같을 때만 묻지 않는다 | `programs/program.ts`, `programs/DeleteProgram.tsx`, `feedback/FeedbackForm.tsx` |
| M-3 | 고침. 저장되면 확인 창을 닫고 멈춘 이동은 취소한다. 화면에 남아 결과 알림을 보인다. 의견 양식과 답변 양식 모두 같다 | `feedback/FeedbackForm.tsx`, `feedback/FeedbackList.tsx` |
| M-4 | 문제가 안 되어 고치지 않음 | - |

**M-4의 근거:** 상세 화면은 `OpenToAll`(`auth/guards.tsx`) 아래에 있다. 보던 회원의 로그인이 끝나면 이 틀이 상세를 통째로 내리고 로그인 화면으로 옮긴다. 리뷰가 말한 `writingFeedback`도 함께 사라지므로 새로고침이 꺼진 채 남지 않고, 프로그램 내용도 남지 않는다. 시험 담당이 '다른 화면으로 옮겨졌다'고 본 것과 같다. 이 동작을 지키는 시험을 더했다.

- 고치기 전에 실패를 확인한 시험: M-1 2개, M-2 1개, M-3 2개(의견, 답변). M-1의 '보내기 전에 실패' 시험과 M-4 시험은 고치기 전에도 통과한다.
- `e2e/feedback.spec.ts`에 M-1을 실제 서버로 보는 시험 1개를 더했다.

| 검사 | 결과 |
|---|---|
| `tsc --noEmit` | 종료 코드 0 |
| `vitest run` | 파일 32개, 시험 869개 통과 |
| `vite build` | 작업 폴더의 `frontend/dist`를 새로 만듦 |
| `playwright test feedback.spec.ts` (`E2E_CHANNEL=chrome`) | 19개 통과(준비 1개, 360px과 1280px 9개씩) |

8099 서버는 작업 폴더의 `backend/.venv` 파이썬으로 실행됐고, 첫 화면이 새 `dist/index.html`과 같았다. `/api/feedback`은 401이었다.

**남은 것**
- M-1에서 양식을 닫은 뒤 목록을 다시 부르는 것까지 실패하면 카드는 옛 값이다. 그 상태로 다시 열어 저장하면 옛 값과 비교한다.
- M-2~M-4는 Vitest로만 확인했다. 나머지 e2e는 이번 수정 뒤에 다시 돌리지 않았다.
