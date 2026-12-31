"""SQLAlchemy 모델 (TRD 5.2).

실제 스키마는 `migrations/`가 만든다. CHECK 제약과 `ix_programs_updated`의 내림차순은
마이그레이션에만 있다. Alembic이 읽어 올 수 없어 모델에 적으면 늘 다르다고 나온다.
"""

import uuid
from datetime import UTC, datetime
from typing import Any, Literal, get_args

from sqlalchemy import (
    JSON,
    Computed,
    Dialect,
    Enum,
    ForeignKey,
    Index,
    String,
    Text,
    TypeDecorator,
    text,
)
from sqlalchemy.dialects import mysql
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

Role = Literal["admin", "member"]
UserStatus = Literal["pending", "active", "suspended"]
ProgramType = Literal["website", "local", "app"]
ProgramStatus = Literal["developing", "operating", "stopped"]
Visibility = Literal["public", "members", "private"]
FileKind = Literal["icon", "screenshot", "installer"]
ImportStatus = Literal[
    "queued",
    "fetching",
    "awaiting_consent",
    "summarizing",
    "succeeded",
    "partial",
    "failed",
    "cancelled",
]
SiteCheckState = Literal["pending", "up", "down", "blocked"]
FeedbackKind = Literal["opinion", "improvement"]
FeedbackStatus = Literal["open", "in_progress", "done", "declined"]


def utcnow() -> datetime:
    """DB와 같은 밀리초 정밀도의 현재 시각."""
    now = datetime.now(UTC)
    return now.replace(microsecond=now.microsecond // 1000 * 1000)


class UtcDateTime(TypeDecorator[datetime]):
    """`DATETIME(3)`에 UTC로 저장하고, 시간대가 있는 값으로 읽는다."""

    impl = mysql.DATETIME(fsp=3)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("시간대가 없는 시각은 저장할 수 없습니다.")
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        return None if value is None else value.replace(tzinfo=UTC)


class Base(DeclarativeBase):
    type_annotation_map = {
        datetime: UtcDateTime(),
        Role: Enum(*get_args(Role)),
        UserStatus: Enum(*get_args(UserStatus)),
        ProgramType: Enum(*get_args(ProgramType)),
        ProgramStatus: Enum(*get_args(ProgramStatus)),
        Visibility: Enum(*get_args(Visibility)),
        FileKind: Enum(*get_args(FileKind)),
        ImportStatus: Enum(*get_args(ImportStatus)),
        SiteCheckState: Enum(*get_args(SiteCheckState)),
        FeedbackKind: Enum(*get_args(FeedbackKind)),
        FeedbackStatus: Enum(*get_args(FeedbackStatus)),
    }


def _stored_name() -> mysql.CHAR:
    return mysql.CHAR(36, charset="ascii", collation="ascii_bin")


def _ascii(length: int) -> mysql.VARCHAR:
    return mysql.VARCHAR(length, charset="ascii", collation="ascii_bin")


class User(Base):
    __tablename__ = "users"
    __table_args__ = (Index("ux_users_email", "email", unique=True),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid7)
    email: Mapped[str] = mapped_column(
        mysql.VARCHAR(254, charset="utf8mb4", collation="utf8mb4_bin")
    )
    password_hash: Mapped[str] = mapped_column(String(255))
    name: Mapped[str] = mapped_column(String(50))
    role: Mapped[Role] = mapped_column(default="member", server_default="member")
    status: Mapped[UserStatus] = mapped_column(default="pending", server_default="pending")
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class UserSession(Base):
    __tablename__ = "sessions"
    __table_args__ = (
        Index("ux_sessions_token", "token_hash", unique=True),
        Index("ix_sessions_user", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid7)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", name="fk_sessions_user", ondelete="CASCADE")
    )
    token_hash: Mapped[bytes] = mapped_column(mysql.BINARY(32))
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(default=utcnow)
    expires_at: Mapped[datetime]


class PasswordResetToken(Base):
    __tablename__ = "password_reset_tokens"
    __table_args__ = (
        Index("ux_reset_token", "token_hash", unique=True),
        Index("ix_reset_user", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid7)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", name="fk_reset_user", ondelete="CASCADE")
    )
    token_hash: Mapped[bytes] = mapped_column(mysql.BINARY(32))
    expires_at: Mapped[datetime]
    used_at: Mapped[datetime | None]


class Category(Base):
    __tablename__ = "categories"
    __table_args__ = (Index("ux_categories_name", "name", unique=True),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid7)
    name: Mapped[str] = mapped_column(String(50))
    sort_order: Mapped[int] = mapped_column(default=0, server_default=text("0"))


class Program(Base):
    __tablename__ = "programs"
    __table_args__ = (
        Index("ix_programs_updated", "updated_at", "id"),
        Index("ix_programs_owner", "owner_id"),
        Index("ix_programs_category", "category_id"),
        Index("ix_programs_github", "github_url"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid7)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", name="fk_programs_owner"))
    category_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("categories.id", name="fk_programs_category", ondelete="SET NULL")
    )
    name: Mapped[str] = mapped_column(String(100))
    type: Mapped[ProgramType]
    summary: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    features: Mapped[list[Any]] = mapped_column(JSON)
    usage_guide: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    install_guide: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    tech_stack: Mapped[list[Any]] = mapped_column(JSON)
    version: Mapped[str | None] = mapped_column(String(50))
    status: Mapped[ProgramStatus]
    visibility: Mapped[Visibility] = mapped_column(default="private", server_default="private")
    website_url: Mapped[str | None] = mapped_column(String(2048))
    download_url: Mapped[str | None] = mapped_column(String(2048))
    store_urls: Mapped[Any] = mapped_column(JSON)
    supported_os: Mapped[list[Any]] = mapped_column(JSON)
    github_url: Mapped[str | None] = mapped_column(String(255))
    # 지금 주소를 저장한 회원. 모르면 None. 소유자일 때만 소유자의 토큰을 쓴다 (R-4).
    # 비교만 하므로 외래 키가 없다.
    github_url_saved_by: Mapped[uuid.UUID | None]
    source_private: Mapped[bool] = mapped_column(default=False, server_default=text("0"))
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow)


