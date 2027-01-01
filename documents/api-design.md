# API 설계

프로그램 관리 포털은 회원이 만든 **웹사이트, 로컬 프로그램, 앱**을 한곳에 등록하고 관리하는 웹 포털입니다. GitHub 주소나 README.md를 주면 ModelDock(OpenAI 호환 모델 서버)이 소개 정보를 정리해 등록 양식의 초안을 채웁니다. 화면 이름은 `프로그램 포털`입니다(`frontend/src/brand.ts`).

이 문서는 서버가 제공하는 HTTP API의 계약을 정리합니다. 호출 예제는 [API 사용자 가이드](api-user-guide.md), 저장 구조는 [DB 설계](database-design.md), 구성 요소는 [시스템 아키텍처](system-architecture.md)를 보세요.

> 코드 기준으로 작성했습니다. 라우터 **11개**, 엔드포인트 **48개**입니다(`backend/app/routers/`의 `@router.` 선언 수).

## 공통 규칙

### 기본 정보

| 항목 | 값 |
|---|---|
| 기본 경로 | `/api` |
| 운영 주소 예 | `https://portal.example.com/api` |
| 개발 주소 | `http://localhost/api`(Vite가 80 포트에서 백엔드 8000으로 전달) |
| 본문 형식 | JSON(`application/json`). 파일 올리기만 원본 바이트 |
| 시각 | UTC ISO 8601, 밀리초. 예: `2026-12-25T09:15:30.123Z` |
| ID | UUID. 형식이 틀린 경로 ID는 `422`가 아니라 `404` |
| 모르는 항목 | 거절. `허용되지 않는 항목입니다.` |
| OpenAPI | `/docs`, `/openapi.json`. `COOKIE_SECURE=false`(개발)일 때만 열림. ReDoc은 없음 |
| 캐시 | `/api/` 응답의 기본값은 `Cache-Control: no-store` |

### 인증

세션 쿠키를 씁니다. JWT나 API 키는 없습니다.

| 항목 | 값 |
|---|---|
| 쿠키 이름 | `__Host-session`. 개발(`COOKIE_SECURE=false`)에서는 `session`, 운영을 HTTP로 쓰면(`CADDY_TLS=off`) `portal-session` |
| 속성 | `HttpOnly`, `SameSite=Lax`, `Path=/`, 운영에서는 `Secure` |
| 수명 | 만든 뒤 30일, 쓰지 않으면 7일 |
| 저장 | 256비트 무작위 토큰. DB에는 SHA-256만 저장 |
| CSRF 방어 | `GET`, `HEAD` 외의 요청은 `Origin`이 `PUBLIC_ORIGIN`과 정확히 같아야 함. 아니면 `403 ORIGIN_MISMATCH` |

### 권한 표기

| 표시 | 뜻 |
|---|---|
| `(인증 불요)` | 방문자도 호출 가능. 프로그램에 딸린 것은 공개 범위를 따름 |
| 🔒 | 로그인한 활성 회원. 소유자나 작성자 조건은 설명에 적음 |
| 👑 | 관리자만 |

| 보는 사람 | 볼 수 있는 프로그램 |
|---|---|
| 방문자 | 소유자가 활성이고 `public` |
| 회원 | 소유자가 활성이고 `public` 또는 `members`, 그리고 본인 소유 전부 |
| 관리자 | 전부 |

볼 수 없으면 `404`, 볼 수는 있지만 고칠 수 없으면 `403`입니다. 판단은 모두 `backend/app/access.py`에 있습니다.

### 페이지 나누기

목록은 모두 같은 형식입니다. `page`는 1 이상, `size`는 1~100(기본 24)입니다.

```json
{ "items": [], "total": 0, "page": 1, "size": 24 }
```

### 요청 횟수 제한

메모리에서 세므로 서버를 다시 시작하면 초기화됩니다. 넘으면 `429 RATE_LIMITED`와 `Retry-After` 헤더를 줍니다.

| 대상 | 한도 |
|---|---|
| 가입 | IP당 1시간 5회 |
| 로그인 시도 전체 | IP당 15분 100회 |
| 로그인 실패 | IP당 15분 50회, IP와 이메일 조합당 15분 5회 |
| 비밀번호 재설정 요청 | 이메일당 1시간 3회, IP당 1시간 10회 |
| 의견 남기기 | 회원당 1시간 10건 |
| ModelDock 연결 시험 | 관리자당 1분 10회, 동시에 1개 |
| README 초안 | 서버 전체에서 동시에 4개 |
| 자동 정리(GitHub, README 합산) | 회원당 하루 20회(기본값, 한국 시간 0시 기준). `429 IMPORT_DAILY_LIMIT`. 관리자는 제한 없음 |

조회수와 다운로드 수는 같은 사람이 같은 대상을 24시간 안에 다시 열면 세지 않습니다. 이때도 응답은 정상입니다.

### 본문 크기 제한

| 요청 | 한도 |
|---|---|
| 기본 | 64KiB |
| 프로그램 등록, 수정 | 512KiB |
| README 초안 | 1MiB |
| 이미지 | 10MB(`MAX_IMAGE_BYTES`) |
| 설치 파일 | 500MB(`MAX_INSTALLER_BYTES`) |

JSON 본문이 넘으면 `422 VALIDATION_ERROR`, 파일이 넘으면 `413 FILE_TOO_LARGE`입니다.

