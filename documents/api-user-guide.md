# API 사용자 가이드

포털의 API를 스크립트나 다른 프로그램에서 호출하는 방법입니다. 프로젝트 소개와 엔드포인트별 형식은 [API 설계](api-design.md)에 있습니다.

## 시작하기

### 준비

1. 포털의 주소를 확인합니다. 이 문서는 `https://portal.example.com`으로 적습니다.
2. 승인된 회원 계정이 필요합니다. 공개 프로그램 조회만 하면 계정이 없어도 됩니다.
3. API 키는 없습니다. 이메일과 비밀번호로 로그인해 받은 **세션 쿠키**를 씁니다.

### 꼭 지킬 것 두 가지

| 규칙 | 지키지 않으면 |
|---|---|
| `GET`, `HEAD` 외의 요청에 `Origin: https://portal.example.com` 헤더를 붙인다. 브라우저 주소와 **글자까지 같아야** 한다 | `403 ORIGIN_MISMATCH` |
| 쿠키를 저장해 다음 요청에 함께 보낸다 | `401 UNAUTHENTICATED` |

Caddy가 만든 인증서를 쓰는 포털이면 호출하는 기기가 루트 인증서를 신뢰해야 합니다. 받는 방법은 [사용 설명서](user-guide.md)를 보세요. 인증서 확인을 끄지 마세요.

### 비밀번호 다루기

아래 예제는 비밀번호를 환경 변수 `PORTAL_PASSWORD`에서 읽습니다. 코드나 명령 기록에 직접 쓰지 마세요.

## 첫 호출

### curl

```bash
# 공개 프로그램 목록. 로그인하지 않아도 된다.
curl -s "https://portal.example.com/api/programs?size=5"

# 로그인. 쿠키를 cookies.txt에 저장한다.
printf '{"email":"member@example.com","password":"%s"}' "$PORTAL_PASSWORD" |
  curl -s -c cookies.txt \
    -H "Origin: https://portal.example.com" \
    -H "Content-Type: application/json" \
    --data @- "https://portal.example.com/api/auth/login"

# 내 정보
curl -s -b cookies.txt "https://portal.example.com/api/me"
```

`cookies.txt`는 로그인 상태와 같습니다. 다 쓰면 로그아웃하고 지우세요.

### Python

```python
import os

import requests

BASE = "https://portal.example.com"

client = requests.Session()
client.headers["Origin"] = BASE  # 쓰기 요청에 필요하다.

login = client.post(
    f"{BASE}/api/auth/login",
    json={"email": "member@example.com", "password": os.environ["PORTAL_PASSWORD"]},
    timeout=30,
)
login.raise_for_status()
print(login.json()["name"])

programs = client.get(f"{BASE}/api/programs", params={"q": "포털", "size": 10}, timeout=30)
programs.raise_for_status()
for item in programs.json()["items"]:
    print(item["id"], item["name"])
```

### JavaScript

포털 화면과 **같은 출처**에서 실행할 때의 예입니다. 브라우저가 `Origin`과 쿠키를 알아서 붙입니다.

```javascript
const response = await fetch("/api/programs?type=website&sort=name");
const body = await response.json();
if (!response.ok) throw new Error(`${body.error.code}: ${body.error.message}`);
console.log(body.items.map((item) => item.name));
```

다른 사이트의 화면에서는 호출할 수 없습니다. 서버가 CORS를 열지 않습니다. 다른 서비스와 연결하려면 그 서비스의 서버에서 호출하세요.

## 자주 쓰는 시나리오

아래 Python 예제는 위에서 로그인한 `client`와 `BASE`를 이어서 씁니다.

### 시나리오 1: 프로그램을 등록하고 설치 파일 올리기

프로그램을 먼저 저장해야 파일을 올릴 수 있습니다. 파일은 multipart가 아니라 본문으로 그대로 보냅니다.

