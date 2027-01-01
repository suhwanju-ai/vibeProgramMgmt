# 사용 설명서

포털을 **설치하고 운영하는 사람**과 개발 환경을 준비하는 사람을 위한 문서입니다. 화면을 쓰기만 하는 회원에게는 [포털 시작하기](getting-started.html)를 주세요. 구조는 [시스템 아키텍처](system-architecture.md)에 있습니다.

`portal.example.com`, `/srv/portal-backup`, `/media/usb`는 실제 값으로 바꿉니다. 더 자세한 절차의 기준은 저장소의 `README.md`(Ubuntu)와 `deploy/windows/README.md`입니다.

## 준비물

| 항목 | Ubuntu(운영) | Windows |
|---|---|---|
| 운영체제 | Ubuntu Server 24.04 LTS 권장(20.04 이상), x86_64 | Windows Server 2019 이상, Windows 10(1809)·11 |
| 권한 | `sudo` | 관리자 PowerShell |
| 디스크 | 5GB와 올린 파일의 공간 | 3GB와 올린 파일의 공간 |
| 포트 | 80, 443이 비어 있어야 함 | 같음 |
| 네트워크 | 인터넷 연결. `https://api.github.com`으로 바로 나갈 수 있어야 함 | 같음 |
| 주소 | 포털에만 쓰는 이름. 접속할 기기에서 서버 IP로 연결되어야 함 | 같음 |

Python, Node.js, MariaDB, Caddy는 설치 스크립트가 받습니다. 서버에 일반 사용자 계정을 두지 마세요.

## Ubuntu에 설치

### 1. 받고 설치하기

```bash
cd ~
git clone <저장소 주소> portal-source
cd portal-source
sudo deploy/ubuntu/install.sh https://portal.example.com
```

몇 분 뒤 `/opt/portal`에 설치되고 `portal-db`, `portal-app`, `portal-caddy`가 시작됩니다. 서버를 켜면 자동으로 시작합니다.

| 선택 항목 | 쓰는 때 |
|---|---|
| `--tls admin@example.com` | 인터넷에 공개된 도메인. 인증서를 자동으로 받음 |
| `--dir /srv/portal` | 다른 디스크. 이후 모든 `.sh` 명령에도 같은 `--dir`을 붙임 |
| `--db-port 3308`, `--app-port 8001` | 3307이나 8000을 다른 프로그램이 쓸 때 |
| `--plain-http` | 인증서 없이 `http://` 주소로만 쓸 때(Ubuntu). 비밀번호와 로그인 쿠키가 암호화되지 않음. 이미 설치한 서버를 바꾸는 방법은 README의 2번 |

### 2. 방화벽

**SSH를 먼저 허용하지 않으면 원격 접속이 끊깁니다.** SSH 포트가 22가 아니면 `OpenSSH` 대신 `<포트>/tcp`를 씁니다.

```bash
sudo ufw allow OpenSSH
sudo ufw allow ProgramPortal
sudo ufw enable
```

### 3. 키와 인증서 따로 보관하기

아래 둘은 백업에 들어가지 않습니다. 백업과 다른 안전한 곳에 둡니다.

```bash
sudo cp /opt/portal/config/portal.env /media/usb/portal.env
sudo cp -rT /opt/portal/caddy/pki/authorities/local /media/usb/portal-ca
```

| 잃으면 | 결과 |
|---|---|
| `portal.env`의 `ENCRYPTION_KEYS` | 저장된 GitHub 토큰과 ModelDock 키를 되살릴 수 없음 |
| `portal-ca` | 새 루트 인증서를 모든 기기에 설치할 때까지 접속할 수 없음 |

`--tls`로 공개 인증서를 쓰면 `portal-ca`는 없습니다.

### 4. 확인하고 첫 관리자 만들기

```bash
sudo /opt/portal/app/deploy/ubuntu/verify.sh
sudo /opt/portal/app/deploy/ubuntu/cli.sh create-admin
```

관리자는 이메일, 이름, 10자 이상의 비밀번호를 차례로 묻습니다. 백업을 복원할 서버라면 관리자를 만들지 마세요.

### 5. 접속할 기기에 루트 인증서 설치

공개 인증서를 쓰면 건너뜁니다.

