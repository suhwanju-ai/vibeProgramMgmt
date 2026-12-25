# 1단계 API 계약서

- 작성일: 2026-12-25
- 범위: 이슈 #1~#6
- 기준: PRD 0.3, TRD 0.2 (5, 6, 8.1, 10, 11장)
- `[K-n]`은 PRD와 TRD에 없거나 어긋나서 기본값으로 정한 내용이다. 마지막 장에 모았다.

## 1. 엔드포인트 목록

| 메서드와 경로 | 용도 | 권한 | 성공 | 이슈 |
|---|---|---|---|---|
| `GET /api/health` | 서버 상태 | 모두 | 200 | #1 |
| `POST /api/auth/signup` | 가입 신청 | 모두 | 202 | #2 |
| `POST /api/auth/login` | 로그인 | 모두 | 200 | #3 |
| `POST /api/auth/logout` | 로그아웃 | 모두 | 204 | #3 |
| `GET /api/me` | 내 정보 | 회원 | 200 | #3, #6 |
| `POST /api/auth/password-reset` | 재설정 요청 | 모두 | 202 | #4 |
| `POST /api/auth/password-reset/confirm` | 새 비밀번호 저장 | 모두(링크 토큰) | 204 | #4 |
| `POST /api/admin/users/{id}/reset-link` | 재설정 링크 만들기 | 관리자 | 201 | #4 |
| `GET /api/admin/users` | 회원 목록 | 관리자 | 200 | #5 |
| `PATCH /api/admin/users/{id}` | 승인, 정지, 정지 해제 | 관리자 | 200 | #5 |
| `PUT /api/me/github-token` | 토큰 등록, 교체 | 회원 | 200 | #6 |
| `DELETE /api/me/github-token` | 토큰 삭제 | 회원 | 204 | #6 |

'회원'은 로그인한 활성 회원이며 관리자를 포함한다.

## 2. 공통 규칙

### 2.1 요청과 응답

- 요청과 응답 본문은 JSON(UTF-8)이다. `202`는 본문이 있고 `204`는 없다.
- 정의하지 않은 항목을 보내면 `422`다. 예: 가입 요청의 `role`. [K-10]
- 문자열은 서버가 앞뒤 공백을 없애고 NFC로 맞춘다. **비밀번호는 공백을 없애지 않고** NFC만 맞춘다. [K-5]
- 글자 수는 위 처리를 한 뒤 유니코드 코드 포인트로 센다. 화면에서는 `[...value.normalize("NFC")].length`로 센다.
- ID는 UUID 문자열이다. 경로의 ID가 UUID 형식이 아니어도 `404 NOT_FOUND`다. [K-10]
- 시각은 UTC ISO 8601이며 밀리초까지 쓴다. 예: `2026-12-25T09:15:30.123Z`. 화면에서 한국 시간으로 바꾼다.
- 모든 API 응답에 `Cache-Control: no-store`를 붙인다. (2단계 파일 응답은 TRD 9.2를 따른다.)

### 2.2 세션 쿠키

- 로그인하면 서버가 쿠키를 설정한다. 화면에서 읽거나 저장할 값은 없고, 같은 출처이므로 `fetch` 기본 설정으로 전송된다.
- 운영: `__Host-session`, `HttpOnly; Secure; SameSite=Lax; Path=/`, `Max-Age` 30일. 개발(`COOKIE_SECURE=false`): 이름은 `session`이고 `Secure`가 없다.
- 7일 동안 쓰지 않거나 만든 지 30일이 지나면 만료된다. 만료, 정지, 비밀번호 재설정 뒤에는 `401 UNAUTHENTICATED`가 온다.

### 2.3 Origin 검사

- `GET`, `HEAD` 외 모든 요청은 `Origin` 헤더가 `PUBLIC_ORIGIN`과 정확히 같아야 한다. 없거나 다르면 `403 ORIGIN_MISMATCH`다. 로그인과 가입에도 적용한다.
- 브라우저가 헤더를 자동으로 붙이므로 화면에서 할 일은 없다. 별도 CSRF 토큰도 없다.
- 개발할 때는 Vite 프록시로 `/api`를 백엔드에 넘기고 `PUBLIC_ORIGIN`을 Vite 주소(예: `http://localhost:5173`)로 둔다.

