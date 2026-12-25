"""program_tags 테이블 (TRD 5.2)"""

from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE program_tags (
  program_id UUID NOT NULL,
  tag_id UUID NOT NULL,
  PRIMARY KEY (program_id, tag_id),
  KEY ix_program_tags_tag (tag_id),
  CONSTRAINT fk_program_tags_program FOREIGN KEY (program_id)
    REFERENCES programs(id) ON DELETE CASCADE,
  CONSTRAINT fk_program_tags_tag FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE program_tags")
