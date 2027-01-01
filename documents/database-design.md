# DB 설계

테이블과 열, 색인, 외래 키를 정리합니다. 관계 그림은 [ER 다이어그램](er-diagram.md), 프로젝트 소개는 [API 설계](api-design.md)를 보세요.

> 기준은 `backend/migrations/versions/`의 마이그레이션 **22개**(0001~0022)와 `backend/app/models.py`의 모델 **18개**입니다. 테이블은 **18개**(Alembic이 쓰는 `alembic_version` 별도), 외래 키는 **19개**입니다.

## 개요

| 항목 | 값 |
|---|---|
| DBMS | MariaDB. 설치 스크립트가 받는 버전은 12.3.4(`deploy/ubuntu/tools.conf`) |
| 드라이버 | PyMySQL(`mariadb+pymysql`) |
| 엔진 | InnoDB |
| 문자 집합 | `utf8mb4` |
| 정렬 규칙 | `utf8mb4_uca1400_as_ci`. 대소문자는 구분하지 않고 악센트는 구분 |
| 예외 | `users.email`, `program_site_checks.approved_url`은 `utf8mb4_bin`. 파일 이름, SHA, ETag, IP는 `ascii_bin` |
| ID | UUIDv7을 `UUID` 열에 저장. 만든 순서대로 커진다 |
| 시각 | UTC `DATETIME(3)`. 화면이 한국 시간으로 바꾼다 |
| 연결 설정 | `time_zone = '+00:00'`, `sql_mode = 'TRADITIONAL'`, `READ COMMITTED` |
| 연결 풀 | 크기 10, 사용 전 확인, 1,800초마다 새로 연결 |

### 트랜잭션 규칙

- 쓰기는 `run_transaction`(`backend/app/db.py`)으로 묶고, 잠금 대기 초과(1205)와 교착 상태(1213)는 2회까지 처음부터 다시 합니다.
- 권한은 요청을 받을 때 확인하고, 트랜잭션 안에서 행을 잠근 뒤 한 번 더 확인합니다.
- 트랜잭션 안에서 외부 API, 파일, 메일을 다루지 않습니다.
- 한도를 세는 작업은 회원 행을 `SELECT ... FOR UPDATE`로 잠급니다.

## 테이블 목록

예상 행 수는 PRD의 성능 기준인 **프로그램 500개**에 맞춘 **추정**입니다. 측정한 값이 아닙니다.

| 테이블 | 내용 | 예상 행 수 | 마이그레이션 |
|---|---|---|---|
| `users` | 회원 | 수십~수백 | 0001 |
| `sessions` | 로그인 세션 | 회원 × 기기 수 | 0002 |
| `password_reset_tokens` | 재설정 링크 | 수십 이하 | 0003 |
| `categories` | 분류 | 10~30 | 0004 |
| `programs` | 프로그램 | 500 | 0005, 0021 |
| `tags` | 태그 이름 | 수백 | 0006 |
| `program_tags` | 프로그램과 태그의 연결 | 5,000 이하(최대 10개씩) | 0007 |
| `program_files` | 아이콘, 스크린샷, 설치 파일 | 수천 | 0008, 0017 |
| `deleted_files` | 지울 파일 | 24시간치 | 0009 |
| `import_jobs` | 자동 정리 작업 | 회원 × 하루 20 × 30일 이하 | 0010, 0020 |
| `github_tokens` | 회원의 GitHub 토큰 | 회원 수 이하 | 0011, 0019 |
| `settings` | 연동과 한도 설정 | 8 이하 | 0012 |
| `program_favorites` | 즐겨찾기 | 수천 | 0013 |
| `program_stats` | 조회수, 다운로드 수 | 500 이하 | 0014 |
| `feedback` | 의견과 답변 | 수천 | 0015 |
| `program_versions` | 변경 이력 | 수천 | 0016 |
| `program_repo_checks` | 저장소 변경 확인 | GitHub 주소가 있는 프로그램 수 | 0018 |
| `program_site_checks` | 웹사이트 접속 점검 | 웹사이트 수 | 0022 |

