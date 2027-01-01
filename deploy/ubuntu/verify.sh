#!/usr/bin/env bash
# 설치한 포털의 서비스, 계정, 권한, 방화벽, 재시작을 확인하고 결과를 파일로 남긴다.
#   sudo /opt/portal/app/deploy/ubuntu/verify.sh [--test-restart] [--result 파일] [--dir /opt/portal]
# 읽기만 하며 아무것도 바꾸지 않는다. --test-restart를 붙일 때만 서비스의 프로세스를 하나씩 강제로 끝내고, 앱을 멈췄다 켠다.
# 그동안 포털이 1~2분쯤 끊긴다. 비밀 값은 화면과 파일에 쓰지 않는다. 실패가 있으면 1로 끝난다.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

test_restart='' result=''
while (($#)); do
    case $1 in
        --test-restart) test_restart=1 ;;
        --result) need_value "$@"; result=$2; shift ;;
        --dir) need_value "$@"; set_root "$2"; shift ;;
        -h | --help) usage ;;
        *) usage 1 >&2 ;;
    esac
    shift
done
require_root
assert_portal
load_config
set_curl_args
env_file=$ROOT/config/portal.env
app_port=$(<"$ROOT/config/app-port.txt")
db_port=$(env_value "$env_file" DB_PORT)
# shellcheck disable=SC2031
result=$(cd "$CALLER_DIR" && realpath -m -- "${result:-${HOME:-/root}/portal-verify-$(date +%Y%m%d-%H%M%S).txt}")
(umask 077 && : >"$result")
declare -A count=([통과]=0 [실패]=0 [사람]=0)

line() { printf '%s\n' "$*" | tee -a "$result"; }
report() {
    count[$1]=$((count[$1] + 1))
    line "[$1] $2"
}
check() {
    # check 설명 함수 인자... 함수는 문제를 한 줄씩 출력한다. 확인하지 못한 것(0이 아닌 종료 코드)도 실패로 적는다.
    local text=$1 problems status=0
    shift
    problems=$("$@" 2>&1) || status=$?
    if ((status)) && [[ ! $problems ]]; then problems="확인하지 못했습니다(종료 코드 $status)"; fi
    if [[ $problems ]]; then report 실패 "$text - ${problems//$'\n'/ / }"; else report 통과 "$text"; fi
}

# --- 읽기 ---

unit() { systemctl show -p "$2" --value "$1"; }
CGROUP=/sys/fs/cgroup
[[ -f $CGROUP/cgroup.controllers ]] || CGROUP+=/systemd  # Ubuntu 20.04의 기본(cgroup v1, 섞인 방식)

pids() {
    local group
    group=$(unit "$1" ControlGroup)
    [[ ! $group ]] || cat "$CGROUP$group/cgroup.procs"  # 실행 중이 아니면 비어 있다.
}

listening() {
    # 서비스가 듣는 TCP 주소:포트
    local id
    for id in $(pids "$1"); do ss -Hltnp | awk -v id="pid=$id," 'index($0, id) { print $4 }'; done | sort -u
}

healthy() {
    curl -fsS --noproxy '*' -m 5 -o /dev/null "http://127.0.0.1:$app_port/api/health" 2>/dev/null &&
        curl "${CURL_ARGS[@]}" -o /dev/null "$ORIGIN/api/health" 2>/dev/null
}

# --- 확인 ---

service_running() {
    local state
    state=$(unit "$1" ActiveState)/$(unit "$1" SubState)
    [[ $state == active/running ]] || echo "상태: $state"
    [[ $(systemctl is-enabled "$1" 2>&1) == enabled ]] || echo "자동 시작: $(systemctl is-enabled "$1" 2>&1)"
}

schema_current() {
    local files wanted found
    files=("$ROOT"/app/backend/migrations/versions/[0-9]*.py)
    wanted=$(basename "${files[-1]}")
    wanted=${wanted%%_*}
    found=$(database mariadb -N -B -e 'SELECT version_num FROM alembic_version' "$(env_value "$env_file" DB_NAME)")
    [[ $found == "$wanted" ]] || echo "DB $found, 앱 $wanted"
}

