# shellcheck shell=bash
# 개발용 스크립트가 함께 쓰는 함수. 직접 실행하지 않는다. 운영 서버의 스크립트는 deploy/ubuntu/common.sh를 쓴다.
set -euo pipefail
unset CDPATH

SCRIPT=$(cd "$(dirname "$0")" && pwd -P)/${0##*/}
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)

say() { printf '%s\n' "$*"; }
die() { printf '오류: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,/^[^#]/s/^# \{0,1\}//p' "$SCRIPT"; exit "${1:-0}"; }

step() {
    # step 이름 폴더 명령... 저장소의 그 폴더에서 실행하고, 실패하면 어느 단계인지 알리고 멈춘다.
    local label=$1 folder=$2 status=0
    shift 2
    printf '== %s\n' "$label"
    (cd "$REPO/$folder" && exec "$@") || status=$?
    ((status == 0)) || die "$label 단계가 실패했습니다(종료 코드 $status)."
}

require_user() {
    # root로 만든 .env, .venv, DB는 나중에 내 계정으로 고칠 수 없고, MariaDB는 root로 실행되지 않는다.
    ((EUID != 0)) || die "sudo 없이 내 계정으로 실행하세요."
}

require_node() {
    [[ $(command -v node) && $(command -v npm) ]] || die "node와 npm을 찾지 못했습니다. Node.js 24 이상을 설치한 뒤 다시 실행하세요."
    local version
    version=$(node --version)
    version=${version#v}
    ((${version%%.*} >= 24)) || die "Node.js 24 이상이 필요합니다(지금 $version). Ubuntu의 apt가 설치하는 버전은 낮을 수 있습니다: https://nodejs.org"
}

require_uv() {
    command -v uv >/dev/null || die "uv를 찾지 못했습니다. 설치한 뒤 새 터미널에서 다시 실행하세요: https://docs.astral.sh/uv/"
    # WSL에서 Windows의 저장소를 그대로 열면 uv가 Windows용 .venv를 지우고 다시 만든다.
    [[ ! -d $REPO/backend/.venv/Scripts ]] || die "Windows에서 쓰는 저장소입니다. Ubuntu의 홈 폴더에 따로 받아 실행하세요: $REPO"
}

port_used() { [[ $(ss -Hltn "sport = :$1") ]]; }

install_web_packages() {
    [[ -d $REPO/frontend/node_modules ]] || step '화면 패키지' frontend npm ci
}
