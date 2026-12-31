"""program_repo_checks 테이블 (TRD 5.2)"""

from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE program_repo_checks (
  program_id UUID NOT NULL PRIMARY KEY,
  github_url VARCHAR(255) NOT NULL,        -- 확인한 주소. programs와 다르면 처음부터 다시
  baseline_sha VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,  -- 소유자가 확인한 것
  latest_sha VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  etag VARCHAR(200) CHARACTER SET ascii COLLATE ascii_bin NULL,
  changed_at DATETIME(3) NULL,             -- latest_sha를 처음 알아차린 때. 있으면 알림이 있음
  checked_at DATETIME(3) NULL,
  error_code VARCHAR(50) NULL,
  next_check_at DATETIME(3) NOT NULL,
  KEY ix_repo_checks_due (next_check_at),
  CONSTRAINT fk_repo_checks_program
    FOREIGN KEY (program_id) REFERENCES programs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE program_repo_checks")
