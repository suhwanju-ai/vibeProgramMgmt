# 이슈 #61 코드 리뷰

- 작성일: 2026-12-30, 대상 `fix/modeldock-allow-http..feat/61-readme-draft` (`efcece5`). 브랜치의 파일을 `git show`로 읽었다.
- 기준: 이슈 #61, `01_backend_api-contract_f25.md`, TRD 3장·7.1·7.4·7.5·12.1
- 결과: Critical 0, Major 1, Minor 4. 권한 우회, README·모델 응답·키의 누출, 횟수 우회는 찾지 못했다.

## Major

1. **[Major] `backend/app/services/importer.py:363` (`summarize_readme`), `backend/app/routers/imports.py` (`create_readme_draft`) — 서버 전체의 동시 처리 한도가 없어, ModelDock을 기다리는 요청이 요청 처리 스레드를 모두 차지할 수 있다.**
   - 재현 조건: 서로 다른 회원 40명의 README 요청이 동시에 ModelDock을 기다린다. 회원당 1개 제한만 있고 전체 제한은 없다. 엔드포인트가 `def`라 요청마다 anyio 스레드 1개를 답이 올 때까지 쓴다(기본 120초×2회, 설정 최대 600초×2회). 앱은 기본값 40개를 바꾸지 않는다.
   - 확인: 같은 라이브러리로 만든 별도 앱에서 6초 걸리는 `def` 요청 39개일 때 다른 요청은 바로 끝났고, 40개일 때는 4.5초를 기다렸다. 포털에서는 로그인, 목록, `/api/health`도 `def`라 함께 멈춘다. 포털 자체로는 재현하지 않았다.
   - 더 적은 인원에서의 영향: GitHub 정리는 `IMPORT_WORKERS`(기본 2)개만 ModelDock에 보내지만 README는 이 한도를 거치지 않는다. 한 번에 하나씩 처리하는 모델 서버라면 뒤의 요청이 시간 초과로 `partial`이 되고 횟수도 쓴다(추정, 실제 서버로 재지 않음).
   - 고칠 방향: `ImportWorker`에 README용 자리(세마포어)를 작게 두고, **작업 행을 만들기 전에** 기다리지 않고 잡는다. 없으면 횟수를 쓰지 않고 429 또는 503과 `Retry-After`로 답한다. 계약에 응답을 더해야 한다.
   - 백엔드 보고서의 '남은 것'에도 있는 내용이다. 사용자가 수십 명이 안 된다면 받아들일 수도 있으나, 그 결정을 기록해야 한다.

## Minor

1. **[Minor] `backend/app/services/importer.py:363`, `backend/app/serve.py:26` — README를 정리하는 중에 앱을 멈추면 정상 종료되지 않고 30초 뒤 강제 종료된다.**
   - 재현 조건: ModelDock의 답이 30초 넘게 남은 상태에서 서비스를 멈춘다. 별도 앱(정상 종료 제한 2초, 25초 걸리는 `def` 요청)에서 서버는 4.5초에 정리를 마쳤지만 프로세스는 요청이 끝난 약 28초에야 끝났다. anyio 스레드는 데몬이 아니다.
   - 영향: 앱의 정리는 그 전에 끝나고 남은 작업은 다음 시작 때 `INTERRUPTED`가 되므로 데이터 문제는 찾지 못했다. 멈춤과 업데이트가 최대 30초(`PortalApp.xml`의 `stoptimeout`)로 늦어지고, 개발 서버의 Ctrl+C는 답이 올 때까지 끝나지 않는다.
   - 고칠 방향: 기다리는 일을 데몬 스레드에서 하고 요청은 `ImportWorker._closed`도 함께 보게 한다. 받아들인다면 `serve.py`의 설명에 적는다.

2. **[Minor] `frontend/src/features/imports/readme-draft.ts:63` — README에 `# 제목`이 없으면 GitHub에서 채운 이름을 지운다.**
   - 재현 조건: GitHub 정리로 이름이 채워지고 고치지 않은 상태에서, 제목이 `<h1>`이나 `제목` + `====`인 README를 골라 `succeeded`를 받는다. 두 형식 모두 `_title`이 `""`를 주는 것을 실행해 확인했다. `coveredKeys`가 `name`을 넣으므로 `planFill`이 빈 값으로 바꾼다(코드로 판단).
   - `partial`일 때는 이름이 비면 그대로 두므로 두 경우가 다르다. 이름은 필수 항목이다.
   - 고칠 방향: `succeeded`에서도 `draft.name`이 비었으면 `name`을 뺀다. `<h1>`과 `====` 제목을 읽는 것은 계약(`# 제목`) 밖이라 선택이다.

