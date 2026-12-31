# #65 리뷰: AI 초안의 사용법과 README.md로 다시 정리

- 대상: `feat/65-usage-reanalyze`의 커밋하지 않은 변경 (HEAD `8852812` 기준)
- 기준: 이슈 #65, `01_backend_api-contract_f27.md`, PRD 5.3, TRD 7.4~7.6·8.2·8.3
- 결과: Critical 0, Major 0, Minor 4. 권한 누출, 비밀 값 노출, 고르지 않은 값이 말없이 바뀌는 경로는 찾지 못했다.

## Minor

1. **[Minor] `frontend/src/features/imports/compare.ts:71` (`findTypeBlock`) — README로 종류를 바꾸면 초안이 다루지 않는 다운로드 주소나 스토어 주소가 지워질 수 있다.**
   - 재현 조건: 다운로드 주소가 있는 로컬 프로그램에서 README 초안의 종류가 `app`이고, 회원이 `종류`를 골라 확인 창의 `바꿔서 적용`을 누른다. 반대로 스토어 주소가 있는 앱이 `local`로 바뀔 때도 같다.
   - 확인: 비교 함수를 따로 묶어 실행했다. local→app은 막히지 않고 `erased`가 `download_url, install_guide`, app→local은 `store_urls`였다. 서버는 `CLEARED_BY_TYPE`(`backend/app/services/programs.py`)으로 지운다.
   - 말없이 지우지는 않는다. 행의 안내와 확인 창이 지워질 항목과 되돌릴 수 없음을 알린다. 그래서 Minor로 두었다.
   - 다만 접속 주소는 같은 까닭으로 막으면서 이 둘은 막지 않아 규칙이 다르다. "초안이 다루지 않는 항목은 지우지 않는다"가 꼭 지킬 조건이면 고쳐야 한다.
   - 고칠 방향: README 초안이면 `erased`에 `covered` 밖의 항목이 있을 때 종류를 막는다. 받아들인다면 결정으로 적는다. 이 경우의 시험은 없다.

2. **[Minor] `frontend/src/pages/ReimportPage.tsx:62`, `:79` — ModelDock이 실패한 GitHub 결과(`partial`)가 온전한 README 비교를 없앤다.**
   - 재현 조건: GitHub 주소가 있는 프로그램에서 README 정리가 성공해 비교가 보인다. 이어서 `정리 시작`을 누르고 ModelDock이 실패하면 작업이 초안이 있는 `partial`로 끝난다. `job`이 앞서므로 README 비교가 사라지고 `readmeSource`도 지워진다.
   - 영향: README 초안은 서버에 없어 되살릴 수 없고, 다시 만들려면 하루 횟수를 1회 더 쓴다. 저장된 값은 바뀌지 않는다. 반대 방향(README `partial`)은 `showReadme`가 막고 있다.
   - 코드로 판단했다. `나중에 끝난 쪽만 비교` 시험은 GitHub가 성공한 경우만 본다.
   - 고칠 방향: README 비교가 있을 때 GitHub 결과가 `partial`이면 비교를 바꾸지 않는다.

3. **[Minor] `frontend/src/features/imports/ImportOutcome.tsx` (`RetryButton`) — README를 정리하는 동안 GitHub 영역의 `다시 시도`를 눌러도 아무 일도, 안내도 없다.**
   - 재현 조건: GitHub 정리가 `partial`로 끝난 화면에서 README를 고르고, 기다리는 동안 GitHub 영역의 `다시 시도`를 누른다. `isBusy()`가 참이라 `start`가 바로 끝난다. 이때 `StartRow`는 숨겨져 있어 `blocked` 문구도 나오지 않는다.
   - 잘못된 요청은 나가지 않는다. 코드로 판단했다.
   - 고칠 방향: 막힌 동안 `aria-disabled`로 두고 까닭을 보여 준다.

4. **[Minor] `PRD.md` 5.3(G-4, G-6)·8.2, `TRD.md` 7.6 — 기준 문서에 이번 요구가 다 들어가지 않았다.**
   - G-4의 항목 목록과 PRD 8.2의 답 예시에 사용법이 없다. README.md로 다시 정리하는 것과, 그때 `import_job_id` 없이 저장하는 것이 두 문서에 없다. TRD 7.4, 7.5, 8.3은 맞춰져 있고 지시문은 코드와 글자까지 같다.
   - 고칠 방향: PRD는 요구 변경이므로 사용자 확인을 받아 더한다.

