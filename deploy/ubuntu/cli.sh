#!/usr/bin/env bash
# 설치된 앱의 관리 명령을 앱의 계정으로 실행한다.
#   sudo /opt/portal/app/deploy/ubuntu/cli.sh create-admin [--dir /opt/portal]
#   sudo /opt/portal/app/deploy/ubuntu/cli.sh verify-files [--dir /opt/portal]
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

command=''
while (($#)); do
    case $1 in
        --dir) need_value "$@"; set_root "$2"; shift ;;
        -h | --help) usage ;;
        create-admin | verify-files) [[ ! $command ]] || usage 1 >&2; command=$1 ;;
        *) usage 1 >&2 ;;
    esac
    shift
done
[[ $command ]] || usage 1 >&2
require_root
assert_portal
app_cli portal-app "$command"
