# Ubuntu 보조 스크립트 리뷰 (feat/23-helpers)

- 작성일: 2027-01-01, 브랜치 `feat/23-helpers`의 스테이징된 변경분(커밋 전)
- 기준: TRD 12장, README 5·7·9번, 구현 기록 `05_devops_ubuntu-helpers.md`
- 결과: Critical 0, Major 1, Minor 4
- 방법: 코드 읽기, 모든 `.sh`의 `bash -n`(오류 없음), Git Bash 5.2에서 일부 함수와 비교식만 떼어 실행. 스크립트 자체는 실행하지 않았다. systemd와 Ubuntu에서의 동작은 코드로만 봤다.

## Major

1. **[Major] `deploy/ubuntu/backup-timer.sh:56` — 직접 더한 `ExecStart=` 줄을 경고 없이 지운다.**
   - 문제: 손으로 고친 것이 있는지 비교할 때 `ExecStart=`로 시작하는 줄을 **모두** 뺀다. `Type=oneshot`은 `ExecStart=`를 여러 개 쓸 수 있다. 백업 뒤에 다른 장비로 복사하는 줄을 이렇게 더했다면, 비교에서 같다고 나와 파일을 덮어쓴다.
   - 재현: 이전 README로 만든 `portal-backup.service`에 `ExecStart=/usr/bin/rsync -a /srv/portal-backup/ nas:/b/`를 한 줄 더하고 `enable`을 실행한다. 56행의 비교식을 그대로 돌려 "같음"(덮어씀)이 나오는 것을 확인했다. `ExecStartPost=`로 더한 경우는 올바르게 멈춘다. 백업 줄 앞에 `nice` 등을 붙여 고친 것도 같은 이유로 사라진다.
   - 영향: 외부 복사가 멈추는데 `status`는 계속 "성공"이다. 서버가 고장 난 뒤에야 안다. 55행의 주석과 README 169행("직접 고치면 멈춘다"), 구현 기록의 "직접 고친 단위 보존 통과"와 다르다.
   - 고칠 방향: `ExecStart=` 줄이 정확히 하나이고 `<경로>/app/deploy/ubuntu/backup.sh <폴더> [--keep-days N] [--dir 폴더]` 꼴일 때만 바꾼다. 이전 README의 줄에는 `--dir`이 없을 수 있다. 아니면 지금처럼 멈춘다.

## Minor

1. **[Minor] `deploy/ubuntu/common.sh:94`(`backup_folder`), 부르는 곳 `backup.sh:27`, `backup-timer.sh:47` — `$(...)` 안에서는 `set -e`가 꺼져 실패를 지나친다.** 이번에 함수로 옮기면서 생겼다.
   - 재현 1: 이미 지워진 폴더에서 실행하면 98행의 `cd`가 실패해도 빈 값으로 이어지고, `assert_safe_folder`가 `.`에서 끝없이 돈다. `CALLER_DIR`을 없는 폴더로 두고 실행해 10초 제한까지 끝나지 않는 것을 확인했다. 이전 코드는 바로 1로 끝난다. 잠금을 잡은 채 멈추므로 Ctrl+C를 누를 때까지 다른 백업과 업데이트도 막힌다. 예약 백업은 `/`에서 실행되어 해당하지 않는다.
   - 재현 2: `findmnt`가 실패하면 드라이브 종류 검사(69~70행)를 건너뛰고 통과한다. `findmnt`를 실패하게 바꿔 확인했다. 실제로 실패할 상황은 드물다.
   - 고칠 방향: `common.sh`에 `shopt -s inherit_errexit`를 더한다. 두 경우 모두 1로 끝나는 것을 확인했다. 전체 스크립트에 영향을 주므로 설치와 업데이트를 다시 시험한다.
2. **[Minor] `deploy/ubuntu/service.sh:71-79, 115-118` — `PUBLIC_ORIGIN`이나 `CADDY_TLS`를 고치고 `restart`하면 막지 않고 포털이 어긋난다.**
   - 재현(코드로만 확인): `portal.env`의 주소를 바꾸고 `update.sh` 대신 `service.sh restart`를 실행한다. 형식은 맞으므로 `prepare`를 통과한다. 앱은 새 주소로, Caddy는 `caddy.env`의 이전 주소로 켜지고, 120초 뒤 접속 오류로 끝난다.
   - README와 도움말에 `update.sh`를 쓰라고 적혀 있고 `update.sh`로 복구된다. 그래도 멈추기 전에 알 수 있다.
   - 고칠 방향: `prepare`에서 `ORIGIN`, `TLS`, `HSTS`를 `config/caddy.env`와 비교하고, 다르면 `update.sh`를 안내하며 멈춘다.