account_file() {
    # create-db.sh가 만든 파일. 설치한 뒤에 지웠으면 볼 것이 없다.
    [[ ! -e $DB_ACCOUNT ]] || [[ $(stat -c '%u %a %F' "$DB_ACCOUNT") == '0 600 regular file' ]] || echo "$DB_ACCOUNT: $(stat -c '%U %a %F' "$DB_ACCOUNT")"
}

health() { healthy || echo "응답하지 않습니다. 로그: journalctl -u portal-app -u portal-caddy"; }

security_headers() {
    local headers
    headers=$(curl "${CURL_ARGS[@]}" -D - -o /dev/null "$ORIGIN/" | tr -d '\r')
    if [[ $TLS == off ]]; then
        ! grep -i '^strict-transport-security:' <<<"$headers" || echo "http인데 HSTS가 있습니다"
    elif [[ $HSTS != 0 ]]; then
        grep -qix "strict-transport-security: max-age=$HSTS" <<<"$headers" || echo "HSTS가 없습니다"
    fi
    grep -qi "^content-security-policy: default-src 'self'" <<<"$headers" || echo "CSP가 없습니다"
}

process_account() {
    # 모든 프로세스의 실제 UID와 특권을 본다. Caddy만 1024보다 낮은 포트를 여는 권한(0x400)이 있다.
    local name=$1 uid shell id status caps=0 ids
    uid=$(id -u "$name")
    shell=$(getent passwd "$name" | cut -d: -f7)
    [[ $shell == /usr/sbin/nologin && $uid != 0 ]] || echo "로그인할 수 있는 계정: $shell"
    [[ $(passwd -S "$name" | cut -d' ' -f2) == L* ]] || echo "비밀번호가 있는 계정"
    [[ $(id -Gn "$name" | tr ' ' '\n' | sort | xargs) == "$(printf '%s\n' "$name" "$GROUP" | sort | xargs)" ]] || echo "그룹: $(id -Gn "$name")"
    [[ $name != portal-caddy ]] || caps=400
    ids=$(pids "$name")
    [[ $ids ]] || echo "프로세스가 없습니다"
    for id in $ids; do
        status=$(</proc/"$id"/status)
        [[ $status =~ Uid:[[:space:]]+([0-9]+)[[:space:]]+([0-9]+)[[:space:]]+([0-9]+)[[:space:]]+([0-9]+) ]]
        [[ "${BASH_REMATCH[*]:1}" == "$uid $uid $uid $uid" ]] || echo "프로세스 $id 의 계정이 다릅니다"
        [[ $status =~ CapEff:[[:space:]]+0*([0-9a-f]+) && ${BASH_REMATCH[1]} == "$caps" ]] || echo "프로세스 $id 의 특권: ${BASH_REMATCH[1]}"
        [[ $status =~ CapBnd:[[:space:]]+0*([0-9a-f]+) && ${BASH_REMATCH[1]} == "$caps" ]] || echo "프로세스 $id 가 얻을 수 있는 특권: ${BASH_REMATCH[1]}"
        [[ $status =~ NoNewPrivs:[[:space:]]+1 ]] || echo "프로세스 $id 가 특권을 얻을 수 있습니다"
    done
}

group_members() {
    local members
    members=$(getent group "$GROUP" | cut -d: -f4 | tr ',' '\n' | sort | xargs)
    [[ $members == "$(printf '%s\n' "${SERVICES[@]}" | sort | xargs)" ]] || echo "$GROUP 그룹: $members"
}

permissions() {
    local path owner mode found
    while read -r path owner mode; do
        found=$(stat -c '%U:%G %a %F' "$ROOT/$path")
        [[ $found == "$owner $mode "* && $found != *'symbolic link' ]] || echo "$path: $found (맞는 값: $owner $mode)"
        # ls가 권한 뒤에 +를 붙이면 따로 준 권한(ACL)이 있다.
        [[ $(ls -ld "$ROOT/$path") != ??????????+* ]] || echo "$path: 따로 준 권한(ACL)이 있습니다"
    done < <(printf '%s\n' "${PERMISSIONS[@]}")
}

