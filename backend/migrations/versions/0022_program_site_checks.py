"""program_site_checks 테이블 (TRD 5.2)"""

from alembic import op

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE program_site_checks (
  program_id UUID NOT NULL PRIMARY KEY,
  website_url VARCHAR(2048) NOT NULL,      -- 점검한 주소. programs와 다르면 처음부터 다시
  state ENUM('pending','up','down','blocked') NOT NULL,
  state_since DATETIME(3) NOT NULL,
  checked_at DATETIME(3) NULL,
  error_code VARCHAR(50) NULL,
  http_status SMALLINT UNSIGNED NULL,
  fail_count INT UNSIGNED NOT NULL DEFAULT 0,
  internal_ip VARCHAR(45) CHARACTER SET ascii COLLATE ascii_bin NULL,   -- 막힌 사내 주소의 IP
  approved_url VARCHAR(2048) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  approved_ip VARCHAR(45) CHARACTER SET ascii COLLATE ascii_bin NULL,
  next_check_at DATETIME(3) NOT NULL,
  KEY ix_site_checks_due (next_check_at),
  CONSTRAINT fk_site_checks_program
    FOREIGN KEY (program_id) REFERENCES programs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE program_site_checks")
