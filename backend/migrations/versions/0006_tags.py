"""tags 테이블 (TRD 5.2)"""

from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE tags (
  id UUID NOT NULL PRIMARY KEY,
  name VARCHAR(30) NOT NULL,
  UNIQUE KEY ux_tags_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE tags")