### 2.4 오류 형식

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "입력한 내용을 확인해 주세요.",
    "fields": {"email": "이메일 형식이 올바르지 않습니다."},
    "request_id": "0193f5a0-7c1e-7b52-9a41-3f0c2d9e8b10"
  }
}
```

- `message`는 화면에 그대로 보여 주는 한국어 문장이다. 분기는 `code`로만 한다.
- `fields`는 항상 있고, 입력란 오류가 없으면 `{}`다. 키는 요청 항목 이름이며, 목록 조회에서는 쿼리 이름이다.
- 오류 응답에 입력값을 되돌려 주지 않는다.
- JSON 요청 본문은 64KiB까지다. 넘으면 `422 VALIDATION_ERROR`이고 `fields`는 `{}`다. (2단계 파일 올리기는 예외)

| HTTP | 코드 | 1단계에서 나오는 경우 |
|---|---|---|
| 400 | `RESET_TOKEN_INVALID` [K-3] | 재설정 토큰이 틀림, 만료, 이미 사용, 새 링크로 대체됨, 정지로 무효가 됨(3.10) |
| 401 | `UNAUTHENTICATED` | 로그인하지 않았거나 세션이 끝남 |
| 401 | `INVALID_CREDENTIALS` | 이메일이 없거나 비밀번호가 틀림 |
| 403 | `ORIGIN_MISMATCH` | 2.3 |
| 403 | `FORBIDDEN` | 회원이 관리자 API를 부름 |
| 403 | `ACCOUNT_PENDING`, `ACCOUNT_SUSPENDED` | 비밀번호는 맞지만 승인 대기 또는 정지 |
| 404 | `NOT_FOUND` | 대상 회원이나 경로가 없음 |
| 405 | `METHOD_NOT_ALLOWED` [K-3] | 지원하지 않는 메서드 |
| 409 | `LAST_ADMIN` | 마지막 활성 관리자를 정지하려 함 |
| 409 | `MAIL_CONFIGURED` [K-2] | 메일 서버가 있는데 관리자 링크를 만들려 함 |
| 422 | `VALIDATION_ERROR` | 입력 오류, 깨진 JSON(`fields`는 `{}`) |
| 429 | `RATE_LIMITED` | 2.5의 한도 초과, 비밀번호 처리 대기 초과 |
| 500 | `INTERNAL_ERROR` [K-3] | 서버 오류 |
| 503 | `SERVICE_UNAVAILABLE` [K-3] | `/api/health` 점검 실패 |

검사 순서는 Origin → 로그인 → 권한 → 입력값 → 횟수 → 처리다. 단, 깨진 JSON은 로그인 검사보다 먼저 `422`가 될 수 있다.

아래 각 엔드포인트의 오류 표에는 `405`, `500`과, 변경 요청의 `403 ORIGIN_MISMATCH`를 생략했다. 모든 곳에서 나올 수 있다.

### 2.5 횟수 제한

| 대상 | 한도 | 세는 기준 [K-6] |
|---|---|---|
| 로그인 실패 | IP와 이메일 조합 15분에 5회, IP 15분에 50회 | `INVALID_CREDENTIALS`만. 비밀번호가 맞으면 조합 횟수를 0으로 되돌림 |
| 로그인 시도 | IP 15분에 100회 | 입력 검사를 통과한 요청. 비밀번호가 맞아도(승인 대기, 정지 포함) 세고 되돌리지 않음 |
| 가입 | IP 1시간에 5회 | 입력 검사를 통과한 요청 |
| 재설정 요청 | 이메일 1시간에 3회, IP 1시간에 10회 | 입력 검사를 통과한 요청. 가입 여부와 관계없이 셈 |

한도를 다 쓰면 다음 요청부터 `429 RATE_LIMITED`이며, 로그인은 비밀번호가 맞아도 막힌다. `Retry-After` 헤더에 다시 할 수 있을 때까지 남은 초를 담는다. 한도에 막힌 요청은 세지 않는다.

**비밀번호 처리 대기:** 비밀번호 해시와 검증은 서버 전체에서 한 번에 4개만 한다. 이미 16개가 기다리고 있거나 5초를 기다려도 차례가 오지 않으면 `429 RATE_LIMITED`와 `Retry-After: 5`로 답한다. 로그인, 가입, 새 비밀번호 저장(3.7)에 적용하며, `message`는 각 엔드포인트의 `RATE_LIMITED` 문구와 같다. 이때는 아무것도 바뀌지 않고 위 횟수에도 세지 않는다. 화면은 한도 초과와 똑같이 다룬다.

### 2.6 목록

`page`(1부터, 기본 1)와 `size`(1~100, 기본 24)를 받는다. 범위를 벗어나면 `422`이고, 마지막 쪽을 넘으면 `items`가 빈 배열이다.

```json
{"items": [], "total": 0, "page": 1, "size": 24}
```

### 2.7 입력 규칙

| 항목 | 규칙 |
|---|---|
| 이메일 | 필수, 254자 이하, `^[^\s@]+@[^\s@]+\.[^\s@]+$`. 소문자로 바꿔 저장하고 비교한다 |
| 새 비밀번호 | 필수, 10~128자. 문자 종류 조건은 없다 |
| 로그인 비밀번호 | 필수, 1~128자. 10자 규칙은 검사하지 않는다 |
| 이름 | 필수, 1~50자 |
| GitHub 토큰 | 필수, 20~512자, 공백 없는 ASCII `^[\x21-\x7E]{20,512}$` [K-7] |

### 2.8 화면 경로와 안내 문구

- `GET`, `HEAD` 요청 중 `/api/`로 시작하지 않고 빌드 파일에도 없는 경로에는 `index.html`을 `200`으로 준다. 그래야 재설정 링크와 `/login`, `/my/settings` 새로고침이 동작한다. 없는 `/api/...` 경로는 `404 NOT_FOUND` JSON이다.
- 고정 `message`:

| 코드 | `message` |
|---|---|
| `RATE_LIMITED` (가입, 재설정) | 요청이 많습니다. 잠시 뒤 다시 시도해 주세요. |
| `ORIGIN_MISMATCH` | 허용되지 않은 주소에서 보낸 요청입니다. |
| `INTERNAL_ERROR` | 서버에서 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요. |

- `422`의 `fields` 문구는 UX 스펙 3.4의 화면 문구와 같게 쓴다.

## 3. 엔드포인트

### 3.1 `GET /api/health`

권한: 모두. DB 조회와 파일 볼륨 쓰기를 확인한다. ModelDock 상태는 보지 않는다.

`200`

```json
{"status": "ok"}
```

실패하면 `503 SERVICE_UNAVAILABLE`이다. 어느 점검이 실패했는지는 응답이 아니라 서버 로그에 남긴다.

### 3.2 `POST /api/auth/signup`

권한: 모두

```json
{"email": "user@example.com", "password": "correct-horse-1", "name": "홍길동"}
```

`202`

```json
{"message": "가입 신청을 받았습니다. 관리자가 승인하면 로그인할 수 있습니다."}
```

- 새 계정은 항상 `member`, `pending`이다. 로그인되지 않으며 쿠키도 없다.
- 이미 있는 이메일도 응답이 같고 기존 계정은 바뀌지 않는다. 화면은 중복 여부를 알 수 없다.

| 오류 | 코드 |
|---|---|
| 422 | `VALIDATION_ERROR` (`email`, `password`, `name`) |
| 429 | `RATE_LIMITED` |

### 3.3 `POST /api/auth/login`

권한: 모두

```json
{"email": "user@example.com", "password": "correct-horse-1"}
```

`200`과 `Set-Cookie`. 본문은 `GET /api/me`와 같으므로 그대로 캐시에 넣어도 된다. 이미 로그인한 상태면 기존 세션을 지우고 새로 만든다.

| 오류 | 코드 | `message` |
|---|---|---|
| 401 | `INVALID_CREDENTIALS` | 이메일 또는 비밀번호가 올바르지 않습니다. |
| 403 | `ACCOUNT_PENDING` | 관리자 승인을 기다리고 있습니다. |
| 403 | `ACCOUNT_SUSPENDED` | 정지된 계정입니다. 관리자에게 문의해 주세요. |
| 422 | `VALIDATION_ERROR` (`email`, `password`) | |
| 429 | `RATE_LIMITED` | 로그인 시도가 많습니다. 잠시 뒤 다시 시도해 주세요. |

이메일이 없을 때와 비밀번호가 틀릴 때는 구분되지 않는다. 승인 대기와 정지는 비밀번호가 맞을 때만 나온다.

### 3.4 `POST /api/auth/logout`

권한: 모두. 요청 본문은 없다. 현재 세션을 지우고 쿠키를 삭제한다. 로그인하지 않았어도 `204`다. 화면은 성공하면 캐시를 모두 비운다.

### 3.5 `GET /api/me`

권한: 회원

`200`

```json
{
  "id": "0193f5a0-1111-7000-8000-000000000001",
  "email": "user@example.com",
  "name": "홍길동",
  "role": "member",
  "created_at": "2026-12-25T09:15:30.123Z",
  "github_token": {
    "registered": true,
    "last4": "a1B2",
    "updated_at": "2026-12-25T10:00:00.000Z"
  }
}
```

- `role`은 `member` 또는 `admin`이다. 활성 회원만 로그인할 수 있으므로 `status`는 주지 않는다.
- 토큰이 없으면 `{"registered": false, "last4": null, "updated_at": null}`이다.
- `401 UNAUTHENTICATED`면 방문자로 다룬다. 다시 시도하지 않는다.

이후 단계에서 추가할 항목이며 1단계 응답에는 없다. 이름은 그 단계의 계약에서 확정한다.

| 단계 | 항목(예정) | 뜻 |
|---|---|---|
| 2 | `storage: {"used_bytes", "quota_bytes"}` | 쓴 파일 용량과 한도 |
| 3 | `imports: {"remaining_today"}` | 오늘 남은 자동 정리 횟수. 관리자는 `null` |

### 3.6 `POST /api/auth/password-reset`

권한: 모두

```json
{"email": "user@example.com"}
```

`202`. 가입 여부와 관계없이 같은 응답이며, 메일은 응답 뒤에 보낸다.

```json
{"delivery": "email", "message": "가입된 이메일이면 재설정 링크를 보냈습니다. 30분 안에 사용해 주세요."}
```

메일 서버가 없으면 링크를 만들지 않고 아래처럼 답한다. `delivery`는 서버 설정만 나타낸다. [K-2]

```json
{"delivery": "admin", "message": "메일을 보낼 수 없습니다. 관리자에게 재설정 링크를 요청해 주세요."}
```

| 오류 | 코드 |
|---|---|
| 422 | `VALIDATION_ERROR` (`email`) |
| 429 | `RATE_LIMITED` |

### 3.7 `POST /api/auth/password-reset/confirm`

권한: 모두. 링크의 토큰으로 확인한다.

```json
{"token": "링크의 #token= 뒤 값", "password": "new-correct-horse"}
```

`204`. 그 회원의 모든 세션을 지운다. 자동으로 로그인하지 않으므로 화면은 `/login`으로 보낸다.

- 토큰은 30분 동안 한 번만 쓸 수 있다. `422`일 때는 토큰이 소모되지 않아 고쳐서 다시 보낼 수 있다.
- `token`은 비었거나 512자를 넘으면 `422`, 그 밖의 틀린 값은 모두 `400 RESET_TOKEN_INVALID`다.
- 비밀번호를 바꿔도 회원 상태는 그대로다. 승인 대기나 정지 회원은 여전히 로그인할 수 없다. [K-9]

| 오류 | 코드 | `message` |
|---|---|---|
| 400 | `RESET_TOKEN_INVALID` | 링크가 만료되었거나 이미 사용되었습니다. 다시 요청해 주세요. |
| 422 | `VALIDATION_ERROR` (`token`, `password`) | |
| 429 | `RATE_LIMITED` (비밀번호 처리 대기, 2.5). 토큰은 소모되지 않음 | 요청이 많습니다. 잠시 뒤 다시 시도해 주세요. |

화면: `/reset-password`에 `#token=`이 있으면 새 비밀번호 양식을, 없으면 이메일 요청 양식을 보여 준다. 토큰을 읽은 뒤 `history.replaceState`로 주소에서 지운다.

