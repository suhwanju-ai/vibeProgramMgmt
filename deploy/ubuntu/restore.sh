#!/usr/bin/env bash
# backup.sh로 만든 백업을 새로 설치한 빈 포털에 복원한다.
#   sudo /opt/portal/app/deploy/ubuntu/restore.sh <경로>/portal-20270101-030000 [--ignore-file-errors] [--dir /opt/portal]
# 회원이나 올린 파일이 하나라도 있으면 아무것도 바꾸지 않고 멈춘다. 첫 관리자를 만들기 전에 실행한다.
# 백업한 서버의 ENCRYPTION_KEYS를 portal.env에 먼저 넣는다(README.md).
# 백업한 뒤에 바뀐 db.sql이나 파일이 있으면 데이터를 지우기 전에 멈춘다. 일부러 고친 백업은 가려내지 못하므로 믿는 백업만 쓴다.
# --ignore-file-errors: 없거나 깨진 파일이 있어도 나머지로 포털을 켠다.
# 중간에 실패하면 포털은 꺼져 있다. 원인을 고친 뒤 같은 명령을 다시 실행하면 처음부터 다시 복원한다.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

backup='' ignore=''
while (($#)); do
    case $1 in
        --ignore-file-errors) ignore=1 ;;
        --dir) need_value "$@"; set_root "$2"; shift ;;
        -h | --help) usage ;;
        -*) usage 1 >&2 ;;
        *) [[ ! $backup ]] || usage 1 >&2; backup=$1 ;;
    esac
    shift
done
[[ $backup ]] || usage 1 >&2
require_root
hint=''
on_exit() { (($? == 0)) || [[ ! $hint ]] || printf '\n%s\n' "$hint" >&2; }  # 검사에서 멈췄으면 그 오류만 보여 준다.
trap on_exit EXIT
trap 'exit 1' INT TERM HUP

assert_portal
lock_portal
services_exist || die "설치된 서비스가 없습니다. install.sh를 먼저 실행하세요."
app_port=$(<"$ROOT/config/app-port.txt")
load_config
database_name=$(env_value "$ROOT/config/portal.env" DB_NAME)
[[ $database_name =~ ^[A-Za-z0-9_]+$ ]] || die "DB_NAME을 쓸 수 없습니다: $database_name"

backup=$(cd "$CALLER_DIR" && realpath -m -- "$backup")
[[ -d $backup ]] || die "백업 폴더가 없습니다: $backup"
for item in backup.json db.sql files files.sha256; do
    [[ $backup != *.partial && -e $backup/$item ]] || die "끝까지 만든 백업이 아닙니다: $backup"
done
dump_complete "$backup/db.sql" || die "DB 백업의 뒷부분이 없습니다: $backup/db.sql"
info() { sed -n "s/^.*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*$/\1/p" "$backup/backup.json"; }
revision=$(info alembic)
if [[ ! $revision =~ ^[A-Za-z0-9_]+$ ]] || ! compgen -G "$ROOT/app/backend/migrations/versions/${revision}_*.py" >/dev/null; then
    die "설치된 앱보다 새 버전의 백업입니다. 그 버전이나 더 새 버전을 설치하세요: 앱 $(info app), DB $revision"
fi

