"""programs.github_url_saved_by (TRD 5.2). 이미 있던 주소는 누가 저장했는지 모르므로 NULL이다."""

from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE programs ADD COLUMN github_url_saved_by UUID NULL AFTER github_url")


def downgrade() -> None:
    op.execute("ALTER TABLE programs DROP COLUMN github_url_saved_by")
