# #79 AI 도움말 (F26): 화면

- 기준: `02_ui-ux-reviewer_ux-spec_f26.md`(approved, D-37~D-41 기본값), `01_backend_api-contract_f26.md`
- 계약에 없는 필드는 쓰지 않았고 계약에서 바꿀 것도 없다.

## 만든 것 (`frontend/src/`)
| 파일 | 내용 |
|---|---|
| `features/help/HelpProvider.tsx`, `help-context.ts` | 회원 ID에 묶은 대화, 입력, 기다리는 질문. 메모리에만 둔다. 회원이 바뀌면 지우고 요청을 끊는다 |
| `features/help/HelpPanel.tsx`, `HelpButton.tsx` | 패널(768px 미만 모달, 이상 오른쪽)과 위쪽 막대의 버튼 |
| `features/help/help.ts` | 요청, 입력 규칙, 예시, 실패 문구 |
| `features/help/answer-text.tsx` | `SafeMarkdown`을 첫 답을 기다리는 동안 받는다 |
| `features/help/use-visible-area.ts`, `components/use-wide.ts` | 화면 키보드를 뺀 높이, 768px 판단 |
| `AppShell`, `MemberNav`, `Icon`, `Field`, `TextAreaField`, `index.css`, `conditions.ts` | 연결, 물음표, `maxRows`, 모달 동안 뒤 스크롤 막기, 보이지 않는 문자 규칙 공유 |
| `test-setup.ts`, `test-utils.tsx` | jsdom에 없는 `dialog.show`와 `matchMedia`, `stubWidth` |

## 스펙에 없어 정한 것
- `SafeMarkdown`을 처음부터 묶으면 첫 화면의 `index` 파일이 73KB에서 212KB가 되어 늦게 받는다(지금 87KB). 받지 못하면 답을 꾸미지 않은 글자 그대로 보인다.
- 예시를 눌러 보낸 첫 답이 오면 누른 버튼이 사라지므로 초점을 대화 영역에 둔다. 그대로 두면 초점을 잃는다.
- 예시로 보낸 질문은 취소해도 입력란에 넣지 않는다. 쓰던 글을 덮어쓰기 때문이다. 초점은 입력란으로 간다.
- 두 번 누르기의 두 번째 누름은 무시한다. `질문 보내기`와 `취소`가 같은 자리라 바로 취소되거나 다시 보내진다.
- 글자 수는 스펙의 그림대로 입력란 이름 오른쪽에 둔다.
- 펼친 `관리` 메뉴에서 Esc를 누르면 메뉴만 닫히도록 `AdminTab`이 그 키를 처리했다고 표시한다.

## 확인
| 명령 | 결과 |
|---|---|
| lint | **`package.json`에 lint 스크립트와 도구가 없어 실행하지 못했다** |
| `tsc --noEmit` | 종료 코드 0 |
| `vitest run --maxWorkers=4` | 파일 36개, 시험 1,026개 통과(새 시험 34개) |
| `vite build` (임시 폴더로) | 성공. `frontend/dist`는 만들지 않았다 |

빌드를 설치된 Chrome에서 가짜 API 응답과 `default-src 'self'` CSP로 열어 봤다. 포트는 열지 않았다.

- 1280px: 폭 420px, 입력란 2~6줄, 답의 첫 줄 보임, 위를 읽는 동안 안 움직임, 본문에서 Esc로 닫아도 스크롤과 초점 유지, 확인 창의 Esc는 확인 창만 닫음, 너비를 바꿔도 초점과 입력 유지
- 360px: 위쪽 막대 한 줄, 버튼 44px, 로그아웃과 8px, 화면 전체, 가로 넘침 없음, 이동하면 닫히고 h1로 초점, 높이 340px에서도 `질문 보내기` 보임

## 확인하지 않은 것
- 실제 백엔드와 ModelDock, e2e(새로 쓰거나 실행하지 않음)
- 실제 휴대폰의 화면 키보드와 뒤로 가기, 실제 한글 입력기, 화면 낭독기, 200% 확대, 사파리와 파이어폭스
- 좁은 화면에서 `관리` 메뉴를 펼친 채 패널을 연 경우의 Esc
- `field-sizing`이 없는 브라우저에서는 입력란이 저절로 커지지 않고 손잡이로 늘린다
