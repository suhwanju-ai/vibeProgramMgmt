#!/usr/bin/env bash
# 포털의 DB와 올린 파일을 백업한다. 서비스를 멈추지 않는다.
#   sudo /opt/portal/app/deploy/ubuntu/backup.sh <경로> [--keep-days 14] [--dir /opt/portal]
# <경로>는 root만 고칠 수 있는 폴더여야 한다. 없으면 그렇게 만들므로 미리 만들지 않는다.
# <경로>/portal-날짜-시각 폴더를 새로 만든다. 실패하면 만들던 폴더를 지우고 오류로 끝난다.
# --keep-days: 백업에 성공했을 때만 그 날수가 지난 백업을 지운다. 최근 3개는 항상 남긴다. 없으면 아무것도 지우지 않는다.
# portal.env(ENCRYPTION_KEYS)와 Caddy의 루트 인증서는 넣지 않는다. 백업과 다른 곳에 따로 보관한다(README.md).
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

parent='' keep_days=''
while (($#)); do
    case $1 in
        --keep-days) need_value "$@"; keep_days=$2; shift ;;
        --dir) need_value "$@"; set_root "$2"; shift ;;
        -h | --help) usage ;;
        -*) usage 1 >&2 ;;
        *) [[ ! $parent ]] || usage 1 >&2; parent=$1 ;;
    esac
    shift
done
[[ $parent ]] || usage 1 >&2
[[ ! $keep_days || $keep_days =~ ^[1-9][0-9]{0,3}$ ]] || die "--keep-days는 1 이상의 숫자여야 합니다: $keep_days"
require_root
assert_portal
lock_portal
[[ ! -e $ROOT/$RESTORE_MARKER ]] || die "복원하다 멈춘 포털은 백업하지 않습니다. README.md의 7번을 보고 복원을 먼저 끝내세요."
parent=$(cd "$CALLER_DIR" && realpath -ms -- "$parent")
[[ $parent != / ]] || die "폴더를 적으세요(예: /srv/portal-backup)."
[[ $parent/ != "$ROOT"/* ]] || die "설치 폴더 밖에 백업하세요. 포털을 지울 때 함께 지워집니다: $parent"
# 다른 계정(앱의 서비스 계정도)이 고칠 수 있는 폴더면 가짜 백업을 넣거나 백업을 숨길 수 있다.
assert_safe_folder "$parent"

umask 077  # 백업에는 이메일과 비밀번호 해시가 있다. root만 열 수 있게 만든다.
mkdir -p "$parent"
started=$(date +%s)
target=$parent/portal-$(date -d "@$started" +%Y%m%d-%H%M%S)
work=$target.partial  # 끝까지 만든 백업만 .partial이 없다.
[[ ! -e $target && ! -e $work ]] || die "이미 있는 폴더입니다: $target"
trap 'rm -rf "${work:?}"' EXIT
trap 'exit 1' INT TERM HUP
mkdir "$work"

# DB가 먼저다. 그 뒤에 올린 파일은 더 들어갈 뿐이고, 지운 파일은 24시간 남아 있어 빠지지 않는다.
# DROP TABLE을 넣지 않아, 테이블이 있는 DB에 잘못 넣으면 덮어쓰지 않고 실패한다.
database mariadb-dump --single-transaction --hex-blob --skip-add-drop-table --result-file="$work/db.sql" \
    "$(env_value "$ROOT/config/portal.env" DB_NAME)" || die "DB를 내려받지 못했습니다."
dump_complete "$work/db.sql" || die "DB를 끝까지 내려받지 못했습니다."

code=0
app_cli root backup-files "$work/files" || code=$?
((code == 0 || code == 3)) || die "파일을 복사하지 못했습니다."
(($(date +%s) - started < 23 * 3600)) || die "24시간 안에 끝나지 않아 지운 파일이 빠졌을 수 있습니다."

# shellcheck disable=SC2016  # `는 SQL의 이름 표시다.
revision=$(grep -A 1 '^INSERT INTO `alembic_version` VALUES' "$work/db.sql" | grep -oE "\('[0-9A-Za-z_]+'\)" | tr -d "()'") || die "DB의 Alembic 버전을 알 수 없습니다."
# 해시는 복원하기 전에 백업이 상하지 않았는지 확인하는 값이다.
cat >"$work/backup.json" <<JSON
{
    "created": "$(date -u -d "@$started" +%Y-%m-%dT%H:%M:%SZ)",
    "app": "$(<"$ROOT/app/version.txt")",
    "alembic": "$revision",
    "db_sha256": "$(file_sha256 "$work/db.sql")",
    "files_sha256": "$(file_sha256 "$work/files.sha256")"
}
JSON
sync -f "$work"
mv "$work" "$target"
# 이 파일들 때문에 나머지까지 백업하지 못하는 일은 없게, 백업은 남기고 오류로 알린다.
((code == 0)) || die "백업했지만 위 파일은 서버에 없거나 내용이 다릅니다: $target"
say "백업했습니다: $target"

if [[ $keep_days ]]; then
    find "$parent" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended -regex '.*/portal-[0-9]{8}-[0-9]{6}' | sort -r | tail -n +4 |
        while IFS= read -r old; do
            [[ $(find "$old" -maxdepth 0 -mtime "+$((keep_days - 1))") ]] || continue
            rm -rf "${old:?}"
            say "오래된 백업을 지웠습니다: $old"
        done
fi