secret_readers() {
    # 권한 표가 아니라 계정마다 실제로 읽어 본다.
    local user
    for user in "${SERVICES[@]}" nobody; do
        if runuser -u "$user" -- test -r "$env_file"; then
            [[ $user == portal-app ]] || echo "$user 가 portal.env를 읽을 수 있습니다"
        else
            [[ $user != portal-app ]] || echo "앱이 portal.env를 읽지 못합니다"
        fi
        ! runuser -u "$user" -- test -r "$ROOT/config/db-root.txt" || echo "$user 가 db-root.txt를 읽을 수 있습니다"
    done
}

programs_locked() {
    # 프로그램, 설정, 서비스 파일은 root만 고칠 수 있다.
    local name
    find "$ROOT/app" "$ROOT/tools" "$ROOT/config" ! -type l \( ! -user root -o -perm /022 \) -print | head -n 3
    # shellcheck disable=SC2010,SC2012  # 권한 표시만 본다.
    ls -lAR "$ROOT/app" "$ROOT/tools" "$ROOT/config" | grep -E '^[-dl][-rwxsStT]{9}\+' | head -n 3 || true
    for name in "${SERVICES[@]}"; do [[ $(stat -c '%u %a' "$UNITS/$name.service") == '0 644' ]] || echo "$UNITS/$name.service: $(stat -c '%U %a' "$UNITS/$name.service")"; done
}

listen_addresses() {
    local found wanted
    if [[ ! $EXTERNAL_DB ]]; then
        found=$(listening portal-db | xargs)
        [[ $found == "127.0.0.1:$db_port" ]] || echo "portal-db가 듣는 주소: $found"
    fi
    found=$(listening portal-app | xargs)
    [[ $found == "127.0.0.1:$app_port" ]] || echo "portal-app이 듣는 주소: $found"
    found=$(listening portal-caddy | sed 's/.*://' | sort -nu | xargs)
    wanted=$(tr ',' '\n' <<<"$CADDY_PORTS" | sort -n | xargs)
    [[ $found == "$wanted" ]] || echo "portal-caddy가 듣는 포트: $found"
}

firewall() {
    local status rules ports port
    status=$(ufw status verbose)
    [[ $status == *'Default: deny (incoming)'* || $status == *'Default: reject (incoming)'* ]] || echo "들어오는 연결을 기본으로 막지 않습니다"
    ports=$(sed -n 's/^ports=//p' /etc/ufw/applications.d/programportal)
    [[ $ports == "$CADDY_PORTS/tcp" ]] || echo "$UFW_PROFILE 의 포트: $ports"
    rules=$(ufw status | awk '/ALLOW|LIMIT/')
    grep -qE "^$UFW_PROFILE +ALLOW" <<<"$rules" || echo "$UFW_PROFILE 허용 규칙이 없습니다"
    local inside_ports=("$app_port")
    [[ $EXTERNAL_DB ]] || inside_ports+=("$db_port")  # 이미 있는 MariaDB의 방화벽은 다른 프로그램 때문에 열려 있을 수 있다.
    for port in "${inside_ports[@]}"; do ! grep -E "^([^ ]*,)?$port([,/ ])" <<<"$rules" || echo "앱이나 DB의 포트를 여는 규칙"; done
}

restart_policy() {
    local found wanted=on-failure/5s/0 version
    found=$(unit "$1" Restart)/$(unit "$1" RestartUSec)
    version=$(systemctl --version | awk 'NR == 1 { print $2 }')
    # 재시작 간격 늘리기는 systemd 254부터 있다. 그 전에는 서비스 파일의 두 줄이 무시된다.
    if ((version >= 254)); then
        found+=/$(unit "$1" RestartSteps)/$(unit "$1" RestartMaxDelayUSec)
        wanted=on-failure/5s/2/1min/0
    fi
    found+=/$(unit "$1" StartLimitIntervalUSec)
    [[ $found == "$wanted" ]] || echo "재시작 설정: $found"
}

started_at_boot() {
    # 부팅한 뒤 10분 안에 시작했고 그 전에 설치했으면 서버를 켤 때 시작한 것으로 본다.
    local name booted started now
    booted=$(systemctl show -p UserspaceTimestampMonotonic --value)
    for name in "${SERVICES[@]}"; do
        started=$(unit "$name" ExecMainStartTimestampMonotonic)
        ((started > booted && started - booted < 600 * 1000000)) || return 1
    done
    read -r now _ </proc/uptime
    (($(stat -c %Y "$ROOT/config/app-port.txt") < $(date +%s) - ${now%.*} + booted / 1000000))
}

