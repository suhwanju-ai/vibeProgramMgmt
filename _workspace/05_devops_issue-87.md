# #87 이미 있는 MariaDB에 설치 (feat/87-external-db)

## 만든 것과 바꾼 것

- `deploy/ubuntu/create-db.sh`(새로): `portal` DB와 계정 `portal`@`localhost`, `portal`@`127.0.0.1`만 만든다. 계정이 둘인 것은 `skip_name_resolve`가 켜진 서버에서도 접속되게 하려는 것이다. 비밀번호는 `/root/portal-db.env`(600)에만 적고, MariaDB에는 해시만 보낸다.
- `install.sh --external-db`: MariaDB를 받지 않고 `portal-db`를 등록하지 않는다. `portal.env`의 `DB_EXTERNAL=on`으로 남아 나머지 스크립트가 따른다. 이 값이 없는 이전 설치는 전용 DB로 본다.
- 이미 있는 서버에는 `systemctl`을 쓰지 않는다. `portal-app`은 `After=mariadb.service`만 두고 `Wants`는 비운다.
- 멈추는 설정: 10.11 미만, `log_bin`과 `binlog_format=STATEMENT`, `read_only`, `require_secure_transport`. 주의만 하는 설정: `max_allowed_packet` 16M 미만, 연결 여유 20개 미만, `max_user_connections` 25 미만, `innodb_flush_log_at_trx_commit`이 1이 아님.
- 전용 DB의 `my.cnf`는 문자셋과 정렬, 듣는 주소와 포트만 정한다. 문자셋은 테이블마다, `sql_mode`, 시간대, 격리 수준은 연결마다 정해져 서버의 값에 기대지 않는다.
- 전용 DB의 설치가 남아 있으면 `--external-db`는 아무것도 바꾸지 않고 지우는 명령을 알린다.
- `uninstall.sh --delete-data`: `portal` DB를 비우고 빈 DB와 계정은 남긴다. 옮겨 둔 폴더(`portal-old`)로는 DB를 비우지 않는다.
- README, TRD 12.1의 한 항목, `.env.example`, 시험을 맞췄다.

## 확인한 것

임시 WSL 배포판 안에 따로 부팅한 Ubuntu 20.04.6(systemd 245)에서, 네트워크를 나누고 했다. MariaDB 11.4.7-ubu2004(3306, root 비밀번호 있음), 80을 쓰는 nginx, 다른 DB 하나를 두었다. 명령은 `https://portal.internal:8443 --no-http --app-port 8010`이다.

| 확인 | 결과 |
|---|---|
| main으로 전용 설치 → 새 버전으로 업데이트, `verify --test-restart`, 백업, 재설치 | 통과. systemd 단위 3개의 내용이 전과 같음 |
| 전용 설치가 남은 채 `--external-db` → 거절, `--delete-data` 뒤 진행 | 통과 |
| `create-db.sh`: 틀린 비밀번호, 터미널 없음, 이미 있는 DB나 계정, 비밀번호 규칙 플러그인, 중간 실패 | 모두 멈추고 알림 |
| 비밀번호가 프로세스 인자, 쿼리 로그에 없음. 바이너리 로그는 해시로 만든 계정에서 찾아 0건 | 통과 |
| 설치, `verify --test-restart`(통과 19, 실패 0), 예약 백업, 업데이트 | 통과 |
| 전용 DB 12.3.4의 백업을 11.4.7에 복원. 11.4.7의 백업을 같은 서버에 복원(README 7번) | 통과 |
| 복원 중간 실패 뒤 다시 복원 | 통과 |
| MariaDB가 꺼져 있을 때 `restart`, `update`, `restore`, `--delete-data` | 앱을 멈추거나 지우기 전에 실패. MariaDB를 켜지 않음 |
| 설치부터 업데이트까지 MariaDB의 PID, `/etc/mysql`, 다른 DB, 계정 수 | 그대로 |
| 시험 서버를 다시 부팅한 뒤 자동 시작, `skip_name_resolve=1` | 통과 |
| 백엔드 전체 시험, MariaDB 11.4.7 | 2179 통과, 20 건너뜀, 3 실패. 실패는 시험 쪽(설정 이름 목록, 버전 하한, 시험용 사본에 git이 없음)이며 고친 뒤 그 파일들은 통과. 전체는 다시 돌리지 않음 |
| 백엔드 전체 시험, MariaDB 10.11.13 | 2180 통과, 20 건너뜀, 2 실패. 하나는 시험이 10.11에 없는 변수를 읽는 것, 하나는 시험용 사본의 실행 비트 |
| `shellcheck -x`, ruff, mypy | 지적 없음 |

시험하며 고친 것: 오류가 나면 `mariadb`가 실행한 SQL을 비밀번호까지 화면에 보여 주었다. 쿼리 로그에도 비밀번호가 남았다. 그래서 해시만 보내고 `ERROR` 줄만 보여 준다.

## 확인하지 못한 것

- 실제 서버. 실제 재부팅, 켜진 `ufw`, tailscaled와 함께 쓰는 것, 그 서버의 MariaDB 설정.
- 24.04에서의 `--external-db`, 10.11 서버에서의 스크립트(앱 시험만 했다).

## 알아 둘 것

- `test_help.py`를 Windows에서 돌릴 때 실수로 개발 DB(3399)에 접속했다. 시험은 임의 이름의 DB를 만들고 지우며 개발용 DB의 내용은 쓰지 않는다.
- 시험에 쓴 `D:\portal-extdb-wsl`과 그 안의 WSL 배포판 `portal-extdb`는 삭제가 안전 검사에 막혀 남아 있다. 배포판은 멈춰 두었다.
