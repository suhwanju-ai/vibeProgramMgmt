# 이슈 #29 리뷰: 프로그램별 의견·개선 요청과 답변

- 대상: `feat/29-feedback`의 `main` 대비 변경분(커밋 전, 새 파일 포함)
- 기준: `portal-code-review`, `01_backend_api-contract_s5.md` 2·4·5·6장, `02_ui-ux-reviewer_ux-spec_s5.md` 2·5·6장
- 방법: 코드를 읽어 확인했다. 시험, 검사, 빌드는 실행하지 않았다. 아래 재현 순서도 코드에서 끌어낸 것이며 직접 재현하지는 않았다.

## 결과

Critical 0, Major 0, Minor 4. 병합을 막는 문제는 찾지 못했다. M-1부터 고치기를 권한다.

## Minor

**M-1. [Minor] `frontend/src/features/feedback/ReplyForm.tsx:66,77,104` — 응답을 잃은 저장 뒤에 되돌리면 아무것도 보내지 않고 닫힌다**
- 재현: 소유자가 답변을 쓰고 저장 → 서버는 저장했지만 응답이 끊김(연결 실패, 5xx) → 오류를 보고 답변을 지워 처음 값으로 되돌린 뒤 `저장` → `base`가 양식을 연 때의 값이라 `isDirty()`가 `false` → 요청 없이 `onClose()`.
- 결과: 소유자는 답변이 없다고 알지만 작성자에게는 답변이 보인다. 상태도 같다. 카드는 다음에 다시 부를 때까지 옛 값을 보인다. `취소`로 닫아도 카드가 옛 값이다.
- 스펙 6.4의 '다시 보내도 결과가 같다'는 같은 값을 다시 보낼 때만 맞다.
- 방향: `isOutcomeUnknown` 오류가 한 번이라도 났으면 보냈던 항목은 `base`와 같아도 다시 보내고, 닫을 때 `refreshFeedback`을 부른다.

**M-2. [Minor] `frontend/src/features/feedback/FeedbackForm.tsx:65`, `frontend/src/features/programs/DeleteProgram.tsx:38-41` — 프로그램을 지운 뒤의 주소 기록으로 돌아갈 때 쓰던 의견을 묻지 않고 버린다**
- 원인: `programDeleted`가 이동 한 번이 아니라 `/admin/programs`의 주소 기록(`location.state`)에 남는다.
- 재현: 관리자가 상세에서 프로그램 A를 지움 → `/admin/programs`로 옮겨짐 → 목록에서 남의 프로그램 B를 엶 → 의견을 쓰다가 브라우저의 뒤로 가기 → `wasProgramDeleted(nextLocation)`이 `true`라 확인 없이 떠나고 입력이 사라진다.
- 방향: 지운 프로그램의 ID를 state에 넣어 이 양식의 `programId`와 비교하거나, `historyAction`이 `POP`이면 state를 보지 않는다.

**M-3. [Minor] `FeedbackForm.tsx:81-89,207`, `FeedbackList.tsx:168-174,395` — 보내는 중에 뜬 이탈 확인이 성공한 뒤에도 남는다**
- 재현: `보내기`나 `저장`을 누르고 답이 오기 전에 메뉴를 누름 → 이탈 확인이 뜸 → 저장 성공 → `asking`만 지우고 `blocker`는 `blocked`로 남아, 이미 저장됐는데 '입력한 내용이 사라집니다.'가 계속 보인다. 알림과 초점은 대화 상자 뒤에 있다.
- 데이터는 잃지 않는다.
- 방향: 성공하면 `blocker.state === "blocked"`일 때 `proceed()`나 `reset()`을 부른다.

