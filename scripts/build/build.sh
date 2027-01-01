#!/usr/bin/env bash
# 화면의 형식을 검사하고 frontend/dist에 빌드한다.
#   scripts/build/build.sh
source "$(dirname "${BASH_SOURCE[0]}")/../common.sh"

case ${1-} in
    '') ;;
    -h | --help) usage ;;
    *) usage 1 >&2 ;;
esac
require_user
require_node
install_web_packages
step 'tsc' frontend npm run typecheck
step '빌드' frontend npm run build
say '빌드했습니다: frontend/dist'
