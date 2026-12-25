"""import_jobs 테이블 (TRD 5.2)"""

from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE import_jobs (
  id UUID NOT NULL PRIMARY KEY,
  requested_by UUID NOT NULL,
  program_id UUID NULL,
  github_url VARCHAR(255) NOT NULL,
  is_private BOOLEAN NULL,
  consented_at DATETIME(3) NULL,
  status ENUM('queued','fetching','awaiting_consent','summarizing',
              'succeeded','partial','failed','cancelled') NOT NULL,
  draft JSON NULL,
  error_code VARCHAR(50) NULL,
  retry_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  finished_at DATETIME(3) NULL,
  active_slot BOOLEAN AS (
    IF(status IN ('queued','fetching','awaiting_consent','summarizing'), 1, NULL)
  ) VIRTUAL,                               -- 회원당 진행 중 작업 1개
  UNIQUE KEY ux_jobs_one_active (requested_by, active_slot),
  KEY ix_jobs_user_day (requested_by, created_at),
  KEY ix_jobs_queue (status, created_at),
  KEY ix_jobs_program (program_id),
  CONSTRAINT fk_jobs_user FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_jobs_program FOREIGN KEY (program_id) REFERENCES programs(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE import_jobs")
