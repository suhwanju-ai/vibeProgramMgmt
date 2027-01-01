# 시퀀스 다이어그램

주요 흐름을 코드의 호출 순서대로 그렸습니다. 요청과 응답의 형식은 [API 설계](api-design.md), 구성 요소는 [시스템 아키텍처](system-architecture.md)를 보세요.

## 공통: 요청이 지나가는 길

모든 요청은 바깥에서 안으로 `RequestMiddleware`, `OriginMiddleware`, `BodyLimitMiddleware`를 지납니다(`backend/app/main.py`).

```mermaid
sequenceDiagram
    participant B as 브라우저
    participant C as Caddy
    participant R as RequestMiddleware
    participant O as OriginMiddleware
    participant L as BodyLimitMiddleware
    participant A as 라우터

    B->>C: HTTPS 요청
    C->>R: 127.0.0.1로 전달
    R->>R: 요청 ID 생성
    R->>O: 전달
    alt GET, HEAD가 아니고 Origin이 다름
        O-->>B: 403 ORIGIN_MISMATCH
    else 통과
        O->>L: 전달
        L->>A: 본문 크기를 세며 전달
        A-->>R: 응답
        R->>R: no-store 추가, 접속 로그 기록
        R-->>B: 응답
    end
```

## 인증

### 가입과 승인

```mermaid
sequenceDiagram
    actor U as 가입할 사람
    actor M as 관리자
    participant A as auth, admin 라우터
    participant S as users 서비스
    participant D as MariaDB

    U->>A: POST /api/auth/signup
    A->>A: IP당 1시간 5회 확인
    A->>S: create_user, 상태는 pending
    S->>S: Argon2id 해시
    S->>D: INSERT users
    Note over S,D: 이미 있는 이메일이어도 알리지 않는다
    A-->>U: 202 가입 신청을 받았습니다
    M->>A: PATCH /api/admin/users/USER_ID, active
    A->>S: change_status
    S->>D: 관리자와 회원 행을 잠그고 UPDATE
    A-->>M: 200 회원 정보
    Note over U,M: 승인 알림은 보내지 않는다
```

### 로그인

```mermaid
sequenceDiagram
    actor U as 회원
    participant A as auth 라우터
    participant L as RateLimiter
    participant S as sessions 서비스
    participant D as MariaDB

    U->>A: POST /api/auth/login
    A->>L: 시도와 실패 횟수 확인
    alt 한도 초과
        L-->>U: 429 RATE_LIMITED, Retry-After
    end
    A->>S: log_in
    S->>D: 이메일로 회원 조회
    S->>S: 비밀번호 검증. 회원이 없어도 가짜 해시를 검증
    alt 이메일이 없거나 비밀번호가 틀림
        S-->>U: 401 INVALID_CREDENTIALS
    else 승인 전이거나 정지됨
        S-->>U: 403 ACCOUNT_PENDING 또는 ACCOUNT_SUSPENDED
    else 활성
        S->>D: 회원 행을 잠그고 다시 확인
        S->>D: 이전 세션 삭제, 새 세션의 SHA-256 저장
        A->>L: 실패 횟수 초기화
        A-->>U: 200 내 정보와 세션 쿠키
    end
```

### 비밀번호 재설정

```mermaid
sequenceDiagram
    actor U as 회원
    actor M as 관리자
    participant A as 라우터
    participant Q as MailQueue
    participant P as password_reset 서비스
    participant D as MariaDB

    U->>A: POST /api/auth/password-reset
    alt 메일 서버가 있음
        A-->>U: 202 delivery는 email
        A->>Q: 응답 뒤에 줄 세우기
        Q->>P: mail_reset_link
        P->>D: 활성 회원이면 이전 링크 삭제, 새 토큰 저장
        P-->>U: 30분짜리 링크를 메일로 보냄
    else 메일 서버가 없음
        A-->>U: 202 delivery는 admin
        M->>A: POST /api/admin/users/USER_ID/reset-link
        A->>P: create_reset_link
        P->>D: 이전 링크 삭제, 새 토큰 저장
        A-->>M: 201 링크. 한 번만 보임
        M-->>U: 직접 전달
    end
    U->>A: POST /api/auth/password-reset/confirm
    A->>P: reset_password
    P->>D: 토큰 확인, 비밀번호 변경, 모든 세션 삭제
    A-->>U: 204
```