3. **[Minor] `deploy/ubuntu/service.sh:103-105` — `portal.env`가 틀리면 `status`가 서비스 상태를 하나도 보여 주지 않는다.**
   - 재현: `PUBLIC_ORIGIN`에 대문자를 넣고 `status`를 실행하면 `load_config`에서 오류만 내고 끝난다(`load_config`만 실행해 확인). 켜기에 실패했을 때의 안내가 `status`를 보라는 것이라 가장 필요할 때 쓸 수 없다.
   - 고칠 방향: 서비스 셋의 상태를 먼저 출력하고, 설정 오류는 접속 확인 자리에 보여 준다.
4. **[Minor] `scripts/dev/start-dev.sh:52` — 있는 `.env`가 다른 DB를 가리키면 그 DB에 마이그레이션을 적용한다.**
   - 재현(코드로만 확인): `.env`에 `DB_PORT=3306`과 맞는 계정이 있으면, 3399의 개발용 DB를 띄운 뒤 `alembic upgrade head`는 3306에 실행된다. `scripts/README.md`의 "컴퓨터에 있는 MariaDB의 서비스와 데이터는 건드리지 않는다"와 다르다. 기본값은 3399이고 Windows의 `start-dev.ps1:47`도 같으므로 새로 생긴 문제는 아니다.
   - 고칠 방향: `DB_HOST`와 `DB_PORT`가 `127.0.0.1:3399`가 아니면 멈추거나 알린다. 두 판을 함께 고친다.

## 확인했고 문제를 찾지 못한 것

- **systemd 단위에 넣는 값:** 빈칸, 줄바꿈, `%`, `$`, `;`, 따옴표, `\`가 든 경로는 거절된다(식을 실행해 확인). 한글과 `#`은 허용되며 `ExecStart` 중간에서는 뜻이 없다. 날수는 숫자 1~4자리, 설치 폴더는 영문·숫자·`_-.`뿐이다. 치환은 따옴표로 감싸 `&`도 그대로 들어간다.
- **백업 폴더의 위치:** 설치 폴더와 그 아래, `/`, 링크, root가 아닌 계정이 고칠 수 있는 폴더를 거절한다. 설치 폴더의 상위(`/opt`)는 허용되지만 지우는 대상이 `portal-날짜-시각` 폴더뿐이라 설치 폴더에 닿지 않는다. `DATA_DIR`을 밖으로 옮겼어도 앱 계정의 폴더라 거절된다.
- **복원 표시와 잠금:** `start`와 `restart`는 잠금을 잡은 뒤 표시를 보고, 끝날 때까지 잠금을 놓지 않는다. `stop`도 잠금을 잡는다. 표시가 있으면 `app/serve.py`도 시작하지 않는다. `enable`이 잠금을 미리 푸는 것은 파일을 모두 쓴 뒤다.
- **이전 README의 단위:** `ExecStart` 말고는 새 틀과 같은 것을 비교해 확인했다. 고친 `timer`는 덮어쓰지 않는다.
- **`.env`:** 파일이나 링크가 있으면 만들지 않고, `mv -n`으로 한 번 더 막는다. 권한은 600이고 `.env.new`도 git에서 무시된다.
- **개발용 DB:** `--defaults-file`로 시스템 설정을 읽지 않고 127.0.0.1:3399만 쓴다. 3306이나 시스템 서비스를 다루는 명령이 없다. 받은 파일은 SHA-256이 다르면 풀기 전에 멈춘다.
- **프로세스 끝내기:** `stop-dev.sh`는 PID의 프로그램 이름과 설정 파일 경로가 모두 맞을 때만 끝낸다. `start-dev.sh`는 자신이 만든 프로세스 그룹만 끝낸다.
- **README의 명령:** 인자와 순서, `--dir`이 없어도 되는 명령의 목록이 코드와 맞는다. 169행은 Major 1의 경우만 다르다.
- **git:** 실행 비트와 LF가 새 시험의 기대와 맞는다(`git ls-files -s --eol`).
- **비밀 값:** 새 스크립트가 키나 비밀번호를 출력하거나 명령 인자로 넘기는 곳은 없다. 개발용 DB의 고정 비밀번호는 비밀이 아니라고 적혀 있다.

## 미확인

- 구현 기록의 WSL 시험 결과, shellcheck 결과(이 PC에 없음), pytest와 Playwright 결과. 다시 실행하지 않았다.
- 구현 기록이 남긴 두 시험 문제(`feedback.spec.ts`, `test_repo_checks.py`)의 원인.
- Major 1에 대한 자동 시험은 없다. 새 pytest는 도움말, 실행 비트, LF만 본다.