```bash
sudo cat /opt/portal/caddy/pki/authorities/local/root.crt > ~/portal-root.crt
openssl x509 -in ~/portal-root.crt -noout -fingerprint -sha1
```

| 기기 | 방법 |
|---|---|
| Windows | 관리자 PowerShell에서 `certutil -addstore -f Root portal-root.crt` |
| macOS | 키체인 접근의 '시스템'에 넣고 '항상 신뢰' |
| iPhone, iPad | 프로파일을 설치한 뒤 설정 > 일반 > 정보 > 인증서 신뢰 설정 |
| Android | 설정에서 'CA 인증서'를 찾아 설치 |

기기에서 지문이 같은지 확인하세요. **`root.key`는 절대 나눠 주지 않습니다.**

## Windows에 설치

저장소를 받은 폴더에서, 관리자 권한으로 연 Windows PowerShell로 실행합니다.

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1 -PublicOrigin https://portal.example.com
powershell -ExecutionPolicy Bypass -File C:\Portal\app\deploy\windows\verify.ps1
cd C:\Portal\app\backend
.\.venv\Scripts\python.exe -m app.cli --env-file C:\Portal\config\portal.env create-admin
cd $HOME
```

업데이트, 백업, 복원, 제거는 같은 폴더의 `update.ps1`, `backup.ps1`, `restore.ps1`, `uninstall.ps1`이 맡습니다. 로그는 `C:\Portal\logs`에 있습니다.

## 설정

운영 설정은 `/opt/portal/config/portal.env`, 개발 설정은 저장소 루트의 `.env`입니다. 설명은 `.env.example`에도 있습니다.

| 변수 | 기본값 | 뜻 |
|---|---|---|
| `PUBLIC_ORIGIN` | 필수 | 브라우저 주소와 똑같이. 끝에 `/`를 쓰지 않음 |
| `ENCRYPTION_KEYS` | 필수 | Fernet 키. 바꿀 때는 새 키를 앞에 두고 쉼표로 이음 |
| `DB_PASSWORD` | 필수 | DB 비밀번호 |
| `DB_HOST`, `DB_PORT` | `127.0.0.1`, `3306` | 설치하면 3307, 개발은 3399 |
| `DB_NAME`, `DB_USER` | `portal` | |
| `DATA_DIR` | `/data` | 설치하면 `/opt/portal/data` |
| `MAX_IMAGE_BYTES` | `10485760` | 이미지 1개의 한도(10MB) |
| `MAX_INSTALLER_BYTES` | `524288000` | 설치 파일 1개의 한도(500MB) |
| `COOKIE_SECURE` | `true` | 운영에서는 `CADDY_TLS`에 따라 자동으로 정함. 개발에서만 `false` |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1,::1` | 믿을 프록시. 운영에서는 `127.0.0.1`로 고정 |
| `IMPORT_WORKERS` | `2` | 동시에 처리할 자동 정리 수 |
| `BACKGROUND_CHECKS` | `true` | 저장소 확인과 웹사이트 점검. 둘을 함께 켜고 끔 |
| `CADDY_TLS` | `internal` | 사내 인증서. 메일 주소를 넣으면 공개 인증서. `off`(Ubuntu)는 암호화하지 않는 http이며 `PUBLIC_ORIGIN`도 `http://`로 적음 |
| `HSTS_MAX_AGE` | `31536000` | https로만 여는 기간(초) |
| `SMTP_HOST` | 없음 | 비우면 관리자가 재설정 링크를 만듦 |
| `SMTP_PORT` | `587` | 465는 TLS, 나머지는 STARTTLS |
| `SMTP_USER`, `SMTP_PASSWORD` | 없음 | 함께 씀 |
| `SMTP_FROM` | 없음 | `SMTP_HOST`를 쓰면 필수 |

고친 뒤에는 쓰고 있는 버전의 저장소 폴더에서 적용합니다. `DB_*`와 `DATA_DIR`은 바꾸지 않습니다.

```bash
sudo nano /opt/portal/config/portal.env
sudo deploy/ubuntu/update.sh
```

## 관리자 기능

### 처음 할 일