## 회원과 인증

### users

| 열 | 형식 | NULL | 기본값 | 설명 |
|---|---|:---:|---|---|
| `id` | UUID | X | | PK |
| `email` | VARCHAR(254) `utf8mb4_bin` | X | | 소문자로 저장 |
| `password_hash` | VARCHAR(255) | X | | Argon2id |
| `name` | VARCHAR(50) | X | | 1자 이상(CHECK) |
| `role` | ENUM('admin','member') | X | `member` | 역할 |
| `status` | ENUM('pending','active','suspended') | X | `pending` | 승인 대기, 활성, 정지 |
| `created_at` | DATETIME(3) | X | | 가입 신청 시각 |

### sessions

| 열 | 형식 | NULL | 설명 |
|---|---|:---:|---|
| `id` | UUID | X | PK |
| `user_id` | UUID | X | FK → `users` |
| `token_hash` | BINARY(32) | X | 쿠키 토큰의 SHA-256 |
| `created_at` | DATETIME(3) | X | 로그인 시각 |
| `last_seen_at` | DATETIME(3) | X | 마지막 사용. 1분에 한 번만 갱신 |
| `expires_at` | DATETIME(3) | X | 만든 뒤 30일 |

### password_reset_tokens

| 열 | 형식 | NULL | 설명 |
|---|---|:---:|---|
| `id` | UUID | X | PK |
| `user_id` | UUID | X | FK → `users` |
| `token_hash` | BINARY(32) | X | 링크 토큰의 SHA-256 |
| `expires_at` | DATETIME(3) | X | 만든 뒤 30분 |
| `used_at` | DATETIME(3) | O | 쓴 시각 |

### github_tokens

| 열 | 형식 | NULL | 기본값 | 설명 |
|---|---|:---:|---|---|
| `user_id` | UUID | X | | PK, FK → `users` |
| `encrypted_token` | TEXT | X | | Fernet 암호문 |
| `last4` | CHAR(4) | X | | 화면에 보여 줄 끝 4자리 |
| `updated_at` | DATETIME(3) | X | | 저장 시각 |
| `allow_background` | BOOLEAN | X | `FALSE` | 저장소 변경 확인에 써도 되는지 |

## 프로그램

### categories

| 열 | 형식 | NULL | 기본값 | 설명 |
|---|---|:---:|---|---|
| `id` | UUID | X | | PK |
| `name` | VARCHAR(50) | X | | 고유 |
| `sort_order` | INT | X | 0 | 작은 것부터 표시 |

### programs

| 열 | 형식 | NULL | 기본값 | 설명 |
|---|---|:---:|---|---|
| `id` | UUID | X | | PK |
| `owner_id` | UUID | X | | FK → `users`. 등록한 회원 |
| `category_id` | UUID | O | | FK → `categories` |
| `name` | VARCHAR(100) | X | | 1자 이상(CHECK) |
| `type` | ENUM('website','local','app') | X | | 종류 |
| `summary` | VARCHAR(120) | X | | 1자 이상(CHECK) |
| `description` | MEDIUMTEXT | X | | 상세 소개(Markdown) |
| `features` | JSON | X | | 주요 기능 배열 |
| `usage_guide` | MEDIUMTEXT | X | | 사용법(Markdown) |
| `install_guide` | MEDIUMTEXT | X | | 설치와 실행 방법(Markdown) |
| `tech_stack` | JSON | X | | 기술 스택 배열 |
| `version` | VARCHAR(50) | O | | 지금 버전의 이름 |
| `status` | ENUM('developing','operating','stopped') | X | | 개발 중, 운영 중, 중단 |
| `visibility` | ENUM('public','members','private') | X | `private` | 공개 범위 |
| `website_url` | VARCHAR(2048) | O | | 접속 주소 |
| `download_url` | VARCHAR(2048) | O | | 다운로드 페이지 |
| `store_urls` | JSON | X | | `google_play`, `app_store`, `other` |
| `supported_os` | JSON | X | | 지원 OS 배열 |
| `github_url` | VARCHAR(255) | O | | 정리한 저장소 주소 |
| `github_url_saved_by` | UUID | O | | 지금 주소를 저장한 회원. 비교만 하므로 FK 없음 |
| `source_private` | BOOLEAN | X | `FALSE` | 비공개 저장소의 내용으로 만들었는지 |
| `created_at` | DATETIME(3) | X | | 등록 시각 |
| `updated_at` | DATETIME(3) | X | | 수정 시각. 동시 수정 확인에 사용 |

