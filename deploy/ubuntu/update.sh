#!/usr/bin/env bash
# 새 버전을 설치하거나, 고친 portal.env를 적용한다. 새로 받은 저장소의 루트에서 실행한다.
#   sudo deploy/ubuntu/update.sh [--dir /opt/portal]
# 먼저 백업한다. DB 변경은 앱이 시작할 때 적용되고 되돌릴 수 없다. MariaDB는 바꾸지 않는다.
# 내려받기, 빌드, 설정 검사는 서비스를 멈추기 전에 끝낸다. 거기서 실패하면 쓰던 포털은 그대로 돌아간다.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

while (($#)); do
    case $1 in
        --dir) need_value "$@"; set_root "$2"; shift ;;
        -h | --help) usage ;;
        *) usage 1 >&2 ;;
    esac
    shift
done
require_root
assert_portal
source_dir=$(cd "$HERE/../.." && pwd -P)
[[ -d $source_dir/frontend/src ]] || die "새로 받은 저장소의 deploy/ubuntu/update.sh를 실행하세요."
lock_portal
[[ ! -e $ROOT/$RESTORE_MARKER ]] || die "복원하다 멈춘 포털은 업데이트하지 않습니다. README.md의 7번을 보고 복원을 먼저 끝내세요."
services_exist || die "설치된 서비스가 없습니다. install.sh를 실행하세요."
app_port=$(<"$ROOT/config/app-port.txt")

stopped=''
on_exit() {
    (($? == 0)) && return
    if [[ $stopped ]]; then
        printf '\n업데이트하지 못했고 포털이 꺼져 있을 수 있습니다. README.md의 6번 "업데이트가 실패해 포털이 켜지지 않을 때"를 보세요.\n' >&2
    else
        printf '\n업데이트하지 않았습니다. 쓰던 포털은 그대로입니다.\n' >&2
    fi
}
trap on_exit EXIT

load_config
[[ ! $EXTERNAL_DB ]] || assert_external_db
ensure_accounts
set_permissions  # 편집기가 portal.env를 새로 만들어 앱이 읽지 못하게 됐을 수 있다.
install_tool caddy >/dev/null
build_app "$source_dir"
check_app_config app.new

stopped=1
systemctl stop portal-caddy portal-app
rm -rf "${ROOT:?}/app.old"
[[ ! -d $ROOT/app ]] || mv "$ROOT/app" "$ROOT/app.old"
mv "$ROOT/app.new" "$ROOT/app"
write_service_config "$source_dir" "$app_port"
set_permissions
set_firewall
systemctl enable -q "${SERVICES[@]}"  # 복원이 끝난 직후에 멈췄으면 앱이 꺼져 있다.
start_database
systemctl start portal-app
wait_app "$app_port"
systemctl start portal-caddy
wait_caddy
rm -rf "${ROOT:?}/app.old"
say "업데이트했습니다: $ORIGIN"