1. **분류 관리**(`/admin/categories`)에서 분류를 만듭니다.
2. **연동과 한도**(`/admin/integrations`)에서 ModelDock의 주소, API 키, 모델 이름을 넣고 **연결 시험**을 합니다. 같은 서버에 있으면 `http://localhost:<포트>`입니다.
3. 회원에게 포털 주소와 [포털 시작하기](getting-started.html)를 알립니다.
4. **회원 관리**(`/admin/members`)에서 가입한 회원을 승인합니다. 승인 알림은 가지 않으므로 직접 알려 주세요.

### 회원

| 할 일 | 방법 |
|---|---|
| 승인, 가입 거절 | 승인 대기 회원의 **승인**, **가입 거절**. 거절한 회원은 정지 상태가 되며 나중에 정지를 풀 수 있습니다 |
| 정지 | **정지**. 바로 로그아웃되고 진행 중인 자동 정리가 취소됩니다 |
| 비밀번호 재설정 | 메일 서버가 없을 때 **재설정 링크**. 30분 동안 한 번만 쓸 수 있고 다시 볼 수 없습니다 |
| 관리자 추가 | 서버에서 `cli.sh create-admin`을 다른 이메일로 실행 |

회원을 삭제하거나 역할을 바꾸는 화면은 없습니다. 마지막 관리자는 정지할 수 없습니다.

### 한도

| 설정 | 기본값 |
|---|---|
| 하루 자동 정리 횟수 | 20회. 관리자는 제한 없음 |
| 회원별 파일 용량 | 2GB. 보관 중인 이전 버전도 포함 |
| ModelDock 제한 시간 | 120초 |
| ModelDock 입력 길이 상한 | 24,000자 |

### 사내 웹사이트의 접속 점검

사내 IP를 가리키는 웹사이트는 점검하지 않습니다. 프로그램 상세의 **자동 확인**에서 IP를 확인하고 허용하면 그 주소와 IP만 점검합니다. IP가 바뀌면 다시 막힙니다.

## 백업

```bash
sudo /opt/portal/app/deploy/ubuntu/backup.sh /srv/portal-backup
```

- 서비스를 멈추지 않습니다. `portal-날짜-시각` 폴더에 DB와 올린 파일이 들어갑니다.
- 백업 폴더를 **미리 만들지 마세요**. `/home`, `/tmp` 아래와 USB, 네트워크 경로는 쓸 수 없습니다.
- 이름이 `.partial`로 끝나면 덜 끝난 백업입니다.
- 다른 장비에도 복사하세요. `ENCRYPTION_KEYS`는 백업에 없습니다.

매일 03시에 백업하고 14일이 지난 것을 지우려면 다음을 실행합니다. 최근 3개는 항상 남습니다.

```bash
sudo /opt/portal/app/deploy/ubuntu/backup-timer.sh enable /srv/portal-backup --keep-days 14
sudo /opt/portal/app/deploy/ubuntu/backup-timer.sh status
```

## 업데이트

1. **백업합니다.** DB 변경은 되돌릴 수 없습니다.
2. 새 버전을 **새 폴더**에 받습니다. 쓰던 폴더는 되돌릴 때 필요합니다.
3. 새 폴더에서 `sudo deploy/ubuntu/update.sh`를 실행합니다.

빌드와 설정 검사가 끝난 뒤에만 잠깐 멈춥니다. 그 전에 실패하면 쓰던 버전이 그대로 돕니다.

포털이 켜지지 않으면 로그를 보고, 이전 버전으로 돌아가기 전에 DB가 바뀌었는지 확인합니다.

```bash
sudo journalctl -u portal-app -n 100 --no-pager
diff <(ls '이전 폴더/backend/migrations/versions') <(ls '새 폴더/backend/migrations/versions')
```

차이가 없으면 이전 폴더에서 `update.sh`를 실행합니다. 차이가 있으면 아래의 복원을 합니다.

## 복원

**새로 설치한 빈 포털에만** 복원합니다. 백업한 뒤에 바뀐 내용은 없어집니다.

1. 같은 서버이면 지금의 포털을 옮겨 둡니다.

   ```bash
   sudo deploy/ubuntu/uninstall.sh
   sudo mv -T /opt/portal /opt/portal-old
   ```