# --- 강제 종료와 중지 (--test-restart) ---

kill_and_wait() {
    # 포트를 듣는 프로세스를 강제로 끝내고 회복을 기다린다.
    local name=$1 port=$2 before id start=$SECONDS
    before=$(unit "$name" MainPID)
    id=$(ss -Hltnp "sport = :$port" | grep -oE 'pid=[0-9]+' | head -n 1 | cut -d= -f2)
    if ! pids "$name" | grep -qx "$id"; then
        echo "$port 포트를 듣는 프로세스가 $name 의 것이 아니라 끝내지 않았습니다"
        return
    fi
    kill -KILL "$id"
    while ((SECONDS - start < 150)); do
        sleep 1
        if [[ $(unit "$name" SubState) == running && $(unit "$name" MainPID) != "$before" ]] && healthy; then
            echo "       $name 회복: $((SECONDS - start))초" >>"$result"
            return
        fi
    done
    echo "150초 안에 다시 시작하지 않았습니다. sudo systemctl start $name 으로 켜고 journalctl -u $name 을 보세요"
}

graceful_stop() {
    # 본문을 반만 보낸 요청이 처리 중일 때 서비스를 멈춘다. 나머지를 보내면 응답이 끝까지 와야 한다.
    # 본문이 형식에 맞지 않아 422로 끝나므로 로그인을 시도하지 않고 횟수로도 세지 않는다.
    local answer='' start=$SECONDS connection
    exec {connection}<>"/dev/tcp/127.0.0.1/$app_port"
    printf 'POST /api/auth/login HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: %s\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{' "$ORIGIN" >&"$connection"
    sleep 1
    systemctl stop --no-block portal-app
    sleep 3
    [[ $(unit portal-app ActiveState) == deactivating ]] || echo "처리 중인 요청을 기다리지 않고 끝났습니다"
    { printf '}' >&"$connection"; } 2>/dev/null || true
    IFS= read -r -t 20 answer <&"$connection" || true
    exec {connection}>&-
    [[ $answer == 'HTTP/1.1 422 '* ]] || echo "처리 중이던 요청의 응답이 오지 않았습니다"
    while [[ $(unit portal-app ActiveState) == deactivating ]] && ((SECONDS - start < 40)); do sleep 0.5; done
    [[ $(unit portal-app ActiveState)/$(unit portal-app Result) == inactive/success ]] || echo "정상으로 끝나지 않았습니다: $(unit portal-app ActiveState), $(unit portal-app Result)"
    echo "       portal-app 중지: $((SECONDS - start - 1))초(요청을 붙잡은 3초 포함)" >>"$result"
    systemctl start portal-app
    wait_app "$app_port"
}

line "포털 설치 확인  $(date '+%Y-%m-%d %H:%M:%S %Z')"
# shellcheck source=/dev/null
line "$(. /etc/os-release && printf '%s' "$PRETTY_NAME"), 앱 $(<"$ROOT/app/version.txt"), $ORIGIN"

line $'\n1. 서비스 '"${#SERVICES[@]}"'개가 시작한다'
for name in "${SERVICES[@]}"; do check "$name 실행 중, 자동 시작" service_running "$name"; done
if [[ $EXTERNAL_DB ]]; then
    check "이미 있는 MariaDB(127.0.0.1:$db_port)에 포털의 계정으로 접속되고 설정이 맞음" external_db_settings 오류
    while IFS= read -r warning; do report 사람 "이미 있는 MariaDB: $warning"; done < <(external_db_settings 주의)
fi
check 'DB 스키마가 설치된 앱의 마지막 버전' schema_current
if [[ $TLS == off ]]; then
    check '/api/health 200 (앱, HTTP)' health
    check '화면에 CSP가 있고 HSTS가 없음' security_headers
    line '       주의: CADDY_TLS=off라 비밀번호, 로그인 쿠키, 토큰이 암호화되지 않고 전송됩니다.'
else
    check '/api/health 200 (앱, HTTPS)' health
    check '화면에 HSTS와 CSP' security_headers
fi