## 확인한 것

시험은 지시대로 돌리지 않았다. 따로 적지 않으면 코드를 읽어 판단했다.

| 항목 | 결과 |
|---|---|
| 초안이 다루지 않는 항목 | README 비교에서 버전, 접속 주소, GitHub 주소는 행에도 `PATCH`에도 없다. 상태, 공개 범위, 분류 등은 비교 대상이 아니다. 예외는 Minor 1뿐이다 |
| 빈 값 | `null`, `[]`, 빈 글자는 `withDraft`에서 빠져 저장된 값을 지우지 않는다 |
| `partial`, 실패 | `partial`은 이름만 다룬다. 앞의 비교가 있으면 그대로 두고, 없으면 이름이 다를 때만 비교를 만든다. 요청 실패는 비교를 바꾸지 않는다 |
| 고른 항목만 저장 | 처음에는 선택이 없고, 고른 항목과 `expected_updated_at`만 보낸다. 서버도 보낸 항목만 바꾼다 |
| 버전 충돌 | 비교의 기준은 README가 끝난 뒤 새로 읽은 프로그램이다. `EDIT_CONFLICT`면 최신 값으로 비교를 다시 만들고, 남이 바꾼 항목의 선택을 풀고, 저절로 다시 보내지 않는다. 서버는 행을 잠근 채 비교한다 |
| 화면 접근 | 상세의 버튼과 `/reimport`는 `can_edit`(소유자, 관리자)일 때만 열린다. 볼 수 없으면 404, 볼 수만 있으면 403 화면이다. 저장은 서버의 `find_editable_program`이 다시 막는다 |
| README API의 권한 | `POST /api/imports/readme`는 프로그램을 받지 않아 모든 회원이 부를 수 있다(F25 그대로). 프로그램 정보는 답에 없고, 등록자·관리자 제한은 화면과 `PATCH`에서 지켜진다 |
| 하루 횟수 | README도 GitHub와 같은 `_add_job`으로 센다. 관리자는 제한이 없다. 화면의 남은 횟수도 응답으로 갱신한다 |
| 동시 실행 | README, GitHub 정리, 적용은 화면에서 서로 막는다. 서버는 회원마다 진행 중 작업 1개만 받는다 |
| 비공개 내용 | 영역 설명에 비공개 프로그램도 파일 내용을 ModelDock으로 보낸다고 적었다. README 저장은 `source_private`를 바꾸지 않는다 |
| 모델 출력 | `usage_guide`는 `install_guide`와 같은 다듬기와 10,000자 검사를 거친다. 재요청의 문제 목록에 모델의 답이 없다 |
| 계약과 화면 타입 | `usage_guide: string \| null`이 서버 `Draft`와 화면 `ImportDraft`에서 맞는다. 예전 초안은 `null`로 읽힌다. 등록과 `PATCH`에는 `null`이 아닌 글자를 보낸다 |
| 종류별 항목 | 사용법은 모든 종류, 설치 방법은 로컬에서만 채우고 비교한다 |
| 비밀 값 | 변경분에서 키나 토큰을 찾지 못했다 |

## 완료 조건

| 조건 | 판단 |
|---|---|
| 초안에 사용법이 들어가고 등록 화면의 빈 항목이 채워진다 | 충족 |
| GitHub 주소가 없어도 README.md로 다시 분석한다 | 충족 |
| 비교해 고른 항목만 저장한다 | 충족. 종류를 바꿀 때는 Minor 1 참고 |
| 등록자와 관리자만 쓰고 하루 횟수에 포함한다 | 충족 |

## 미확인

- pytest, Vitest, Playwright, `tsc`, `ruff`, `mypy`의 결과. 구현 보고서의 숫자를 다시 확인하지 않았다.
- 실제 ModelDock의 답. "3,000자가 4,000토큰에 들어간다"는 백엔드 보고서에도 어림값으로 적혀 있다. 넘치면 한 번 다시 요청한 뒤 `partial`이 된다.
- 브라우저에서 본 배치, 초점 이동, 화면 낭독기.
