#!/usr/bin/env bash
# 개발 환경을 준비하고 백엔드(8000)와 화면(80)을 이 터미널에서 함께 실행한다. 처음 실행해도 된다.
#   scripts/dev/start-dev.sh [--no-browser]
# 끝낼 때는 Ctrl+C를 누른다. 개발용 DB는 계속 돌며 scripts/dev/stop-dev.sh로 멈춘다.
# .env와 data는 없을 때만 만들고, 있는 .env는 바꾸지 않는다.
# 운영 서버 설치는 deploy/ubuntu/install.sh다(루트 README.md).
source "$(dirname "${BASH_SOURCE[0]}")/../common.sh"

browser=1
while (($#)); do
    case $1 in
        --no-browser) browser='' ;;
        -h | --help) usage ;;
        *) usage 1 >&2 ;;
    esac
    shift
done
require_user
require_uv
require_node
# Ubuntu는 기본 설정에서 1024 아래 포트를 root만 연다.
((80 >= $(</proc/sys/net/ipv4/ip_unprivileged_port_start))) ||
    die "일반 계정은 80 포트를 열 수 없습니다. 한 번 실행하고 다시 하세요(재부팅하면 원래대로 돌아갑니다): sudo sysctl -w net.ipv4.ip_unprivileged_port_start=80"
for port in 8000 80; do
    ! port_used "$port" || die "$port 포트를 이미 쓰고 있습니다. 이전 개발 서버를 끝내고 다시 실행하세요. 확인: ss -ltnp 'sport = :$port'"
done

create_env() {
    local key line name
    key=$(head -c 32 /dev/urandom | base64 -w 0 | tr '+/' '-_')
    # 개발용 DB의 비밀번호는 deploy/dev-db.sh에 정해져 있고 비밀이 아니다.
    local -A values=(
        [PUBLIC_ORIGIN]=http://localhost [ENCRYPTION_KEYS]=$key [DB_PASSWORD]=portal-dev
        [COOKIE_SECURE]=false [BACKGROUND_CHECKS]=false
    )
    # 다 쓴 뒤에 이름을 바꿔, 중간에 멈춰도 덜 만든 .env가 남지 않게 한다.
    (
        umask 077
        while IFS= read -r line || [[ $line ]]; do
            line=${line%$'\r'}
            name=${line%%=*}
            if [[ $line == [A-Z]*=* && ${values[$name]+x} ]]; then line=$name=${values[$name]}; fi
            printf '%s\n' "$line"
        done <"$REPO/.env.example" >"$REPO/.env.new"
    )
    mv -n "$REPO/.env.new" "$REPO/.env"
    say "개발용 .env를 만들었습니다: $REPO/.env"
}
[[ -e $REPO/.env || -L $REPO/.env ]] || create_env
mkdir -p "$REPO/data"

step '개발용 DB' . deploy/dev-db.sh start
step '백엔드 패키지' backend uv sync
install_web_packages
step 'DB 스키마' backend uv run --env-file ../.env alembic upgrade head

backend='' frontend=''
# shellcheck disable=SC2317  # trap이 부른다.
stop_servers() {
    # 서버마다 프로세스 그룹이 따로라, --reload와 npm이 띄운 것까지 함께 끝낸다.
    trap - EXIT
    trap '' INT TERM HUP
    local group deadline=$((SECONDS + 15))
    for group in $backend $frontend; do kill -TERM -- "-$group" 2>/dev/null || true; done
    for group in $backend $frontend; do
        while kill -0 -- "-$group" 2>/dev/null; do
            ((SECONDS < deadline)) || kill -KILL -- "-$group" 2>/dev/null || true
            sleep 0.2
        done
    done
    say '개발 서버를 끝냈습니다. 개발용 DB를 멈추려면 scripts/dev/stop-dev.sh'
}
trap stop_servers EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

set -m  # 백그라운드 작업마다 프로세스 그룹을 따로 만든다.
(cd "$REPO/backend" && exec uv run --env-file ../.env uvicorn app.main:create_app --factory --reload --host 127.0.0.1 --port 8000) </dev/null &
backend=$!
(cd "$REPO/frontend" && exec npm run dev) </dev/null &
frontend=$!
set +m

running() { kill -0 "$backend" 2>/dev/null && kill -0 "$frontend" 2>/dev/null; }

deadline=$((SECONDS + 60))
until curl -fsS --noproxy '*' -m 5 -o /dev/null http://localhost/api/health 2>/dev/null; do
    running || die '서버가 시작하다 끝났습니다. 위의 오류를 확인하세요.'
    ((SECONDS < deadline)) || die '서버가 응답하지 않습니다. 위의 오류를 확인하세요.'
    sleep 1
done
say '준비됐습니다: http://localhost'
say '첫 관리자(다른 터미널의 backend 폴더에서): uv run --env-file ../.env python -m app.cli create-admin'
say '끝낼 때: Ctrl+C를 누르고 scripts/dev/stop-dev.sh'
if [[ $browser && ${DISPLAY-}${WAYLAND_DISPLAY-} ]] && command -v xdg-open >/dev/null; then
    xdg-open http://localhost >/dev/null 2>&1 || true
fi
while running; do sleep 1; done
die '개발 서버 하나가 끝나 나머지도 끝냅니다. 위의 오류를 확인하세요.'
