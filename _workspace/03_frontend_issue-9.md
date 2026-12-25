# 이슈 #9 같은 GitHub 주소 알림 (화면)

- 작성일: 2026-12-26, 브랜치 `feat/9-duplicate-url` (커밋하지 않음)
- 기준: 2단계 UX 스펙(approved) 7.2, 2단계 API 계약 4.4. 계약 변경 요청 없음

## 만든 것 (`frontend/`)

| 위치 | 내용 |
|---|---|
| `src/features/programs/DuplicateAlert.tsx` | 양식 맨 위 알림. 나타나면 초점을 받는다. 프로그램은 새 탭으로 연다 |
| `src/features/programs/ProgramForm.tsx` | 알림 표시, `그래도 등록`/`그래도 저장`, `주소 고치기` |
| `src/features/programs/program.ts` | `error.details.programs` 읽기, `confirm_duplicate` |
| `src/api/client.ts`, `errors.ts` | `ApiError.details` |
| `e2e/duplicate-url.spec.ts` | 등록 확인, 주소 고치기, 수정 확인 |

## 확인(`confirm_duplicate`)을 보내는 규칙

- 확인은 알림의 버튼을 누른 그 저장 한 번에만 쓴다. 상태로 남기지 않는다. 보내기 직전에 지금 양식의 주소가 알림을 띄운 주소와 같을 때만 넣는다.
- 버튼을 누르면 화면에 보이는 지금 입력값을 다시 검사해 보낸다. 종류를 바꿔 지워지는 값이 있으면 그 확인 대화 상자도 다시 거친다.
- 아래에서는 앞의 확인을 쓰지 않는다. 다음 저장에서 서버가 다시 알리면 새로 확인받는다.
  - 일반 저장 버튼, 주소를 고침(원래대로 되돌려도), 종류 확인을 취소함
  - 응답을 잃음, `EDIT_CONFLICT`와 그 `다시 시도`, 로그인이 끝났다가 돌아옴
- 보내는 동안 GitHub 주소는 `readOnly`다(스펙에 없는 추가). 기다리는 중에 고치면 다른 주소의 알림이 나타나기 때문이다. 공개 범위는 #8대로 막혀 있다.
- `details`를 읽지 못하면 목록 없이 알림만 보여 준다.

## 실행한 명령과 결과

| 명령 | 결과 |
|---|---|
| `npx tsc --noEmit` | 종료 코드 0 |
| `npx vitest run` | 파일 10개, 시험 242개 통과 (새 시험 15개. 리뷰 Minor 1의 응답을 잃은 수정 2개 포함) |
| `E2E_CHANNEL=chrome npm run test:e2e` | 7개 통과 (360px, 1280px). 작업 폴더의 백엔드 변경과 함께 실행 |

- 처음 한 번의 `vitest run`에서 이 이슈의 시험 외에 다른 파일의 시험 하나도 실패했다. 이름을 남기지 못했고 이후 4회에서는 나오지 않았다.
- 360px 알림 화면은 눈으로 확인했다. 화면 낭독기와 200% 확대는 확인하지 않았다.
