#!/usr/bin/env bash
# 포털을 Ubuntu 20.04 이상(x86_64) 서버에 설치한다. 받은 저장소의 루트에서 실행한다.
#   sudo deploy/ubuntu/install.sh https://portal.example.com [--tls 메일주소] [--dir /opt/portal] [--db-port 3307] [--app-port 8000] [--no-http] [--external-db]
#   sudo deploy/ubuntu/install.sh http://192.0.2.10:8443 --plain-http [--dir ...] [--db-port ...] [--app-port ...] [--external-db]
# 주소는 브라우저 주소다. 경로와 끝의 /는 쓰지 않고, 443이 아니면 포트를 붙인다.
# --tls: 공개 도메인의 인증서를 자동으로 받는다. 없으면 Caddy가 만든 인증서를 쓴다(internal).
# --no-http: 80을 쓰지 않는다. 80을 다른 프로그램이 쓰면 https://portal.example.com:8443 처럼 포트를 붙인 주소와 함께 쓴다.
# --plain-http: 인증서 없이 http로만 쓴다. http:// 주소와 함께 쓰고 그 포트만 연다. 비밀번호, 로그인 쿠키, 토큰이 암호화되지 않고 전송된다.
# 인터넷이 필요하다. MariaDB, 앱, Caddy가 서비스 portal-db, portal-app, portal-caddy로 실행된다.
# 서버에 이미 있는 MariaDB는 쓰지 않고 건드리지 않는다.
# --external-db: MariaDB를 받지 않고 서버에 이미 있는 것(10.11 이상)을 쓴다. 먼저 create-db.sh로 DB와 계정을 만든다.
#   서비스는 portal-app과 portal-caddy 둘이다. 포털은 그 MariaDB를 켜거나 끄지 않고 설정도 바꾸지 않는다.
# uninstall.sh로 지운 뒤 남은 데이터가 있으면 그 설정과 데이터를 이어서 쓴다. 실패하면 할 일을 마지막에 알려 준다.
# 첫 관리자 만들기, 루트 인증서, 백업은 README.md를 본다.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

origin='' tls='' db_port='' app_port=8000 caddy_http='' plain='' external=''
while (($#)); do
    case $1 in
        --tls) need_value "$@"; tls=$2; shift ;;
        --dir) need_value "$@"; set_root "$2"; shift ;;
        --db-port) need_value "$@"; db_port=$2; shift ;;
        --app-port) need_value "$@"; app_port=$2; shift ;;
        --no-http) caddy_http=off ;;
        --plain-http) plain=1 ;;
        --external-db) external=on ;;
        -h | --help) usage ;;
        -*) usage 1 >&2 ;;
        *) [[ ! $origin ]] || usage 1 >&2; origin=$1 ;;
    esac
    shift
