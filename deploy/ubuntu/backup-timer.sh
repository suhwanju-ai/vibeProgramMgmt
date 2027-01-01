#!/usr/bin/env bash
# 매일 새벽 3시의 예약 백업을 켜고 끄고 상태를 본다.
#   sudo /opt/portal/app/deploy/ubuntu/backup-timer.sh enable <경로> [--keep-days 14] [--dir /opt/portal]
#   sudo /opt/portal/app/deploy/ubuntu/backup-timer.sh disable
#   sudo /opt/portal/app/deploy/ubuntu/backup-timer.sh status
# enable: backup.sh로 <경로>에 백업한다. 성공했을 때만 --keep-days가 지난 백업을 지우고 최근 3개는 남긴다.
#   다시 실행하면 경로와 날수를 바꾼다. 실행 시각은 직접 고친 것이 있으면 그대로 둔다.
# disable: 예약만 끈다. 설정과 이미 만든 백업은 남는다.
# status: 꺼져 있거나 마지막 백업이 실패했으면 1로 끝난다.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

command='' folder='' keep_days=''
while (($#)); do
    case $1 in
        --keep-days) need_value "$@"; keep_days=$2; shift ;;
        --dir) need_value "$@"; set_root "$2"; shift ;;
        -h | --help) usage ;;
        -*) usage 1 >&2 ;;
        *)
            if [[ ! $command ]]; then
                [[ $1 =~ ^(enable|disable|status)$ ]] || usage 1 >&2
                command=$1
            else
                [[ $command == enable && ! $folder ]] || usage 1 >&2
                folder=$1
            fi
            ;;
    esac
    shift
done
[[ $command ]] || usage 1 >&2
[[ $command != enable || $folder ]] || usage 1 >&2
[[ $command == enable || ! $keep_days ]] || usage 1 >&2
keep_days=${keep_days:-14}
[[ $keep_days =~ ^[1-9][0-9]{0,3}$ ]] || die "--keep-days는 1 이상의 숫자여야 합니다: $keep_days"
require_root

service=${BACKUP_TIMER%.timer}.service
timer_file=$UNITS/$BACKUP_TIMER
service_file=$UNITS/$service

enable_timer() {
    local text
    assert_portal
    lock_portal
    assert_installed
    folder=$(backup_folder "$folder")
    # systemd가 ExecStart에서 다르게 읽는 글자
    [[ $folder != *[[:space:][:cntrl:]\"\'\\%\$\;]* ]] || die "백업 폴더의 이름에 빈칸, 따옴표, \\, %, \$, ;는 쓸 수 없습니다: $folder"
    [[ -x $ROOT/app/deploy/ubuntu/backup.sh ]] || die "설치된 앱에 backup.sh가 없습니다: $ROOT/app"
    text=$(<"$HERE/$service")
    text=${text//'{{ROOT}}'/"$ROOT"}
    text=${text//'{{KEEP_DAYS}}'/"$keep_days"}
    text=${text//'{{FOLDER}}'/"$folder"}
    text=$(fill_db_unit "$text")
    # 경로와 날수 말고 직접 더한 것(다른 장비로 복사하는 명령 등)이 있으면 지우지 않는다.
    if [[ -f $service_file ]] && ! backup_unit_unedited "$service_file" "$text"; then
        die "직접 고친 설정이 있어 바꾸지 않았습니다: $service_file. 더한 내용을 sudo systemctl edit $service 로 옮기고 이 파일을 지운 뒤 다시 하세요."
    fi
    write_file "$service_file" root:root 644 <<<"$text"
    [[ -f $timer_file ]] || write_file "$timer_file" root:root 644 <"$HERE/$BACKUP_TIMER"
    systemctl daemon-reload
    exec 9<&-  # 놓친 백업이 있으면 타이머가 바로 시작하므로, 그 백업이 잠금에 막히지 않게 먼저 푼다.
    systemctl enable -q "$BACKUP_TIMER"
    systemctl restart "$BACKUP_TIMER"
    say "예약 백업을 켰습니다: $folder, ${keep_days}일 보관"
    say "다음 실행: $(next_run)"
    say "지금 한 번 실행해 확인하세요: sudo systemctl start $service"
}

disable_timer() {
    if [[ ! -f $timer_file ]]; then
        say "예약 백업이 없습니다."
        return
    fi
    systemctl disable -q --now "$BACKUP_TIMER"
    say "예약 백업을 껐습니다. 이미 만든 백업은 그대로입니다. 진행 중인 백업은 끝까지 실행됩니다."
}

next_run() {
    local next
    next=$(systemctl show -p NextElapseUSecRealtime --value "$BACKUP_TIMER")
    printf '%s' "${next:-진행 중인 백업이 끝나면 정해집니다}"
}

show_status() {
    local result state started ok=1
    if [[ ! -f $timer_file || ! -f $service_file ]]; then
        say "예약 백업: 없음. 켜려면 backup-timer.sh enable <경로>"
        return 1
    fi
    if systemctl is-enabled -q "$BACKUP_TIMER" && systemctl is-active -q "$BACKUP_TIMER"; then
        say "예약 백업: 켜짐"
        say "다음 실행: $(next_run)"
    else
        say "예약 백업: 꺼짐. 켜려면 sudo systemctl enable --now $BACKUP_TIMER"
        ok=''
    fi
    say "명령: $(sed -n 's/^ExecStart=//p' "$service_file")"
    result=$(systemctl show -p Result --value "$service")
    state=$(systemctl show -p ActiveState --value "$service")
    started=$(systemctl show -p ExecMainStartTimestamp --value "$service")
    if [[ $state == activating ]]; then
        say "마지막 백업: 진행 중 ($started 시작)"
    elif [[ $result != success ]]; then
        say "마지막 백업: 실패 ($started)"
        journalctl -u "$service" -n 5 -o cat --no-pager
        ok=''
    elif [[ $started ]]; then
        say "마지막 백업: 성공 ($started)"
    else
        say "마지막 백업: 알 수 없음. 서버를 켜거나 예약을 끈 뒤로는 실행하지 않았습니다. 이전 결과는 기록에서 보세요."
    fi
    say "기록: sudo journalctl -u $service -n 50 --no-pager"
    [[ $ok ]]
}

case $command in
    enable) enable_timer ;;
    disable) disable_timer ;;
    status) show_status ;;
esac
