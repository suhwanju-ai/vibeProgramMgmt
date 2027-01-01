#!/usr/bin/env bash
# 개발과 시험용 MariaDB. 전용 인스턴스를 127.0.0.1:3399에 띄운다. 운영에 쓰지 않는다.
#   deploy/dev-db.sh start [--mariadb-dir 폴더]    (처음이면 만든다)
#   deploy/dev-db.sh stop
#   deploy/dev-db.sh delete    (데이터가 모두 지워진다)
# sudo 없이 실행한다. 컴퓨터에 설치된 MariaDB의 프로그램, 서비스, 데이터는 쓰지 않는다.
# 프로그램은 운영과 같은 버전을 받아 ~/.cache/program-portal에 두고 여러 저장소가 함께 쓴다.
# --mariadb-dir: 받지 않고 이 폴더의 프로그램(bin/mariadbd)을 쓴다. 데이터를 처음 만들 때 정해진다.
# 데이터는 저장소의 .dev-db에 있다.
source "$(dirname "${BASH_SOURCE[0]}")/../scripts/common.sh"

action='' mariadb=''
while (($#)); do
    case $1 in
        start | stop | delete) [[ ! $action ]] || usage 1 >&2; action=$1 ;;
        --mariadb-dir) [[ ${2-} ]] || usage 1 >&2; mariadb=$(realpath -- "$2"); shift ;;
        -h | --help) usage ;;
        *) usage 1 >&2 ;;
    esac
    shift
done
[[ $action ]] || usage 1 >&2
require_user

folder=$REPO/.dev-db
config=$folder/my.cnf
log=$folder/error.log
port=3399
# 개발용이라 비밀이 아니다. backend/tests/conftest.py와 frontend/e2e/server.py의 기본값과 같아야 한다.
root_password=portal-dev-root
portal_password=portal-dev

server_pid() {
    # 이 저장소의 DB 프로세스. PID는 다시 쓰일 수 있으므로 실행 인자의 설정 파일까지 맞아야 한다.
    local pid arguments
    [[ -f $folder/server.pid ]] || return 0
    pid=$(<"$folder/server.pid")
    [[ $pid =~ ^[0-9]+$ && -r /proc/$pid/cmdline ]] || return 0
    mapfile -d '' -t arguments <"/proc/$pid/cmdline" 2>/dev/null || return 0
    [[ ${arguments[0]-} != */mariadbd || ${arguments[1]-} != "--defaults-file=$config" ]] || printf '%s' "$pid"
}

ready() {
    # 준비되기 전의 접속 오류는 화면에 보이지 않게 한다.
    MYSQL_PWD=$root_password "$mariadb/bin/mariadb-admin" --no-defaults --protocol=tcp --skip-ssl-verify-server-cert \
        -h 127.0.0.1 -P "$port" -u root ping >/dev/null 2>&1
}

download() {
    # 운영과 같은 방식으로 받아 SHA-256을 확인하고 그 폴더를 출력한다. 이미 받았으면 그대로 쓴다.
    # common.sh가 PATH 등을 바꾸므로 서브셸에서만 읽는다.
    local cache=${XDG_CACHE_HOME:-$HOME/.cache}/program-portal
    (
        # shellcheck source=/dev/null
        source "$REPO/deploy/ubuntu/common.sh"
        ROOT=$cache
        mkdir -p "$ROOT/tools"
        install_tool mariadb
    )
}