done
[[ $origin ]] || usage 1 >&2
require_root
origin=${origin,,}
if [[ $plain ]]; then
    [[ $origin =~ ^http://[a-z0-9.-]+(:[0-9]+)?$ ]] || die "--plain-http의 주소는 http://192.0.2.10:8443 형식이어야 합니다: $origin"
    [[ ! $tls && ! $caddy_http ]] || die "--plain-http는 인증서를 쓰지 않고 주소의 포트만 엽니다. --tls, --no-http와 함께 쓸 수 없습니다."
    origin=${origin%:80} tls=off
else
    [[ $origin != http://* ]] || die "http 주소는 비밀번호와 로그인 쿠키를 암호화하지 않습니다. https 주소를 쓰거나, 알고 쓰려면 --plain-http를 붙이세요: $origin"
    [[ $origin =~ ^https://[a-z0-9.-]+(:[0-9]+)?$ ]] || die "주소는 https://portal.example.com 형식이어야 합니다: $origin"
    [[ $tls != off ]] || die "--tls에는 메일 주소를 씁니다. 암호화하지 않으려면 http 주소와 --plain-http를 쓰세요."
    origin=${origin%:443}
fi
[[ ! $caddy_http || ! $tls ]] || die "--no-http는 --tls와 함께 쓸 수 없습니다. 공개 인증서를 받으려면 80이나 443이 필요합니다."
[[ ! $external || ! $db_port ]] || die "--db-port는 포털 전용 MariaDB의 포트입니다. --external-db와 함께 쓸 수 없습니다. 이미 있는 MariaDB의 포트는 create-db.sh가 적어 둡니다."
for port in "${db_port:-3307}" "$app_port"; do
    [[ $port =~ ^[1-9][0-9]{3,4}$ && $port -ge 1024 && $port -le 65535 ]] || die "포트는 1024~65535여야 합니다: $port"
done

# shellcheck source=/dev/null
system=$(. /etc/os-release && printf '%s %s' "$ID" "$VERSION_ID")
[[ $system == ubuntu\ * && $(uname -m) == x86_64 && -d /run/systemd/system ]] || die "systemd로 켜진 64비트(x86_64) Ubuntu 서버에만 설치합니다: $system $(uname -m)"
dpkg --compare-versions "${system#ubuntu }" ge 20.04 || die "Ubuntu 20.04 이상이 필요합니다: $system"
[[ $system == 'ubuntu 24.04' ]] || say "주의: 24.04에서만 확인했습니다. 지금은 $system 입니다."
if dpkg --compare-versions "${system#ubuntu }" lt 22.04; then
    say "주의: Ubuntu 20.04는 기본 지원이 끝나 보안 업데이트를 받으려면 Ubuntu Pro가 필요합니다. 24.04로 올리기를 권합니다."
    say "주의: 이 버전의 systemd는 서비스 보호 설정 일부(ProtectProc)와 재시작 간격 늘리기를 지원하지 않아 건너뜁니다."
fi

source_dir=$(cd "$HERE/../.." && pwd -P)
env_file=$ROOT/config/portal.env
if [[ $external && (-f $ROOT/config/my.cnf || -d $ROOT/mysql/data || -e $UNITS/portal-db.service) ]]; then
    die "전에 전용 MariaDB로 설치한 것이 남아 있어 아무것도 바꾸지 않았습니다.
  포털에 데이터가 없으면 지운 뒤 같은 명령을 다시 실행하세요(전용 DB만 지우고 이미 있는 MariaDB는 건드리지 않습니다):
    sudo deploy/ubuntu/uninstall.sh --delete-data$([[ $ROOT == /opt/portal ]] || printf ' --dir %s' "$ROOT")
  데이터가 있으면 먼저 백업하고, 설치한 뒤 복원하세요(README.md의 1번 '이미 있는 MariaDB를 쓸 때')."
fi
for name in "${SERVICES[@]}"; do
    [[ ! -e $UNITS/$name.service ]] || die "서비스가 이미 있습니다: $name. 업데이트는 update.sh, 끝나지 않은 설치는 uninstall.sh(데이터는 남음)를 실행한 뒤 다시 하세요."
done

assert_safe_folder "$ROOT"  # 다른 사용자가 미리 만들어 둔 폴더를 거른다.
if [[ ! -d $ROOT ]]; then
    # 없던 상위 폴더는 서비스 계정이 지나갈 수 있게(755) 만들고, 설치 폴더는 처음부터 잠근다.
    mkdir -p "$(dirname "$ROOT")"
    mkdir -m 700 "$ROOT"
    assert_safe_folder "$ROOT"  # 상위 폴더의 기본 ACL이 새 폴더에 쓰기 권한을 줄 수 있다.
fi
if [[ ! -f $ROOT/$MARKER ]]; then
    [[ ! $(ls -A "$ROOT") ]] || die "포털이 만들지 않은 폴더입니다: $ROOT"
    (umask 077 && say install.sh >"$ROOT/$MARKER")
fi
lock_portal

[[ ! -e $ROOT/$RESTORE_MARKER ]] || die "복원하다 멈춘 데이터가 남아 있어 설치하지 않습니다. $ROOT 폴더의 이름을 바꿔 두고 새로 설치한 뒤 restore.sh로 복원하세요(README.md의 7번). 암호화 키는 $env_file 에 있습니다."
reuse=''
if [[ -f $env_file ]]; then
    reuse=1
    kept=$(env_value "$env_file" DB_EXTERNAL)
    if [[ $external && ! $kept && ! -f $ROOT/config/my.cnf ]]; then
        die "남아 있는 설정에 DB_EXTERNAL이 없습니다. 'DB_EXTERNAL=on' 줄을 더하고 다시 하세요: $env_file"
    elif [[ $external && $kept != on ]]; then
        die "남아 있는 설정은 전용 MariaDB의 것입니다. --external-db 없이 설치하거나, 데이터가 없으면 uninstall.sh --delete-data로 지운 뒤 다시 하세요: $env_file"
    elif [[ ! $external && $kept == on ]]; then
        die "남아 있는 설정은 이미 있는 MariaDB를 씁니다. --external-db를 붙여 다시 하세요: $env_file"
    fi
    if [[ $external ]]; then
        [[ $(env_value "$env_file" DATA_DIR) == "$ROOT/data" ]] || die "다른 폴더에서 옮겨 온 설정입니다. 처음 설치한 폴더를 쓰세요: $env_file"
    # 데이터를 만든 버전과 다르면 mariadb-upgrade가 필요하므로 자동으로 이어서 쓰지 않는다.
    elif [[ $(mariadb_dir) != "$ROOT/tools/mariadb-$(tool_version mariadb)" ]]; then
        die "남아 있는 DB는 MariaDB $(tool_version mariadb)의 것이 아니거나 다른 폴더의 것입니다. 그 DB를 만든 버전의 저장소로 같은 폴더에 설치하세요: $ROOT/config/my.cnf"
    fi
    # 남은 설정을 쓰므로 다른 값을 받으면 조용히 무시하지 않고 멈춘다.
    while read -r name value; do
        kept=$(env_value "$env_file" "$name")
        [[ ! $value || $value == "$kept" ]] || die "남아 있는 설정과 다릅니다: $name=$kept. 같은 값을 주거나 $env_file 을 고친 뒤 다시 하세요. DB_PORT는 바꿀 수 없습니다."
    done <<<"PUBLIC_ORIGIN $origin
CADDY_TLS $tls
CADDY_HTTP $caddy_http
DB_PORT $db_port"
    db_port=$(env_value "$env_file" DB_PORT)
    caddy_http=$(env_value "$env_file" CADDY_HTTP)
    say "남아 있던 설정과 데이터를 씁니다: $env_file"
elif [[ -d $ROOT/mysql/data ]]; then
    die "설정 없이 DB 폴더만 있습니다: $ROOT/mysql/data. 처음 설치하다 멈춘 것이면 uninstall.sh --delete-data로 지운 뒤 다시 하세요."
fi
if [[ $external ]]; then
    use_external_db
    if [[ ! $reuse ]]; then
        # 이 파일의 비밀번호와 주소를 root가 쓰므로 root만 고칠 수 있는 것만 받는다.
        [[ -f $DB_ACCOUNT && ! -L $DB_ACCOUNT ]] || die "DB 계정이 없습니다. 먼저 실행하세요: sudo deploy/ubuntu/create-db.sh"
        [[ $(stat -c '%u %a' "$DB_ACCOUNT") == '0 600' ]] || die "root만 읽고 쓸 수 있는 파일(600)이어야 합니다: $DB_ACCOUNT"
        DB_ENV=$DB_ACCOUNT
    fi
    assert_external_db
    while IFS= read -r line; do say "주의: 이미 있는 MariaDB의 $line"; done < <(external_db_settings 주의)
    name=$(database_name)
    if [[ ! $reuse ]]; then
        # 테이블이 있으면 만들지 않고 이어서 쓴다. 앱은 시작할 때 빠진 것만 만든다.
        tables=$(count_tables "$name")
        if ((tables)); then
            revision=$(database mariadb -N -B -e 'SELECT version_num FROM alembic_version' "$name" 2>/dev/null) || revision=''
            [[ $revision ]] || die "데이터베이스 $name 에 포털이 만들었다고 볼 수 없는 테이블이 있습니다(alembic_version 기록 없음). 아무것도 바꾸지 않았습니다."
            say "데이터베이스 $name 에 테이블이 이미 있어 새로 만들지 않고 이어서 씁니다. 데이터는 그대로입니다."
            say "주의: 암호화 키를 새로 만들므로 전에 저장한 GitHub 토큰과 ModelDock 키는 다시 등록해야 합니다."
            say "주의: 전에 올린 파일은 $ROOT/data 에 없으면 내려받을 수 없습니다. 설치 뒤 cli.sh verify-files로 확인하세요."
        fi
    fi
fi
db_port=${db_port:-3307}
origin_port=443
[[ ! $plain ]] || origin_port=80
[[ ! $origin =~ :([0-9]+)$ ]] || origin_port=${BASH_REMATCH[1]}
ports=("$app_port" "$origin_port")
[[ $external ]] || ports+=("$db_port")
[[ $caddy_http == off || $plain ]] || ports+=(80)
for port in "${ports[@]}"; do
    [[ ! $(ss -Hltn "sport = :$port") ]] || die "다른 프로그램이 $port 포트를 쓰고 있습니다. 확인: sudo ss -ltnp 'sport = :$port'"
done

on_exit() {
    local status=$? name registered=''
    ((status)) || return 0
    for name in "${SERVICES[@]}"; do [[ ! -e $UNITS/$name.service ]] || registered=1; done
    {
        printf '\n설치하지 못했습니다. 원인을 고친 뒤 다음을 실행하세요.\n'
        if [[ $registered ]]; then
            say '  1. uninstall.sh (데이터와 설정은 남습니다)  2. 같은 install.sh 명령'
        elif [[ -d $ROOT/mysql/data && ! -f $env_file ]]; then
            say '  1. uninstall.sh --delete-data (아직 데이터가 없습니다)  2. 같은 install.sh 명령'
        else
            say '  같은 install.sh 명령'
        fi
        [[ ! $reuse ]] || say '남겨 둔 DB와 파일은 그대로 있습니다. --delete-data를 쓰면 모두 지워지므로 쓰지 마세요.'
    } >&2
}
trap on_exit EXIT

# libatomic1은 Node.js가, libncursesw6은 mariadb 명령이 쓴다.
missing=()
packages=(curl ca-certificates libatomic1)
[[ $external ]] || packages+=(libncursesw6)
for package in "${packages[@]}"; do
    [[ $(dpkg-query -W -f '${Status}' "$package" 2>/dev/null) == *'ok installed' ]] || missing+=("$package")
done
if ((${#missing[@]})); then
    say "Ubuntu 패키지 설치: ${missing[*]}"
    apt-get update -q
    # 서버의 다른 서비스를 다시 시작하지 않게 한다.
    DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 apt-get install -y -q --no-install-recommends "${missing[@]}"
fi

ensure_accounts
for name in "${SERVICES[@]}"; do
    # 있던 폴더의 권한은 다른 용도가 있을 수 있어 바꾸지 않는다.
    runuser -u "$name" -- test -x "$(dirname "$ROOT")" ||
        die "서비스 계정이 상위 폴더를 지나갈 수 없습니다. 다른 사용자에게 실행 권한(x)이 없는 폴더를 찾아 chmod o+x로 주거나 다른 위치에 설치하세요. 확인: namei -m $ROOT"
done
# 남은 프로그램은 믿지 않고 모두 새로 받는다.
remove_programs
mkdir -p "$ROOT"/{config,tools,build,data,caddy}
[[ $external ]] || mkdir -p "$ROOT/mysql"
set_permissions
build_app "$source_dir"
[[ $external ]] || mariadb=$(install_tool mariadb)
install_tool caddy >/dev/null
lock_programs

if [[ ! $reuse && ! $external ]]; then
    db_password=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
    root_password=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
    write_file "$ROOT/config/my.cnf" root:portal-db 640 <<CONF
[mariadbd]
basedir=$mariadb
datadir=$ROOT/mysql/data
socket=$ROOT/mysql/mariadb.sock
# 이 서버에서만 접속할 수 있다.
bind-address=127.0.0.1
port=$db_port
character-set-server=utf8mb4
collation-server=utf8mb4_uca1400_as_ci
CONF
    as_db=(runuser -u portal-db -- env "HOME=$ROOT/mysql")
    "${as_db[@]}" "$mariadb/scripts/mariadb-install-db" --defaults-file="$ROOT/config/my.cnf" --basedir="$mariadb" \
        --auth-root-authentication-method=normal --skip-test-db >/dev/null
    # 비밀번호는 표준 입력으로만 넘긴다. bootstrap은 접속을 받지 않아 빈 비밀번호의 root에 접속할 수 있는 순간이 없다.
    # bootstrap은 한 줄에 문장 하나를 읽는다.
    printf '%s\n' 'FLUSH PRIVILEGES;' \
        "DELETE FROM mysql.global_priv WHERE User IN ('', 'root') AND Host <> 'localhost';" \
        'DROP DATABASE IF EXISTS test;' \
        "DELETE FROM mysql.db WHERE Db LIKE 'test%';" \
        'FLUSH PRIVILEGES;' \
        "ALTER USER 'root'@'localhost' IDENTIFIED BY '$root_password';" \
        'CREATE DATABASE portal CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_as_ci;' \
        "CREATE USER 'portal'@'localhost' IDENTIFIED BY '$db_password';" \
        "GRANT ALL PRIVILEGES ON portal.* TO 'portal'@'localhost';" |
        "${as_db[@]}" "$mariadb/bin/mariadbd" --defaults-file="$ROOT/config/my.cnf" --bootstrap || die 'DB 계정을 만들지 못했습니다.'
    write_file "$ROOT/config/db-root.txt" root:root 600 <<<"$root_password"
elif [[ ! $reuse ]]; then
    db_port=$(env_value "$DB_ACCOUNT" DB_PORT)
    db_password=$(env_value "$DB_ACCOUNT" DB_PASSWORD)
fi
if [[ ! $reuse ]]; then
    encryption_key=$(head -c 32 /dev/urandom | base64 -w 0 | tr '+/' '-_')
    declare -A values=(
        [PUBLIC_ORIGIN]=$origin [ENCRYPTION_KEYS]=$encryption_key [CADDY_TLS]=${tls:-internal} [CADDY_HTTP]=${caddy_http:-on} [DATA_DIR]=$ROOT/data
        [DB_HOST]=127.0.0.1 [DB_PORT]=$db_port [DB_NAME]=portal [DB_USER]=portal [DB_PASSWORD]=$db_password
        [DB_EXTERNAL]=${external:-off}
    )
    fill_env_example "$source_dir/.env.example" | write_file "$env_file" root:portal-app 640
fi
DB_ENV=''
load_config
check_app_config app.new
mv "$ROOT/app.new" "$ROOT/app"
# 계정을 다시 만들었으면 남은 데이터의 주인 번호가 다를 수 있다.
chown -Rh portal-app:portal-app "$ROOT/data"
[[ $external ]] || chown -Rh portal-db:portal-db "$ROOT/mysql"
chown -Rh portal-caddy:portal-caddy "$ROOT/caddy"
write_service_config "$source_dir" "$app_port"
set_permissions
set_firewall
systemctl enable -q "${SERVICES[@]}"
start_database
systemctl start portal-app
wait_app "$app_port"
systemctl start portal-caddy
wait_caddy

say "설치했습니다: $ORIGIN"
[[ $TLS != off ]] || say "주의: http라 비밀번호, 로그인 쿠키, 토큰이 암호화되지 않고 전송됩니다."
say "$env_file 의 ENCRYPTION_KEYS를 백업과 다른 안전한 곳에 따로 보관하세요."
if [[ -f $UNITS/$BACKUP_TIMER ]] && ! systemctl is-enabled -q "$BACKUP_TIMER"; then
    say "주의: 예약 백업이 꺼져 있습니다. 다시 하려면: sudo systemctl enable --now $BACKUP_TIMER"
fi
[[ $TLS != internal ]] || say "접속할 기기에 설치할 루트 인증서: $ROOT/caddy/pki/authorities/local/root.crt"