3. **[Minor] `frontend/src/features/imports/readme-draft.ts:34` — UTF-8이 아닌 README를 깨진 글자로 보내고 횟수를 쓴다.**
   - 재현 조건: CP949나 UTF-16(Windows PowerShell 5.1의 `>`)으로 저장한 한글 README를 고른다. `Blob.text()`가 CP949로 저장한 `사진`(바이트 `bbe7 c1f8`)을 대체 문자(U+FFFD) 4개로 바꾸는 것을 Node로 확인했다. 오류 없이 서버로 간다.
   - 고칠 방향: `new TextDecoder("utf-8", { fatal: true })`로 읽고, 실패하면 보내기 전에 "UTF-8로 저장한 파일을 골라 주세요."로 막는다.

4. **[Minor] `PRD.md`, `TRD.md` — F25가 기준 문서에 없다.**
   - 두 파일에서 `F25`를 찾으면 결과가 없다. TRD 7.5의 "작업자가 `queued` 작업을 가져간다", "초안은 `import_jobs.draft`에 저장한다"와 README 작업의 동작이 다르다.
   - F25만의 승인된 UX 스펙도 없다(프런트엔드 보고서에 적혀 있음).
   - 고칠 방향: 요구와 동기 처리, `github_url=""`, 초안을 저장하지 않는 점을 문서에 더한다. 요구 변경이므로 사용자 확인이 필요하다.

## 확인한 것

아래는 따로 적지 않으면 코드를 읽어 판단했고, 구현자의 시험은 내용만 읽었다.

| 항목 | 결과 |
|---|---|
| 권한 | `CurrentMember`로 401, 쓰기 전 `lock_member`로 다시 확인한다. 다른 출처는 `OriginMiddleware`가 막는다. 기다리는 사이 정지되면 다시 보내지 않고 결과도 주지 않는다 |
| 작업 ID 노출 | README 작업의 409에는 `details`가 없다. 조회·동의·저장은 전처럼 본인의 작업만 찾는다 |
| 원문·답의 저장 | 작업 행에는 상태, 오류 코드, 시각만 바뀌고 `draft`는 `null`이다. 화면은 등록할 때 README 작업의 ID를 보내지 않는다 |
| 로그 | 예외의 문구를 남기지 않고 종류와 코드 위치만 남긴다. `extra`는 정해진 이름만 남긴다. 422 응답에 입력값이 없다 |
| 본문 상한 | `POST /api/imports/readme`만 512KiB로 늘었다. `/api/imports`는 64KiB 그대로다. 100,000자는 4바이트 글자로 채워도 약 400KB라 들어간다. 화면의 글자 수 세기(NFC, 코드 포인트)는 서버와 맞는다 |
| 횟수 | 회원 행을 잠근 채 진행 중 확인, 횟수 확인, 작업 저장을 한다. GitHub와 같은 `_add_job`을 쓰고 같은 표를 센다. 요청을 취소하거나 실패해도 돌려주지 않는다 |
| 동시 요청 | 회원 행 잠금과 고유 색인 `ux_jobs_one_active`가 함께 막는다. 색인에 걸린 경우도 409다 |
| 작업 행 상태 | 저장 전에 `_running`에 넣어 작업자의 정리에 걸리지 않는다. `summarizing`일 때만 끝난 상태로 바꾼다. 예상하지 못한 오류와 커밋 응답 유실은 `failed`로 끝난다 |
| DB 연결 | 모델을 부르기 전에 요청 세션을 `rollback`해 연결을 돌려준다 |
| 프롬프트 주입 | README는 매번 새 임의값이 든 구분자 안, 사용자 메시지에만 들어간다. 다시 요청할 때 붙는 문제 목록에는 항목 이름과 이유만 있다. 도구는 주지 않고 답은 `ModelDraft` 항목만 쓴다. 모델이 준 `name`, `version`, `website_url`은 쓰지 않는다 |
| 제목 정규식 | 되풀이되는 특수 문자 12가지에서 50ms를 넘지 않았다(실행함) |
| GitHub 정리에 준 영향 | `_ask_model`과 `_add_job`을 나눈 뒤에도 확인 순서와 오류 코드가 같다 |
| 계약과 화면 타입 | 응답 5개 항목과 `draft`의 모양이 맞는다. 화면은 `version`, `website_url`을 `null`로 바꿔 쓴다 |
| 화면 | 등록 화면에만 있다. 취소한 뒤 늦게 온 답을 쓰지 않고, 화면을 떠나면 요청을 끊는다. `partial`은 채운 값을 지우지 않고 직접 등록할 수 있다 |
| 프록시 | `Caddyfile`과 Vite 설정에 응답 시간 제한이나 본문 제한을 둔 곳이 없다 |

## 미확인

- 백엔드·화면 시험, `ruff`, `mypy`, `tsc`는 실행하지 않았다. 개발 DB와 작업 폴더를 건드리지 않기 위해서다. 구현 보고서에는 pytest 1506개, Vitest 763개 통과로 적혀 있다.
- 실제 ModelDock, Caddy, 브라우저로 몇 분 걸리는 요청을 끝까지 받는지.
- 실제 Windows 서비스에서의 종료 시간. 위 측정은 별도 앱의 결과다.