## 프로그램

### 등록

```mermaid
sequenceDiagram
    actor U as 회원
    participant A as programs 라우터
    participant S as programs 서비스
    participant D as MariaDB

    U->>A: POST /api/programs
    A->>A: 로그인 확인, 입력 검증
    A->>S: create_program
    S->>S: 종류에 맞지 않는 항목 비우기, GitHub 주소 정리
    S->>D: 회원 행 잠금, 활성인지 다시 확인
    S->>D: 볼 수 있는 프로그램 중 같은 GitHub 주소 조회
    alt 같은 주소가 있고 확인하지 않음
        S-->>U: 409 DUPLICATE_GITHUB_URL
    else 비공개 저장소의 내용을 공개하려 함
        S-->>U: 409 PRIVATE_SOURCE_CONFIRM_REQUIRED
    else 통과
        S->>D: INSERT programs, 태그 연결
        A-->>U: 201 ProgramDetail
    end
```

### 수정과 충돌

```mermaid
sequenceDiagram
    actor U as 소유자 또는 관리자
    participant A as programs 라우터
    participant X as access
    participant S as programs 서비스
    participant D as MariaDB

    U->>A: PATCH /api/programs/PROGRAM_ID, expected_updated_at
    A->>X: 고칠 수 있는지 확인
    alt 볼 수 없음
        X-->>U: 404 NOT_FOUND
    else 볼 수만 있음
        X-->>U: 403 FORBIDDEN
    end
    A->>S: update_program
    S->>D: 회원, 프로그램 순으로 잠그고 권한 재확인
    alt updated_at이 다름
        S-->>U: 409 EDIT_CONFLICT
    else 같음
        S->>D: UPDATE programs, 태그 갱신
        A-->>U: 200 ProgramDetail
    end
```

### 삭제

```mermaid
sequenceDiagram
    actor U as 소유자 또는 관리자
    participant A as programs 라우터
    participant S as programs 서비스
    participant D as MariaDB
    participant C as FileCleaner
    participant F as 파일 폴더

    U->>A: DELETE /api/programs/PROGRAM_ID
    A->>S: delete_program
    S->>D: 잠금과 권한 재확인
    S->>D: 파일 이름을 deleted_files로 옮김
    S->>D: 프로그램 삭제. 딸린 행은 CASCADE
    A-->>U: 204
    Note over C,F: 24시간 뒤
    C->>D: deleted_files 조회
    C->>F: 실제 파일 삭제
    C->>D: deleted_files 행 삭제
```

## 파일

### 올리기

```mermaid
sequenceDiagram
    actor U as 소유자 또는 관리자
    participant A as files 라우터
    participant S as files 서비스
    participant T as storage
    participant F as 파일 폴더
    participant D as MariaDB

    U->>A: POST /api/programs/PROGRAM_ID/files, 원본 본문
    A->>S: check_upload
    S->>D: 종류, 확장자, 개수, 용량 확인
    Note over A,S: 여기까지 본문을 읽지 않는다
    A->>T: receive
    T->>F: tmp에 쓰며 크기와 SHA-256 계산
    alt 한도 초과
        T-->>U: 413 FILE_TOO_LARGE
    end
    alt 설치 파일
        T->>T: 파일 머리와 확장자 대조
    else 이미지
        T->>T: WebP로 다시 저장, 메타데이터 제거
    end
    A->>S: save_file
    S->>F: files로 이동, 이름은 UUIDv4
    S->>D: 회원과 프로그램을 잠그고 용량 재확인 후 INSERT
    alt 기록 실패
        S->>F: 옮긴 파일 삭제
    end
    A-->>U: 201 파일 정보
```

### 내려받기