class Tag(Base):
    __tablename__ = "tags"
    __table_args__ = (Index("ux_tags_name", "name", unique=True),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid7)
    name: Mapped[str] = mapped_column(String(30))


class ProgramTag(Base):
    __tablename__ = "program_tags"
    __table_args__ = (Index("ix_program_tags_tag", "tag_id"),)

    program_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("programs.id", name="fk_program_tags_program", ondelete="CASCADE"),
        primary_key=True,
    )
    tag_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("tags.id", name="fk_program_tags_tag", ondelete="CASCADE"), primary_key=True
    )


class ProgramVersion(Base):
    """`seq`가 가장 큰 것이 지금 버전이다. 새 버전을 만든 적이 없는 프로그램에는 행이 없다."""

    __tablename__ = "program_versions"
    __table_args__ = (
        Index("ux_versions_seq", "program_id", "seq", unique=True),
        Index("ux_versions_name", "program_id", "version", unique=True),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid7)
    program_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("programs.id", name="fk_versions_program", ondelete="CASCADE")
    )
    seq: Mapped[int] = mapped_column(mysql.INTEGER(unsigned=True))
    version: Mapped[str | None] = mapped_column(String(50))
    notes: Mapped[str] = mapped_column(Text)
    released_at: Mapped[datetime | None]  # 이 기능 전부터 있던 버전은 None
    files_removed_at: Mapped[datetime | None]  # 보관 한도로 파일을 지운 때


class ProgramFile(Base):
    __tablename__ = "program_files"
    __table_args__ = (
        Index("ux_files_stored", "stored_name", unique=True),
        Index("ux_files_one_icon", "program_id", "icon_slot", unique=True),
        Index("ix_files_program", "program_id", "kind", "sort_order"),
        Index("ix_files_version", "version_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid7)
    program_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("programs.id", name="fk_files_program", ondelete="CASCADE")
    )
    kind: Mapped[FileKind]
    original_name: Mapped[str] = mapped_column(String(255))
    stored_name: Mapped[str] = mapped_column(_stored_name())
    size: Mapped[int] = mapped_column(mysql.BIGINT(unsigned=True))
    sha256: Mapped[bytes] = mapped_column(mysql.BINARY(32))
    sort_order: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    # 프로그램당 아이콘을 1개로 제한하는 가상 열
    icon_slot: Mapped[bool | None] = mapped_column(
        Computed("IF(kind = 'icon', 1, NULL)", persisted=False)
    )
    # 이미지와, 버전 기록이 없는 프로그램의 설치 파일은 None
    version_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("program_versions.id", name="fk_files_version", ondelete="CASCADE")
    )


class ProgramFavorite(Base):
    __tablename__ = "program_favorites"
    __table_args__ = (Index("ix_favorites_program", "program_id"),)

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", name="fk_favorites_user", ondelete="CASCADE"), primary_key=True
    )
    program_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("programs.id", name="fk_favorites_program", ondelete="CASCADE"),
        primary_key=True,
    )
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class ProgramStats(Base):
    """누적 합계. `programs`에 두면 셀 때마다 수정과 파일 올리기의 잠금에 부딪힌다."""

    __tablename__ = "program_stats"

    program_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("programs.id", name="fk_stats_program", ondelete="CASCADE"), primary_key=True
    )
    view_count: Mapped[int] = mapped_column(
        mysql.BIGINT(unsigned=True), default=0, server_default=text("0")
    )
    download_count: Mapped[int] = mapped_column(
        mysql.BIGINT(unsigned=True), default=0, server_default=text("0")
    )


class Feedback(Base):
    __tablename__ = "feedback"
    __table_args__ = (
        Index("ix_feedback_program", "program_id", "created_at"),
        Index("ix_feedback_author", "author_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid7)
    program_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("programs.id", name="fk_feedback_program", ondelete="CASCADE")
    )
    author_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", name="fk_feedback_author", ondelete="CASCADE")
    )
    kind: Mapped[FeedbackKind]
    body: Mapped[str] = mapped_column(String(2000))
    status: Mapped[FeedbackStatus] = mapped_column(default="open", server_default="open")
    reply: Mapped[str | None] = mapped_column(String(2000))
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow)


