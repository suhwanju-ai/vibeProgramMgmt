# 프로그램 관리 포털

사내 프로그램을 등록하고 찾고 내려받는 웹 포털이다. 이 문서는 운영 서버(Ubuntu)에 설치하고 운영하는 방법이다. Windows에 설치하려면 [deploy/windows/README.md](deploy/windows/README.md), 개발은 [10번](#10-개발), 설계는 [TRD.md](TRD.md)를 본다.

`portal.example.com`, `/srv/portal-backup`, `/media/usb`는 실제 값으로 바꾼다. `--dir`로 다른 폴더에 설치했으면 `/opt/portal`도 바꾼다(2번). `deploy/ubuntu/...`로 시작하는 명령은 **설치나 마지막 업데이트에 쓴 저장소 폴더**(예: `~/portal-source`)에서, `/opt/portal/...`로 시작하는 명령은 어디서나 실행한다.

## 1. 준비

- Ubuntu Server 24.04 LTS 권장(20.04 이상), 64비트(x86_64), `sudo`를 쓸 수 있는 계정, 인터넷 연결. 20.04는 기본 지원이 끝나 보안 업데이트에 Ubuntu Pro가 필요하고, 서비스 보호 설정 일부가 적용되지 않는다
- 빈 디스크 공간 5GB와 올린 파일이 쓸 공간. 백업할 곳은 따로 필요하다(5번).
- 이 저장소를 읽을 수 있는 GitHub 계정. 비공개 저장소라 권한이 없으면 받을 수 없다.
- 80과 443 포트가 비어 있어야 한다. nginx나 Apache가 있으면 끈다. 그 프로그램을 계속 써야 하면 포털을 다른 포트에 설치한다(2번의 `--no-http`나 `--plain-http`).
- 서버에서 `https://api.github.com`으로 나갈 수 있어야 한다. 자동 정리와 하루 한 번의 저장소 변경 확인이 쓴다. 포털은 프록시 설정을 쓰지 않으므로 바로 연결돼야 한다. 나갈 수 없는 서버이면 설치한 뒤 `portal.env`에 `BACKGROUND_CHECKS=false`를 넣어 변경 확인을 끈다. 이 값은 아래의 접속 점검도 함께 끈다.
- 서버가 '운영 중'인 웹사이트의 주소를 10분마다 점검한다. DNS와, 외부로 나가는 80, 443, 등록한 사이트의 포트가 막혀 있으면 사이트가 모두 장애로 보일 수 있다.
- **서버에 일반 사용자 계정을 두지 않는다.** 서버에 로그인할 수 있는 사람은 앱이 멈춘 사이에 그 포트를 가로챌 수 있다.
- 포털의 주소를 정하고, 접속할 모든 기기에서 그 이름이 서버의 IP로 연결되게 한다(사내 DNS나 각 기기의 `hosts` 파일). 이름은 포털에만 쓴다. 브라우저가 이 이름을 https로만 열기 때문이다.

Python, Node.js, MariaDB, Caddy는 설치 스크립트가 받는다. 서버에 이미 있는 MariaDB는 쓰지도 바꾸지도 않는다. 그것을 쓰려면 아래를 먼저 한다.

### 이미 있는 MariaDB를 쓸 때

새 MariaDB를 받지 않고, 서버에 이미 있는 것(10.11 이상)에 포털의 데이터베이스만 더한다. 포털은 그 MariaDB를 켜거나 끄지 않고 설정과 다른 데이터베이스도 바꾸지 않는다. 그 서버의 관리와 업데이트는 직접 한다.

1. 저장소를 받고(2번의 1), **전에 전용 MariaDB로 설치하다 만 것이 있으면** 먼저 지운다. 올린 데이터가 없을 때만 한다. `/opt/portal`만 지우고 이미 있는 MariaDB는 건드리지 않는다. 데이터가 있으면 먼저 백업하고(5번) 암호화 키와 인증서를 따로 보관한 다음(2번의 4) 지우고, 설치한 뒤 복원한다(7번의 3부터).

   ```bash
   sudo deploy/ubuntu/uninstall.sh --delete-data
   ```

2. 데이터베이스와 계정을 만든다. MariaDB의 root 비밀번호를 한 번 묻고 저장하지 않는다.

   ```bash
   sudo deploy/ubuntu/create-db.sh
   ```

   데이터베이스 `portal`과 그것만 쓸 수 있는 계정 `portal`이 생긴다. 비밀번호는 새로 만들어 root만 읽는 `/root/portal-db.env`에 적는다. 같은 이름의 데이터베이스나 계정이 이미 있으면 아무것도 바꾸지 않고 멈춘다.

3. 2번의 설치 명령에 `--external-db`를 붙인다.

   ```bash
   sudo deploy/ubuntu/install.sh https://portal.example.com --external-db
   ```

   `portal` 데이터베이스에 전에 만든 테이블이 있으면 새로 만들지 않고 이어서 쓴다(회원과 프로그램은 그대로). 전의 `portal.env`가 없으면 암호화 키가 새로 만들어지므로 GitHub 토큰과 ModelDock 키를 다시 등록한다. 올린 파일은 설치 폴더의 `data/`에 없으면 내려받을 수 없다.

서비스는 `portal-app`과 `portal-caddy` 둘뿐이다. MariaDB의 설정이 포털과 맞지 않으면 설치와 업데이트가 바꿀 항목을 알리고 멈춘다. 이 문서의 나머지는 같고, 다른 곳에는 '이미 있는 MariaDB'라고 적었다.

## 2. 설치

1. 이 저장소를 `sudo`를 쓰는 계정의 홈 폴더에 받는다. 다른 사용자가 고칠 수 있는 곳에 두지 않는다. Git이 없으면 `sudo apt install git`으로 설치한다. 비밀번호를 물으면 GitHub의 개인 액세스 토큰을 넣는다.

   ```bash
   cd ~
   git clone https://github.com/suhwanju-ai/vibeProgramMgmt.git portal-source
   cd portal-source
   ```

2. 설치한다. 몇 분 걸린다.

   ```bash
   sudo deploy/ubuntu/install.sh https://portal.example.com
   ```

   `/opt/portal`에 설치되고 서비스 `portal-db`, `portal-app`, `portal-caddy`가 시작된다. 서버를 켜면 자동으로 시작한다.

   | 선택 항목 | 쓰는 때 |
   |---|---|
   | `--tls admin@example.com` | 인터넷에 공개된 도메인. 인증서를 자동으로 받으므로 4번이 필요 없다. 외부에서 80과 443으로 접속할 수 있어야 한다 |
   | `--dir /srv/portal` | 다른 디스크. `/home`과 `/tmp` 아래는 안 된다. 아래의 '다른 폴더에 설치했으면'을 본다 |
   | `--db-port 3308`, `--app-port 8001` | 3307이나 8000을 다른 프로그램이 쓸 때 |
   | `--no-http` | 80을 다른 프로그램이 쓸 때. 주소에 포트를 붙인다(예: `sudo deploy/ubuntu/install.sh https://portal.example.com:8443 --no-http`). `http://`는 넘겨주지 않고, `--tls`와 함께 쓸 수 없다. 방화벽도 그 포트만 연다. 브라우저가 이 이름을 https로만 열게 되므로 **nginx의 사이트와 다른 이름**을 쓴다 |
   | `--plain-http` | 인증서 없이 `http://` 주소로만 쓸 때. [아래](#인증서-없이-http로-쓰기)를 먼저 읽는다 |

   이미 있는 MariaDB를 쓰려면 `--external-db`를 붙인다([1번](#이미-있는-mariadb를-쓸-때)). `--db-port`와 함께 쓸 수 없다.

   **다른 폴더에 설치했으면** 이 문서의 모든 명령에서 두 가지를 바꾼다.

   - `/opt/portal`을 설치한 폴더로 바꾼다.
   - `.sh` 스크립트에는 모두 `--dir 설치한폴더`를 붙인다. 빠뜨리면 `/opt/portal`을 찾다가 멈춘다. `backup-timer.sh`의 `disable`과 `status`, `service.sh logs`에는 없어도 된다. 예: `sudo /srv/portal/app/deploy/ubuntu/cli.sh create-admin --dir /srv/portal`

   실패하면 마지막에 할 일이 나온다. 공개 인증서를 받지 못해 끝에서만 실패했으면 서비스는 이미 돌고 있다. DNS와 방화벽을 고친 뒤 `update.sh`를 실행한다.

3. 방화벽을 확인한다. `ufw`가 켜져 있으면 설치가 80과 443을 열었다. 꺼져 있으면 그대로 두었다. 서버 앞에 다른 방화벽이 없으면 켠다. **SSH를 먼저 허용하지 않으면 원격 접속이 끊긴다.** SSH가 22가 아닌 포트를 쓰면 `OpenSSH` 대신 `<포트>/tcp`를 쓴다.

   ```bash
   sudo ufw allow OpenSSH
   sudo ufw allow ProgramPortal
   sudo ufw enable
   ```

   클라우드 서버면 클라우드의 방화벽(보안 그룹)에서도 80과 443만 연다.

4. **암호화 키와 인증서를 따로 보관한다.** 아래 둘은 백업에 들어가지 않는다. USB 등 백업과 다른 안전한 곳에 복사한다. 전에 복사한 `portal-ca`가 있으면 이름을 바꿔 둔다.

   ```bash
   sudo cp /opt/portal/config/portal.env /media/usb/portal.env
   sudo cp -rT /opt/portal/caddy/pki/authorities/local /media/usb/portal-ca
   ```

   | 파일 | 잃으면 |
   |---|---|
   | `portal.env`의 `ENCRYPTION_KEYS` | 저장된 GitHub 토큰과 ModelDock 키를 되살릴 수 없다. 모두 다시 등록해야 한다 |
   | `portal-ca` 폴더 | 새 루트 인증서를 모든 기기에 설치할 때까지 접속할 수 없다 |

   둘 다 비밀이다. `portal-ca`의 `root.key`를 가진 사람은 포털을 쓰는 기기를 속일 수 있다. `portal.env`를 고치면 다시 복사한다. 공개 인증서나 `--plain-http`를 쓰면 `portal-ca`는 없다.

5. 설치를 확인한다. 서비스, 계정, 폴더 권한, 방화벽을 읽기만 하고, 결과와 사람이 할 일(다른 기기에서 접속, 재부팅)을 `/root/portal-verify-날짜-시각.txt`에 남긴다. 비밀 값은 넣지 않는다.

   ```bash
   sudo /opt/portal/app/deploy/ubuntu/verify.sh
   ```

   쓰는 사람이 없을 때 `--test-restart`를 붙이면 서비스를 하나씩 강제로 끝내 다시 시작하는지도 본다. 포털이 1~2분쯤 끊긴다.

### 80 포트를 이미 다른 프로그램이 쓸 때

설치가 `다른 프로그램이 80 포트를 쓰고 있습니다`로 멈춘다. 먼저 무엇인지 확인한다.

```bash
sudo ss -ltnp | grep -E ':(80|443)\s'
```

**그 프로그램을 계속 써야 하면** 포털을 다른 HTTPS 포트에 설치한다. 포트 번호는 비어 있는 것을 고른다. 접속 주소에 항상 포트가 붙고, `http://`로는 접속할 수 없다.

```bash
sudo deploy/ubuntu/install.sh https://portal.example.com:8443 --no-http
```

443만 다른 프로그램(Tailscale 등)이 쓰고 80이 비어 있으면 `--no-http` 없이 포트를 붙인 주소만 주면 된다.

**80에서 돌던 것이 필요 없으면** 끈다. 예는 nginx다. **nginx를 끄면 nginx로 제공하던 사이트가 모두 끊긴다.** 먼저 제공 중인 것과 실행 방식을 본다.

```bash
sudo nginx -T 2>/dev/null | grep -E 'server_name|proxy_pass|root '
systemctl status nginx --no-pager
cat /proc/$(pgrep -o nginx)/cgroup    # docker가 보이면 컨테이너
```

| 실행 방식 | 끄기 | 되돌리기 |
|---|---|---|
| systemd 서비스 | `sudo systemctl disable --now nginx` | `sudo systemctl enable --now nginx` |
| Docker 컨테이너 | `sudo docker ps`로 이름을 찾아 `sudo docker stop <이름>`. 재시작 정책이 있으면 재부팅 뒤 다시 켜질 수 있다 | `sudo docker start <이름>` |
| 직접 실행 | `sudo nginx -s quit` (재부팅 설정은 따로 확인) | 실행하던 방법으로 다시 실행 |

`kill -9`는 쓰지 않는다. 처리 중인 요청이 끊긴다. `sudo ss -ltnp | grep -E ':80\s'`에 아무것도 없으면 다시 설치한다.

### 설치가 `접속되지 않습니다`로 멈췄을 때

```bash
sudo journalctl -u portal-caddy -n 100 --no-pager
```

방화벽 안내에 `80,8443`처럼 80이 들어 있고 80을 다른 프로그램이 쓰면 `--no-http`가 적용되지 않은 것이다. 남은 설정을 고치고 다시 설치한다. 데이터와 암호화 키는 남는다. `uninstall.sh`에 `--delete-data`를 붙이지 않는다.

```bash
sudo sed -i '/^CADDY_HTTP=/d' /opt/portal/config/portal.env
echo 'CADDY_HTTP=off' | sudo tee -a /opt/portal/config/portal.env
sudo deploy/ubuntu/uninstall.sh
sudo deploy/ubuntu/install.sh https://portal.example.com:8443 --no-http
```

설치할 때 `--app-port`나 `--external-db`를 줬으면 다시 붙인다.

### 인증서 없이 http로 쓰기

기본은 https다. 기기마다 루트 인증서를 설치할 수 없고 도메인도 없을 때만 쓴다. **비밀번호, 로그인 쿠키, GitHub 토큰과 ModelDock 키, 올리고 받는 파일이 암호화되지 않는다.** 서버까지 가는 길의 누구나 읽고 바꿀 수 있고, 로그인 쿠키를 가로채면 그 사람으로 들어올 수 있다. 공인 IP로 열면 클라우드나 공유기의 방화벽에서 쓰는 사람의 IP만 허용하기를 권한다.

주소는 IP여도 되며, 브라우저에 입력하는 것과 같아야 한다. 다른 주소로 열면 빈 화면이 나온다. 그 주소의 포트 하나만 연다.

**새로 설치할 때**는 `http://` 주소와 `--plain-http`를 함께 준다. 둘 중 하나만 있으면 멈춘다. `portal-ca` 보관과 '4. 접속할 기기에 루트 인증서 설치'는 필요 없다.

```bash
sudo deploy/ubuntu/install.sh http://192.0.2.10:8443 --plain-http
```

**이미 https로 설치했으면** 지우지 않고 바꾼다. 회원, 프로그램, 파일은 그대로다.

1. 먼저 백업하고(5번), 지금 설정도 복사해 둔다.

   ```bash
   sudo cp /opt/portal/config/portal.env /root/portal.env.before-http
   ```

2. `sudo nano /opt/portal/config/portal.env`로 두 줄을 고친다. 하나만 고치면 적용되지 않는다. `CADDY_HTTP`와 `HSTS_MAX_AGE`는 쓰이지 않으므로 그대로 둔다.

   ```
   PUBLIC_ORIGIN=http://192.0.2.10:8443
   CADDY_TLS=off
   ```

3. 이 기능이 있는 버전의 저장소 폴더에서 적용한다.

   ```bash
   sudo deploy/ubuntu/update.sh
   ```

   `DB_EXTERNAL이 없습니다`로 멈추면 이미 있는 MariaDB로 설치한 서버인지 확인하고, 맞으면 `portal.env`에 `DB_EXTERNAL=on` 줄을 더한 뒤 다시 한다.

4. 새 주소로 로그인한다. 모두 다시 로그인해야 하고, 전에 보낸 비밀번호 재설정 링크는 주소가 달라 열리지 않는다. 포트를 바꿨으면 클라우드의 방화벽도 고친다.

- **이름으로 된 주소**를 https로 연 적이 있는 브라우저는 그 이름을 1년 동안 https로만 연다. http로는 IP나 다른 이름을 쓴다.
- 브라우저가 주소창에 '주의 요함'을 표시하고, 설치 파일을 받을 때 안전하지 않은 다운로드라고 한 번 더 물을 수 있다.
- https로 돌아가려면 두 줄을 원래 값으로 고치고 `update.sh`를 실행한다.

## 3. 첫 관리자

이메일, 이름, 비밀번호(10자 이상)를 차례로 묻는다. **백업을 복원할 서버라면 만들지 말고 7번으로 간다.**

```bash
sudo /opt/portal/app/deploy/ubuntu/cli.sh create-admin
```

로그인한 뒤 할 일은 다음과 같다.

- 회원 관리(`/admin/members`): 가입한 사람을 승인한다. 메일 서버를 설정하지 않았으면 비밀번호 재설정 링크도 여기서 만든다.
- 분류 관리(`/admin/categories`), 연동과 한도(`/admin/integrations`): 분류, ModelDock 주소와 키, 한도를 정한다. ModelDock이 같은 서버에 있으면 주소는 `http://localhost:<포트>`이다.

관리자가 모두 로그인할 수 없게 되면 같은 명령을 다른 이메일로 실행한다.

## 4. 접속할 기기에 루트 인증서 설치

공개 인증서나 `--plain-http`를 쓰면 건너뛴다. 인증서를 설치하지 않은 기기에는 보안 경고가 나온다.

1. 서버에서 `root.crt`를 꺼내고 지문을 적어 둔다. **`root.key`는 절대 나눠 주지 않는다.**

   ```bash
   sudo cat /opt/portal/caddy/pki/authorities/local/root.crt > ~/portal-root.crt
   openssl x509 -in ~/portal-root.crt -noout -fingerprint -sha1
   ```

2. 각 기기로 옮겨 설치한다. 받은 파일의 지문이 1과 같은지 먼저 확인한다(Windows PowerShell: `(Get-PfxCertificate portal-root.crt).Thumbprint`).

   | 기기 | 방법 |
   |---|---|
   | Windows | 관리자 PowerShell에서 `certutil -addstore -f Root portal-root.crt`. 여러 대면 그룹 정책으로 배포한다 |
   | macOS | 키체인 접근의 '시스템'에 넣고, 인증서를 열어 '항상 신뢰'로 바꾼다 |
   | iPhone, iPad | 파일을 열어 프로파일을 설치한 뒤, 설정 > 일반 > 정보 > 인증서 신뢰 설정에서 켠다 |
   | Android | 설정에서 'CA 인증서'를 찾아 설치한다 |

3. 브라우저를 다시 열어 경고 없이 접속되는지 본다.

## 5. 백업

```bash
sudo /opt/portal/app/deploy/ubuntu/backup.sh /srv/portal-backup
```

서비스를 멈추지 않는다. `/srv/portal-backup/portal-날짜-시각` 폴더에 DB(`db.sql`), 올린 파일 전체(`files`)와 그 목록, 버전과 확인용 해시(`backup.json`)가 들어간다. 이름이 `.partial`로 끝나는 폴더는 만들다 만 것이라 쓸 수 없고 지워도 된다.

- **백업 폴더는 미리 만들지 않는다.** 스크립트가 root만 열 수 있는 폴더로 만든다. 위쪽 폴더까지 root만 고칠 수 있어야 하므로 `/home`, `/tmp` 아래와 네트워크 경로, USB(FAT, exFAT, NTFS)는 쓸 수 없다.
- **`ENCRYPTION_KEYS`는 백업에 없다.** 2번의 4에서 따로 보관한 것이 있어야 완전히 복원된다. 백업과 같은 곳에 두지 않는다.
- 백업에는 이메일, 비밀번호 해시, 비공개 프로그램이 있다.
- **다른 장비에도 복사한다.** 서버가 고장 나면 서버 안의 백업도 잃는다. 복사한 곳의 접근 권한은 직접 정한다.
- 올린 파일 전체를 매번 복사하므로, 보관할 횟수만큼 빈 공간이 필요하다.
- '서버에 없거나 내용이 다릅니다'로 끝나면 백업은 남아 있지만 그 파일은 이미 서버에서 깨진 것이다. 이전 백업의 `files`에서 같은 이름의 파일을 찾아 되돌린다.

  ```bash
  sudo install -o portal-app -g portal-app -m 600 /srv/portal-backup/<이전 백업>/files/<파일 이름> /opt/portal/data/files/
  ```

  어디에도 없으면 포털에서 그 파일을 지우고 다시 올린다. 그대로 두면 매일 실패로 끝나 아래의 예약 백업이 오래된 백업을 지우지 않고, 디스크가 찬다. 어느 프로그램의 파일인지는 [DB에 root로 접속해](#db-비밀번호-교체) 다음으로 찾는다.

  ```sql
  SELECT p.name, f.kind, f.original_name FROM portal.program_files f JOIN portal.programs p ON p.id = f.program_id WHERE f.stored_name = '파일 이름';
  ```

### 매일 자동으로 백업하기

매일 새벽 3시에 백업하고, 성공했을 때만 14일이 지난 백업을 지운다. 최근 3개는 날짜와 관계없이 남긴다.

```bash
sudo /opt/portal/app/deploy/ubuntu/backup-timer.sh enable /srv/portal-backup --keep-days 14
```

한 번 실행해 새 폴더가 생기는지 본다.

```bash
sudo systemctl start portal-backup.service
sudo ls /srv/portal-backup
```

가끔 상태를 확인한다. 다음 실행 시각과 마지막 결과가 나오고, 실패했으면 오류도 나온다.

```bash
sudo /opt/portal/app/deploy/ubuntu/backup-timer.sh status
```

- 백업할 폴더나 날수를 바꾸려면 `enable`을 다시 실행한다. 이 문서의 이전 명령으로 만든 예약 백업에도 쓸 수 있다.
- 끄려면 `backup-timer.sh disable`을 실행한다. 설정과 이미 만든 백업은 남는다.
- 시각은 서버의 시간대(`timedatectl`)를 따른다. 바꾸려면 `/etc/systemd/system/portal-backup.timer`의 `OnCalendar`를 고치고 `enable`을 다시 실행한다.
- 백업한 뒤 다른 장비로 복사하는 명령 등은 `sudo systemctl edit portal-backup.service`로 더한다. `portal-backup.service` 파일을 직접 고치면 `enable`이 바꾸지 않고 멈춘다.

## 6. 업데이트와 설정 변경

1. **먼저 백업한다(5번).** DB 변경은 되돌릴 수 없다. 백업이 끝난 뒤에 다음으로 간다.
2. 새 버전을 **새 폴더**에 받는다. 쓰던 버전의 폴더는 되돌릴 때 필요하므로 지우지 않는다.
3. 새 폴더에서 실행한다.

   ```bash
   sudo deploy/ubuntu/update.sh
   ```

내려받기, 빌드, 설정 검사를 끝낸 뒤에 잠깐 멈추고 바꾼다. 그 전에 실패하면 쓰던 버전이 그대로 돈다.

메일 서버 등 설정을 바꿀 때는 `sudo nano /opt/portal/config/portal.env`로 고치고, 쓰고 있는 버전의 폴더에서 같은 명령을 실행한다. 항목의 설명은 파일 안에 있다. `DB_*`와 `DATA_DIR`은 바꾸지 않는다.

Ubuntu 자체의 보안 업데이트(`unattended-upgrades`)는 켜 둔다. 포털의 MariaDB, Python, Caddy는 Ubuntu가 아니라 [저장소에 적힌 버전](#프로그램-버전)을 쓴다.

### 업데이트가 실패해 포털이 켜지지 않을 때

`sudo journalctl -u portal-app -n 100 --no-pager`로 로그를 본다. 원인을 고칠 수 있으면 `update.sh`를 다시 실행한다. 이전 버전으로 돌아가려면 DB가 바뀌었는지 먼저 확인한다.

```bash
diff <(ls '이전 폴더/backend/migrations/versions') <(ls '새 폴더/backend/migrations/versions')
```

- 아무것도 나오지 않으면 이전 폴더에서 `update.sh`를 실행한다.
- 파일 이름이 나오면 DB가 바뀌었거나 바뀌다 멈췄다. 이전 폴더와 업데이트 직전의 백업으로 7번을 한다.

## 7. 복원

새로 설치한 빈 포털에만 복원한다. 서버를 옮길 때, DB나 파일을 잃었을 때, 업데이트를 되돌릴 때, MariaDB의 버전을 올릴 때 모두 같다. 백업한 때보다 뒤에 바뀐 내용은 없어진다.

**내가 만들고 보관한 백업만 쓴다.** 복원은 저장 장치의 고장이나 덜 끝난 복사로 상한 백업을 찾아내 데이터를 지우기 전에 멈춘다. 누가 일부러 고친 백업은 가려내지 못한다. 고친 사람이 확인용 해시도 고칠 수 있기 때문이다.

1. 같은 서버라면 지금의 포털을 지우지 말고 옆으로 옮겨 둔다. 새 서버면 건너뛴다. 예약 백업은 이때 꺼진다. `portal-old`가 이미 있으면 지우지 말고 다른 이름을 쓴다. 원래 데이터가 거기 있을 수 있다.

   ```bash
   sudo deploy/ubuntu/uninstall.sh
   sudo mv -T /opt/portal /opt/portal-old
   ```

   **이미 있는 MariaDB**를 쓰면 DB가 폴더와 함께 옮겨지지 않으므로 위 대신 다음을 한다. 지금 상태를 백업하고 폴더를 복사한 뒤, `portal` 데이터베이스를 비운다. **백업이 실패하면 멈춘다.** 비운 데이터는 그 백업에만 남는다. 2에서는 `create-db.sh`를 다시 실행하지 않고 `--external-db`를 붙여 설치한다.

   ```bash
   sudo /opt/portal/app/deploy/ubuntu/backup.sh /srv/portal-before
   sudo cp -a /opt/portal /opt/portal-old
   sudo deploy/ubuntu/uninstall.sh --delete-data
   ```

2. 백업한 버전이나 그보다 새 버전으로 설치한다(2번). 백업한 버전은 `backup.json`의 `app`에 있다. 괄호 안이 커밋이며, 저장소 폴더에서 `git checkout <커밋>`을 실행하면 그 버전이 된다. 주소는 전과 같게 한다. **첫 관리자는 만들지 않는다.**
3. `sudo nano /opt/portal/config/portal.env`로 열어 `ENCRYPTION_KEYS`를 따로 보관한 `portal.env`의 값으로 바꾼다. 메일 설정(`SMTP_*`)도 옮긴다. `DB_PASSWORD` 등 나머지는 새 값을 그대로 둔다.
4. 기기에 설치한 루트 인증서를 계속 쓰려면 보관한 인증서로 바꾼다. 공개 인증서나 `--plain-http`면 건너뛴다.

   ```bash
   sudo systemctl stop portal-caddy
   sudo rm -r /opt/portal/caddy/pki /opt/portal/caddy/certificates
   sudo mkdir -p /opt/portal/caddy/pki/authorities
   sudo cp -rT /media/usb/portal-ca /opt/portal/caddy/pki/authorities/local
   sudo chown -R portal-caddy:portal-caddy /opt/portal/caddy
   sudo systemctl start portal-caddy
   ```

5. 복원한다. 회원이나 올린 파일이 하나라도 있으면 아무것도 바꾸지 않고 멈춘다.

   ```bash
   sudo /opt/portal/app/deploy/ubuntu/restore.sh /srv/portal-backup/portal-20270101-030000
   ```

   마지막에 DB의 모든 파일이 있고 내용이 맞는지 확인한다. 중간에 실패하면 포털은 꺼진 채로 있다. 화면에 나온 대로 한다. 보통은 원인을 고친 뒤 같은 명령을 다시 실행한다. 멈춘 포털은 업데이트하거나 제거하고 다시 설치해도 켜지지 않으므로, 새로 시작하려면 1부터 한다.

   파일 몇 개가 없거나 깨졌다고 멈췄고 온전한 백업이 없으면 `--ignore-file-errors`를 붙인다. 그 파일 없이 켜지며, 포털에서 지우고 다시 올려야 한다.

6. 로그인해 목록과 파일 내려받기를 확인하고, 연동과 한도에서 ModelDock 연결을 시험한다. 모든 사용자는 다시 로그인해야 한다. 백업할 때 진행 중이던 자동 정리는 '중단됨'이 된다.
7. 확인이 끝나면 예약 백업을 켜고(새 서버면 5번대로 새로 만들고) 옮겨 둔 폴더를 지운다. `uninstall.sh`는 새 포털의 서비스를 지우므로 쓰지 않는다.

   ```bash
   sudo systemctl enable --now portal-backup.timer
   sudo rm -r /opt/portal-old
   ```

파일만 다시 확인하려면 다음을 실행한다. 아무것도 바꾸지 않는다.

```bash
sudo /opt/portal/app/deploy/ubuntu/cli.sh verify-files
```

백업이 쓸모 있는지는 복원해 봐야 안다. 처음 한 번과 그 뒤 몇 달에 한 번, 시험용 서버에서 1~6을 해 보기를 권한다.

## 8. 제거

```bash
sudo deploy/ubuntu/uninstall.sh
```

서비스, 방화벽 규칙, 프로그램만 지우고 예약 백업을 끈다. DB, 올린 파일, 설정, 인증서는 `/opt/portal`에 남고, 같은 버전으로 `install.sh`를 다시 실행하면 이어서 쓴다.

모두 지우려면 `--delete-data`를 붙인다. 폴더 이름을 입력해야 진행하며 **되돌릴 수 없다.** 백업 폴더는 지우지 않는다. 기기에 설치한 루트 인증서는 각 기기에서 지운다(Windows: `certlm.msc` > 신뢰할 수 있는 루트 인증 기관 > `Caddy Local Authority`).

**이미 있는 MariaDB**를 쓰면 `--delete-data`는 그 서버에서 `portal` 데이터베이스의 내용만 지운다. 빈 데이터베이스와 계정까지 지우려면 `sudo mariadb -u root -p`로 접속해 다음을 실행하고, `sudo rm /root/portal-db.env`를 한다.

```sql
DROP DATABASE portal;
DROP USER 'portal'@'localhost', 'portal'@'127.0.0.1';
```

서비스 계정과 예약 백업의 설정은 남는다. 포털을 다시 쓰지 않고 `portal-old` 같은 폴더도 없으면 지운다.

```bash
sudo rm /etc/systemd/system/portal-backup.service /etc/systemd/system/portal-backup.timer
sudo userdel portal-app
sudo userdel portal-db
sudo userdel portal-caddy
sudo groupdel portal-services
```

## 9. 그 밖의 운영

### 상태와 로그

- `https://portal.example.com/api/health`가 200이면 앱, DB, 파일 폴더가 정상이다. 서비스 셋은 `service.sh`로 함께 다룬다.

  ```bash
  sudo /opt/portal/app/deploy/ubuntu/service.sh status
  sudo /opt/portal/app/deploy/ubuntu/service.sh restart   # start, stop도 같다
  sudo /opt/portal/app/deploy/ubuntu/service.sh logs app --lines 200
  ```

- `start`는 DB, 앱, Caddy 순서로 켜고 접속되는지 확인한다. `stop`은 반대 순서이고, 서버를 다시 켜면 서비스도 다시 켜진다. 백업, 업데이트, 복원 중에는 켜거나 끄지 않는다. 복원하다 멈춘 포털은 켜지 않는다.
- `restart`는 `portal.env`에 틀린 값이 있으면 멈추지 않고 그대로 둔다. 주소와 HTTP(S) 설정은 `update.sh`로만 적용되며(6번), 바꾸고 적용하지 않았으면 `start`와 `restart`가 알리고 멈춘다.
- `logs` 뒤에는 `db`, `app`, `caddy`를 쓸 수 있고, 없으면 셋을 함께 보여 준다. 이어서 보려면 `--follow`를 붙인다. 오늘 것만 보려면 `sudo journalctl -u portal-app --since today`를 쓴다. 오래된 로그는 systemd가 지운다(기본으로 디스크의 10%, 최대 4GB까지 쓴다).
- 앱 로그에 `site checks look offline`이 이어지면 서버가 인터넷에 연결되지 않아 웹사이트 점검의 결과를 버리고 있는 것이다. DNS와 외부로 나가는 방화벽을 확인한다.

### 디스크 공간과 동시 올리기

포털은 **사내에서만** 접속하게 둔다. 한 회원이 동시에 올리는 파일 수에는 제한이 없고, 올리는 중인 파일은 용량 한도(기본 2GB)에 들어가지 않은 채 디스크에 쌓인다. 큰 파일 수십 개를 한꺼번에 보내면 디스크가 차서 DB까지 멈출 수 있다. 저장된 파일은 한도를 넘지 않는다.

- 남은 공간을 `df -h /opt/portal`로 수시로 확인한다.
- 외부에 공개하기 전에는 회원당 동시 올리기와 올리는 시간을 제한하는 개발이 필요하다.

### 암호화 키 교체

`ENCRYPTION_KEYS`는 회원의 GitHub 토큰과 ModelDock 키를 암호화한다. 저장된 값을 새 키로 다시 암호화하는 명령은 없다.

1. 새 키를 만든다.

   ```bash
   head -c 32 /dev/urandom | base64 | tr '+/' '-_'
   ```

2. `portal.env`에서 `ENCRYPTION_KEYS=새 키,이전 키`로 고치고 `sudo systemctl restart portal-app`을 실행한다. 바꾼 `portal.env`를 다시 보관한다.
3. 연동과 한도에서 ModelDock 키를 다시 입력하고, 회원에게 GitHub 토큰을 다시 등록하게 한다. 새로 저장한 값만 새 키를 쓴다.
4. 이전 키는 남겨 둔다. 빼면 그 키로 저장한 값을 읽지 못하며, 화면에는 계속 '등록됨'으로 보인다. 이전 백업을 복원할 때도 필요하다.

키가 유출됐으면 저장된 값도 유출된 것으로 본다. ModelDock 키를 새로 발급하고, 회원에게 GitHub에서 토큰을 폐기하게 한다.

### DB 비밀번호 교체

root로 접속한다. 비밀번호를 물으면 `sudo cat /opt/portal/config/db-root.txt`의 값을 넣는다. `--db-port`를 바꿨으면 3307 대신 그 값을 쓴다.

```bash
sudo sh -c 'exec /opt/portal/tools/mariadb-*/bin/mariadb --no-defaults --protocol=tcp -P 3307 -u root -p'
```

`ALTER USER 'portal'@'localhost' IDENTIFIED BY '새 비밀번호';`를 입력하고 `exit`로 나온다. 비밀번호에는 영문, 숫자, `_`, `-`만 쓴다. `portal.env`의 `DB_PASSWORD`를 같은 값으로 고치고 `sudo systemctl restart portal-app`을 실행한다.

**이미 있는 MariaDB**면 `sudo mariadb -u root -p`로 접속하고, `'portal'@'localhost'`와 `'portal'@'127.0.0.1'`을 모두 같은 비밀번호로 바꾼다. `/root/portal-db.env`의 `DB_PASSWORD`도 고친다.

### 프로그램 버전

받는 프로그램의 버전은 `deploy/ubuntu/tools.conf`에 있고 `update.sh`가 적용한다. MariaDB만 예외다. 올리려면 백업한 뒤 새 버전이 적힌 저장소로 7번을 한다. 이미 있는 MariaDB는 포털이 올리지 않는다.

## 10. 개발

개발하는 컴퓨터에서 저장소의 루트에서 실행한다. 운영 서버에서는 쓰지 않는다. 관리자 권한 없이 실행한다.

| 하는 일 | Windows | Ubuntu |
|---|---|---|
| 개발 서버 시작 (DB, 백엔드 8000, 화면 80) | `scripts\dev\start-dev.bat` | `scripts/dev/start-dev.sh` |
| 개발용 DB 중지 | `scripts\dev\stop-dev.bat` | `scripts/dev/stop-dev.sh` |
| 화면 빌드 | `scripts\build\build.bat` | `scripts/build/build.sh` |
| 전체 검사 (`-E2E`, `--e2e`는 화면 시험까지) | `scripts\build\check.bat` | `scripts/build/check.sh` |

시작하면 `http://localhost`로 접속한다.

- **80 포트가 비어 있어야 한다.** 이 컴퓨터에 포털을 설치해 두었으면 그 Caddy가 80을 쓰므로 먼저 끈다(Windows: `Stop-Service PortalCaddy`, Ubuntu: `sudo /opt/portal/app/deploy/ubuntu/service.sh stop`).
- Ubuntu의 일반 계정은 80을 열 수 없다. 한 번 `sudo sysctl -w net.ipv4.ip_unprivileged_port_start=80`을 실행한다(재부팅하면 원래대로 돌아간다).
- `.env`가 없으면 처음 시작할 때 만든다. 전에 만든 `.env`에 `PUBLIC_ORIGIN=http://localhost:5173`이 있으면 `http://localhost`로 고친다. 고치지 않으면 로그인할 수 없다.
- 첫 관리자는 `backend` 폴더에서 `uv run --env-file ../.env python -m app.cli create-admin`으로 만든다.

필요한 프로그램과 자세한 설명은 [scripts/README.md](scripts/README.md)와 [backend/README.md](backend/README.md)에 있다.