check_backup() {
    # 백업한 뒤로 내용이 바뀌지 않았는지 본다. 데이터를 지우기 전에 부른다. 저장 장치의 고장이나 덜 끝난 복사를 찾는다.
    # 일부러 고친 사람은 backup.json도 고칠 수 있으므로 변조는 찾지 못한다.
    local expected foreign hash name problems=()
    local -A found=()
    expected=$(info db_sha256)
    [[ $(file_sha256 "$backup/db.sql") == "${expected,,}" ]] || die "db.sql이 백업한 뒤에 바뀌었습니다. 다른 백업을 쓰세요: $backup"
    # backup.sh는 이름이 UUID인 일반 파일만 만든다. 링크를 따라가 다른 파일을 복사하지 않는다.
    [[ -d $backup/files && ! -L $backup/files ]] || die "files가 폴더가 아니거나 링크입니다: $backup"
    foreign=$(find "$backup/files" -mindepth 1 -regextype posix-extended ! \( -type f -regex '.*/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}' \) -print -quit)
    [[ ! $foreign ]] || die "백업에 없어야 할 항목입니다: $foreign"
    while read -r hash name; do found[$name]=$hash; done < <(cd "$backup/files" && find . -type f -printf '%f\0' | xargs -0r sha256sum --)
    expected=$(info files_sha256)
    [[ $(file_sha256 "$backup/files.sha256") == "${expected,,}" ]] || problems+=("files.sha256: 파일 목록이 바뀌었습니다.")
    while read -r hash name; do
        if [[ ! $name || ! ${found[$name]+x} ]]; then
            problems+=("$name: 파일이 없습니다.")
            continue
        fi
        [[ ${found[$name]} == "$hash" ]] || problems+=("$name: 내용이 바뀌었습니다.")
        unset "found[$name]"
    done <"$backup/files.sha256"
    for name in "${!found[@]}"; do problems+=("$name: 목록에 없는 파일입니다."); done
    ((${#problems[@]})) || return 0
    printf '오류: %s\n' "${problems[@]}" >&2
    [[ $ignore ]] || die "백업한 뒤에 파일이 바뀌었습니다. 다른 백업을 쓰거나, 위 파일 없이 복원하려면 --ignore-file-errors를 붙이세요: $backup"
}

portal_empty() {
    # 회원이 없으면 프로그램도 파일도 없다. 설치 직후에는 빈 테이블만 있다.
    # 앞의 복원이 멈춘 뒤로 앱을 켜지 않았으면 덜 복원된 데이터뿐이라 지워도 된다. 앱은 표시가 있으면 시작하지 않지만,
    # 누가 서비스 설정을 바꿨으면 표시를 믿지 않고 확인한다.
    local tables users=0 stored
    if [[ -e $ROOT/$RESTORE_MARKER ]] && ! systemctl is-enabled -q portal-app; then return 0; fi
    tables=$(database mariadb -N -B -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$database_name'") || die "DB에 접속하지 못했습니다."
    if ((tables)); then users=$(database mariadb -N -B -e 'SELECT COUNT(*) FROM users' "$database_name") || die "회원을 확인하지 못했습니다."; fi
    stored=$(find "$ROOT/data" -mindepth 2 -path "$ROOT/data/files/*" -print -quit) || die "올린 파일을 확인하지 못했습니다."
    ((users == 0)) && [[ ! $stored ]]
}
not_empty="비어 있지 않은 포털입니다. 회원이나 올린 파일이 있어 아무것도 바꾸지 않았습니다. 새로 설치한 포털에 복원하세요(README.md의 7번): $ROOT"

check_backup
systemctl start portal-db
portal_empty || die "$not_empty"
if [[ -e $ROOT/$RESTORE_MARKER ]]; then
    hint='복원하지 못했습니다. 포털은 꺼져 있습니다. 원인을 고친 뒤 같은 명령을 다시 실행하세요.'
else
    hint='복원을 시작하지 않아 데이터는 그대로지만 포털이 꺼져 있을 수 있습니다. 원인을 고친 뒤 같은 명령을 다시 실행하세요. 복원하지 않고 켜려면: sudo systemctl start portal-db portal-app portal-caddy'
fi
systemctl stop portal-caddy portal-app
if ! portal_empty; then  # 확인하고 멈추는 사이에 가입했을 수 있다.
    systemctl start portal-app portal-caddy
    hint=''
    die "$not_empty"
fi

hint='복원하지 못했습니다. 포털은 꺼져 있습니다. 원인을 고친 뒤 같은 명령을 다시 실행하세요.'
# 서버를 다시 켜도 온전하지 않은 데이터로 앱이 시작되지 않게 한다.
systemctl disable -q portal-app
say "$backup" >"$ROOT/$RESTORE_MARKER"

say "복원하는 중: $backup (앱 $(info app))"
# 백업에 있는 것만 남게 DB를 비우고 다시 만든다.
empty_sql="DROP DATABASE IF EXISTS $database_name; CREATE DATABASE $database_name CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_as_ci"
database mariadb -e "$empty_sql"
# binary-mode: 파일에 섞인 mariadb 명령(\! 등)을 실행하지 않는다. local-infile: 이 서버의 다른 파일을 읽지 않는다.
if ! output=$(database mariadb --binary-mode --local-infile=0 "$database_name" <"$backup/db.sql" 2>&1); then
    # 실패한 문장과 오류에는 이메일이나 비밀번호 해시가 있을 수 있어 오류 번호와 줄만 보여 준다.
    grep -m 1 -oE '^ERROR[^:]{0,60}' <<<"$output" >&2 || true
    die 'DB를 복원하지 못했습니다.'
fi
# 백업할 때의 로그인과 재설정 링크가 되살아나지 않게 하고, 끝나지 않은 자동 정리를 끝낸다.
database mariadb -e "DELETE FROM sessions; DELETE FROM password_reset_tokens;
    UPDATE import_jobs SET status = 'failed', error_code = 'INTERRUPTED', finished_at = UTC_TIMESTAMP(3)
    WHERE status IN ('queued', 'fetching', 'awaiting_consent', 'summarizing')" "$database_name"

# data는 앱의 계정이 고칠 수 있는 폴더라, root가 링크를 따라가지 않게 앱의 계정으로 쓴다.
runuser -u portal-app -- rm -rf "${ROOT:?}/data/files"
tar -C "$backup" -cf - files | (umask 077 && runuser -u portal-app -- tar -C "$ROOT/data" -xf -)
code=0
app_cli portal-app verify-files || code=$?
if ((code == 3)) && [[ $ignore ]]; then
    say '위 파일은 내려받을 수 없습니다. 프로그램에서 지우고 다시 올리세요.'
elif ((code == 3)); then
    die '파일이 DB와 맞지 않습니다. 온전한 백업을 쓰거나, 위 파일 없이 켜려면 --ignore-file-errors를 붙이세요.'
elif ((code)); then
    die '파일을 확인하지 못했습니다. 이 백업은 쓸 수 없습니다.'
fi

# 여기부터는 온전한 데이터다. 다시 실행해도 지우지 않는다.
rm "${ROOT:?}/${RESTORE_MARKER:?}"
hint='데이터는 모두 복원했지만 포털을 켜지 못했습니다. 로그(journalctl -u portal-app)를 보고 원인을 고친 뒤, 설치에 쓴 저장소 폴더에서 update.sh를 실행하세요. restore.sh는 다시 실행하지 않습니다.'
systemctl enable -q portal-app
systemctl start portal-app  # 이전 버전의 백업이면 이때 마이그레이션한다.
wait_app "$app_port"
systemctl start portal-caddy
wait_https
say "복원했습니다: $ORIGIN. 모든 사용자가 다시 로그인해야 합니다."
say "ENCRYPTION_KEYS가 백업한 서버와 다르면 저장된 GitHub 토큰과 ModelDock 키를 읽지 못합니다(README.md)."
