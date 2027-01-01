#!/usr/bin/env bash
# 전체 검사: ruff, mypy, pytest, tsc, Vitest. 개발용 DB가 없으면 띄운다.
#   scripts/build/check.sh [--e2e]
# --e2e(또는 -E2E): Playwright까지 돌린다(15분 안팎). 설치된 Chrome을 쓴다.
#   Chrome 대신 Playwright의 Chromium을 쓰려면 E2E_CHANNEL= 을 빈 값으로 준다: E2E_CHANNEL= scripts/build/check.sh --e2e
source "$(dirname "${BASH_SOURCE[0]}")/../common.sh"

e2e=''
while (($#)); do
    case $1 in
        --e2e | -E2E) e2e=1 ;;
        -h | --help) usage ;;
        *) usage 1 >&2 ;;
    esac
    shift
done
require_user
require_uv
require_node
if [[ $e2e ]]; then
    channel=${E2E_CHANNEL-chrome}
    # 앞의 검사를 몇 분 기다린 뒤에 실패하지 않게 먼저 본다.
    [[ $channel != chrome || -x /opt/google/chrome/chrome ]] ||
        die "Chrome이 없습니다. https://www.google.com/chrome 에서 설치하거나, frontend 폴더에서 npx playwright install --with-deps chromium을 실행한 뒤 E2E_CHANNEL= 을 빈 값으로 주세요(--help)."
    if [[ $channel ]]; then export E2E_CHANNEL=$channel; else unset E2E_CHANNEL; fi
fi

step '개발용 DB' . deploy/dev-db.sh start
step 'ruff check' backend uv run ruff check
step 'ruff format' backend uv run ruff format --check
step 'mypy' backend uv run mypy
step 'pytest' backend uv run pytest -q
install_web_packages
step 'tsc' frontend npm run typecheck
step 'Vitest' frontend npm test
if [[ $e2e ]]; then step 'Playwright' frontend npm run test:e2e; fi
say '모두 통과했습니다.'
