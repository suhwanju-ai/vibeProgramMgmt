"""program_files 테이블 (TRD 5.2)"""

from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE program_files (
  id UUID NOT NULL PRIMARY KEY,
  program_id UUID NOT NULL,
  kind ENUM('icon','screenshot','installer') NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  stored_name CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  size BIGINT UNSIGNED NOT NULL CHECK (size > 0),
  sha256 BINARY(32) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  icon_slot BOOLEAN AS (IF(kind = 'icon', 1, NULL)) VIRTUAL,  -- 프로그램당 아이콘 1개
  UNIQUE KEY ux_files_stored (stored_name),
  UNIQUE KEY ux_files_one_icon (program_id, icon_slot),
  KEY ix_files_program (program_id, kind, sort_order),
  CONSTRAINT fk_files_program FOREIGN KEY (program_id) REFERENCES programs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE program_files")
