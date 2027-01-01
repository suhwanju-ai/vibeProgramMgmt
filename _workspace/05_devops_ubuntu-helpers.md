# Ubuntu 보조 스크립트 (feat/23-helpers, 2027-01-01)

`deploy/ubuntu`에 예약 백업과 서비스 스크립트를 더하고, 개발용 Windows 스크립트의 Ubuntu 판을 만들었다.

## 만든 것과 바꾼 것

운영 (`deploy/ubuntu/`)

- `backup-timer.sh enable <경로> [--keep-days 14] | disable | status`: README 5번에서 손으로 붙여 넣던 단위를 대신한다. 단위의 이름과 시각은 그대로다. 이미 손으로 만든 것에도 `enable`을 쓸 수 있다.
  - 경로의 규칙은 `backup.sh`와 같다(공통 함수 `backup_folder`). systemd가 다르게 읽는 글자가 든 경로는 거절한다.
  - 고친 실행 시각은 그대로 둔다. `portal-backup.service`에 직접 더한 내용이 있으면 바꾸지 않고 멈춘다.
- `service.sh status | start | stop | restart | logs`: DB → 앱 → Caddy 순서로 켜고 반대로 끈다.
  - 백업, 업데이트, 복원 중에는 켜거나 끄지 않는다. 복원하다 멈춘 포털은 켜지 않는다.
  - 켜기 전에 `portal.env`를 검사한다. 틀렸으면 `restart`는 돌던 서비스를 그대로 둔다.
- `portal-backup.service`, `portal-backup.timer`: 위 스크립트가 쓰는 틀.
- `common.sh`: `assert_installed`, `backup_folder`를 더하고 `check_app_config`가 앱 폴더를 인자로 받게 했다. `install.sh`, `update.sh`, `backup.sh`는 이에 맞춰 호출만 바꿨다.

개발

- `deploy/dev-db.sh start | stop | delete`: `dev-db.ps1`과 같다. Ubuntu에서는 설치된 MariaDB를 빌리지 않고 운영과 같은 버전을 SHA-256을 확인해 `~/.cache/program-portal`에 받는다.
- `scripts/dev/start-dev.sh`, `stop-dev.sh`, `scripts/build/build.sh`, `check.sh [--e2e]`, 공통 함수 `scripts/common.sh`.
- Windows와 다른 점: 백엔드와 화면을 새 창 대신 한 터미널에서 실행하고 Ctrl+C로 함께 끝낸다.

문서와 시험: `README.md`(2, 5, 9번), `scripts/README.md`, `backend/README.md`, `frontend/e2e/README.md`, TRD의 폴더 목록과 12장, `.env.example`의 주석. `test_deploy_ubuntu.py`는 모든 스크립트의 도움말과, git에 든 실행 비트와 LF를 확인한다.

## 확인한 것

새로 만든 WSL 배포판 `portal-test`(Ubuntu 24.04.5)에서 했고 끝난 뒤 지웠다.

| 확인 | 결과 |
|---|---|
| 이전 README로 만든 예약 백업에서 `enable`, 다시 `enable`, 경로·날수 바꾸기, 고친 시각 유지 | 통과 |
| 예약 백업의 실행, 오래된 백업 지우기(최근 3개 유지), 놓친 백업이 켜자마자 실행됨 | 통과 |
| 잘못된 경로 10가지와 날수 0 거절, 직접 고친 단위 보존, drop-in 허용, 실패한 백업의 상태 표시 | 통과 |
| `service.sh` 켜기·끄기·다시 시작, 틀린 `portal.env`면 PID 그대로, 복원 표시가 있으면 켜지 않음, 잠금 중 거절 | 통과 |
| `--dir /srv/portal` 설치, 다른 폴더를 적으면 거절, 제거 → 재설치, 재부팅 뒤 자동 시작, `verify.sh` 실패 0 | 통과 |
| 로그에 `ENCRYPTION_KEYS`와 `DB_PASSWORD`의 값이 없음 | 통과 |
| 일반 계정으로 처음 시작(16초), `.env`는 600이고 다시 시작해도 그대로, Ctrl+C·종료 신호·한쪽이 죽을 때 모두 정리 | 통과 |
| 개발용 DB: 남의 PID, 쓰는 중인 3399, 만들다 만 폴더, 없는 프로그램, 비운 캐시 | 통과 |
| Ubuntu의 `mariadb-server`를 함께 설치: 프로세스, 설정, 데이터 폴더의 목록이 그대로 | 통과 |
| shellcheck(모든 `.sh`) | 지적 없음 |
| Ubuntu `check.sh --e2e`: ruff, mypy, pytest, tsc, Vitest 992개 | 통과 |
| Ubuntu `check.sh --e2e`: Playwright(Chrome) | **1개 실패**, 291개 통과, 1개 건너뜀. 아래 1 |
| Windows: ruff, mypy, 배포 관련 pytest | 통과(21개, 건너뜀 15개) |

