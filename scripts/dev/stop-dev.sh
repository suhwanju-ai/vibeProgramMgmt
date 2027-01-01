#!/usr/bin/env bash
# 개발용 DB만 멈춘다. 백엔드와 화면은 start-dev.sh를 실행한 터미널에서 Ctrl+C로 끝낸다.
#   scripts/dev/stop-dev.sh
source "$(dirname "${BASH_SOURCE[0]}")/../common.sh"

case ${1-} in
    '') ;;
    -h | --help) usage ;;
    *) usage 1 >&2 ;;
esac
exec "$REPO/deploy/dev-db.sh" stop
