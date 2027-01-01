# 리뷰: Ubuntu 배포 (이슈 #23, feat/23-ubuntu, 스테이징된 변경)

2027-01-01. 기준: TRD 12장, portal-deploy 스킬(운영 서버는 Ubuntu로 바뀜).

**결과: Critical 0, Major 0, Minor 9.** 데이터 손실이나 외부에서 쓸 수 있는 권한 상승 경로는 찾지 못했다. 병합 전에 1~3을 고치기를 권한다. 정상 사용에서 바로 만나는 문제이고 고칠 양이 적다.

코드를 읽어 검토했다. 배포 스크립트는 실행하지 않았다. 1번만 같은 구조의 작은 스크립트로 재현했다.

## Critical

없음.

## Major

없음.

## Minor

### 병합 전에 고치기를 권함

1. **[Minor] deploy/ubuntu/common.sh:42 (원인은 11) — 상대 경로로 실행하면 도움말이 나오지 않는다.**
   - 재현: `sudo deploy/ubuntu/install.sh`(주소 없음), `--help`, 틀린 옵션. `common.sh`가 `cd /`를 한 뒤 `usage`가 상대 경로인 `$0`을 읽는다. 사용법 대신 `sed: can't read deploy/ubuntu/install.sh`만 나오고 2로 끝난다. 작은 스크립트로 재현했다.
   - 영향: README가 안내하는 install, update, uninstall의 실행 방법이 모두 상대 경로다. 절대 경로로 부르는 backup, restore, cli, verify는 괜찮다.
   - 방향: `cd /` 전에 `$HERE/$(basename "$0")`을 변수에 담아 `usage`에서 쓴다.

2. **[Minor] deploy/ubuntu/install.sh:47 — `--dir`의 상위 폴더가 없으면 설치가 실패하고, 다시 해도 실패한다.**
   - 재현: `/srv/apps`가 없는 서버에서 `--dir /srv/apps/portal`. `umask 077`에서 `mkdir -p`를 하므로 중간 폴더 `/srv/apps`도 root 전용 700이 된다. 서비스 계정이 지나갈 수 없어 `mariadb-install-db`(136줄)에서 실패한다. `/srv/apps`는 700으로 남으므로, 화면의 안내대로 같은 명령을 다시 실행해도 같은 곳에서 멈춘다.
   - 코드로 확인했고 Linux에서 실행해 보지는 않았다. README의 예 `/srv/portal`은 `/srv`가 있어 괜찮다.
   - 방향: 상위 폴더는 755로 먼저 만들고 `$ROOT`만 700으로 만든다. 또는 상위 폴더가 없으면 멈춘다.

3. **[Minor] README.md:41과 deploy/ubuntu/cli.sh:7-12 — `--dir` 안내가 스크립트와 다르다.**
   - 재현: README는 `--dir`을 "다른 스크립트에도 똑같이 붙인다"고 한다. `cli.sh create-admin --dir /srv/portal`은 거절된다. `cli.sh`는 `--dir`을 명령 앞에서만 받는다.
   - 또 `--dir /srv/portal`로 설치하면 README의 `/opt/portal/app/deploy/...` 경로도 바꿔야 하는데 5줄의 바꿀 값 목록에 없다. 예약 백업(152줄)에도 `--dir`이 필요하다. 빠뜨리면 백업이 실패한다.
   - 방향: `cli.sh`가 순서와 관계없이 받게 하고, README에 경로와 예약 백업도 바꾸라고 적는다.

### 실패했을 때의 상태

4. **[Minor] deploy/ubuntu/common.sh:280-281, update.sh:54 — 마이그레이션이 3분을 넘으면 진행 중인데 실패로 끝난다.**
   - 재현: 180초 넘게 걸리는 마이그레이션이 든 업데이트. `wait_app`이 끝나고 Caddy는 꺼진 채 남는다. 안내대로 `update.sh`를 다시 실행하면 `systemctl stop portal-app`(44줄)이 진행 중인 마이그레이션을 끊는다. MariaDB의 DDL은 되돌려지지 않아 DB가 중간 상태로 남을 수 있고, 그러면 백업으로 복원해야 한다.
   - 지금의 데이터 크기에서는 가능성이 낮다. 복원 뒤의 첫 시작(restore.sh:137)도 같다.
   - 방향: 앱이 `active`이고 마이그레이션 중이면 더 기다린다. 적어도 README 6번에 로그에서 마이그레이션이 끝났는지 먼저 보라고 적는다.

5. **[Minor] deploy/ubuntu/restore.sh:93-97 — 서비스를 멈춘 뒤의 두 번째 확인에서 오류가 나면 포털이 꺼진 것을 알리지 않는다.**
   - 재현: 93줄 뒤 `portal_empty` 안의 DB 조회가 실패하거나 그때 Ctrl+C를 누른다. `die`가 바로 끝내므로 95줄의 재시작을 건너뛴다. `hint`도 아직 비어 있어 안내가 없다. 데이터는 그대로다.
   - 방향: 93줄 앞에서 "포털이 꺼져 있을 수 있다"는 `hint`를 넣는다.

6. **[Minor] deploy/ubuntu/update.sh:25-34, 43 — 백업 없이도 되돌릴 수 없는 DB 변경을 시작한다.**
   - 재현: 사용자가 README 6번의 1을 건너뛰고 `update.sh`를 실행한 뒤 마이그레이션이 중간에 실패한다. `app.old`는 남지만 DB는 되돌릴 수 없다.
   - 문서에는 적혀 있다. 방향: 새 마이그레이션이 있으면 백업했는지 묻거나, 멈춘 뒤 `db.sql`을 한 번 내려받는다.

### 서비스 계정이 침해됐을 때와 공급망

