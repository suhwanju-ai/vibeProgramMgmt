"""program_stats 테이블 (TRD 5.2)"""

from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE program_stats (
  program_id UUID NOT NULL PRIMARY KEY,
  view_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  download_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  CONSTRAINT fk_stats_program FOREIGN KEY (program_id) REFERENCES programs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE program_stats")
