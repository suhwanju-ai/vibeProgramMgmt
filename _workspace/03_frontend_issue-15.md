# 이슈 #15 ModelDock 연동과 한도 설정 (화면)

- 작성일: 2026-12-26, 브랜치 `feat/15-integrations` (커밋하지 않음)
- 기준: 3단계 UX 스펙(approved) 2장, 3장, D-12, 3단계 API 계약 3장. 계약 변경 요청 없음

## 만든 것 (`frontend/`)

| 위치 | 내용 |
|---|---|
| `src/pages/IntegrationsPage.tsx`, `routes.tsx`, `LoadingScreen.tsx` | `/admin/integrations`. 불러오기, 오류, 저장하지 않고 나갈 때의 확인(두 양식 함께) |
| `src/features/admin/integrations.ts` | API, 입력 검사, 주소 비교, 다시 받은 값과 입력 합치기 |
| `src/features/admin/ModelDockForm.tsx` | 주소, 키(라디오 3개), 모델, 제한 시간, 입력 길이 상한, 저장, 연결 시험 |
| `src/features/admin/LimitsForm.tsx`, `SaveNotice.tsx` | 횟수와 용량 한도, 저장 결과 알림 |
| `src/components/MemberNav.tsx` | 사이드바에 `연동과 한도`(구분선은 한 번), 768px 미만은 `관리` 버튼과 펼침 목록 |
| `src/components/SubmitButton.tsx` | 낭독 이름 앞말(`subject`), 다른 일을 기다리며 막기(`blocked`) |
| `src/components/Field.tsx` | 첫 오류로 옮길 때 `disabled` 입력을 건너뜀 |
| `integrations.test.ts`, `integrations-page.test.tsx`, `e2e/admin-integrations.spec.ts` | 새 시험 |
| `categories-page.test.tsx`, `e2e/admin-categories.spec.ts` | 바뀐 메뉴에 맞게 고침 |

키는 `mutate`의 인자로 넘기지 않아 요청 캐시에 남지 않고, 저장하면 입력란에서도 지운다.

## 스펙과 다르거나 스펙에 없어 정한 것

- 연결 시험은 주소와 모델 외에, `새 키 입력`을 고르고 비워 둔 키도 보내기 전에 막는다(3.3은 '주소와 모델만'). 보내면 키 없이 시험한 결과가 새 키의 결과처럼 보인다.
- 시험하는 동안 주소, 키, 모델을 고치면 결과 대신 `시험하는 동안 입력이 바뀌었습니다. 다시 시험해 주세요.`를 보여 준다.
- 주소가 저장된 적이 없을 때 주소 없이 새 키만 저장하려 하면 `ModelDock 주소를 입력해 주세요.`를 주소에 보여 준다. 그대로 보내면 친 키가 말없이 버려진다.
- 처음부터 주소가 없던 화면에서는 `연결이 해제되고…` 대신 키 묶음을 보여 준다.
- 창으로 돌아올 때 고치지 않은 칸은 새 값으로 바꾼다. 새 키를 친 상태면 주소는 바꾸지 않는다. 다른 관리자가 바꾼 주소로 그 키가 가는 일을 막는다.
- 주소의 형식과 http 규칙은 화면이 검사하지 않고 서버의 문구를 입력란에 보여 준다.

## 남은 것

- 화면 낭독기, 200% 확대, Firefox와 Safari, 실제 휴대폰의 화면 키보드는 확인하지 않았다.
- 실제 ModelDock으로는 시험하지 않았다. E2E는 `127.0.0.1`의 가짜 서버를 쓴다.

## 실행한 명령과 결과

종료 코드는 명령마다 파이프 없이 따로 받았다.

| 명령 | 종료 코드 | 결과 |
|---|---|---|
| `npx tsc --noEmit` | 0 | 오류 없음 |
| `npx vitest run` | 0 | 파일 20개, 시험 567개 통과 |
| `npx vite build` | 0 | |
| `E2E_PORT=8115 E2E_CHANNEL=chrome npx playwright test` | 0 | 107개 통과 (360px, 1280px) |

E2E는 작업 폴더에서 함께 진행 중인 백엔드 #15 코드로 실행했다. 백엔드가 더 바뀌면 다시 실행해야 한다.

## 리뷰 반영 (m2)

- 저장할 때 `api_key: null`은 화면이 등록된 키를 알고 있고 지우기로 한 때(`키 없이 연결`, 주소 비우기)만 보낸다. 등록된 키가 없는 줄 아는 화면은 `api_key`를 생략한다. 연결 시험은 지금처럼 `null`을 보낸다.
- 서버가 `fields.api_key`로 거절하면 설정을 다시 불러 그사이 등록된 키를 보여 준다. 연결 해제 중이면 키 묶음이 없으므로 양식 맨 위에 알린다.
- UX 스펙 3.2의 표와 설명을 계약 3.3에 맞췄다.
- 다시 실행(종료 코드 모두 0): `npx tsc --noEmit`, `npx vitest run`(571개), `npx vite build`, `E2E_PORT=8115 E2E_CHANNEL=chrome npx playwright test admin-integrations`(7개)
