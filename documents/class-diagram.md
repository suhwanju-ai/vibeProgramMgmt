# 클래스 다이어그램

백엔드의 클래스와 모듈을 층별로 그렸습니다. 서비스는 대부분 클래스가 아니라 **함수 모듈**이므로, 모듈을 상자 하나로 그리고 공개 함수를 적었습니다. 열의 형식은 [DB 설계](database-design.md), 배치는 [시스템 아키텍처](system-architecture.md)를 보세요.

## 모델: 회원과 설정

SQLAlchemy 모델은 `backend/app/models.py`에 18개가 있고 모두 `Base`를 상속합니다.

```mermaid
classDiagram
    namespace 회원과인증 {
        class User {
            +UUID id
            +str email
            +str password_hash
            +str name
            +Role role
            +UserStatus status
            +datetime created_at
        }
        class UserSession {
            +UUID id
            +UUID user_id
            +bytes token_hash
            +datetime last_seen_at
            +datetime expires_at
        }
        class PasswordResetToken {
            +UUID id
            +UUID user_id
            +bytes token_hash
            +datetime expires_at
            +datetime used_at
        }
        class GithubToken {
            +UUID user_id
            +str encrypted_token
            +str last4
            +bool allow_background
        }
    }
    namespace 설정 {
        class Setting {
            +str setting_key
            +str setting_value
            +bool is_secret
        }
    }
    User "1" --> "*" UserSession
    User "1" --> "*" PasswordResetToken
    User "1" --> "0..1" GithubToken
```

## 모델: 프로그램

```mermaid
classDiagram
    namespace 프로그램 {
        class Program {
            +UUID id
            +UUID owner_id
            +UUID category_id
            +str name
            +ProgramType type
            +ProgramStatus status
            +Visibility visibility
            +str version
            +str github_url
            +bool source_private
            +datetime updated_at
        }
        class Category {
            +UUID id
            +str name
            +int sort_order
        }
        class Tag {
            +UUID id
            +str name
        }
        class ProgramTag {
            +UUID program_id
            +UUID tag_id
        }
        class ProgramVersion {
            +UUID id
            +int seq
            +str version
            +str notes
            +datetime released_at
            +datetime files_removed_at
        }
        class ProgramFile {
            +UUID id
            +FileKind kind
            +str stored_name
            +int size
            +bytes sha256
            +UUID version_id
        }
        class DeletedFile {
            +str stored_name
            +datetime deleted_at
        }
    }
    namespace 이용과확인 {
        class ProgramFavorite {
            +UUID user_id
            +UUID program_id
        }
        class ProgramStats {
            +int view_count
            +int download_count
        }
        class Feedback {
            +UUID id
            +UUID author_id
            +FeedbackKind kind
            +str body
            +FeedbackStatus status
            +str reply
        }
        class ImportJob {
            +UUID id
            +UUID requested_by
            +str github_url
            +ImportStatus status
            +dict draft
            +str error_code
            +str head_sha
        }
        class ProgramRepoCheck {
            +str baseline_sha
            +str latest_sha
            +datetime changed_at
            +datetime next_check_at
        }
        class ProgramSiteCheck {
            +SiteCheckState state
            +int fail_count
            +str approved_url
            +str approved_ip
            +datetime next_check_at
        }
    }
    Category "0..1" --> "*" Program
    Program "1" --> "*" ProgramTag
    Tag "1" --> "*" ProgramTag
    Program "1" --> "*" ProgramVersion
    Program "1" --> "*" ProgramFile
    ProgramVersion "0..1" --> "*" ProgramFile
    Program "1" --> "*" ProgramFavorite
    Program "1" --> "0..1" ProgramStats
    Program "1" --> "*" Feedback
    Program "0..1" --> "*" ImportJob
    Program "1" --> "0..1" ProgramRepoCheck
    Program "1" --> "0..1" ProgramSiteCheck
```

파일을 지우면 `ProgramFile` 행이 사라지고 `DeletedFile`에 이름만 남습니다.

## 공통 기반

```mermaid
classDiagram
    namespace 설정과오류 {
        class Settings {
            +str public_origin
            +bool cookie_secure
            +Path data_dir
            +int import_workers
            +bool background_checks
        }
        class AppError {
            +ErrorCode code
            +dict fields
            +dict details
            +dict headers
        }
        class ErrorCode {
            +int status
            +str message
        }
        class HashBusyError
    }
    namespace 보안 {
        class SecretBox {
            +encrypt(value) str
            +decrypt(encrypted) SecretStr
        }
        class SecretUnreadableError
        class RateLimiter {
            +acquire(checks, message) RateHit
            +reset(rule, key)
            +reset_suffix(rule, suffix)
            +release(hit_id, checks)
        }
        class RateRule {
            +str name
            +int limit
            +int window_seconds
        }
        class RateHit {
            +release(rules)
        }
    }
    namespace 미들웨어 {
        class RequestMiddleware
        class OriginMiddleware
        class BodyLimitMiddleware
    }
    HashBusyError --|> AppError
    AppError --> ErrorCode
    RateLimiter ..> RateRule
    RateLimiter --> RateHit
    SecretBox ..> SecretUnreadableError
    RequestMiddleware --> OriginMiddleware : 감싼다
    OriginMiddleware --> BodyLimitMiddleware : 감싼다
```

`ErrorCode`는 오류 코드 26개를 가진 열거형입니다.

## 라우터와 서비스

라우터 11개는 권한 확인을 `access`에 맡기고 일은 서비스에 맡깁니다.

