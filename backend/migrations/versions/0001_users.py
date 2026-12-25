"""users 테이블 (TRD 5.2)"""

from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE users (
  id UUID NOT NULL PRIMARY KEY,
  email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,  -- 소문자로 저장
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(50) NOT NULL CHECK (CHAR_LENGTH(name) >= 1),
  role ENUM('admin','member') NOT NULL DEFAULT 'member',
  status ENUM('pending','active','suspended') NOT NULL DEFAULT 'pending',
  created_at DATETIME(3) NOT NULL,
  UNIQUE KEY ux_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE users")