```python
created = client.post(
    f"{BASE}/api/programs",
    json={
        "name": "파일 정리 도구",
        "type": "local",
        "summary": "폴더의 파일을 날짜별로 옮기는 도구",
        "status": "operating",
        "visibility": "members",
        "supported_os": ["windows"],
        "version": "1.0.0",
    },
    timeout=30,
)
created.raise_for_status()
program = created.json()

with open("setup.exe", "rb") as file:
    uploaded = client.post(
        f"{BASE}/api/programs/{program['id']}/files",
        params={"kind": "installer", "filename": "setup.exe"},
        data=file,
        timeout=600,
    )
uploaded.raise_for_status()
print(uploaded.json()["sha256"])
```

```bash
curl -s -b cookies.txt -H "Origin: https://portal.example.com" \
  --data-binary @setup.exe \
  "https://portal.example.com/api/programs/<프로그램 ID>/files?kind=installer&filename=setup.exe"
```

### 시나리오 2: 충돌 없이 수정하기

`updated_at`을 읽어 `expected_updated_at`으로 돌려보냅니다. 그 사이 누가 바꿨으면 `409 EDIT_CONFLICT`가 오고 아무것도 바뀌지 않습니다.

```python
url = f"{BASE}/api/programs/{program['id']}"
latest = client.get(url, timeout=30).json()
changed = client.patch(
    url,
    json={"expected_updated_at": latest["updated_at"], "summary": "파일을 날짜별로 정리합니다."},
    timeout=30,
)
if changed.status_code == 409:
    print(changed.json()["error"]["message"])
else:
    changed.raise_for_status()
```

새 버전을 만들어도 `updated_at`이 바뀝니다. 항상 방금 읽은 값을 쓰세요.

### 시나리오 3: GitHub 저장소로 초안 만들기

작업을 시작하고 2초마다 상태를 확인합니다. 초안은 자동으로 저장되지 않습니다. 확인한 뒤 등록할 때 `import_job_id`를 함께 보냅니다.

```python
import time

job = client.post(
    f"{BASE}/api/imports",
    json={"github_url": "https://github.com/example/program-portal"},
    timeout=30,
)
job.raise_for_status()
job_url = f"{BASE}/api/imports/{job.json()['id']}"

while True:
    state = client.get(job_url, timeout=30).json()
    if state["status"] not in ("queued", "fetching", "summarizing"):
        break
    time.sleep(2)

if state["status"] == "awaiting_consent":
    print("비공개 저장소입니다. 내용을 ModelDock으로 보내도 되는지 사람이 확인하세요.")
elif state["status"] in ("succeeded", "partial"):
    print(state["draft"]["summary"], state["message"])
else:
    print(state["error_code"], state["message"])
```

`awaiting_consent`에서 계속하려면 사람이 확인한 뒤 `POST /api/imports/{import_id}/consent`를 부르고 다시 상태를 확인합니다. 스크립트가 자동으로 동의하게 만들지 마세요.

### 시나리오 4: 모든 쪽 읽기

```python
def read_all(path, **params):
    page = 1
    while True:
        response = client.get(
            f"{BASE}{path}", params={**params, "page": page, "size": 100}, timeout=30
        )
        response.raise_for_status()
        body = response.json()
        yield from body["items"]
        if page * body["size"] >= body["total"]:
            return
        page += 1


for item in read_all("/api/me/programs", sort="name"):
    print(item["name"], item["visibility"])
```

### 시나리오 5: 접속 장애인 내 웹사이트 찾기

```bash
curl -s -b cookies.txt "https://portal.example.com/api/me/alerts"
curl -s -b cookies.txt "https://portal.example.com/api/me/programs?attention=site_down"
```

`attention`에는 `site_down`, `repository_changed`, `site_blocked`를 씁니다.

### 끝낼 때

```bash
curl -s -b cookies.txt -X POST -H "Origin: https://portal.example.com" \
  "https://portal.example.com/api/auth/logout"
rm cookies.txt
```

## 오류 처리

### 읽는 방법

1. HTTP 상태가 400 이상이면 본문의 `error.code`로 나눕니다. `message`는 사람에게 보여 주는 글이라 바뀔 수 있습니다.
2. `422`이면 `error.fields`에서 틀린 항목을 봅니다.
3. `429`와 일부 `503`은 `Retry-After`(초)만큼 기다립니다.
4. 관리자에게 알릴 때는 `error.request_id`를 함께 전합니다. 서버 로그에서 찾는 번호입니다.