```mermaid
classDiagram
    namespace 라우터 {
        class health
        class auth
        class me
        class admin
        class integrations
        class categories
        class programs
        class versions
        class feedback
        class files
        class imports
    }
    namespace 권한 {
        class access {
            +visible_to(viewer)
            +can_edit(viewer, program)
            +find_visible_program()
            +find_editable_program()
            +find_visible_file()
            +lock_member()
            +lock_admin()
        }
    }
    namespace 회원서비스 {
        class users_service {
            +create_user()
            +list_users()
            +change_status()
        }
        class sessions_service {
            +log_in()
            +log_out()
            +find_session_user()
        }
        class password_reset_service {
            +create_reset_link()
            +mail_reset_link()
            +reset_password()
        }
        class github_tokens_service {
            +save_token()
            +set_allow_background()
            +load_requester_token()
        }
        class settings_service {
            +read_settings()
            +save_settings()
        }
    }
    namespace 프로그램서비스 {
        class programs_service {
            +list_programs()
            +create_program()
            +update_program()
            +delete_program()
        }
        class versions_service {
            +create_version()
            +update_version()
            +list_versions()
        }
        class files_service {
            +check_upload()
            +save_file()
            +delete_file()
        }
        class feedback_service {
            +create_feedback()
            +list_feedback()
            +respond()
            +delete_feedback()
        }
        class usage_service {
            +add_favorite()
            +count_view()
            +count_download()
        }
        class categories_service {
            +create_category()
            +update_category()
            +delete_category()
        }
    }
    auth ..> sessions_service
    auth ..> users_service
    auth ..> password_reset_service
    me ..> github_tokens_service
    me ..> programs_service
    admin ..> users_service
    admin ..> password_reset_service
    admin ..> categories_service
    integrations ..> settings_service
    programs ..> access
    programs ..> programs_service
    programs ..> usage_service
    versions ..> access
    versions ..> versions_service
    files ..> access
    files ..> files_service
    files ..> usage_service
    feedback ..> access
    feedback ..> feedback_service
    imports ..> access
```

그림의 `_service`는 라우터와 이름이 겹치지 않게 붙인 것입니다. 실제 파일은 `backend/app/services/users.py`처럼 접미사가 없습니다.

## 자동 정리와 외부 연동

```mermaid
classDiagram
    namespace 자동정리 {
        class ImportWorker {
            +wake()
            +run_next() bool
            +summarize_readme() tuple
            +close()
        }
        class Draft {
            +str name
            +ProgramType type
            +str summary
            +list features
            +list tags
        }
        class DraftResult {
            +Draft draft
            +str error_code
        }
        class ModelDraft
        class ImportQuota {
            +int remaining_today
            +int daily_limit
        }
    }
    namespace GitHub {
        class Repository {
            +str owner
            +str name
            +bool is_private
            +str github_url
        }
        class RepositoryContents {
            +str readme
            +str head_sha
        }
        class Head
        class GithubError {
            +str code
            +datetime retry_at
        }
    }
    namespace ModelDock {
        class Connection
        class ProbeResult {
            +int duration_ms
            +str error_code
        }
        class ModelDockError {
            +str code
        }
        class ModelDockSettings {
            +str base_url
            +str model
            +int timeout_seconds
            +int max_input_chars
        }
    }
    ImportWorker ..> Repository : 읽는다
    ImportWorker ..> RepositoryContents : 읽는다
    ImportWorker ..> DraftResult : 저장한다
    ImportWorker ..> GithubError : 실패로 바꾼다
    ImportWorker ..> ImportQuota
    DraftResult --> Draft
    DraftResult ..> ModelDraft : 검증한다
    DraftResult ..> ModelDockError : partial로 바꾼다
    ModelDockSettings ..> Connection
    Connection ..> ProbeResult
```

## 주기 작업

```mermaid
classDiagram
    namespace 주기작업 {
        class BackgroundCheck {
            +name() str
            +run_due(stopping)
        }
        class BackgroundRunner {
            +close()
        }
        class RepositoryChecker {
            +run_due(stopping)
        }
        class SiteChecker {
            +run_due(stopping)
        }
        class FileCleaner {
            +run_once() bool
            +close()
        }
        class MailQueue {
            +submit(job)
            +close()
        }
    }
    namespace 점검결과 {
        class SiteResult
        class SiteTarget
        class RepositoryCheck
        class SiteCheck
    }
    RepositoryChecker ..|> BackgroundCheck
    SiteChecker ..|> BackgroundCheck
    BackgroundRunner --> BackgroundCheck : 60초마다 실행
    SiteChecker ..> SiteResult
    SiteResult ..> SiteTarget
    RepositoryChecker ..> RepositoryCheck
    SiteChecker ..> SiteCheck
```

`BackgroundCheck`는 `Protocol`입니다. 상속하지 않아도 같은 메서드가 있으면 됩니다.

## 프런트엔드

화면은 React 함수 컴포넌트라 클래스가 없습니다. 폴더별 역할만 적습니다.

| 폴더 | 역할 |
|---|---|
| `frontend/src/pages/` | 경로마다 한 화면 |
| `frontend/src/features/` | `auth`, `programs`, `imports`, `versions`, `checks`, `feedback`, `settings`, `admin`의 화면 조각과 데이터 |
| `frontend/src/components/` | 메뉴, 대화 상자, `SafeMarkdown` 등 공통 컴포넌트 |
| `frontend/src/api/` | `fetch` 래퍼, 오류 변환, 쿼리 설정 |