class ProgramRepoCheck(Base):
    """저장소 변경 확인의 기록 (6단계 계약 5장). 처음 확인하거나 자동 정리로 저장할 때 생긴다.

    `github_url`이 프로그램의 주소와 다르면 이전 주소의 기록이므로 없는 것과 같다. SHA의 빈 글자는
    커밋이 없는 저장소이고, None은 아직 모르는 것이다.
    """

    __tablename__ = "program_repo_checks"
    __table_args__ = (Index("ix_repo_checks_due", "next_check_at"),)

    program_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("programs.id", name="fk_repo_checks_program", ondelete="CASCADE"),
        primary_key=True,
    )
    github_url: Mapped[str] = mapped_column(String(255))
    baseline_sha: Mapped[str | None] = mapped_column(_ascii(64))  # 소유자가 확인한 것
    latest_sha: Mapped[str | None] = mapped_column(_ascii(64))
    etag: Mapped[str | None] = mapped_column(_ascii(200))
    changed_at: Mapped[datetime | None]  # latest_sha를 처음 알아차린 때. 있으면 알림이 있다.
    checked_at: Mapped[datetime | None]
    error_code: Mapped[str | None] = mapped_column(String(50))
    next_check_at: Mapped[datetime]


class ProgramSiteCheck(Base):
    """웹사이트 접속 점검의 기록 (6단계 계약 6장). 처음 점검할 때 생기고 주소를 바꾸면 지워진다.

    IP는 관리자에게만 보여 준다.
    """

    __tablename__ = "program_site_checks"
    __table_args__ = (Index("ix_site_checks_due", "next_check_at"),)

    program_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("programs.id", name="fk_site_checks_program", ondelete="CASCADE"),
        primary_key=True,
    )
    website_url: Mapped[str] = mapped_column(String(2048))
    state: Mapped[SiteCheckState]
    state_since: Mapped[datetime]
    checked_at: Mapped[datetime | None]
    error_code: Mapped[str | None] = mapped_column(String(50))
    http_status: Mapped[int | None] = mapped_column(mysql.SMALLINT(unsigned=True))
    fail_count: Mapped[int] = mapped_column(
        mysql.INTEGER(unsigned=True), default=0, server_default=text("0")
    )
    internal_ip: Mapped[str | None] = mapped_column(_ascii(45))  # 막힌 사내 주소의 IP
    approved_url: Mapped[str | None] = mapped_column(
        mysql.VARCHAR(2048, charset="utf8mb4", collation="utf8mb4_bin")
    )
    approved_ip: Mapped[str | None] = mapped_column(_ascii(45))
    next_check_at: Mapped[datetime]


class DeletedFile(Base):
    __tablename__ = "deleted_files"

    stored_name: Mapped[str] = mapped_column(_stored_name(), primary_key=True)
    deleted_at: Mapped[datetime] = mapped_column(default=utcnow)


class ImportJob(Base):
    __tablename__ = "import_jobs"
    __table_args__ = (
        Index("ux_jobs_one_active", "requested_by", "active_slot", unique=True),
        Index("ix_jobs_user_day", "requested_by", "created_at"),
        Index("ix_jobs_queue", "status", "created_at"),
        Index("ix_jobs_program", "program_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid7)
    requested_by: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", name="fk_jobs_user", ondelete="CASCADE")
    )
    program_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("programs.id", name="fk_jobs_program", ondelete="SET NULL")
    )
    github_url: Mapped[str] = mapped_column(String(255))
    is_private: Mapped[bool | None]
    consented_at: Mapped[datetime | None]
    status: Mapped[ImportStatus]
    # None은 JSON의 null이 아니라 SQL NULL로 저장한다.
    draft: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))
    error_code: Mapped[str | None] = mapped_column(String(50))
    retry_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    finished_at: Mapped[datetime | None]
    # 회원당 진행 중 작업을 1개로 제한하는 가상 열
    active_slot: Mapped[bool | None] = mapped_column(
        Computed(
            "IF(status IN ('queued','fetching','awaiting_consent','summarizing'), 1, NULL)",
            persisted=False,
        )
    )
    head_sha: Mapped[str | None] = mapped_column(_ascii(64))  # 작업이 읽은 커밋


class GithubToken(Base):
    __tablename__ = "github_tokens"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", name="fk_tokens_user", ondelete="CASCADE"), primary_key=True
    )
    encrypted_token: Mapped[str] = mapped_column(Text)
    last4: Mapped[str] = mapped_column(mysql.CHAR(4))
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)
    # 본인이 누르지 않아도 저장소 변경을 확인하는 데 써도 되는지 (R-4)
    allow_background: Mapped[bool] = mapped_column(default=False, server_default=text("0"))


class Setting(Base):
    __tablename__ = "settings"

    setting_key: Mapped[str] = mapped_column(String(100), primary_key=True)
    setting_value: Mapped[str] = mapped_column(Text)  # is_secret이면 암호문
    is_secret: Mapped[bool] = mapped_column(default=False, server_default=text("0"))
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)