2. 백업한 버전이나 더 새 버전을 같은 주소로 설치합니다. 관리자는 만들지 않습니다.
3. `portal.env`의 `ENCRYPTION_KEYS`를 보관한 값으로 바꿉니다. `SMTP_*`도 옮깁니다. `DB_PASSWORD`는 새 값을 그대로 둡니다.
4. 기기의 루트 인증서를 계속 쓰려면 보관한 `portal-ca`로 바꿉니다. 명령은 루트 `README.md` 7번에 있습니다.
5. 복원합니다.

   ```bash
   sudo /opt/portal/app/deploy/ubuntu/restore.sh /srv/portal-backup/portal-20270101-030000
   ```

6. 로그인해 목록, 내려받기, ModelDock 연결을 확인합니다. 모든 회원은 다시 로그인해야 합니다.
7. 예약 백업을 다시 켜고, 확인이 끝난 뒤에만 옮겨 둔 폴더를 지웁니다.

중간에 실패하면 포털은 꺼진 채로 있습니다. 원인을 고치고 같은 명령을 다시 실행하세요.

## 운영

### 상태와 로그

```bash
sudo /opt/portal/app/deploy/ubuntu/service.sh status
sudo /opt/portal/app/deploy/ubuntu/service.sh restart
sudo /opt/portal/app/deploy/ubuntu/service.sh logs app --lines 200
df -h /opt/portal
```

`https://portal.example.com/api/health`가 200이면 앱, DB, 파일 폴더가 정상입니다. 회원이 알려 준 **오류 번호**는 앱 로그에서 찾을 수 있습니다.

### 암호화 키 교체

1. 새 키를 만듭니다: `head -c 32 /dev/urandom | base64 | tr '+/' '-_'`
2. `portal.env`를 `ENCRYPTION_KEYS=새 키,이전 키`로 고치고 `sudo systemctl restart portal-app`을 실행합니다.
3. ModelDock 키를 다시 입력하고, 회원에게 GitHub 토큰을 다시 등록하게 합니다.

저장된 값을 새 키로 다시 암호화하는 명령은 없습니다. 이전 키를 빼지 마세요.

### 제거

```bash
sudo deploy/ubuntu/uninstall.sh
```

데이터는 `/opt/portal`에 남습니다. `--delete-data`를 붙이면 데이터까지 지우며 **되돌릴 수 없습니다.**

## 개발 환경

uv와 Node.js 24 이상이 필요합니다. Windows에는 MariaDB 프로그램도 있어야 합니다.

| 목적 | Windows | Ubuntu |
|---|---|---|
| 시작(DB 3399, 백엔드 8000, 화면 80) | `scripts\dev\start-dev.bat` | `scripts/dev/start-dev.sh` |
| DB 중지 | `scripts\dev\stop-dev.bat` | `scripts/dev/stop-dev.sh` |
| 화면 빌드 | `scripts\build\build.bat` | `scripts/build/build.sh` |
| 전체 검사 | `scripts\build\check.bat` | `scripts/build/check.sh` |
| Playwright까지 | `scripts\build\check.bat -E2E` | `scripts/build/check.sh --e2e` |

처음 시작하면 개발용 `.env`와 `data` 폴더를 만듭니다. 화면은 `http://localhost`에서 엽니다.

## 문제 해결

| 증상 | 원인 | 할 일 |
|---|---|---|
| 기기에 보안 경고가 나온다 | 루트 인증서가 없음 | 인증서를 설치하고 브라우저를 다시 엶 |
| "이 주소에서는 요청할 수 없습니다." | 접속한 주소가 `PUBLIC_ORIGIN`과 다름 | 정한 주소로 접속하거나 설정을 고치고 `update.sh` |
| "복원이 끝나지 않아 시작하지 않습니다." | 복원이 중간에 멈춤 | `restore.sh`를 다시 실행 |
| 자동 정리가 기본 정보만 채운다 | ModelDock 설정이나 연결 문제 | 연동과 한도의 **연결 시험** 결과를 봄 |
| 모든 웹사이트가 점검되지 않는다 | 로그에 `site checks look offline` | 서버의 DNS와 나가는 방화벽 확인 |
| 재설정 메일이 오지 않는다 | 메일 설정 오류 | 앱 로그와 `SMTP_*` 확인 |
| 디스크가 찬다 | 올린 파일이나 백업 | `df -h`로 확인하고 백업 보관 기간을 줄임 |
| 토큰과 키를 읽지 못한다 | `ENCRYPTION_KEYS`에서 이전 키를 뺌 | 이전 키를 뒤에 다시 넣음 |
