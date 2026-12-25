"""programs 테이블 (TRD 5.2)"""

from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
CREATE TABLE programs (
  id UUID NOT NULL PRIMARY KEY,
  owner_id UUID NOT NULL,
  category_id UUID NULL,
  name VARCHAR(100) NOT NULL CHECK (CHAR_LENGTH(name) >= 1),
  type ENUM('website','local','app') NOT NULL,
  summary VARCHAR(120) NOT NULL CHECK (CHAR_LENGTH(summary) >= 1),
  description MEDIUMTEXT NOT NULL,
  features JSON NOT NULL,
  usage_guide MEDIUMTEXT NOT NULL,
  install_guide MEDIUMTEXT NOT NULL,
  tech_stack JSON NOT NULL,
  version VARCHAR(50) NULL,
  status ENUM('developing','operating','stopped') NOT NULL,
  visibility ENUM('public','members','private') NOT NULL DEFAULT 'private',
  website_url VARCHAR(2048) NULL,
  download_url VARCHAR(2048) NULL,
  store_urls JSON NOT NULL,
  supported_os JSON NOT NULL,
  github_url VARCHAR(255) NULL,            -- 정리된 주소
  source_private BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  KEY ix_programs_updated (updated_at DESC, id),
  KEY ix_programs_owner (owner_id),
  KEY ix_programs_category (category_id),
  KEY ix_programs_github (github_url),
  CONSTRAINT ck_programs_website CHECK (type <> 'website' OR website_url IS NOT NULL),
  CONSTRAINT fk_programs_owner FOREIGN KEY (owner_id) REFERENCES users(id),
  CONSTRAINT fk_programs_category FOREIGN KEY (category_id)
    REFERENCES categories(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_as_ci
""")


def downgrade() -> None:
    op.execute("DROP TABLE programs")
