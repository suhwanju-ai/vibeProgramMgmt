---
name: portal-github-import
description: 포털의 GitHub 자동 정리(주소 검사, GitHub REST 호출, ModelDock 호출, 작업 상태, 초안, 비공개 동의, 횟수 제한)를 구현·수정·디버깅할 때 반드시 사용. "자동 정리", "ModelDock", "import job", "다시 정리", G-1~G-12 관련 작업이 해당한다.
---

# GitHub 자동 정리

TRD 7장과 8.3이 기준이다. 코드 위치는 `backend/app/services/{github,modeldock,importer}`.

## 보안 경계 (이유)
- 사용자가 준 주소로 직접 요청하지 않는다. `parse_github_url`로 owner/repo만 뽑아 `api.github.com` 주소를 새로 만든다 (SSRF 방지).
- 토큰은 작업을 요청한 본인 것만 쓴다. 남의 토큰을 쓰면 비공개 저장소가 새어 나간다.
- 비공개 저장소는 동의 전에 내용을 읽지도 보내지도 않는다.
- README와 모델 출력은 신뢰하지 않는 입력이다. 자료 구분자로 감싸고, 도구를 주지 않고, `ModelDraft` 검증을 통과한 값만 저장한다.
- 저장소 원문과 모델 응답은 DB와 로그에 남기지 않는다.
- 저장된 ModelDock 키가 다른 주소로 전송되지 않게, 주소가 바뀌면 키를 다시 받는다.

## 동작 기준
- 초안은 `import_jobs.draft`에만 저장한다. `programs`는 사용자가 저장할 때만 바뀐다.
- ModelDock 실패·미설정은 `failed`가 아니라 `partial`이다. 직접 등록이 계속 가능해야 한다.
- 하루 횟수는 한국 시간 0시 기준이며 회원 행을 잠그고 센다.

## 시험
respx로 GitHub와 ModelDock을 모의해 PRD 12장의 자동 정리 시나리오를 모두 확인한다. 자동 시험에서 실제 ModelDock을 부르지 않는다.
ModelDock 연결 문제를 볼 때 키 값은 출력하지 않고 설정 여부만 확인한다.