7. **[Minor] deploy/ubuntu/install.sh:50, common.sh:85-86 — 서비스 계정이 잠금을 잡아 백업과 업데이트를 막을 수 있다.**
   - 재현: `.portal`은 644로 만들어지고 `PERMISSIONS`에도 없다. 세 서비스 계정은 설치 폴더를 지나갈 수 있다. `flock`은 읽기로 연 파일에도 걸리므로, 침해된 `portal-app`이 `.portal`을 열어 잠그고 있으면 백업, 업데이트, 복원, 제거가 모두 "진행 중입니다"로 멈춘다. 예약 백업이 계속 실패한다.
   - 방향: `PERMISSIONS`에 `.portal root:root 600`을 더한다. 이미 설치된 곳은 `set_permissions`가 고친다.

8. **[Minor] deploy/ubuntu/backup.sh:50, backend/app/services/backup.py:72-88 — root가 앱 계정의 폴더를 읽을 때 링크를 바꿔치기할 수 있다.**
   - 재현: 침해된 `portal-app`이 검사(`is_file`)와 열기(`open`) 사이에 UUID 이름의 파일을 `/opt/portal/config/db-root.txt`로 가는 링크로 바꾼다. 그 내용이 백업에 들어간다. 백업은 root만 읽지만, 다른 장비로 복사되거나 그 백업으로 복원하면 앱 계정이 읽을 수 있는 `data/files`에 놓인다. FIFO로 바꾸면 백업이 잠금을 쥔 채 멈춘다.
   - `05_devops_ubuntu.md`에 한계로 적혀 있다. 방향: Ubuntu에서는 `restore.sh`처럼 앱 계정으로 읽고 root는 받은 내용을 쓰기만 한다. `O_NOFOLLOW`만으로는 `files` 폴더 자체를 바꾸는 경우가 남는다.

9. **[Minor] deploy/ubuntu/common.sh:204-211, 219-221 — 화면 빌드와 Python 의존성 설치를 root로 실행한다.**
   - 재현: `package-lock.json`에 든 빌드 패키지 하나가 악성이면 `npm run build`에서 root로 실행되어 `portal.env`와 서버 전체를 읽고 고칠 수 있다. `--ignore-scripts`는 설치 스크립트만 막는다. 잠금 파일의 해시는 받은 내용이 바뀐 것만 막는다.
   - 방향: `build/`를 가진 로그인할 수 없는 계정으로 빌드하고, 결과만 root가 복사한다.

## 확인한 것 (문제 없음)

- **삭제 경로:** `rm -rf`의 변수는 `:?`로 막혀 있고 `ROOT`는 형식, `.portal` 표시, 주인과 권한을 검사한다. `uninstall.sh`는 다른 폴더의 포털이 설치돼 있으면 멈춘다. `--delete-data`는 경로를 입력받는다. 옵션 없는 제거는 `mysql`, `data`, `caddy`, `config`를 지우지 않는다.
- **chown, mv:** 재귀 `chown`은 `-h`를 쓰고 링크를 따라가지 않으며 서비스가 없을 때만 한다. `write_file`의 `.new`는 root만 쓸 수 있는 폴더에 만든다.
- **root가 실행하는 것:** `app`, `tools`, `config`는 root 소유이고 그룹과 다른 계정이 쓸 수 없다. 재설치는 남은 프로그램을 지우고 새로 받는다. 상위 폴더까지 검사한다. 빌드 임시 폴더는 `/tmp`를 쓰지 않는다.
- **비밀 값:** DB 비밀번호는 표준 입력과 `MYSQL_PWD`로만 넘긴다. `portal.env`는 640 root:portal-app, `db-root.txt`는 600, 백업은 umask 077이다. 복원 오류는 오류 번호와 줄만 보여 준다. Caddy에는 비밀이 아닌 값만 준다.
- **받은 파일:** uv, node, caddy, mariadb는 SHA-256이 맞아야 푼다. npm은 `npm ci`, Python은 `uv sync --locked`다.
- **네트워크:** 앱과 DB는 127.0.0.1에서만 듣는다. Caddy의 admin은 꺼져 있다. 꺼진 `ufw`는 켜지 않는다.
- **이미 있는 MariaDB와 Caddy:** `--defaults-file`, 별도 폴더와 포트를 쓴다. 80, 443, DB, 앱 포트가 쓰이고 있으면 설치 전에 멈춘다. 데이터를 만든 MariaDB 버전과 다르면 이어서 쓰지 않는다.
- **업데이트 실패:** 빌드와 설정 검사는 멈추기 전에 끝난다. 멈춘 뒤 실패하면 `update.sh`를 다시 실행하거나 README 6번으로 되돌릴 수 있다(4, 6 제외).
- **복원 실패:** 해시, 버전, 빈 포털을 확인한 뒤에만 DB를 비운다. `restore-unfinished`가 있으면 앱, 설치, 업데이트, 백업이 멈추고, 같은 명령을 다시 실행할 수 있다.
- **README의 명령:** 옵션과 인자가 스크립트와 맞는다(3 제외).
- **앱 변경:** `serve.py`, `cli.py`, `backup.py`는 주석과 안내 문구만 바뀌었다.

## 미확인

- 실제 Ubuntu에서의 실행. 이 리뷰에서는 하지 않았고, 시험 결과는 `05_devops_ubuntu.md`의 기록이다.
- `tools.conf`의 SHA-256이 배포처가 공개한 값과 같은지.
- 공개 인증서(`--tls`), 실제 재부팅, 클라우드 방화벽.

## 참고

`.claude/skills/portal-deploy/SKILL.md`, `.claude/agents/devops-agent.md`, `CLAUDE.md`에는 아직 Windows 배포로 적혀 있다. 다음 배포 작업이 잘못된 기준을 따를 수 있으므로 고쳐야 한다.
