# F25 README.md로 초안 만들기: API 계약 (#61)

## 요청
`POST /api/imports/readme` (로그인한 회원, CSRF 규칙은 다른 POST와 같음)

```json
{ "readme": "README.md의 글" }
```
- 1자 이상(보이는 글자), 200,000자 이하(`max_input_chars`의 최댓값). 이 경로만 본문 상한을 1MiB로 늘린다.
- 빈 값 422 `VALIDATION_ERROR` `fields.readme` = "README 내용이 비어 있습니다."
- 초과 422 `fields.readme` = "README는 200,000자까지 처리할 수 있습니다."

## 응답 200 (동기: ModelDock의 답을 기다린다)
```json
{
  "status": "succeeded",
  "error_code": null,
  "message": null,
  "draft": { "name": "", "type": null, "summary": null, "description": null,
             "features": [], "tech_stack": [], "install_guide": null, "tags": [] },
  "remaining_today": 19
}
```
- `draft`는 기존 `Draft` 모양 그대로다. `name`은 README의 첫 `# 제목`에서 뽑고(100자 이하로 다듬음), 없으면 `""`.
  `website_url`, `version`은 만들지 않는다(응답에는 `null`로 들어 있다).
- ModelDock 실패·미설정은 200 `status: "partial"`. `error_code`는 기존 `DraftErrorCode`, `draft`에는 `name`만 있다.
  `message`는 "… 직접 입력해 주세요."로 끝나는 README용 문구(GitHub 문구를 쓰지 않는다).
- `remaining_today`는 관리자면 null.

## 동작
- 하루 자동 정리 횟수(G-12)에 포함한다: `import_jobs`에 `github_url=""`, `status="summarizing"` 행을 회원 행을 잠근 채 만들고,
  끝나면 `succeeded`/`partial`/`failed`로 바꾼다. 마이그레이션 없음.
- 진행 중인 자동 정리가 있으면 409 `IMPORT_IN_PROGRESS`, 횟수가 없으면 429 `IMPORT_DAILY_LIMIT`. `awaiting_consent` 작업은 취소한다(기존 시작과 같음).
  진행 중인 것이 README 작업이면 409에 `error.details`가 없다. 이어서 볼 화면도 저장된 초안도 없기 때문이다. GitHub 작업이면 지금처럼 `details.import_id`가 있다.
- 서버 전체에서 동시에 4건까지 처리한다. 자리가 없으면 기다리지 않고 429 `RATE_LIMITED`와 `Retry-After: 30`(초)으로 답한다.
  문구는 "요청이 많습니다. 잠시 뒤 다시 시도해 주세요.", `fields`는 비어 있다. 작업을 만들지 않으므로 횟수를 쓰지 않고 `awaiting_consent` 작업도 그대로다. 자리는 409와 `IMPORT_DAILY_LIMIT`보다 먼저 확인하고, 관리자도 같다.
  같은 429인 `IMPORT_DAILY_LIMIT`과는 `code`로 구분한다.
- 초안은 `import_jobs.draft`에도 저장하지 않는다(`null`). 응답을 받지 못하면 다시 볼 수 없다.
- 화면에서 요청을 취소해도 서버는 ModelDock의 답이 올 때까지 계속하고, 그동안 새 자동 정리는 409다. 쓴 횟수는 돌려주지 않는다.
- 기다리는 사이에 회원이 정지되면 401 `UNAUTHENTICATED`, 예상하지 못한 오류는 500 `INTERNAL_ERROR`이고 작업은 `failed`가 된다.
- ModelDock을 부르는 동안 DB 연결을 잡지 않는다. 형식이 틀리면 한 번만 다시 요청한다(기존과 같음).
- README 원문과 모델 응답은 DB와 로그, 예외 문구에 남기지 않는다. 자료 구분자 안에만 넣고 `max_input_chars`에 맞게 뒤를 자른다.

## 화면
- 등록 화면(`/programs/new`)에서만. `.md`, `.markdown` 파일을 고르면 앞부분 200,000자까지만 읽어 보낸다(파일 크기 제한 없음). 파일은 저장·업로드하지 않는다.
- 결과는 `planFill`로 빈 항목(앞서 자동으로 채우고 고치지 않은 항목 포함)만 채운다. `import_job_id`는 보내지 않는다. GitHub 주소는 건드리지 않는다.
- 긴 대기(최대 수 분) 중에도 다른 항목을 입력할 수 있다. 결과를 기다리지 않기(요청 취소)를 둔다.