create() {
    [[ ! -e $folder ]] || die "만들다 만 폴더가 있습니다. delete를 먼저 실행하세요: $folder"
    if [[ ! $mariadb ]]; then
        [[ $(uname -m) == x86_64 ]] || die "x86_64가 아니면 프로그램을 받을 수 없습니다. --mariadb-dir로 폴더를 알려 주세요."
        mariadb=$(download)
    fi
    [[ -x $mariadb/bin/mariadbd ]] || die "MariaDB 프로그램이 없습니다: $mariadb/bin/mariadbd"
    local missing
    missing=$(ldd "$mariadb/bin/mariadbd" "$mariadb/bin/mariadb-admin" | awk '/not found/ { print $1 }' | sort -u | xargs)
    [[ ! $missing ]] || die "MariaDB에 필요한 라이브러리가 없습니다: $missing"
    mkdir -m 700 "$folder"
    # 소켓은 datadir 안에 짧은 이름으로 만든다. 전체 경로가 길면 서버가 시작되지 않는다.
    cat >"$folder/new.cnf" <<CONF
[mariadbd]
basedir=$mariadb
datadir=$folder/data
socket=dev.sock
# 이 컴퓨터에서만 접속할 수 있다.
bind-address=127.0.0.1
port=$port
character-set-server=utf8mb4
collation-server=utf8mb4_uca1400_as_ci
CONF
    "$mariadb/scripts/mariadb-install-db" --defaults-file="$folder/new.cnf" --basedir="$mariadb" \
        --auth-root-authentication-method=normal --skip-test-db >"$log" 2>&1 || die "DB를 만들지 못했습니다. 로그: $log"
    # bootstrap은 접속을 받지 않아 빈 비밀번호의 root에 접속할 수 있는 순간이 없다. 한 줄에 문장 하나를 읽는다.
    printf '%s\n' 'FLUSH PRIVILEGES;' \
        "DELETE FROM mysql.global_priv WHERE User IN ('', 'root') AND Host <> 'localhost';" \
        "DELETE FROM mysql.db WHERE Db LIKE 'test%';" \
        'FLUSH PRIVILEGES;' \
        "ALTER USER 'root'@'localhost' IDENTIFIED BY '$root_password';" \
        'CREATE DATABASE portal CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_as_ci;' \
        "CREATE USER 'portal'@'localhost' IDENTIFIED BY '$portal_password';" \
        "GRANT ALL PRIVILEGES ON portal.* TO 'portal'@'localhost';" |
        "$mariadb/bin/mariadbd" --defaults-file="$folder/new.cnf" --bootstrap >>"$log" 2>&1 || die "DB 계정을 만들지 못했습니다. 로그: $log"
    mv "$folder/new.cnf" "$config"  # 끝까지 만들었다는 표시
}

pid=$(server_pid)
if [[ $action == start ]]; then
    if [[ $pid ]]; then
        say "이미 실행 중입니다. PID $pid"
        exit 0
    fi
    ! port_used "$port" || die "다른 프로그램이 $port 포트를 쓰고 있습니다. 확인: ss -ltnp 'sport = :$port'"
    [[ -f $config ]] || create
    mariadb=$(sed -n 's/^basedir=//p' "$config")
    if [[ ! -x $mariadb/bin/mariadbd ]]; then
        # ~/.cache를 비웠으면 같은 버전을 다시 받는다. 버전이 바뀌었으면 데이터를 다시 만들어야 한다.
        [[ $mariadb == "${XDG_CACHE_HOME:-$HOME/.cache}/program-portal/"* && $(download) == "$mariadb" ]] ||
            die "이 DB를 만든 MariaDB 프로그램이 없습니다: $mariadb. delete로 지우고 다시 시작하세요."
    fi
    # 터미널을 닫아도 꺼지지 않게 따로 떼어 실행한다.
    setsid "$mariadb/bin/mariadbd" --defaults-file="$config" </dev/null >>"$log" 2>&1 &
    pid=$!
    printf '%s\n' "$pid" >"$folder/server.pid"
    deadline=$((SECONDS + 60))
    until ready; do
        if ! kill -0 "$pid" 2>/dev/null || ((SECONDS >= deadline)); then die "시작하지 못했습니다. 로그: $log"; fi
        sleep 0.3
    done
    say "시작했습니다. 127.0.0.1:$port, PID $pid"
    exit 0
fi

# 데이터를 쓰고 있는 서버가 있으면 지우지 않는다.
if [[ ! $pid ]] && port_used "$port"; then
    die "$port 포트를 쓰는 프로그램이 있지만 이 저장소의 DB가 아닙니다. 직접 확인해 멈춘 뒤 다시 실행하세요: ss -ltnp 'sport = :$port'"
fi
if [[ $pid ]]; then
    kill -TERM "$pid"  # MariaDB는 SIGTERM을 받으면 쓰던 것을 마치고 끝난다.
    deadline=$((SECONDS + 30))
    while [[ $(server_pid) ]]; do
        ((SECONDS < deadline)) || kill -KILL "$pid" 2>/dev/null || true
        sleep 0.2
    done
    say '중지했습니다.'
elif [[ $action == stop ]]; then
    say '실행 중이 아닙니다.'
fi
rm -f "$folder/server.pid"
if [[ $action == delete && -d $folder ]]; then
    rm -rf "${REPO:?}/.dev-db"
    say "삭제했습니다: $folder"
fi