line $'\n2. 전용 저권한 계정으로 실행하고 portal.env는 root와 앱만 읽는다'
for name in "${SERVICES[@]}"; do check "$name 의 모든 프로세스가 로그인할 수 없는 전용 계정이고 특권이 없음" process_account "$name"; done
check "$GROUP 그룹에 서비스 계정만 있음" group_members
check 'portal.env는 앱만, db-root.txt는 어느 계정도 읽지 못함(root 제외)' secret_readers
[[ ! $EXTERNAL_DB ]] || check "$DB_ACCOUNT 는 root만 읽음" account_file
check '설정, 데이터, 프로그램 폴더의 주인과 권한' permissions
check '프로그램과 설정은 root만 고칠 수 있음' programs_locked

line $'\n3. 밖에는 '"$CADDY_PORTS"$' 포트만 열고 다른 기기는 실제 IP로 센다'
inside="앱($app_port)" closed=$app_port
[[ $EXTERNAL_DB ]] || inside="앱($app_port), DB($db_port)" closed="$app_port, $db_port"
check "${inside}: 127.0.0.1에서만 들음. Caddy는 $CADDY_PORTS 에서만 들음" listen_addresses
if ufw_active; then
    check "방화벽 ufw가 켜져 있고 $CADDY_PORTS 를 열었으며 $inside 의 포트는 열지 않음" firewall
else
    report 사람 '방화벽 ufw가 꺼져 있거나 없음: 서버 앞의 방화벽이 없으면 README.md의 2번대로 켠다'
fi
report 사람 '다른 기기의 실제 IP: 아래 가'

line $'\n4. 죽거나 서버를 다시 켜면 다시 시작하고, 중지할 때 처리 중인 요청을 끝낸다'
for name in "${SERVICES[@]}"; do check "$name 의 재시작 설정: 비정상 종료면 5초 뒤, 되풀이되면 1분까지 늘려 계속" restart_policy "$name"; done
if started_at_boot; then
    report 통과 '서버를 켠 뒤 서비스가 모두 시작됨'
else
    report 사람 '서버를 켤 때 자동 시작: 아래 나'
fi
if [[ $test_restart ]]; then
    # 이미 있는 MariaDB는 다른 프로그램도 쓰므로 끝내지 않는다.
    [[ $EXTERNAL_DB ]] || check 'portal-db를 강제로 끝내면 다시 시작' kill_and_wait portal-db "$db_port"
    check 'portal-app을 강제로 끝내면 다시 시작' kill_and_wait portal-app "$app_port"
    check 'portal-caddy를 강제로 끝내면 다시 시작' kill_and_wait portal-caddy "$ORIGIN_PORT"
    check 'portal-app을 멈추면 처리 중인 요청을 끝낸 뒤 정상 종료' graceful_stop
else
    report 사람 '강제 종료 뒤 재시작과 중지: 아래 다'
fi

line "
사람이 할 일
가. 실제 IP: 휴대폰 등 기기 A에서 없는 이메일로 틀린 로그인을 6번 해 횟수 제한 안내가 나오게 한다. 바로 기기 B에서 같은
    이메일로 로그인한다. B에 횟수 제한이 아니라 이메일이나 비밀번호가 틀렸다는 안내가 나오면 통과다. A와 B가 공유기 하나를 거쳐 서버에
    오면 IP가 같아 구분되지 않으므로 서버와 같은 네트워크에서 한다. 기기 B에서 서버의 $closed 포트에 접속되지 않는지도 본다.
      Windows PowerShell: Test-NetConnection 서버IP -Port $app_port -InformationLevel Quiet   (False여야 한다)
나. 재부팅: sudo reboot를 하고 로그인하지 않은 채 다른 기기에서 접속되는지 본다. 그 뒤 이 스크립트를 옵션 없이 다시 실행한다.
다. 재시작: 쓰는 사람이 없을 때 이 스크립트에 --test-restart를 붙여 실행한다. 포털이 1~2분쯤 끊긴다.
결과: 가 [      ]  나 [      ]  다 [      ]   확인한 사람과 날짜 [                    ]

통과 ${count[통과]}, 실패 ${count[실패]}, 사람이 확인 ${count[사람]}"
say "결과 파일: $result"
((count[실패] == 0))