### 3.8 `POST /api/admin/users/{id}/reset-link`

권한: 관리자. 요청 본문은 없다. 메일 서버가 없을 때만 쓸 수 있다. [K-2]

`201`

```json
{
  "url": "https://portal.example.com/reset-password#token=q3V...",
  "expires_at": "2026-12-25T09:45:30.123Z"
}
```

`url`은 이 응답에서만 볼 수 있다. 다시 부르면 새 링크를 만들고 이전 링크는 무효가 된다.

| 오류 | 코드 |
|---|---|
| 401 | `UNAUTHENTICATED` |
| 403 | `FORBIDDEN` |
| 404 | `NOT_FOUND` |
| 409 | `MAIL_CONFIGURED` |

### 3.9 `GET /api/admin/users`

권한: 관리자

| 쿼리 | 설명 |
|---|---|
| `page`, `size` | 2.6 |
| `status` | 선택. `pending`, `active`, `suspended` 중 하나 [K-8] |

최근 가입순이다. `200`

```json
{
  "items": [
    {
      "id": "0193f5a0-1111-7000-8000-000000000001",
      "email": "user@example.com",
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

| 오류 | 코드 |
|---|---|
| 401 | `UNAUTHENTICATED` |
| 403 | `FORBIDDEN` |
| 422 | `VALIDATION_ERROR` (`page`, `size`, `status`) |

### 3.10 `PATCH /api/admin/users/{id}`

권한: 관리자

```json
{"status": "active"}
```

`status`는 필수이며 `active` 또는 `suspended`다. 역할, 이름, 이메일은 바꿀 수 없다.

| 현재 | `active` | `suspended` |
|---|---|---|
| `pending` | 승인 | 가입 거절로 사용 [K-4] |
| `active` | 변화 없음, `200` | 정지 |
| `suspended` | 정지 해제 | 변화 없음, `200` |

`200`. 본문은 3.9의 `items` 한 개와 같은 형식이며, 바뀐 상태를 담는다.

- 정지하면 같은 트랜잭션에서 다음을 무효로 한다. 정지를 풀어도 되살아나지 않는다.
  - 그 회원의 세션 전부
  - 그 회원의 쓰지 않은 재설정 링크. 정지된 뒤 새로 요청할 수는 있다. [K-9]
  - 정지한 회원이 관리자이면 **모든 회원의** 쓰지 않은 재설정 링크. 그 관리자가 만들어 둔 링크로 다른 계정을 차지하지 못하게 한다. 다른 회원은 링크를 다시 받아야 한다.
  - 진행 중인 자동 정리(3단계에서 추가)
- 이미 정지된 회원을 다시 정지하면 아무것도 무효로 하지 않는다.
- 요청을 처리하는 사이에 요청한 관리자가 정지되면 `401`이고 아무것도 바뀌지 않는다. 3.8도 같다.
- 관리자가 본인을 정지할 수도 있다. 다른 활성 관리자가 있을 때만 가능하며, 다음 요청부터 `401`이 온다.

| 오류 | 코드 | `message` |
|---|---|---|
| 401 | `UNAUTHENTICATED` | |
| 403 | `FORBIDDEN` | |
| 404 | `NOT_FOUND` | |
| 409 | `LAST_ADMIN` | 마지막 관리자는 정지할 수 없습니다. |
| 422 | `VALIDATION_ERROR` (`status`) | |

### 3.11 `PUT /api/me/github-token`

권한: 회원. 등록과 교체가 같다. 형식만 검사하고 GitHub에는 확인하지 않는다. [K-7]

```json
{"token": "github_pat_..."}
```

`200`. `GET /api/me`의 `github_token`과 같은 형식이다.

```json
{"registered": true, "last4": "a1B2", "updated_at": "2026-12-25T10:00:00.000Z"}
```

토큰은 암호화해 저장하며, 응답과 로그에 원문을 남기지 않는다. 화면은 저장한 뒤 입력란을 비운다.

| 오류 | 코드 |
|---|---|
| 401 | `UNAUTHENTICATED` |
| 422 | `VALIDATION_ERROR` (`token`) |

### 3.12 `DELETE /api/me/github-token`

권한: 회원. `204`. 등록한 토큰이 없어도 `204`다. 오류는 `401 UNAUTHENTICATED`다.

## 4. 첫 관리자 명령 (API 아님)

`python -m app.cli create-admin`

- 이메일, 이름, 비밀번호(두 번)를 입력창에서 받는다. 비밀번호는 명령 인자로 받지 않으며 화면에 표시하지 않는다. 규칙은 2.7과 같다.
- `admin`, `active` 계정을 만든다. 이미 있는 이메일이면 아무것도 바꾸지 않고 종료 코드 1로 끝난다.
- 관리자가 이미 있어도 실행할 수 있다. [K-11]

## 5. 결정이 필요한 항목

**Kenneth의 확인을 권하는 항목**

| ID | 내용 | 기본값과 권장 |
|---|---|---|
| K-1 | 승인 API는 1단계, 회원 관리 화면은 4단계라 그 사이에는 승인과 링크 발급을 할 화면이 없음 | 계획대로 두고 4단계까지 API로 직접 승인. 그 전에 실제 회원을 받을 계획이면 회원 관리 화면을 앞당기기를 권장 |
| K-2 | 메일 서버가 있을 때도 관리자가 재설정 링크를 만들 수 있는지, 없을 때 요청 화면이 무엇을 안내할지 불명확 | U-5 문구대로 메일 서버가 없을 때만 허용(`409 MAIL_CONFIGURED`)하고, 요청 응답에 `delivery`를 추가해 관리자 문의를 안내 |
| K-4 | 가입 거절 기능이 없음 | 승인 대기 회원을 `suspended`로 바꿔 거절로 사용. 계정 삭제는 추가하지 않음 |
| K-11 | 관리자를 추가하거나 역할을 바꾸는 방법이 없음 | `create-admin`을 여러 번 실행할 수 있게 하고, 역할 변경 API는 만들지 않음 |

**기본값으로 진행해도 되는 항목**

| ID | 내용 | 기본값과 권장 |
|---|---|---|
| K-3 | TRD 8.1에 재설정 토큰 오류, 405, 500, 503 코드가 없음 | `RESET_TOKEN_INVALID`(400), `METHOD_NOT_ALLOWED`, `INTERNAL_ERROR`, `SERVICE_UNAVAILABLE`을 TRD 8.1에 추가(K-2의 `MAIL_CONFIGURED`도 함께) |
| K-5 | TRD 5.1의 '모든 입력 문자열 공백 제거'를 비밀번호에 적용할지 불명확 | 비밀번호는 공백을 유지하고 NFC만 적용 |
| K-6 | 횟수를 세는 기준과 다시 시도할 시각을 알리는 방법이 없음 | 2.5의 기준과 `Retry-After` 헤더 사용 |
| K-7 | GitHub 토큰을 등록할 때 유효한지 확인할지 없음 | 1단계는 형식만 검사하고, 잘못된 토큰은 3단계 자동 정리에서 `GITHUB_TOKEN_INVALID`로 안내 |
| K-8 | 회원 목록의 조건과 항목이 없고, M-6이 관리자에게 회원 토큰의 끝 4자리를 보여 주라는 뜻인지 불명확 | `status` 조건만 두고 토큰 정보는 본인에게만 표시. 이름 검색은 4단계에서 필요하면 추가 |
| K-9 | 승인 대기나 정지 회원의 비밀번호 재설정 허용 여부가 없음 | 허용하되 상태는 바꾸지 않음 |
| K-10 | 정의하지 않은 항목과 잘못된 형식의 ID를 어떻게 다룰지 없음 | 각각 `422`, `404` |
| K-12 | `request_id`의 TRD 예시(`01JG...`)는 ULID 모양이지만 ID 규칙은 UUIDv7 | UUIDv7로 통일 |
