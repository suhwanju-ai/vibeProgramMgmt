# ER 다이어그램

테이블 18개와 외래 키 19개의 관계입니다. 열의 설명과 색인은 [DB 설계](database-design.md)에 있습니다.

## 전체 관계

```mermaid
erDiagram
    users ||--o{ sessions : "로그인한다"
    users ||--o{ password_reset_tokens : "재설정한다"
    users ||--o| github_tokens : "등록한다"
    users ||--o{ programs : "소유한다"
    users ||--o{ program_favorites : "즐겨찾기한다"
    users ||--o{ feedback : "작성한다"
    users ||--o{ import_jobs : "요청한다"
    categories |o--o{ programs : "분류한다"
    programs ||--o{ program_tags : "가진다"
    tags ||--o{ program_tags : "붙는다"
    programs ||--o{ program_versions : "버전을 남긴다"
    programs ||--o{ program_files : "파일을 가진다"
    program_versions |o--o{ program_files : "설치 파일을 묶는다"
    programs ||--o{ program_favorites : "담긴다"
    programs ||--o| program_stats : "집계된다"
    programs ||--o{ feedback : "의견을 받는다"
    programs |o--o{ import_jobs : "다시 정리된다"
    programs ||--o| program_repo_checks : "저장소를 확인한다"
    programs ||--o| program_site_checks : "접속을 점검한다"
    deleted_files
    settings
```

`deleted_files`와 `settings`는 다른 테이블과 연결되지 않습니다. `programs.github_url_saved_by`는 회원 ID를 담지만 비교만 하므로 외래 키가 없습니다.

## 회원과 인증

```mermaid
erDiagram
    users ||--o{ sessions : "로그인한다"
    users ||--o{ password_reset_tokens : "재설정한다"
    users ||--o| github_tokens : "등록한다"

    users {
        uuid id PK
        varchar email UK "소문자"
        varchar password_hash "Argon2id"
        varchar name
        enum role "admin, member"
        enum status "pending, active, suspended"
        datetime created_at
    }
    sessions {
        uuid id PK
        uuid user_id FK
        binary token_hash UK "SHA-256"
        datetime created_at
        datetime last_seen_at
        datetime expires_at
    }
    password_reset_tokens {
        uuid id PK
        uuid user_id FK
        binary token_hash UK "SHA-256"
        datetime expires_at
        datetime used_at
    }
    github_tokens {
        uuid user_id PK, FK
        text encrypted_token "암호문"
        char last4
        datetime updated_at
        boolean allow_background
    }
```

## 프로그램, 태그, 파일, 버전

```mermaid
erDiagram
    users ||--o{ programs : "소유한다"
    categories |o--o{ programs : "분류한다"
    programs ||--o{ program_tags : "가진다"
    tags ||--o{ program_tags : "붙는다"
    programs ||--o{ program_versions : "버전을 남긴다"
    programs ||--o{ program_files : "파일을 가진다"
    program_versions |o--o{ program_files : "설치 파일을 묶는다"

    categories {
        uuid id PK
        varchar name UK
        int sort_order
    }
    programs {
        uuid id PK
        uuid owner_id FK
        uuid category_id FK
        varchar name
        enum type "website, local, app"
        varchar summary
        mediumtext description
        json features
        mediumtext usage_guide
        mediumtext install_guide
        json tech_stack
        varchar version
        enum status "developing, operating, stopped"
        enum visibility "public, members, private"
        varchar website_url
        varchar download_url
        json store_urls
        json supported_os
        varchar github_url
        uuid github_url_saved_by "FK 아님"
        boolean source_private
        datetime created_at
        datetime updated_at
    }
    tags {
        uuid id PK
        varchar name UK
    }
    program_tags {
        uuid program_id PK, FK
        uuid tag_id PK, FK
    }
    program_versions {
        uuid id PK
        uuid program_id FK "UK: program_id와 seq"
        int seq "가장 큰 것이 지금 버전"
        varchar version "UK: program_id와 version"
        text notes
        datetime released_at
        datetime files_removed_at
    }
    program_files {
        uuid id PK
        uuid program_id FK
        enum kind "icon, screenshot, installer"
        varchar original_name
        char stored_name UK
        bigint size
        binary sha256
        int sort_order
        datetime created_at
        boolean icon_slot "가상 열"
        uuid version_id FK
    }
    deleted_files {
        char stored_name PK
        datetime deleted_at
    }
```

## 이용과 의견

```mermaid
erDiagram
    users ||--o{ program_favorites : "즐겨찾기한다"
    programs ||--o{ program_favorites : "담긴다"
    programs ||--o| program_stats : "집계된다"
    users ||--o{ feedback : "작성한다"
    programs ||--o{ feedback : "의견을 받는다"

    program_favorites {
        uuid user_id PK, FK
        uuid program_id PK, FK
        datetime created_at
    }
    program_stats {
        uuid program_id PK, FK
        bigint view_count
        bigint download_count
    }
    feedback {
        uuid id PK
        uuid program_id FK
        uuid author_id FK
        enum kind "opinion, improvement"
        varchar body
        enum status "open, in_progress, done, declined"
        varchar reply
        datetime created_at
        datetime updated_at
    }
```

## 자동 정리와 자동 확인

```mermaid
erDiagram
    users ||--o{ import_jobs : "요청한다"
    programs |o--o{ import_jobs : "다시 정리된다"
    programs ||--o| program_repo_checks : "저장소를 확인한다"
    programs ||--o| program_site_checks : "접속을 점검한다"

    import_jobs {
        uuid id PK
        uuid requested_by FK "UK: requested_by와 active_slot"
        uuid program_id FK
        varchar github_url
        boolean is_private
        datetime consented_at
        enum status "8가지"
        json draft
        varchar error_code
        datetime retry_at
        datetime created_at
        datetime finished_at
        boolean active_slot "가상 열"
        varchar head_sha
    }
    program_repo_checks {
        uuid program_id PK, FK
        varchar github_url
        varchar baseline_sha
        varchar latest_sha
        varchar etag
        datetime changed_at
        datetime checked_at
        varchar error_code
        datetime next_check_at
    }
    program_site_checks {
        uuid program_id PK, FK
        varchar website_url
        enum state "pending, up, down, blocked"
        datetime state_since
        datetime checked_at
        varchar error_code
        smallint http_status
        int fail_count
        varchar internal_ip
        varchar approved_url
        varchar approved_ip
        datetime next_check_at
    }
    settings {
        varchar setting_key PK
        text setting_value "비밀이면 암호문"
        boolean is_secret
        datetime updated_at
    }
```

## 기호

| 기호 | 뜻 |
|---|---|
| `\|\|` | 정확히 하나 |
| `\|o` | 없거나 하나 |
| `o{` | 없거나 여럿 |
| PK / FK / UK | 기본 키 / 외래 키 / 고유 |
