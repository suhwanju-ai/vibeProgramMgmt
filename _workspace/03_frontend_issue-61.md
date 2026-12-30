# #61 README.md로 초안 만들기: 화면

- 계약: `01_backend_api-contract_f25.md`. 등록 화면(`/programs/new`)에만 있다.
- UX 스펙: F25만의 승인된 스펙은 **없다**. 오케스트레이터의 지시에 따라 계약의 '화면' 절과, 승인된 3단계 스펙(자동 정리)의 방식을 따랐다.

## 바꾼 것 (`frontend/src`)

| 파일 | 내용 |
|---|---|
| `features/imports/ReadmePanel.tsx` | 새 영역 `README.md로 초안 만들기`(자동 정리 영역 바로 아래)와 등록 버튼 위의 상태 줄 |
| `features/imports/use-readme-draft.ts` | 요청, 취소, 결과 적용, 화면 상태 |
| `features/imports/readme-draft.ts` | 파일 검사(확장자, 512KB, 빈 글, 100,000자), API 호출, 초안 변환 |
| `features/imports/use-panel-focus.ts` | `use-import-job.ts`에 있던 초점 처리를 옮겨 두 영역이 함께 쓴다 |
| `features/imports/use-import.ts` | 초안 적용(`planFill`)을 함께 쓰게 나누고, README를 정리하는 동안 GitHub 정리를 막는다 |
| `features/imports/fill.ts` | `planFill`에 초안이 다루는 항목(`covered`)을 더했다. 넘기지 않으면 전과 같다 |
| `ImportOutcome.tsx`, `ImportPanel.tsx`, `ProgramForm.tsx` | 공용 부품을 내보내고 영역을 넣었다 |
| `api/client.ts` | `api.post`가 취소 신호를 받는다 |
| `features/imports/readme.test.tsx` | 새 시험 |

## 계약에 없어 정한 것

- 항목을 비우지 않는 경우: README로 만들지 않는 `version`과 `website_url`, 그리고 `partial`일 때 이름을 뺀 모든 항목은 GitHub에서 채운 값을 그대로 둔다. ModelDock이 실패했을 때 앞의 초안이 지워지지 않게 하려는 것이다. `succeeded`이면 나머지는 `planFill` 그대로라, 앞에서 자동으로 채우고 고치지 않은 값이 새 초안에 없으면 비워진다.
- 앞서 GitHub로 채운 양식이면 등록할 때 **그 GitHub 작업의** `import_job_id`는 전처럼 보낸다. 빼면 비공개 저장소의 공개 확인이 사라진다.
- 동의를 기다리던 GitHub 작업은 서버가 취소하므로, README 정리가 끝나면 다시 읽어 '취소되었습니다'로 보여 준다.
- 화면을 떠나거나 새로고침하면 결과를 받을 수 없다. 기다리는 동안 이 점을 화면에 적어 둔다.
- 기다리지 않기를 눌러도 서버의 작업은 끝날 때까지 남을 수 있다. 그동안 새로 시작하면 409 문구가 나온다.

## 긴 요청

화면 코드(`api/client.ts`)와 Vite 프록시, `Caddyfile`에는 응답을 기다리는 시간 제한을 둔 곳이 없다. 가짜 시계로 20분을 기다려도 화면이 요청을 끊지 않는 것을 시험했다.
**남은 위험:** 브라우저 자체의 제한은 화면에서 바꿀 수 없고, 실제로 재 보지 않았다. 제한 시간은 600초까지 설정할 수 있고 한 번 다시 요청하므로 최대 약 20분이다. 기본값 120초면 약 4분이다.

## 확인

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `npm run typecheck`와 같은 `tsc --noEmit` | 0 | |
| `npm test` | 0 |  Test Files 28 passed (28); Tests 763 passed (763); |

- 5173 개발 서버를 Chrome으로 열고 `/api`를 가로채 360px과 1280px을 봤다. 가로 넘침이 없고, 키보드로 파일 창이 열리고, 사라지는 버튼에 있던 초점은 영역 제목으로 간다.
- 하지 않은 것: 실제 백엔드·ModelDock과의 연결, 기존 Playwright E2E, 화면 낭독기, 실제 휴대폰.

## 리뷰 반영 (Minor 2건)

- README에 `# 제목`이 없어 이름이 비면 `succeeded`여도 앞에서 채운 이름을 지우지 않는다.
- UTF-8이 아닌 파일은 `TextDecoder`의 `fatal`로 보내기 전에 막는다. BOM이 없는 UTF-16의 영문은 UTF-8로도 읽히므로 NUL이 있으면 함께 막는다.
- 서버 동시 한도의 `429 RATE_LIMITED`는 고칠 것이 없었다. 서버 문구와 `Retry-After`로 계산한 시각이 함께 보이는 것을 시험으로 확인했다.
- `tsc --noEmit` 종료 코드 0, `npm test` 종료 코드 0 (파일 28개, 시험 769개 통과).
