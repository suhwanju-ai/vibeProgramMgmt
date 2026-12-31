"""program_favorites 테이블 (TRD 5.2)"""

from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE program_favorites (
  user_id UUID NOT NULL,
  program_id UUID NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (user_id, program_id),
  KEY ix_favorites_program (program_id),
  CONSTRAINT fk_favorites_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_favorites_program FOREIGN KEY (program_id) REFERENCES programs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE program_favorites")