`ck_programs_website`: 종류가 `website`이면 `website_url`이 있어야 합니다.

### tags

| 열 | 형식 | NULL | 설명 |
|---|---|:---:|---|
| `id` | UUID | X | PK |
| `name` | VARCHAR(30) | X | 고유. 대소문자만 다르면 같은 태그 |

### program_tags

| 열 | 형식 | NULL | 설명 |
|---|---|:---:|---|
| `program_id` | UUID | X | PK, FK → `programs` |
| `tag_id` | UUID | X | PK, FK → `tags` |

### program_versions

| 열 | 형식 | NULL | 설명 |
|---|---|:---:|---|
| `id` | UUID | X | PK |
| `program_id` | UUID | X | FK → `programs` |
| `seq` | INT UNSIGNED | X | 프로그램 안의 순서. 가장 큰 것이 지금 버전 |
| `version` | VARCHAR(50) | O | 버전 이름 |
| `notes` | TEXT | X | 변경 내용(Markdown) |
| `released_at` | DATETIME(3) | O | 이 기능 전부터 있던 버전은 NULL |
| `files_removed_at` | DATETIME(3) | O | 보관 한도로 파일을 지운 때 |

새 버전을 만든 적이 없는 프로그램에는 행이 없습니다.

### program_files

| 열 | 형식 | NULL | 기본값 | 설명 |
|---|---|:---:|---|---|
| `id` | UUID | X | | PK |
| `program_id` | UUID | X | | FK → `programs` |
| `kind` | ENUM('icon','screenshot','installer') | X | | 종류 |
| `original_name` | VARCHAR(255) | X | | 설치 파일의 원래 이름. 이미지는 빈 글자 |
| `stored_name` | CHAR(36) `ascii_bin` | X | | 디스크의 이름(UUIDv4) |
| `size` | BIGINT UNSIGNED | X | | 0보다 큼(CHECK) |
| `sha256` | BINARY(32) | X | | 내용의 SHA-256 |
| `sort_order` | INT | X | 0 | 표시 순서 |
| `created_at` | DATETIME(3) | X | | 올린 시각 |
| `icon_slot` | BOOLEAN, 가상 열 | O | | 아이콘이면 1, 아니면 NULL |
| `version_id` | UUID | O | | FK → `program_versions`. 이미지와 버전 기록이 없는 파일은 NULL |

### deleted_files

| 열 | 형식 | NULL | 설명 |
|---|---|:---:|---|
| `stored_name` | CHAR(36) `ascii_bin` | X | PK. 지울 파일의 이름 |
| `deleted_at` | DATETIME(3) | X | 지운 시각. 24시간 뒤 디스크에서 지운다 |

원래 행이 이미 지워졌으므로 외래 키가 없습니다.

## 이용과 의견

### program_favorites

| 열 | 형식 | NULL | 설명 |
|---|---|:---:|---|
| `user_id` | UUID | X | PK, FK → `users` |
| `program_id` | UUID | X | PK, FK → `programs` |
| `created_at` | DATETIME(3) | X | 추가한 시각. 목록의 순서 |

### program_stats

| 열 | 형식 | NULL | 기본값 | 설명 |
|---|---|:---:|---|---|
| `program_id` | UUID | X | | PK, FK → `programs` |
| `view_count` | BIGINT UNSIGNED | X | 0 | 조회수 |
| `download_count` | BIGINT UNSIGNED | X | 0 | 다운로드 수 |