### 오류 코드

응답의 `code`는 **26개**입니다(`backend/app/errors.py`).

| 상태 | 코드 | 기본 문구 | 할 일 |
|---|---|---|---|
| 400 | `GITHUB_URL_INVALID` | GitHub 저장소 주소를 확인해 주세요. | `https://github.com/소유자/저장소` 형식으로 보낸다 |
| 400 | `RESET_TOKEN_INVALID` | 링크가 만료되었거나 이미 사용되었습니다. 다시 요청해 주세요. | 재설정을 다시 요청한다 |
| 401 | `UNAUTHENTICATED` | 로그인이 필요합니다. | 다시 로그인한다 |
| 401 | `INVALID_CREDENTIALS` | 이메일 또는 비밀번호가 올바르지 않습니다. | 값을 확인한다. 되풀이하면 15분 동안 막힐 수 있다 |
| 403 | `ORIGIN_MISMATCH` | 허용되지 않은 주소에서 보낸 요청입니다. | `Origin`을 포털 주소와 똑같이 보낸다 |
| 403 | `FORBIDDEN` | 이 작업을 할 권한이 없습니다. | 소유자나 관리자 계정이 필요하다 |
| 403 | `ACCOUNT_PENDING` | 관리자 승인을 기다리고 있습니다. | 승인을 기다린다 |
| 403 | `ACCOUNT_SUSPENDED` | 정지된 계정입니다. 관리자에게 문의해 주세요. | 관리자에게 문의한다 |
| 404 | `NOT_FOUND` | 요청한 내용을 찾을 수 없습니다. | ID와 볼 권한을 확인한다. 둘은 구분되지 않는다 |
| 405 | `METHOD_NOT_ALLOWED` | 지원하지 않는 요청입니다. | 메서드를 확인한다 |
| 409 | `EDIT_CONFLICT` | 그 사이에 내용이 바뀌었습니다. 새로 불러온 뒤 다시 수정해 주세요. | 다시 읽고 고친다 |
| 409 | `DUPLICATE_GITHUB_URL` | 같은 GitHub 주소로 등록한 프로그램이 있습니다. | `details.programs`를 보고, 계속하려면 `confirm_duplicate: true` |
| 409 | `IMPORT_IN_PROGRESS` | 이미 진행 중인 자동 정리가 있습니다. 끝난 뒤 다시 시도해 주세요. | `details.import_id`의 작업을 기다린다 |
| 409 | `IMPORT_NOT_AWAITING_CONSENT` | 이 작업은 이미 끝났거나 취소되었습니다. 자동 정리를 다시 시작해 주세요. | 새로 시작한다 |
| 409 | `PRIVATE_SOURCE_CONFIRM_REQUIRED` | 비공개 저장소의 내용으로 만든 프로그램입니다. 공개하면 저장소 주소와 정리한 내용을 다른 사람도 볼 수 있습니다. | 사람이 확인한 뒤 `confirm_private_source: true` |
| 409 | `FILE_COUNT_EXCEEDED` | 파일을 더 올릴 수 없습니다. | 쓰지 않는 파일을 지운다 |
| 409 | `LAST_ADMIN` | 마지막 관리자는 정지할 수 없습니다. | 다른 관리자를 먼저 만든다 |
| 409 | `MAIL_CONFIGURED` | 메일 서버가 있어 재설정 링크를 직접 만들 수 없습니다. | 회원이 직접 재설정을 요청한다 |
| 413 | `FILE_TOO_LARGE` | 파일이 너무 큽니다. | 크기를 줄인다 |
| 413 | `QUOTA_EXCEEDED` | 저장 공간이 부족합니다. 쓰지 않는 파일을 지운 뒤 다시 올려 주세요. | 파일을 지우거나 관리자에게 한도를 문의한다 |
| 415 | `FILE_TYPE_NOT_ALLOWED` | 올릴 수 없는 파일 형식입니다. | 확장자와 실제 내용을 확인한다 |
| 422 | `VALIDATION_ERROR` | 입력한 내용을 확인해 주세요. | `fields`를 본다 |
| 429 | `IMPORT_DAILY_LIMIT` | 오늘 남은 자동 정리 횟수가 0회입니다. 내일 다시 하거나 직접 입력해 등록해 주세요. | 한국 시간 0시 뒤에 다시 한다 |
| 429 | `RATE_LIMITED` | 요청이 많습니다. 잠시 뒤 다시 시도해 주세요. | `Retry-After`만큼 기다린다 |
| 500 | `INTERNAL_ERROR` | 서버에서 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요. | 되풀이되면 `request_id`를 관리자에게 전한다 |
| 503 | `SERVICE_UNAVAILABLE` | 서비스를 잠시 사용할 수 없습니다. 잠시 뒤 다시 시도해 주세요. | 잠시 뒤 다시 한다 |