```mermaid
sequenceDiagram
    actor V as 보는 사람
    participant A as files 라우터
    participant X as access
    participant G as usage 서비스
    participant F as 파일 폴더

    V->>A: GET /api/files/FILE_ID
    A->>X: find_visible_file
    alt 없거나 볼 수 없음
        X-->>V: 404 NOT_FOUND
    end
    alt ETag가 같음
        A-->>V: 304
    else 설치 파일
        A->>G: count_download. 24시간에 한 번
        A->>F: 파일 열기
        A-->>V: 200 attachment
    else 이미지
        A->>F: 파일 열기
        A-->>V: 200 image/webp
    end
```

## 버전

### 새 버전 만들기

```mermaid
sequenceDiagram
    actor U as 소유자 또는 관리자
    participant A as versions 라우터
    participant S as versions 서비스
    participant D as MariaDB

    U->>A: POST /api/programs/PROGRAM_ID/versions
    A->>S: create_version
    S->>D: 회원, 프로그램 잠금과 권한 재확인
    alt updated_at이 다름
        S-->>U: 409 EDIT_CONFLICT
    end
    alt 기록이 없고 이름이 지금 버전과 같음
        S->>D: 지금 버전의 첫 기록 INSERT
    else 새 버전
        opt 기록이 없지만 버전 이름이나 설치 파일이 있음
            S->>D: 기존 버전을 먼저 기록하고 파일을 붙임
        end
        S->>D: 다음 seq로 INSERT
        S->>D: 최근 5개에 들지 못한 버전의 파일을 deleted_files로 옮김
    end
    S->>D: 프로그램의 version과 updated_at 갱신
    A-->>U: 201 ProgramDetail
```

## GitHub 자동 정리

### 작업의 상태

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> fetching: 작업자가 가져감
    fetching --> awaiting_consent: 비공개이고 동의 없음
    awaiting_consent --> queued: 동의
    awaiting_consent --> cancelled: 새 작업 시작
    fetching --> summarizing: 저장소를 읽음
    summarizing --> awaiting_consent: 비공개로 바뀜
    fetching --> failed: GitHub 오류
    summarizing --> failed: GitHub 오류
    summarizing --> succeeded: 초안 완성
    summarizing --> partial: ModelDock 실패
    queued --> cancelled: 회원 정지
    fetching --> cancelled: 회원 정지
    summarizing --> cancelled: 회원 정지
    succeeded --> [*]
    partial --> [*]
    failed --> [*]
    cancelled --> [*]
```

서버가 다시 시작되면 `fetching`, `summarizing`은 `failed`(`INTERRUPTED`)가 되고 `queued`는 이어서 처리합니다.

### 시작부터 초안까지

```mermaid
sequenceDiagram
    actor U as 회원
    participant A as imports 라우터
    participant D as MariaDB
    participant W as ImportWorker
    participant G as GitHub API
    participant M as ModelDock

    U->>A: POST /api/imports
    A->>D: 회원 행 잠금, 진행 중 작업과 하루 횟수 확인
    A->>D: INSERT import_jobs, queued
    A->>W: wake
    A-->>U: 202 작업 ID
    W->>D: 가장 오래된 작업을 fetching으로
    W->>G: 저장소 기본 정보. 요청한 본인의 토큰만 사용
    alt 비공개이고 동의하지 않음
        W->>D: awaiting_consent
        U->>A: POST /api/imports/IMPORT_ID/consent
        A->>D: queued로 되돌림
        A->>W: wake
        W->>G: 처음부터 다시 읽음
    end
    W->>G: 폴더 구조, 언어, README, 릴리스, 의존성 파일
    W->>D: summarizing
    W->>M: POST /v1/chat/completions
    alt 답의 형식이 틀림
        W->>M: 한 번만 다시 요청
    end
    alt 성공
        W->>D: succeeded, 초안 저장
    else ModelDock 실패
        W->>D: partial, GitHub 기본 정보만 저장
    end
    loop 2초마다
        U->>A: GET /api/imports/IMPORT_ID
        A-->>U: 상태와 초안
    end
    Note over U,A: 회원이 저장하기 전에는 programs가 바뀌지 않는다
