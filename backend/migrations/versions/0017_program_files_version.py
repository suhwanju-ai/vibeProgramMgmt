"""program_files.version_id (TRD 5.2)

테이블을 다시 만들 수 있어 운영에서는 적용하기 전에 백업한다. 있던 파일은 NULL로 남는다.
"""

from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
ALTER TABLE program_files
  ADD COLUMN version_id UUID NULL,         -- 이미지와, 버전 기록이 없는 프로그램의 파일은 NULL
  ADD KEY ix_files_version (version_id),
  ADD CONSTRAINT fk_files_version
    FOREIGN KEY (version_id) REFERENCES program_versions(id) ON DELETE CASCADE
""")


def downgrade() -> None:
    op.execute("""
ALTER TABLE program_files
  DROP FOREIGN KEY fk_files_version,
  DROP KEY ix_files_version,
  DROP COLUMN version_id
""")
