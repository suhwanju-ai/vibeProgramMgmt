"""import_jobs.head_sha (TRD 5.2)"""

from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
ALTER TABLE import_jobs
  ADD COLUMN head_sha VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL
""")


def downgrade() -> None:
    op.execute("ALTER TABLE import_jobs DROP COLUMN head_sha")