행이 없으면 0입니다. `programs`에 두면 셀 때마다 수정과 파일 올리기의 잠금에 부딪히므로 나눴습니다. 누가 보고 받았는지는 저장하지 않습니다.

### feedback

| 열 | 형식 | NULL | 기본값 | 설명 |
|---|---|:---:|---|---|
| `id` | UUID | X | | PK |
| `program_id` | UUID | X | | FK → `programs` |
| `author_id` | UUID | X | | FK → `users` |
| `kind` | ENUM('opinion','improvement') | X | | 의견, 개선 요청 |
| `body` | VARCHAR(2000) | X | | 1자 이상(CHECK) |
| `status` | ENUM('open','in_progress','done','declined') | X | `open` | 접수, 검토 중, 반영함, 반영하지 않음 |
| `reply` | VARCHAR(2000) | O | | 답변 |
| `created_at`, `updated_at` | DATETIME(3) | X | | 작성, 마지막 처리 |

## 자동 정리와 자동 확인

### import_jobs

| 열 | 형식 | NULL | 설명 |
|---|---|:---:|---|
| `id` | UUID | X | PK |
| `requested_by` | UUID | X | FK → `users`. 요청한 회원 |
| `program_id` | UUID | O | FK → `programs`. 새 등록이면 NULL |
| `github_url` | VARCHAR(255) | X | README로 만든 작업은 빈 글자 |
| `is_private` | BOOLEAN | O | 비공개 저장소인지 |
| `consented_at` | DATETIME(3) | O | 동의한 시각 |
| `status` | ENUM(8개) | X | `queued`, `fetching`, `awaiting_consent`, `summarizing`, `succeeded`, `partial`, `failed`, `cancelled` |
| `draft` | JSON | O | 초안. README로 만든 초안은 저장하지 않음 |
| `error_code` | VARCHAR(50) | O | 실패 이유 |
| `retry_at` | DATETIME(3) | O | GitHub 한도가 풀리는 시각 |
| `created_at` | DATETIME(3) | X | 하루 횟수를 세는 기준 |
| `finished_at` | DATETIME(3) | O | 끝난 시각 |
| `active_slot` | BOOLEAN, 가상 열 | O | 진행 중이면 1, 아니면 NULL |
| `head_sha` | VARCHAR(64) `ascii_bin` | O | 작업이 읽은 커밋 |

30일이 지나면 지웁니다.

### program_repo_checks

| 열 | 형식 | NULL | 설명 |
|---|---|:---:|---|
| `program_id` | UUID | X | PK, FK → `programs` |
| `github_url` | VARCHAR(255) | X | 확인한 주소. `programs`와 다르면 없는 것과 같음 |
| `baseline_sha` | VARCHAR(64) `ascii_bin` | O | 소유자가 확인한 커밋 |
| `latest_sha` | VARCHAR(64) `ascii_bin` | O | 마지막으로 본 커밋 |
| `etag` | VARCHAR(200) `ascii_bin` | O | 조건부 요청용 |
| `changed_at` | DATETIME(3) | O | 바뀐 것을 알아차린 때. 있으면 알림이 있음 |
| `checked_at` | DATETIME(3) | O | 마지막 확인 |
| `error_code` | VARCHAR(50) | O | 마지막 오류 |
| `next_check_at` | DATETIME(3) | X | 다음 확인 |

### program_site_checks

