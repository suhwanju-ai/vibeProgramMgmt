"""program_versions 테이블 (TRD 5.2)"""

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE program_versions (
  id UUID NOT NULL PRIMARY KEY,
  program_id UUID NOT NULL,
  seq INT UNSIGNED NOT NULL,               -- 프로그램 안의 순서. 가장 큰 것이 지금 버전
  version VARCHAR(50) NULL,
  notes TEXT NOT NULL,
  released_at DATETIME(3) NULL,            -- 이 기능 전부터 있던 버전은 NULL
  files_removed_at DATETIME(3) NULL,       -- 보관 한도로 파일을 지운 때
  UNIQUE KEY ux_versions_seq (program_id, seq),
  UNIQUE KEY ux_versions_name (program_id, version),
  CONSTRAINT fk_versions_program FOREIGN KEY (program_id) REFERENCES programs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE program_versions")
