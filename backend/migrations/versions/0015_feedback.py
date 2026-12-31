"""feedback 테이블 (TRD 5.2)"""

from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE feedback (
  id UUID NOT NULL PRIMARY KEY,
  program_id UUID NOT NULL,
  author_id UUID NOT NULL,
  kind ENUM('opinion','improvement') NOT NULL,
  body VARCHAR(2000) NOT NULL CHECK (CHAR_LENGTH(body) >= 1),
  status ENUM('open','in_progress','done','declined') NOT NULL DEFAULT 'open',
  reply VARCHAR(2000) NULL,                -- 답변이 없으면 NULL
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  KEY ix_feedback_program (program_id, created_at),
  KEY ix_feedback_author (author_id, created_at),
  CONSTRAINT fk_feedback_program FOREIGN KEY (program_id) REFERENCES programs(id) ON DELETE CASCADE,
  CONSTRAINT fk_feedback_author FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE feedback")