| 열 | 형식 | NULL | 기본값 | 설명 |
|---|---|:---:|---|---|
| `program_id` | UUID | X | | PK, FK → `programs` |
| `website_url` | VARCHAR(2048) | X | | 점검한 주소 |
| `state` | ENUM('pending','up','down','blocked') | X | | 점검 상태 |
| `state_since` | DATETIME(3) | X | | 이 상태가 된 때 |
| `checked_at` | DATETIME(3) | O | | 마지막 점검 |
| `error_code` | VARCHAR(50) | O | | 마지막 오류 |
| `http_status` | SMALLINT UNSIGNED | O | | 마지막 HTTP 상태 |
| `fail_count` | INT UNSIGNED | X | 0 | 이어서 실패한 횟수. 3이면 장애 |
| `internal_ip` | VARCHAR(45) `ascii_bin` | O | | 막힌 사내 주소의 IP |
| `approved_url` | VARCHAR(2048) `utf8mb4_bin` | O | | 관리자가 허용한 주소 |
| `approved_ip` | VARCHAR(45) `ascii_bin` | O | | 관리자가 허용한 IP |
| `next_check_at` | DATETIME(3) | X | | 다음 점검 |

## 설정

### settings

| 열 | 형식 | NULL | 기본값 | 설명 |
|---|---|:---:|---|---|
| `setting_key` | VARCHAR(100) | X | | PK |
| `setting_value` | TEXT | X | | `is_secret`이면 암호문 |
| `is_secret` | BOOLEAN | X | `FALSE` | 비밀 값인지 |
| `updated_at` | DATETIME(3) | X | | 저장 시각 |

| 키 | 기본값 |
|---|---|
| `modeldock.base_url`, `modeldock.model` | 없음 |
| `modeldock.timeout_seconds` | 120 |
| `modeldock.max_input_chars` | 24000 |
| `modeldock.api_key`(비밀), `modeldock.api_key_last4` | 없음 |
| `import.daily_limit` | 20 |
| `storage.user_quota_bytes` | 2147483648(2GB) |

기본값은 행이 없을 때 코드가 씁니다.

## 색인

PK 외의 색인입니다.

| 테이블 | 색인 | 열 | 이유 |
|---|---|---|---|
| `users` | `ux_users_email` (고유) | `email` | 로그인, 중복 가입 방지 |
| `sessions` | `ux_sessions_token` (고유) | `token_hash` | 모든 요청의 세션 조회 |
| `sessions` | `ix_sessions_user` | `user_id` | 정지, 재설정 때 모두 지우기 |
| `password_reset_tokens` | `ux_reset_token` (고유) | `token_hash` | 링크 조회 |
| `password_reset_tokens` | `ix_reset_user` | `user_id` | 이전 링크 지우기 |
| `categories` | `ux_categories_name` (고유) | `name` | 겹친 이름 방지 |
| `programs` | `ix_programs_updated` | `updated_at DESC, id` | 최근 수정순 목록 |
| `programs` | `ix_programs_owner` | `owner_id` | 내 프로그램, 회원별 조회 |
| `programs` | `ix_programs_category` | `category_id` | 분류 조건 |
| `programs` | `ix_programs_github` | `github_url` | 같은 주소 확인 |
| `tags` | `ux_tags_name` (고유) | `name` | 같은 태그 하나로 |
| `program_tags` | `ix_program_tags_tag` | `tag_id` | 태그 조건 |
| `program_versions` | `ux_versions_seq` (고유) | `program_id, seq` | 지금 버전 찾기, 순서 겹침 방지 |
| `program_versions` | `ux_versions_name` (고유) | `program_id, version` | 버전 이름 겹침 방지 |
| `program_files` | `ux_files_stored` (고유) | `stored_name` | 디스크 이름 겹침 방지 |
| `program_files` | `ux_files_one_icon` (고유) | `program_id, icon_slot` | 프로그램당 아이콘 1개 |
| `program_files` | `ix_files_program` | `program_id, kind, sort_order` | 상세의 파일 목록 |
| `program_files` | `ix_files_version` | `version_id` | 버전별 파일 |
| `program_favorites` | `ix_favorites_program` | `program_id` | 즐겨찾기 수 |
| `feedback` | `ix_feedback_program` | `program_id, created_at` | 받은 의견 |
| `feedback` | `ix_feedback_author` | `author_id, created_at` | 보낸 의견 |
| `import_jobs` | `ux_jobs_one_active` (고유) | `requested_by, active_slot` | 회원당 진행 중 작업 1개 |
| `import_jobs` | `ix_jobs_user_day` | `requested_by, created_at` | 하루 횟수 세기 |
| `import_jobs` | `ix_jobs_queue` | `status, created_at` | 가장 오래된 대기 작업 |
| `import_jobs` | `ix_jobs_program` | `program_id` | FK |
| `program_repo_checks` | `ix_repo_checks_due` | `next_check_at` | 확인할 차례 |
| `program_site_checks` | `ix_site_checks_due` | `next_check_at` | 점검할 차례 |