## 고치지 않고 남긴 것

이번 범위가 아닌 시험 파일의 문제다. 둘 다 Ubuntu에서 `check.sh`를 실패하게 할 수 있다.

1. `frontend/e2e/feedback.spec.ts` 321행: 360px에서 절반쯤 실패한다(되풀이 10번 중 5번). 편집 창을 열고 상태 칸에 포커스가 가기 전에 아래 화살표를 누른다. 321행 뒤에 `await expect(select).toBeFocused();`를 넣으면 된다. 배포판의 복사본에서 넣어 보니 30번 모두 통과했다.
2. `backend/tests/test_repo_checks.py`의 `tomorrow()`: 시계의 여유가 1초라 그보다 많이 뒤로 가면 실패한다. `test_not_modified`가 전체 실행 한 번에서 실패했다. 이 WSL의 시계가 약 31초마다 1.0~1.3초씩 뒤로 가는 것을 쟀고, 시각 동기화를 끄니 시계가 뒤로 가지 않았고 전체가 통과했다. 그 시험만 40번 되풀이했을 때는 실패가 나오지 않아 원인은 추정이다.

## 확인하지 못한 것

- 실제 Ubuntu 서버. 새벽 3시에 timer가 스스로 도는 것은 기다리지 않았고, 놓친 백업이 실행되는 것으로 대신 봤다.
- `start-dev.sh`가 브라우저를 여는 것(화면이 없는 배포판), Playwright의 Chromium으로 돌리는 `E2E_CHANNEL=`.
- x86_64가 아닌 컴퓨터와 Ubuntu 26.04에서의 새 스크립트.
- 고친 `feedback.spec.ts`로 `check.sh --e2e` 전체를 끝까지 돌리는 것.

## 리뷰 반영 (2027-01-01, `04_reviewer_ubuntu-helpers.md`)

| 지적 | 처리 |
|---|---|
| Major: `enable`이 직접 더한 `ExecStart=`를 지움 | 고침. `ExecStart=`가 `backup.sh <폴더> [--keep-days N] [--dir 폴더]` 한 줄뿐일 때만 바꾼다. `--dir`이 없는 이전 README의 줄도 받는다. 판별은 `common.sh`의 `backup_unit_unedited` |
| Minor 1: 지워진 폴더에서 끝없이 돎, `findmnt` 실패를 지나침 | 고침. 두 곳에서 실패를 직접 확인한다. 전역 옵션(`inherit_errexit`)은 쓰지 않았다 |
| Minor 2: 주소나 HTTPS 설정을 고치고 `restart` | 고침. `start`와 `restart`가 `caddy.env`와 비교해 다르면 서비스를 건드리기 전에 멈추고 `update.sh`를 안내한다 |
| Minor 3: `portal.env`가 틀리면 `status`가 상태를 보여 주지 않음 | 고침. 서비스 상태를 먼저 보여 주고 설정 오류는 접속 확인 자리에 보여 준다 |
| Minor 4: `.env`가 다른 DB를 가리키면 그 DB에 마이그레이션 | 코드는 그대로 둠(Windows와 같은 동작). `scripts/README.md`에 그렇게 된다고 적었다 |

새 `portal-test`(Ubuntu 24.04.5)에서 확인하고 지웠다.

- 둘째 `ExecStart=`와 `nice`를 붙인 줄은 거절되고 파일이 그대로다. 이전 README의 단위는 바뀌고, 그 단위로 백업이 성공했다.
- 지워진 폴더에서 `backup.sh`와 `backup-timer.sh enable`이 0.1초 안에 오류로 끝난다.
- `PUBLIC_ORIGIN`, `CADDY_TLS`, `HSTS_MAX_AGE`를 각각 고치면 `start`와 `restart`가 거절되고 PID가 그대로다. `update.sh`로 주소를 바꾸고 되돌린 뒤에는 `restart`가 된다.
- 틀린 주소와 없는 `portal.env`에서도 `status`가 서비스 상태를 보여 주고 1로 끝난다.
- `install.sh` 1번, `update.sh` 2번 성공. `verify.sh` 통과 17, 실패 0. shellcheck 지적 없음.
- `test_deploy_ubuntu.py`에 시험 17개를 더했다. Ubuntu에서 34개 통과. 리뷰 전의 코드로 되돌리면 그중 11개가 실패한다. Windows는 ruff, mypy 통과, 배포 관련 pytest 21개 통과(Linux용 32개 건너뜀).

확인하지 못한 것: 실제로 `findmnt`가 실패하는 서버(함수를 바꿔 시험함), 공개 인증서(`CADDY_TLS`가 메일 주소)로 바꾼 뒤의 `update.sh`. 백엔드 전체 pytest, Vitest, Playwright는 앱 코드를 바꾸지 않아 다시 돌리지 않았다.