### 오류 형식

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "입력한 내용을 확인해 주세요.",
    "fields": { "name": "이름을 입력해 주세요." },
    "request_id": "019b5a10-7c00-7000-8000-0000000000aa"
  }
}
```

- `fields`는 항목별 문구이며 없으면 빈 객체입니다.
- `details`는 일부 코드에만 있습니다. `DUPLICATE_GITHUB_URL`은 `details.programs`(최대 5개), `IMPORT_IN_PROGRESS`는 `details.import_id`를 줍니다.
- 모든 엔드포인트는 `500 INTERNAL_ERROR`를, 쓰기 요청은 `403 ORIGIN_MISMATCH`를 줄 수 있습니다. 아래 표에서는 되풀이하지 않습니다.
- 오류 코드 26개의 뜻과 대처는 [API 사용자 가이드의 오류 코드](api-user-guide.md)에 있습니다.

## 상태 확인

### GET `/api/health` (인증 불요)

DB 조회와 `DATA_DIR` 쓰기를 확인합니다. ModelDock이 멈춰도 정상으로 답합니다.

```json
{ "status": "ok" }
```

| 상태 | 코드 | 상황 |
|---|---|---|
| 503 | `SERVICE_UNAVAILABLE` | DB나 파일 폴더를 쓸 수 없음 |

## 인증 API

### POST `/api/auth/signup` (인증 불요)

가입을 신청합니다. 계정은 `pending`으로 만들어지고 관리자가 승인해야 로그인할 수 있습니다. 이미 있는 이메일이어도 응답이 같습니다.

요청:

```json
{ "email": "member@example.com", "password": "10자 이상 비밀번호", "name": "홍길동" }
```

응답 `202`:

```json
{ "message": "가입 신청을 받았습니다. 관리자가 승인하면 로그인할 수 있습니다." }
```

| 상태 | 코드 | 상황 |
|---|---|---|
| 422 | `VALIDATION_ERROR` | 이메일(254자), 비밀번호(10~128자), 이름(50자) 규칙 위반 |
| 429 | `RATE_LIMITED` | 가입 횟수 초과 |

### POST `/api/auth/login` (인증 불요)

세션 쿠키를 발급하고 내 정보를 돌려줍니다. 응답은 `GET /api/me`와 같습니다.

요청:

```json
{ "email": "member@example.com", "password": "10자 이상 비밀번호" }
```

응답 `200`: [내 정보](#내-정보-api)의 `Me`와 `Set-Cookie` 헤더

| 상태 | 코드 | 상황 |
|---|---|---|
| 401 | `INVALID_CREDENTIALS` | 이메일이 없거나 비밀번호가 틀림. 둘을 구분하지 않음 |
| 403 | `ACCOUNT_PENDING` | 비밀번호는 맞지만 승인 전 |
| 403 | `ACCOUNT_SUSPENDED` | 비밀번호는 맞지만 정지됨 |
| 429 | `RATE_LIMITED` | 시도 횟수 초과 |

### POST `/api/auth/logout` (인증 불요)

세션을 지우고 쿠키를 만료시킵니다. 본문이 없고 로그인하지 않았어도 `204`입니다.

```json
{}
```

### POST `/api/auth/password-reset` (인증 불요)

재설정을 요청합니다. 가입된 이메일인지 알려 주지 않습니다.

요청:

```json
{ "email": "member@example.com" }
```

응답 `202`(메일 서버가 있을 때):

```json
{
  "delivery": "email",
  "message": "가입된 이메일이면 재설정 링크를 보냈습니다. 30분 안에 사용해 주세요."
}
```

메일 서버가 없으면 `delivery`가 `admin`이고 문구는 `메일을 보낼 수 없습니다. 관리자에게 재설정 링크를 요청해 주세요.`입니다.

| 상태 | 코드 | 상황 |
|---|---|---|
| 422 | `VALIDATION_ERROR` | 이메일 형식 오류 |
| 429 | `RATE_LIMITED` | 요청 횟수 초과 |

### POST `/api/auth/password-reset/confirm` (인증 불요)

링크의 토큰으로 새 비밀번호를 저장합니다. 성공하면 그 회원의 모든 세션이 끝납니다. 응답은 `204`입니다.

요청:

```json
{ "token": "링크의 # 뒤에 있는 토큰", "password": "새 비밀번호 10자 이상" }
```

| 상태 | 코드 | 상황 |
|---|---|---|
| 400 | `RESET_TOKEN_INVALID` | 30분이 지났거나 이미 쓴 링크 |
| 422 | `VALIDATION_ERROR` | 비밀번호 규칙 위반 |

## 내 정보 API

### GET `/api/me` 🔒

응답 `200`(`Me`):

```json
{
  "id": "019b5a10-7c00-7000-8000-000000000001",
  "email": "member@example.com",
  "name": "홍길동",
  "role": "member",
  "created_at": "2026-12-25T09:15:30.123Z",
  "github_token": {
    "registered": true,
    "last4": "a1b2",
    "updated_at": "2026-12-26T01:00:00.000Z",
    "allow_background_check": false
  },
  "storage": {
    "used_bytes": 52428800,
    "quota_bytes": 2147483648,
    "max_image_bytes": 10485760,
    "max_installer_bytes": 524288000
  },
  "imports": { "remaining_today": 18, "daily_limit": 20 }
}
```

관리자는 `imports`의 두 값이 모두 `null`(제한 없음)입니다.

| 상태 | 코드 | 상황 |
|---|---|---|
| 401 | `UNAUTHENTICATED` | 로그인하지 않았거나 세션이 끝남. 이하 🔒, 👑 엔드포인트 모두 같음 |

### GET `/api/me/alerts` 🔒

메뉴에 표시할 건수입니다. `down_sites`는 관리자에게 전체, 회원에게 본인 것만 셉니다.

```json
{ "changed_repositories": 1, "down_sites": 0 }
```

### GET `/api/me/programs` 🔒

공개 범위와 관계없이 본인이 등록한 프로그램입니다. 관리자도 본인 것만 나옵니다. 쿼리는 `GET /api/programs`와 같고, `owner_id` 대신 `visibility`(`public`, `members`, `private`)를 씁니다.

응답 `200`: `ProgramItem`의 페이지. 형식은 `GET /api/programs`를 보세요.

### GET `/api/me/favorites` 🔒

즐겨찾기한 프로그램 중 지금 볼 수 있는 것을 최근에 추가한 순서로 줍니다. 쿼리는 `page`, `size`뿐입니다.

응답 `200`: `ProgramItem`의 페이지

### PUT `/api/me/github-token` 🔒

본인의 GitHub 토큰을 등록하거나 교체합니다. 암호화해 저장하며 다시 보여 주지 않습니다.

요청:

```json
{ "token": "<GitHub fine-grained 토큰>" }
```

응답 `200`:

```json
{
  "registered": true,
  "last4": "a1b2",
  "updated_at": "2026-12-26T01:00:00.000Z",
  "allow_background_check": false
}
```

| 상태 | 코드 | 상황 |
|---|---|---|
| 422 | `VALIDATION_ERROR` | 20~512자의 출력 가능한 ASCII가 아님 |

### PATCH `/api/me/github-token` 🔒

저장소 변경 확인에 이 토큰을 써도 되는지 정합니다.

요청:

```json
{ "allow_background_check": true }
```

응답 `200`: 위 `PUT`과 같은 형식

| 상태 | 코드 | 상황 |
|---|---|---|
| 404 | `NOT_FOUND` | 등록한 토큰이 없음 |

### DELETE `/api/me/github-token` 🔒

토큰을 지웁니다. 응답은 `204`이고 본문이 없습니다.

## 분류 API

### GET `/api/categories` (인증 불요)

`sort_order`가 작은 순서, 같으면 이름순입니다. 페이지를 나누지 않습니다.

```json
{
  "items": [
    { "id": "019b5a10-7c00-7000-8000-000000000011", "name": "업무 도구", "sort_order": 0 }
  ]
}
```

## 프로그램 API

### GET `/api/programs` (인증 불요)

볼 수 있는 프로그램의 목록입니다.

| 쿼리 | 값 | 설명 |
|---|---|---|
| `page`, `size` | 정수 | 기본 1, 24 |
| `q` | 100자까지 | 이름과 한 줄 소개 검색 |
| `type` | `website`, `local`, `app` | 종류 |
| `status` | `developing`, `operating`, `stopped` | 상태 |
| `category_id` | UUID | 분류 |
| `owner_id` | UUID | 등록자 |
| `tag` | 여러 번 | 모두 가진 프로그램만 |
| `attention` | `site_down`, `repository_changed`, `site_blocked` | 고칠 수 있는 프로그램으로 먼저 좁힘 |
| `sort` | `updated`(기본), `name` | 최근 수정순, 이름순 |

응답 `200`:

```json
{
  "items": [
    {
      "id": "019b5a10-7c00-7000-8000-000000000101",
      "name": "프로그램 관리 포털",
      "type": "website",
      "summary": "웹사이트, 로컬 프로그램, 앱을 등록하고 관리하는 포털",
      "status": "operating",
      "visibility": "members",
      "owner": { "name": "홍길동", "suspended": false },
      "category": { "id": "019b5a10-7c00-7000-8000-000000000011", "name": "업무 도구" },
      "tags": ["FastAPI", "React"],
      "icon_id": "019b5a10-7c00-7000-8000-000000000201",
      "alerts": { "repository_changed": false, "site_down": false },
      "can_edit": true,
      "updated_at": "2026-12-31T05:00:00.000Z",
      "is_favorite": false,
      "stats": { "view_count": 12, "download_count": 0, "favorite_count": 3 }
    }
  ],
  "total": 1,
  "page": 1,
  "size": 24
}
```

`alerts`와 `stats`는 소유자와 관리자가 아니면 `null`입니다. `owner`에는 이름만 있습니다.

| 상태 | 코드 | 상황 |
|---|---|---|
| 422 | `VALIDATION_ERROR` | 쿼리 값 오류 |

### POST `/api/programs` 🔒

프로그램을 등록합니다. 필수 항목은 `name`, `type`, `summary`, `status`이고 웹사이트는 `website_url`도 필요합니다.

요청:

```json
{
  "name": "프로그램 관리 포털",
  "type": "website",
  "summary": "웹사이트, 로컬 프로그램, 앱을 등록하고 관리하는 포털",
  "status": "operating",
  "visibility": "private",
  "category_id": null,
  "description": "## 소개\n회원이 만든 프로그램을 모아 봅니다.",
  "features": ["GitHub 자동 정리", "버전별 변경 이력"],
  "usage_guide": "",
  "install_guide": "",
  "tech_stack": ["FastAPI", "React"],
  "tags": ["포털"],
  "version": "1.0.0",
  "website_url": "https://portal.example.com",
  "download_url": null,
  "store_urls": { "google_play": null, "app_store": null, "other": null },
  "supported_os": [],
  "github_url": "https://github.com/example/program-portal",
  "import_job_id": null,
  "confirm_duplicate": false,
  "confirm_private_source": false
}
```

| 항목 | 규칙 |
|---|---|
| `name` / `summary` | 100자 / 120자 한 줄 |
| `description`, `usage_guide`, `install_guide` | Markdown, 각각 10,000자 |
| `features` / `tech_stack` / `tags` | 20개×200자 / 30개×50자 / 10개×30자 |
| `version` | 50자 |
| URL 항목 | `http`, `https`, 2,048자 |
| `supported_os` | `windows`, `macos`, `linux`, `android`, `ios` |
| `visibility` | 생략하면 `private` |

종류에 맞지 않는 항목은 서버가 비웁니다. 웹사이트는 지원 OS, 다운로드 주소, 설치 방법, 스토어 주소를, 로컬 프로그램은 접속 주소와 스토어 주소를, 앱은 접속 주소, 다운로드 주소, 설치 방법을 비웁니다.

`import_job_id`, `confirm_duplicate`, `confirm_private_source`는 저장하지 않고 확인에만 씁니다.

응답 `201`: `ProgramDetail`. 형식은 아래 상세 조회와 같습니다.

| 상태 | 코드 | 상황 |
|---|---|---|
| 400 | `GITHUB_URL_INVALID` | GitHub 저장소 주소가 아님 |
| 409 | `DUPLICATE_GITHUB_URL` | 내가 볼 수 있는 프로그램에 같은 주소가 있음. `confirm_duplicate: true`로 계속 |
| 409 | `PRIVATE_SOURCE_CONFIRM_REQUIRED` | 비공개 저장소에서 만든 내용을 공개하려 함. `confirm_private_source: true`로 계속 |
| 422 | `VALIDATION_ERROR` | 항목 오류, 쓸 수 없는 `import_job_id` |

### GET `/api/programs/{program_id}` (인증 불요)

응답 `200`(`ProgramDetail`):

```json
{
  "id": "019b5a10-7c00-7000-8000-000000000101",
  "name": "프로그램 관리 포털",
  "type": "website",
  "summary": "웹사이트, 로컬 프로그램, 앱을 등록하고 관리하는 포털",
  "status": "operating",
  "visibility": "members",
  "owner": { "name": "홍길동", "suspended": false },
  "category": { "id": "019b5a10-7c00-7000-8000-000000000011", "name": "업무 도구" },
  "tags": ["포털"],
  "description": "## 소개\n회원이 만든 프로그램을 모아 봅니다.",
  "features": ["GitHub 자동 정리", "버전별 변경 이력"],
  "usage_guide": "",
  "install_guide": "",
  "tech_stack": ["FastAPI", "React"],
  "version": "1.0.0",
  "website_url": "https://portal.example.com",
  "download_url": null,
  "store_urls": { "google_play": null, "app_store": null, "other": null },
  "supported_os": [],
  "github_url": "https://github.com/example/program-portal",
  "icon": null,
  "screenshots": [],
  "installers": [],
  "version_count": 0,
  "previous_installer_count": 0,
  "next_removed_version": null,
  "repository_check": {
    "state": "unchanged",
    "changed_at": null,
    "checked_at": "2026-12-31T03:00:00.000Z",
    "error_code": null,
    "message": null
  },
  "site_check": {
    "state": "up",
    "since": "2026-12-30T00:00:00.000Z",
    "checked_at": "2026-12-31T05:10:00.000Z",
    "http_status": 200,
    "error_code": null,
    "message": null,
    "approval": null
  },
  "can_edit": true,
  "is_owner": true,
  "is_favorite": false,
  "stats": { "view_count": 12, "download_count": 0, "favorite_count": 3 },
  "created_at": "2026-12-25T09:15:30.123Z",
  "updated_at": "2026-12-31T05:00:00.000Z"
}
```

| 항목 | 값 |
|---|---|
| `repository_check.state` | `pending`, `unchanged`, `changed`, `unavailable`, `off` |
| `site_check.state` | `pending`, `up`, `down`, `blocked`, `off` |
| `repository_check`, `site_check`, `stats`, `next_removed_version` | 소유자와 관리자가 아니면 `null` |
| `site_check.approval` | 관리자가 아니면 `null`. `{approved, website_url, ip}` |
| `next_removed_version` | 새 버전을 만들면 파일이 지워질 버전. `{id, version, file_count, size}` |

| 상태 | 코드 | 상황 |
|---|---|---|
| 404 | `NOT_FOUND` | 없거나 볼 수 없음. 둘을 구분하지 않음 |

### PATCH `/api/programs/{program_id}` 🔒

소유자와 관리자만 씁니다. 보낸 항목만 바꿉니다. `expected_updated_at`은 필수이며 화면이 읽은 `updated_at`을 그대로 보냅니다.

요청:

```json
{
  "expected_updated_at": "2026-12-31T05:00:00.000Z",
  "summary": "프로그램을 한곳에서 등록하고 찾는 포털",
  "visibility": "public",
  "confirm_private_source": false
}
```

응답 `200`: `ProgramDetail`

| 상태 | 코드 | 상황 |
|---|---|---|
| 403 | `FORBIDDEN` | 볼 수는 있지만 소유자도 관리자도 아님 |
| 404 | `NOT_FOUND` | 없거나 볼 수 없음 |
| 409 | `EDIT_CONFLICT` | 그 사이 다른 곳에서 바뀜. 다시 읽고 고침 |
| 400, 409, 422 | 등록과 같음 | 등록의 오류 표 참고 |

### DELETE `/api/programs/{program_id}` 🔒

소유자와 관리자만 씁니다. 파일, 버전, 의견, 통계도 함께 지워지며 되돌릴 수 없습니다. 디스크의 파일은 24시간 뒤에 지워집니다. 응답은 `204`입니다.

| 상태 | 코드 | 상황 |
|---|---|---|
| 403 / 404 | `FORBIDDEN` / `NOT_FOUND` | 권한 없음 / 없거나 볼 수 없음 |

### PUT `/api/programs/{program_id}/favorite` 🔒

즐겨찾기에 추가합니다. 이미 있어도 `204`입니다. 볼 수 없는 프로그램이면 `404 NOT_FOUND`입니다.

### DELETE `/api/programs/{program_id}/favorite` 🔒

즐겨찾기에서 뺍니다. 없는 프로그램이나 볼 수 없게 된 프로그램이어도 `204`입니다.

### POST `/api/programs/{program_id}/views` (인증 불요)

상세 화면을 연 것을 알립니다. 본문이 없고 응답은 `204`이며, 세었는지는 알려 주지 않습니다. 소유자와 관리자는 세지 않습니다. 볼 수 없으면 `404 NOT_FOUND`입니다.

### POST `/api/programs/{program_id}/repository-check/dismiss` 🔒

저장소 변경 알림을 넘깁니다. **소유자만** 할 수 있고 관리자도 `403`입니다.

요청:

```json
{ "changed_at": "2026-12-31T03:00:00.000Z" }
```

응답 `200`: `repository_check` 객체, GitHub 주소가 없으면 `null`. 그 사이 다른 커밋을 알아차렸으면 넘기지 않고 지금 상태를 줍니다.

```json
{
  "state": "unchanged",
  "changed_at": null,
  "checked_at": "2026-12-31T03:00:00.000Z",
  "error_code": null,
  "message": null
}
```

| 상태 | 코드 | 상황 |
|---|---|---|
| 403 / 404 | `FORBIDDEN` / `NOT_FOUND` | 소유자가 아님 / 없거나 볼 수 없음 |

### PUT `/api/programs/{program_id}/site-check/approval` 👑

사내 주소라 막힌 웹사이트의 점검을 허용합니다. 관리자가 화면에서 확인한 주소와 IP를 그대로 보냅니다.

요청:

```json
{ "website_url": "https://intranet.example.com", "ip": "192.0.2.10" }
```

응답 `200`: `site_check` 객체

```json
{
  "state": "pending",
  "since": null,
  "checked_at": null,
  "http_status": null,
  "error_code": null,
  "message": null,
  "approval": {
    "approved": true,
    "website_url": "https://intranet.example.com",
    "ip": "192.0.2.10"
  }
}
```

| 상태 | 코드 | 상황 |
|---|---|---|
| 403 | `FORBIDDEN` | 관리자가 아님. 없는 ID여도 `403` |
| 409 | `EDIT_CONFLICT` | 막혀 있지 않거나 그 사이 주소나 IP가 바뀜 |

### DELETE `/api/programs/{program_id}/site-check/approval` 👑

점검 허용을 취소합니다. 응답은 `204`입니다.

## 버전 API

### GET `/api/programs/{program_id}/versions` (인증 불요)

변경 이력을 최근 버전부터 줍니다. 프로그램의 공개 범위를 따르고 쿼리는 `page`, `size`입니다.

```json
{
  "items": [
    {
      "id": "019b5a10-7c00-7000-8000-000000000301",
      "version": "1.1.0",
      "notes": "- 의견함 추가",
      "is_current": true,
      "released_at": "2026-12-31T04:00:00.000Z",
      "files": [
        {
          "id": "019b5a10-7c00-7000-8000-000000000202",
          "kind": "installer",
          "original_name": "setup.exe",
          "size": 52428800,
          "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
          "created_at": "2026-12-31T04:01:00.000Z"
        }
      ],
      "files_removed": false
    }
  ],
  "total": 1,
  "page": 1,
  "size": 24
}
```

`released_at`이 `null`이면 이 기능이 생기기 전부터 있던 버전입니다. `files_removed`가 `true`이면 보관 한도(최근 5개 버전) 때문에 파일을 지운 버전입니다.

### POST `/api/programs/{program_id}/versions` 🔒

소유자와 관리자가 새 버전을 만듭니다. 지금의 설치 파일은 이전 버전으로 보관되고, 최근 5개에 들지 못한 버전의 파일은 지워집니다. 버전 기록이 없고 이름이 지금 버전과 같으면 새 버전이 아니라 지금 버전의 첫 기록이 됩니다.

요청:

```json
{
  "version": "1.1.0",
  "notes": "- 의견함 추가",
  "expected_updated_at": "2026-12-31T05:00:00.000Z"
}
```

응답 `201`: `ProgramDetail`

| 상태 | 코드 | 상황 |
|---|---|---|
| 409 | `EDIT_CONFLICT` | 그 사이 프로그램이 바뀜 |
| 422 | `VALIDATION_ERROR` | 이름이 비었거나 `이미 있는 버전입니다.` |
| 403 / 404 | `FORBIDDEN` / `NOT_FOUND` | 권한 없음 / 없거나 볼 수 없음 |

### PATCH `/api/programs/{program_id}/versions/{version_id}` 🔒

소유자와 관리자가 이름과 변경 내용을 고칩니다. 지금 버전의 이름을 고쳐도 새 버전이 생기지 않습니다.

요청:

```json
{ "version": "1.1.1", "notes": "- 의견함 추가\n- 오류 수정" }
```

응답 `200`: 위 목록의 `items` 하나와 같은 형식

| 상태 | 코드 | 상황 |
|---|---|---|
| 404 | `NOT_FOUND` | 다른 프로그램의 버전 포함 |
| 422 | `VALIDATION_ERROR` | 겹친 이름, 빈 이름 |

## 파일 API

### POST `/api/programs/{program_id}/files` 🔒

소유자와 관리자가 파일 하나를 올립니다. multipart가 아니라 **파일 내용을 본문으로 그대로** 보냅니다.

| 쿼리 | 값 |
|---|---|
| `kind` | `icon`, `screenshot`, `installer` |
| `filename` | 원래 이름. 확장자로 형식을 확인 |

| 종류 | 형식 | 개수 |
|---|---|---|
| `icon` | PNG, JPG, WebP | 1개. 새로 올리면 교체 |
| `screenshot` | PNG, JPG, WebP | 10장 |
| `installer` | EXE, MSI, MSIX, ZIP, 7Z, TAR.GZ, DMG, PKG, DEB, RPM, AppImage, APK, IPA | 버전마다 10개. 웹사이트는 불가 |

이미지는 WebP로 다시 저장하고(아이콘 512px, 스크린샷 긴 변 2,560px까지) 메타데이터를 지웁니다.

응답 `201`:

```json
{
  "id": "019b5a10-7c00-7000-8000-000000000202",
  "kind": "installer",
  "original_name": "setup.exe",
  "size": 52428800,
  "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "created_at": "2026-12-31T04:01:00.000Z"
}
```

이미지의 `original_name`은 항상 `null`입니다.

| 상태 | 코드 | 상황 |
|---|---|---|
| 409 | `FILE_COUNT_EXCEEDED` | 개수 한도 초과 |
| 413 | `FILE_TOO_LARGE` | 파일 하나의 크기 초과 |
| 413 | `QUOTA_EXCEEDED` | 소유자의 저장 공간 부족 |
| 415 | `FILE_TYPE_NOT_ALLOWED` | 허용하지 않는 형식이거나 내용이 확장자와 다름 |
| 422 | `VALIDATION_ERROR` | 빈 파일, 웹사이트에 설치 파일 |

### GET `/api/files/{file_id}` (인증 불요)

프로그램의 공개 범위를 확인하고 파일을 보냅니다. 응답은 JSON이 아니라 파일입니다.

| 헤더 | 값 |
|---|---|
| `ETag` | `"<SHA-256>"`. `If-None-Match`가 같으면 `304` |
| `Cache-Control` | `private, no-cache` |
| `Content-Type` | 설치 파일 `application/octet-stream`, 이미지 `image/webp` |
| `Content-Disposition` | 설치 파일만 `attachment` |

설치 파일은 이어받기(Range)를 지원합니다. 볼 수 없으면 `404 NOT_FOUND`입니다.

### DELETE `/api/files/{file_id}` 🔒

소유자와 관리자가 파일을 지웁니다. 용량에서 바로 빠지고 디스크에서는 24시간 뒤에 지워집니다. 응답은 `204`이고, 권한이 없으면 `403`, 없거나 볼 수 없으면 `404`입니다.

## 자동 정리 API

### POST `/api/imports` 🔒

GitHub 저장소를 읽어 초안을 만드는 작업을 시작합니다. 바로 답하고 작업은 뒤에서 진행합니다. `program_id`를 주면 그 프로그램을 '다시 정리'하며, 저장된 GitHub 주소와 같아야 하고 고칠 권한이 필요합니다.

요청:

```json
{ "github_url": "https://github.com/example/program-portal", "program_id": null }
```

응답 `202`:

```json
{
  "id": "019b5a10-7c00-7000-8000-000000000401",
  "status": "queued",
  "remaining_today": 17
}
```

| 상태 | 코드 | 상황 |
|---|---|---|
| 400 | `GITHUB_URL_INVALID` | 저장소 주소가 아님 |
| 409 | `IMPORT_IN_PROGRESS` | 진행 중인 작업이 있음. `details.import_id` 참고 |
| 422 | `VALIDATION_ERROR` | `저장된 GitHub 주소와 다릅니다. 프로그램을 먼저 저장해 주세요.` 등 |
| 429 | `IMPORT_DAILY_LIMIT` | 오늘 횟수를 다 씀 |

### GET `/api/imports/{import_id}` 🔒

**요청한 본인만** 봅니다. 다른 사람의 작업은 관리자에게도 `404`이고, 30일이 지난 작업도 `404`입니다. 화면은 2초마다 확인합니다.

```json
{
  "id": "019b5a10-7c00-7000-8000-000000000401",
  "status": "succeeded",
  "github_url": "https://github.com/example/program-portal",
  "program_id": null,
  "is_private": false,
  "error_code": null,
  "message": null,
  "retry_at": null,
  "draft": {
    "name": "program-portal",
    "type": "website",
    "summary": "프로그램을 등록하고 관리하는 포털",
    "description": "회원이 만든 프로그램을 모아 봅니다.",
    "features": ["GitHub 자동 정리"],
    "tech_stack": ["FastAPI", "React"],
    "install_guide": null,
    "usage_guide": null,
    "tags": ["포털"],
    "version": "1.0.0",
    "website_url": "https://portal.example.com"
  },
  "created_at": "2026-12-31T05:20:00.000Z",
  "finished_at": "2026-12-31T05:20:40.000Z"
}
```

| `status` | 뜻 |
|---|---|
| `queued`, `fetching`, `summarizing` | 대기, 저장소 읽기, 정리 중 |
| `awaiting_consent` | 비공개 저장소. 동의를 기다림 |
| `succeeded` | 초안 완성 |
| `partial` | ModelDock을 쓰지 못해 GitHub 기본 정보만 채움 |
| `failed`, `cancelled` | 실패, 취소 |

### POST `/api/imports/{import_id}/consent` 🔒

비공개 저장소의 내용을 ModelDock으로 보내는 데 동의합니다. 본문이 없고 횟수를 다시 세지 않습니다.

응답 `202`: `POST /api/imports`와 같은 형식

| 상태 | 코드 | 상황 |
|---|---|---|
| 404 | `NOT_FOUND` | 본인의 작업이 아님 |
| 409 | `IMPORT_NOT_AWAITING_CONSENT` | 이미 끝났거나 취소됨 |

### POST `/api/imports/readme` 🔒

README.md의 글로 초안을 만듭니다. ModelDock의 답을 기다렸다가 바로 돌려주며, **README와 초안을 저장하지 않습니다.** 하루 횟수를 1회 씁니다.

요청:

```json
{ "readme": "# 프로그램 관리 포털\n\n프로그램을 등록하고 관리합니다." }
```

응답 `200`:

```json
{
  "status": "succeeded",
  "error_code": null,
  "message": null,
  "draft": {
    "name": "프로그램 관리 포털",
    "type": "website",
    "summary": "프로그램을 등록하고 관리하는 포털",
    "description": "프로그램을 등록하고 관리합니다.",
    "features": [],
    "tech_stack": [],
    "install_guide": null,
    "usage_guide": null,
    "tags": [],
    "version": null,
    "website_url": null
  },
  "remaining_today": 16
}
```

| 상태 | 코드 | 상황 |
|---|---|---|
| 409 | `IMPORT_IN_PROGRESS` | 진행 중인 작업이 있음 |
| 422 | `VALIDATION_ERROR` | 비었거나 200,000자 초과 |
| 429 | `IMPORT_DAILY_LIMIT`, `RATE_LIMITED` | 하루 횟수, 동시 처리 한도 |

## 의견 API

### POST `/api/programs/{program_id}/feedback` 🔒

볼 수 있는 프로그램에 의견이나 개선 요청을 남깁니다. 보낸 뒤에는 고칠 수 없습니다.

요청:

```json
{ "kind": "improvement", "body": "목록에서 태그로도 정렬하면 좋겠습니다." }
```

응답 `201`:

```json
{
  "id": "019b5a10-7c00-7000-8000-000000000501",
  "program": { "id": "019b5a10-7c00-7000-8000-000000000101", "name": "프로그램 관리 포털" },
  "kind": "improvement",
  "body": "목록에서 태그로도 정렬하면 좋겠습니다.",
  "status": "open",
  "reply": null,
  "author": { "name": "김영희" },
  "is_author": true,
  "can_respond": false,
  "can_delete": true,
  "created_at": "2026-12-31T06:00:00.000Z",
  "updated_at": "2026-12-31T06:00:00.000Z"
}
```

| 상태 | 코드 | 상황 |
|---|---|---|
| 404 | `NOT_FOUND` | 볼 수 없는 프로그램 |
| 422 | `VALIDATION_ERROR` | `kind`가 `opinion`, `improvement`가 아니거나 본문이 비었거나 2,000자 초과 |
| 429 | `RATE_LIMITED` | 1시간 10건 초과 |

### GET `/api/feedback` 🔒

| 쿼리 | 값 |
|---|---|
| `box` | `received`(기본, 내 프로그램에 온 것), `sent`(내가 쓴 것), `all`(관리자만. 아니면 `403`) |
| `program_id`, `status`, `kind` | 조건 |
| `page`, `size` | 페이지 |

응답 `200`: 위 형식의 페이지. 볼 수 없게 된 프로그램의 의견은 빠집니다.

### PATCH `/api/feedback/{feedback_id}` 🔒

프로그램 소유자와 관리자가 상태를 바꾸고 답변을 씁니다. `reply`를 비우면 답변이 지워집니다. 답변을 써도 상태는 저절로 바뀌지 않습니다.

요청:

```json
{ "status": "in_progress", "reply": "다음 버전에서 검토하겠습니다." }
```

응답 `200`: 위와 같은 형식. `status`는 `open`, `in_progress`, `done`, `declined`입니다.

| 상태 | 코드 | 상황 |
|---|---|---|
| 403 | `FORBIDDEN` | 작성자이지만 소유자나 관리자가 아님 |
| 404 | `NOT_FOUND` | 없거나 볼 수 없음 |

### DELETE `/api/feedback/{feedback_id}` 🔒

**작성자와 관리자만** 지웁니다. 프로그램 소유자는 받은 의견을 지울 수 없습니다(`403`). 응답은 `204`입니다.

## 관리자 API

관리자가 아니면 모두 `403 FORBIDDEN`입니다.

### GET `/api/admin/users` 👑

쿼리는 `page`, `size`, `status`(`pending`, `active`, `suspended`), `q`(이름이나 이메일)입니다.

```json
{
  "items": [
    {
      "id": "019b5a10-7c00-7000-8000-000000000001",
      "email": "member@example.com",
      "name": "홍길동",
      "role": "member",
      "status": "pending",
      "created_at": "2026-12-25T09:15:30.123Z"
    }
  ],
  "total": 1,
  "page": 1,
  "size": 24
}
```

### PATCH `/api/admin/users/{user_id}` 👑

승인과 정지 해제는 `active`, 정지와 가입 거절은 `suspended`입니다. 정지하면 세션, 쓰지 않은 재설정 링크, 진행 중인 자동 정리가 모두 끝납니다.

요청:

```json
{ "status": "active" }
```

응답 `200`: 위 `items` 하나와 같은 형식

| 상태 | 코드 | 상황 |
|---|---|---|
| 404 | `NOT_FOUND` | 없는 회원 |
| 409 | `LAST_ADMIN` | 마지막 활성 관리자를 정지하려 함 |

### POST `/api/admin/users/{user_id}/reset-link` 👑

메일 서버가 없을 때 비밀번호 재설정 링크를 만듭니다. 응답에서만 한 번 볼 수 있습니다.

응답 `201`:

```json
{
  "url": "https://portal.example.com/reset-password#token=<토큰>",
  "expires_at": "2026-12-31T06:30:00.000Z"
}
```

| 상태 | 코드 | 상황 |
|---|---|---|
| 404 | `NOT_FOUND` | 없는 회원 |
| 409 | `MAIL_CONFIGURED` | 메일 서버가 설정되어 있음 |

### POST `/api/admin/categories` 👑

`sort_order`(0~9999)를 생략하면 가장 뒤에 놓입니다.

요청:

```json
{ "name": "업무 도구", "sort_order": 0 }
```

응답 `201`:

```json
{ "id": "019b5a10-7c00-7000-8000-000000000011", "name": "업무 도구", "sort_order": 0 }
```

이름이 비었거나, 50자를 넘거나, 이미 있으면 `422 VALIDATION_ERROR`입니다.

### PATCH `/api/admin/categories/{category_id}` 👑

요청:

```json
{ "name": "업무와 협업", "sort_order": 1 }
```

응답 `200`: 등록과 같은 형식. 없으면 `404`, 겹친 이름이면 `422`입니다.

### DELETE `/api/admin/categories/{category_id}` 👑

분류를 지웁니다. 그 분류의 프로그램은 '분류 없음'이 됩니다. 응답은 `204`, 없으면 `404`입니다.

### GET `/api/admin/integrations` 👑

```json
{
  "modeldock": {
    "base_url": "https://modeldock.example.com",
    "model": "<모델 이름>",
    "timeout_seconds": 120,
    "max_input_chars": 24000,
    "api_key": { "registered": true, "last4": "c3d4", "updated_at": "2026-12-26T01:00:00.000Z" }
  },
  "limits": { "import_daily_limit": 20, "storage_user_quota_bytes": 2147483648 }
}
```

### PUT `/api/admin/integrations` 👑

`modeldock`과 `limits` 중 보낸 쪽만 저장합니다. `api_key`를 **생략하면 저장된 키를 유지**하고 `null`이면 지웁니다. 키가 저장된 채 `base_url`을 바꾸려면 키를 다시 보내야 합니다.

요청:

```json
{
  "modeldock": {
    "base_url": "https://modeldock.example.com",
    "model": "<모델 이름>",
    "timeout_seconds": 120,
    "max_input_chars": 24000
  },
  "limits": { "import_daily_limit": 30, "storage_user_quota_bytes": 2147483648 }
}
```

응답 `200`: 조회와 같은 형식

| 항목 | 범위 |
|---|---|
| `timeout_seconds` | 10~600 |
| `max_input_chars` | 2,000~200,000 |
| `import_daily_limit` | 0~1,000. 0이면 회원은 자동 정리를 쓸 수 없음 |
| `storage_user_quota_bytes` | 100MB~1TB |

범위를 벗어나거나 둘 다 없으면 `422 VALIDATION_ERROR`입니다.

### POST `/api/admin/integrations/modeldock/test` 👑

저장하지 않고 연결을 시험합니다. 연결에 실패해도 상태는 `200`이고 `ok`가 `false`입니다.

요청:

```json
{ "base_url": "https://modeldock.example.com", "model": "<모델 이름>" }
```

응답 `200`:

```json
{ "ok": true, "duration_ms": 1840, "error_code": null, "message": "연결되었습니다." }
```

| 상태 | 코드 | 상황 |
|---|---|---|
| 422 | `VALIDATION_ERROR` | 값 오류, 저장된 주소와 다른데 키를 생략 |
| 429 | `RATE_LIMITED` | 1분 10회 초과 또는 다른 시험이 진행 중 |

## PRD, TRD와 다른 점

| 항목 | 문서 | 코드 |
|---|---|---|
| `POST /api/imports/readme` | PRD 10장과 TRD에 없음 | 있음(F25) |
| `GET /api/health` | PRD 10장에 없음. TRD 15장에 추가 사유 있음 | 있음 |
| `GET /api/me/programs`의 `attention`, `GET /api/programs`의 `owner_id` | PRD 10장의 표에 없음 | 있음 |
