"""github_tokens.allow_background (TRD 5.2). 이미 등록한 토큰은 허용하지 않은 것이 된다."""

from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE github_tokens ADD COLUMN allow_background BOOLEAN NOT NULL DEFAULT FALSE"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE github_tokens DROP COLUMN allow_background")