**M-4. [Minor] `FeedbackForm.tsx:71-72`, `frontend/src/pages/ProgramPage.tsx:154-160` — 양식이 연 채로 사라지면 상세의 자동 새로고침이 꺼진 채 남는다**
- 재현: 공개 프로그램에서 의견 양식을 연 채 다른 탭에서 로그아웃 → 이 탭으로 돌아오면 회원 확인으로 방문자가 됨 → `MemberFeedback`은 사라지지만 `onOpenChange(false)`가 불리지 않아 `writingFeedback`이 `true`로 남음 → 이 화면을 떠날 때까지 창에 돌아와도 프로그램을 다시 부르지 않는다. 그 뒤 비공개로 바뀌어도 이미 받은 내용이 계속 보인다.
- 방향: effect의 정리 함수에서 `false`를 알린다.

## 중점 항목별로 확인한 것

| 항목 | 확인한 내용 |
|---|---|
| 비공개 프로그램 노출 | 목록과 `total`이 같은 조건(`feedback_visible_to`)을 쓴다. 볼 수 없는 `program_id`는 빈 목록이고, 메뉴의 수는 `Program.owner_id`가 본인인 것만 센다. 볼 수 없게 된 프로그램의 의견은 작성자에게도 목록에서 빠지고 `PATCH`·`DELETE`가 `404`다. 화면은 삭제와 비공개를 구분해 말하지 않는다 |
| 의견과 답변의 범위 | 작성자, 소유자, 관리자 밖으로 나가는 경로를 찾지 못했다. 회원 ID와 이메일은 응답에 없다 |
| 권한 | 상태·답변은 소유자와 관리자, 삭제는 작성자와 관리자다. 쓰기 트랜잭션에서 회원 행을 잠근 뒤 다시 확인한다. `box=all`은 회원에게 `403` |
| 동시 변경 | 의견 행을 `FOR UPDATE`와 `populate_existing`으로 다시 읽고 바뀐 열만 고친다. 상태만 바꾼 요청이 남의 답변을 되돌리지 않는다. 화면도 달라진 항목만 보낸다. 같은 항목은 나중 것이 남는다(계약 4.4) |
| 잠금 순서 | 회원 → 의견이다. 쓰기는 회원 → (외래 키로) 프로그램, 프로그램 삭제는 회원 → 프로그램 → 의견이다. 서로 거꾸로 잡는 경로를 찾지 못했다 |
| 횟수 제한 | 저장 전에 자리를 차지하므로 동시 요청으로 넘을 수 없다. 지우고 다시 써도 횟수는 돌아오지 않는다. 실패했을 때만 돌려준다. 서버를 다시 시작하면 초기화되는 것은 TRD 6.4에 적힌 한계다 |
| XSS | 의견과 답변은 React의 글자 노드로만 그린다. `SafeMarkdown`, `dangerouslySetInnerHTML`, 주소 자동 링크가 없다 |
| 로그 | `hide_parameters`, 예외 문구를 빼는 로그 형식, 경로만 남기는 접속 기록으로 본문과 답변이 남지 않는다. 저장 실패 때의 시험도 있다 |
| 화면 캐시 | 로그아웃과 계정 전환 때 `me`를 뺀 캐시를 비운다. 의견함은 `RequireMember`의, 상세 패널은 `MemberFeedback`의 `key={me.id}`로 새로 만들어져 이전 목록, 삭제 대화 상자, 임시 표시가 남지 않는다. 늦게 온 변경 응답은 `isCurrentMember`로 버린다 |
| 계약과 화면 타입 | `routers/feedback.py`의 `FeedbackItem`과 `feedback.ts`의 `Feedback`은 항목과 `null` 여부가 같다. 쿼리 이름과 값도 같다 |
| 스키마 | `0015`, `models.py`, 계약 5장, TRD 5.2가 서로 맞는다 |

## 미확인

- 실제 브라우저와 백엔드를 연결한 동작. 의견의 e2e 시험은 없다(`03_frontend_issue-29.md`에도 적혀 있다).
- 360px, 화면 낭독기, 200% 확대.
- 동시에 작성 중인 시험의 내용과 결과. 리뷰한 뒤에 바뀐 파일은 보지 않았다.