### 작업과 점검의 오류 코드

아래는 HTTP 오류가 아니라 응답 **안의** `error_code`입니다.

| 어디에 | 코드 |
|---|---|
| 자동 정리(`GET /api/imports/{import_id}`) | `GITHUB_REPO_NOT_FOUND`, `GITHUB_TOKEN_INVALID`, `GITHUB_RATE_LIMITED`(`retry_at` 참고), `GITHUB_FORBIDDEN`, `GITHUB_UNAVAILABLE`, `INTERRUPTED`, `INTERNAL_ERROR`, 아래 ModelDock 코드 |
| ModelDock(자동 정리, README, 연결 시험) | `MODELDOCK_NOT_CONFIGURED`(연결 시험 제외), `MODELDOCK_AUTH`, `MODELDOCK_NOT_FOUND`, `MODELDOCK_REJECTED`, `MODELDOCK_TIMEOUT`, `MODELDOCK_UNAVAILABLE`, `MODELDOCK_BAD_OUTPUT` |
| 저장소 확인(`repository_check`) | `TOKEN_NOT_ALLOWED`, `TOKEN_URL_NOT_CONFIRMED`, `GITHUB_TOKEN_NO_ACCESS`, GitHub 코드 |
| 접속 점검(`site_check`) | `DNS_FAILED`, `CONNECT_FAILED`, `TLS_FAILED`, `TIMEOUT`, `HTTP_ERROR`, `ADDRESS_INTERNAL`, `ADDRESS_FORBIDDEN` |

ModelDock이 실패한 자동 정리는 `failed`가 아니라 `partial`입니다. GitHub 기본 정보로 채운 초안이 들어 있습니다.

### 다시 시도해도 되는 요청

| 요청 | 연결이 끊겼을 때 |
|---|---|
| `GET`, `PUT`, `DELETE` | 다시 보내도 된다. 이미 지운 것은 `404`일 수 있다 |
| `PATCH /api/programs/{program_id}` | 다시 읽어 바뀌었는지 먼저 본다 |
| `POST /api/programs`, 의견, 파일, 버전 | 이미 저장됐을 수 있다. 목록을 확인한 뒤 보낸다 |

## SDK

제공하는 SDK는 없습니다. 개발 서버(`COOKIE_SECURE=false`)의 `/openapi.json`으로 클라이언트를 생성할 수 있습니다. 운영 서버에서는 이 주소가 닫혀 있습니다.

## 자주 묻는 질문

**API 키를 발급받을 수 있나요?** 없습니다. 세션 쿠키만 씁니다. 자동화용 계정이 필요하면 회원으로 가입해 승인받으세요.

**쿠키는 얼마나 가나요?** 만든 뒤 30일, 쓰지 않으면 7일입니다. 비밀번호를 재설정하면 바로 끝납니다.

**분명히 있는 프로그램인데 `404`가 나옵니다.** 볼 수 없는 프로그램은 없는 것과 똑같이 답합니다. 로그인 상태와 공개 범위를 확인하세요.

**`stats`와 `alerts`가 `null`입니다.** 소유자와 관리자에게만 줍니다.

**이미지의 원래 파일 이름을 알 수 있나요?** 없습니다. 이미지의 `original_name`은 항상 `null`입니다.

**요청 횟수 제한이 얼마나 남았는지 알 수 있나요?** 자동 정리만 `GET /api/me`의 `imports.remaining_today`로 알 수 있습니다. 한도표는 [API 설계](api-design.md)에 있습니다.
