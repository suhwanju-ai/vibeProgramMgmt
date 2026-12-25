"""github_tokens 테이블 (TRD 5.2)"""

from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE github_tokens (
  user_id UUID NOT NULL PRIMARY KEY,
  encrypted_token TEXT NOT NULL,
  last4 CHAR(4) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  CONSTRAINT fk_tokens_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE github_tokens")