```

### README.md로 초안 만들기

```mermaid
sequenceDiagram
    actor U as 회원
    participant A as imports 라우터
    participant W as ImportWorker
    participant D as MariaDB
    participant M as ModelDock

    U->>A: POST /api/imports/readme
    A->>W: summarize_readme
    alt 이미 4개를 처리하는 중
        W-->>U: 429 RATE_LIMITED, Retry-After
    end
    W->>D: 횟수를 세는 작업 기록. README는 저장하지 않음
    W->>M: POST /v1/chat/completions
    M-->>W: 답
    W->>D: 작업 끝. 초안은 저장하지 않음
    A-->>U: 200 초안
```

## 의견

```mermaid
sequenceDiagram
    actor U as 회원
    actor O as 소유자
    participant A as feedback 라우터
    participant S as feedback 서비스
    participant D as MariaDB

    U->>A: POST /api/programs/PROGRAM_ID/feedback
    A->>S: create_feedback
    S->>S: 회원당 1시간 10건 확인
    S->>D: 회원 잠금, 볼 수 있는지 재확인, INSERT
    A-->>U: 201 의견
    O->>A: GET /api/feedback, box는 received
    A-->>O: 200 받은 의견
    O->>A: PATCH /api/feedback/FEEDBACK_ID
    A->>S: respond
    S->>D: 상태와 답변 저장
    A-->>O: 200 의견
    U->>A: GET /api/feedback, box는 sent
    A-->>U: 200 답변이 있는 의견
```

## 주기 확인

`BACKGROUND_CHECKS=true`이면 확인마다 스레드 하나가 60초마다 차례가 된 프로그램을 찾습니다.

### 저장소 변경 확인

```mermaid
sequenceDiagram
    participant R as RepositoryChecker
    participant D as MariaDB
    participant G as GitHub API
    actor O as 소유자

    R->>D: 확인할 때가 된 프로그램 조회
    R->>D: 프로그램을 잠그고 다음 확인을 하루 뒤로 기록
    alt 비공개인데 토큰을 쓸 수 없음
        R->>D: TOKEN_NOT_ALLOWED 또는 TOKEN_URL_NOT_CONFIRMED
    else 확인 가능
        R->>G: 기본 브랜치의 마지막 커밋. ETag 사용
        G-->>R: 커밋 SHA 또는 304
        R->>D: 기준과 다르면 changed_at 기록
    end
    O->>D: 상세를 열면 저장소 변경됨 표시
    Note over R,O: 초안을 만들거나 프로그램을 바꾸지 않는다
```

### 웹사이트 접속 점검

```mermaid
sequenceDiagram
    participant S as SiteChecker
    participant D as MariaDB
    participant N as DNS
    participant W as 등록한 웹사이트

    S->>D: 점검할 때가 된 웹사이트 조회, 한 번에 40개
    S->>D: 다음 점검 시각 기록
    S->>N: 이름을 IP로 바꿈
    alt 사내 IP이고 허용하지 않음
        S->>D: blocked, IP 기록
    else 공인 IP이거나 허용한 IP
        S->>W: 확인한 IP로만 연결, 10초 제한
        alt 포털이 인터넷에 연결되지 않은 것으로 보임
            S->>S: 결과를 버림
        else 응답이 정상
            S->>D: up, 10분 뒤 다시
        else 실패
            S->>D: fail_count 증가, 2분 뒤 다시. 3번 이어지면 down
        end
    end
```

## 오류

처리하지 못한 예외도 같은 형식으로 답합니다.

```mermaid
sequenceDiagram
    participant B as 브라우저
    participant R as RequestMiddleware
    participant A as 라우터와 서비스
    participant H as 오류 처리기
    participant L as 로그

    B->>R: 요청
    R->>A: 전달
    alt 정해진 오류
        A->>H: AppError
        H-->>B: 해당 상태와 code, request_id
    else 입력 오류
        A->>H: RequestValidationError
        H-->>B: 422 VALIDATION_ERROR와 fields
    else 예상하지 못한 예외
        A--xR: 예외
        R->>L: unhandled error와 요청 ID
        R-->>B: 500 INTERNAL_ERROR와 request_id
    end
    R->>L: 접속 로그
```