MariaDB에는 조건부 고유 색인이 없습니다. 그래서 해당할 때만 1이고 아니면 NULL인 가상 열(`icon_slot`, `active_slot`)에 고유 색인을 걸었습니다.

## 외래 키

| 이름 | 열 | 참조 | 지울 때 |
|---|---|---|---|
| `fk_sessions_user` | `sessions.user_id` | `users.id` | CASCADE |
| `fk_reset_user` | `password_reset_tokens.user_id` | `users.id` | CASCADE |
| `fk_tokens_user` | `github_tokens.user_id` | `users.id` | CASCADE |
| `fk_programs_owner` | `programs.owner_id` | `users.id` | 막음(기본) |
| `fk_programs_category` | `programs.category_id` | `categories.id` | SET NULL |
| `fk_program_tags_program` | `program_tags.program_id` | `programs.id` | CASCADE |
| `fk_program_tags_tag` | `program_tags.tag_id` | `tags.id` | CASCADE |
| `fk_versions_program` | `program_versions.program_id` | `programs.id` | CASCADE |
| `fk_files_program` | `program_files.program_id` | `programs.id` | CASCADE |
| `fk_files_version` | `program_files.version_id` | `program_versions.id` | CASCADE |
| `fk_favorites_user` | `program_favorites.user_id` | `users.id` | CASCADE |
| `fk_favorites_program` | `program_favorites.program_id` | `programs.id` | CASCADE |
| `fk_stats_program` | `program_stats.program_id` | `programs.id` | CASCADE |
| `fk_feedback_program` | `feedback.program_id` | `programs.id` | CASCADE |
| `fk_feedback_author` | `feedback.author_id` | `users.id` | CASCADE |
| `fk_jobs_user` | `import_jobs.requested_by` | `users.id` | CASCADE |
| `fk_jobs_program` | `import_jobs.program_id` | `programs.id` | SET NULL |
| `fk_repo_checks_program` | `program_repo_checks.program_id` | `programs.id` | CASCADE |
| `fk_site_checks_program` | `program_site_checks.program_id` | `programs.id` | CASCADE |

회원을 지우는 API는 없습니다. 정지만 할 수 있습니다.

## 마이그레이션

- 도구는 Alembic이고 SQL을 직접 적습니다. 하나의 마이그레이션에는 작은 변경만 담습니다.
- CHECK 제약과 `ix_programs_updated`의 내림차순은 마이그레이션에만 있습니다. Alembic이 읽어 올 수 없어 모델에는 적지 않습니다.
- 운영에서는 앱이 시작할 때 `app.serve`가 `alembic upgrade head`를 실행합니다.
- MariaDB의 스키마 변경은 트랜잭션으로 되돌릴 수 없습니다. 업데이트 전에 백업하세요. 방법은 [사용 설명서](user-guide.md)에 있습니다.
- 개발에서는 `backend/`에서 직접 실행할 수 있습니다.

```bash
uv run --env-file ../.env alembic upgrade head
```

| 번호 | 내용 |
|---|---|
| 0001~0012 | 첫 버전의 테이블 12개 |
| 0013~0015 | 즐겨찾기, 통계, 의견 |
| 0016, 0017 | 버전 기록, `program_files.version_id` |
| 0018~0021 | 저장소 확인, `allow_background`, `head_sha`, `github_url_saved_by` |
| 0022 | 웹사이트 점검 |
