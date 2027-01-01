#!/usr/bin/env bash
# 서비스, 방화벽 규칙, 프로그램을 지운다.
#   sudo deploy/ubuntu/uninstall.sh [--dir /opt/portal] [--delete-data [--force]]
# DB, 올린 파일, 설정, 인증서와 그 주인인 서비스 계정은 남기며 install.sh를 다시 실행하면 이어서 쓴다.
# 이미 있는 MariaDB를 쓰면 그 서버에는 portal 데이터베이스와 계정만 남긴다. 서버를 멈추거나 바꾸지 않는다.
# --delete-data를 붙이면 그것까지 모두 지운다. 이미 있는 MariaDB에서는 portal 데이터베이스의 내용만 지운다. 폴더 이름을 입력받아 확인하며, 자동 실행에서는 --force로 건너뛴다.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

delete_data='' force=''
while (($#)); do
    case $1 in
        --dir) need_value "$@"; set_root "$2"; shift ;;
        --delete-data) delete_data=1 ;;
        --force) force=1 ;;
        -h | --help) usage ;;
        *) usage 1 >&2 ;;
    esac
    shift
done
require_root
assert_portal  # 다른 폴더를 잘못 적었을 때 지우지 않게 한다.
lock_portal
# 서비스는 하나뿐이다. 옮겨 둔 이전 폴더를 지우려다 쓰고 있는 포털을 지우지 않게 한다.
for name in portal-db portal-app portal-caddy; do
    [[ ! -f $UNITS/$name.service ]] || grep -qF "=$ROOT/" "$UNITS/$name.service" || die "지금 설치된 포털은 $ROOT 가 아닙니다. 아무것도 지우지 않았습니다."
done
external_name=''
if [[ $delete_data && $EXTERNAL_DB ]]; then
    # 이름을 바꿔 둔 이전 폴더의 설정은 지금 쓰는 포털과 같은 DB를 가리킨다.
    [[ $(env_value "$ROOT/config/portal.env" DATA_DIR) == "$ROOT/data" ]] || die "옮겨 둔 폴더입니다. 지금의 포털과 같은 DB를 가리키므로 아무것도 지우지 않았습니다. 폴더만 지우려면 sudo rm -r $ROOT 를 쓰세요."
    external_name=$(database_name)
    tables=$(count_tables "$external_name") || die "MariaDB에 접속하지 못해 아무것도 지우지 않았습니다. DB는 두고 폴더만 지우려면 --delete-data 없이 실행한 뒤 sudo rm -r $ROOT 를 쓰세요."
    if ((tables)) && ! database mariadb -N -B -e 'SELECT COUNT(*) FROM alembic_version' "$external_name" >/dev/null 2>&1; then
        die "포털의 DB가 아닙니다. 아무것도 지우지 않았습니다: $external_name"
    fi
fi
if [[ $delete_data && ! $force ]]; then
    say "$ROOT 를 모두 지웁니다. 되돌릴 수 없습니다: DB, 올린 파일, 암호화 키(ENCRYPTION_KEYS), 인증서"
    [[ ! $external_name ]] || say "이미 있는 MariaDB에서는 데이터베이스 $external_name 의 테이블 ${tables}개만 지웁니다. 다른 데이터베이스는 건드리지 않습니다."
    answer=''
    read -r -p "계속하려면 $ROOT 를 입력하세요: " answer || true
    [[ $answer == "$ROOT" ]] || die "취소했습니다. 아무것도 지우지 않았습니다."
fi

# 앱이 없는 동안 예약 백업(README.md의 5번)이 돌지 않게 한다.
if [[ -f $UNITS/$BACKUP_TIMER ]]; then
    systemctl disable -q --now "$BACKUP_TIMER"
    say "예약 백업을 껐습니다. 다시 설치한 뒤 켜려면: sudo systemctl enable --now $BACKUP_TIMER"
fi
for name in portal-caddy portal-app portal-db; do
    [[ -f $UNITS/$name.service ]] || continue
    systemctl disable -q --now "$name"
    rm "${UNITS:?}/${name:?}.service"
done
systemctl daemon-reload
systemctl reset-failed 'portal-*.service' 2>/dev/null || true
if [[ -f /etc/ufw/applications.d/programportal ]]; then
    ufw delete allow "$UFW_PROFILE" >/dev/null 2>&1 || true  # 규칙이 없을 수 있다.
    rm /etc/ufw/applications.d/programportal
fi
if [[ $external_name ]]; then empty_database "$external_name" || die "데이터베이스를 비우지 못했습니다. 원인을 고친 뒤 같은 명령을 다시 실행하세요: $external_name"; fi
remove_programs
if [[ $delete_data ]]; then
    # 설정을 먼저, 표시를 마지막에 지운다. 중간에 멈추면 이 명령을 다시 실행한다.
    rm -rf "${ROOT:?}/config"
    rm -rf "${ROOT:?}/mysql" "${ROOT:?}/data" "${ROOT:?}/caddy"
    rm "${ROOT:?}/${MARKER:?}"
    rmdir "${ROOT:?}" || die "포털이 만들지 않은 파일이 있어 폴더는 남겼습니다: $ROOT"
    say "모두 지웠습니다: $ROOT"
    if [[ $external_name ]]; then
        say "빈 데이터베이스 $external_name 과 그 계정은 MariaDB에 남아 있고 $DB_ACCOUNT 로 다시 설치할 수 있습니다. 지우는 방법은 README.md의 8번에 있습니다."
    fi
    say "서비스 계정(${SERVICES[*]})은 남아 있습니다. 지우는 방법은 README.md의 8번에 있습니다."
    exit 0
fi
say "프로그램을 지웠습니다. 데이터와 설정은 남아 있습니다: $ROOT"
[[ ! $EXTERNAL_DB ]] || say "DB는 이미 있는 MariaDB에 그대로 있습니다: 데이터베이스 $(database_name)"
