#!/usr/bin/env bash
# 포털의 서비스 셋(portal-db, portal-app, portal-caddy)을 함께 다룬다. 이미 있는 MariaDB를 쓰면(--external-db로 설치) 그 서버는 접속되는지만 보고 켜거나 끄지 않는다.
#   sudo /opt/portal/app/deploy/ubuntu/service.sh status|start|stop|restart [--dir /opt/portal]
#   sudo /opt/portal/app/deploy/ubuntu/service.sh logs [db|app|caddy] [--lines 100] [--follow]
# status: 하나라도 꺼져 있거나 응답하지 않으면 1로 끝난다.
# start: DB, 앱, Caddy 순서로 켜고 접속되는지 확인한다. stop은 반대 순서이며 처리 중인 요청을 끝낸다.
#   stop은 서버를 다시 켜면 풀린다. 백업, 업데이트, 복원 중에는 켜거나 끄지 않는다.
# start와 restart는 portal.env가 맞는지 먼저 확인한다. 주소와 HTTP(S) 설정(PUBLIC_ORIGIN, CADDY_TLS, CADDY_HTTP, HSTS_MAX_AGE)은
#   update.sh로 적용하며, 아직 적용하지 않은 것이 있으면 아무것도 바꾸지 않고 멈춘다.
# logs: 이름이 없으면 셋을 함께 보여 준다. --follow는 Ctrl+C를 누를 때까지 이어서 보여 준다.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

command='' log_name='' lines='' follow=''
while (($#)); do
    case $1 in
        --dir) need_value "$@"; set_root "$2"; shift ;;
        --lines) need_value "$@"; lines=$2; shift ;;
        --follow) follow=1 ;;
        -h | --help) usage ;;
        status | start | stop | restart | logs) [[ ! $command ]] || usage 1 >&2; command=$1 ;;
        db | app | caddy) [[ $command == logs && ! $log_name ]] || usage 1 >&2; log_name=$1 ;;
        *) usage 1 >&2 ;;
    esac
    shift
done
[[ $command ]] || usage 1 >&2
[[ $command == logs || ! $lines$follow ]] || usage 1 >&2
lines=${lines:-100}
[[ $lines =~ ^[1-9][0-9]{0,5}$ ]] || die "--lines는 1 이상의 숫자여야 합니다: $lines"
require_root

if [[ $command == logs ]]; then
    load_db_mode
    [[ $log_name != db || ! $EXTERNAL_DB ]] || die "이미 있는 MariaDB를 쓰고 있어 portal-db가 없습니다. 그 서버의 로그를 보세요: sudo journalctl -u mariadb"
    units=()
    for name in "${SERVICES[@]}"; do
        [[ $log_name && $name != "portal-$log_name" ]] || units+=(-u "$name")
    done
    if [[ $follow ]]; then units+=(-f); else units+=(--no-pager); fi
    exec journalctl "${units[@]}" -n "$lines"
fi

assert_portal
assert_installed

hint=''
on_exit() { (($? == 0)) || [[ ! $hint ]] || printf '\n%s\n' "$hint" >&2; }
trap on_exit EXIT
trap 'exit 1' INT TERM HUP

show_status() {
    local name state ok=1
    say "앱 $(<"$ROOT/app/version.txt")"
    for name in "${SERVICES[@]}"; do
        state=$(systemctl show -p ActiveState --value "$name")/$(systemctl show -p SubState --value "$name")
        say "$name: $state, 자동 시작 $(systemctl is-enabled "$name" 2>/dev/null || true), 바뀐 시각 $(systemctl show -p StateChangeTimestamp --value "$name")"
        [[ $state == active/running ]] || ok=''
        systemctl is-enabled -q "$name" || ok=''
    done
    if [[ $EXTERNAL_DB ]]; then
        if (assert_external_db); then say "이미 있는 MariaDB: 접속됨 (127.0.0.1:$(env_value "$ROOT/config/portal.env" DB_PORT))"; else ok=''; fi
    fi
    # 설정이 틀려도 위의 상태는 보여 준다. load_config는 틀리면 끝나므로 서브셸에서 먼저 본다.
    if ! (load_config); then
        say "접속: 설정이 틀려 확인하지 못함"
        ok=''
    else
        load_config
        set_curl_args
        if curl "${CURL_ARGS[@]}" -o /dev/null "$ORIGIN/api/health" 2>/dev/null; then
            say "접속: 정상 ($ORIGIN)"
        else
            say "접속: 응답하지 않음 ($ORIGIN). 로그: service.sh logs"
            ok=''
        fi
    fi
    if [[ -e $ROOT/$RESTORE_MARKER ]]; then
        say "복원하다 멈춘 포털입니다. README.md의 7번을 보고 복원을 먼저 끝내세요."
        ok=''
    fi
    [[ $ok ]]
}

prepare() {
    # 켤 수 있는지 서비스를 건드리기 전에 본다.
    lock_portal
    # 앱은 표시가 있으면 스스로 시작하지 않는다. 여기서 먼저 멈춰 앱이 재시작을 되풀이하지 않게 한다.
    [[ ! -e $ROOT/$RESTORE_MARKER ]] || die "복원하다 멈춘 포털은 켜지 않습니다. README.md의 7번을 보고 복원을 먼저 끝내세요."
    load_config
    # Caddy는 caddy.env의 값을 쓴다. 다르면 앱과 Caddy의 주소가 어긋난다.
    local file=$ROOT/config/caddy.env
    [[ $(env_value "$file" PUBLIC_ORIGIN) == "$ORIGIN" && $(env_value "$file" CADDY_TLS) == "$TLS" && $(env_value "$file" HSTS_MAX_AGE) == "$HSTS" &&
        $(env_value "$file" CADDY_AUTO_HTTPS) == "$AUTO_HTTPS" ]] ||
        die "주소나 HTTP(S) 설정이 바뀌었습니다. 쓰고 있는 버전의 저장소 폴더에서 update.sh를 실행해 적용하세요(README.md의 6번)."
    set_permissions  # 편집기가 portal.env를 새로 만들어 앱이 읽지 못하게 됐을 수 있다.
    check_app_config app
    [[ ! $EXTERNAL_DB ]] || assert_external_db
}

start_services() {
    local app_port
    app_port=$(<"$ROOT/config/app-port.txt")
    hint='포털을 모두 켜지 못했습니다. service.sh status와 service.sh logs로 원인을 보고 고친 뒤 service.sh start를 실행하세요.'
    start_database
    systemctl start portal-app
    wait_app "$app_port"
    systemctl start portal-caddy
    wait_caddy
    hint=''
    say "켰습니다: $ORIGIN"
}

stop_services() {
    local name
    hint='포털의 일부가 꺼져 있을 수 있습니다. 다시 켜려면 service.sh start를 실행하세요.'
    for name in portal-caddy portal-app; do systemctl stop "$name"; done
    [[ $EXTERNAL_DB ]] || systemctl stop portal-db
    hint=''
    say "껐습니다."
}

case $command in
    status)
        show_status
        ;;
    start)
        prepare
        start_services
        ;;
    stop)
        lock_portal
        stop_services
        ;;
    restart)
        prepare
        stop_services
        start_services
        ;;
esac
