# 프로그램 관리 포털

사내 프로그램을 등록하고 찾고 내려받는 웹 포털이다. 이 문서는 Windows 서버에 설치하고 운영하는 방법이다. 개발은 [backend/README.md](backend/README.md), 설계는 [TRD.md](TRD.md)를 본다.

명령은 모두 **관리자 권한으로 연 Windows PowerShell**에서 실행한다. `portal.example.com`과 `D:\PortalBackup`은 실제 값으로 바꾼다. 경로에 빈칸이 있으면 작은따옴표로 감싼다.

`deploy\windows\...`로 시작하는 명령은 **설치나 마지막 업데이트에 쓴 저장소 폴더**(예: `$HOME\portal-source`)에서, `C:\Portal\...`로 시작하는 명령은 어디서나 실행한다.

## 1. 준비

- 64비트 Windows Server 2019 이상 또는 Windows 10(1809)·11, NTFS 드라이브, 인터넷 연결
- 빈 디스크 공간 3GB와 올린 파일이 쓸 공간. 백업할 곳은 따로 필요하다(5번).
- 이 저장소를 읽을 수 있는 GitHub 계정. 비공개 저장소라 권한이 없으면 받을 수 없다.
- 80과 443 포트가 비어 있어야 한다. IIS가 있으면 끈다.
- 서버에서 `https://api.github.com`으로 나갈 수 있어야 한다. 자동 정리와 하루 한 번의 저장소 변경 확인이 쓴다. 포털은 프록시 설정을 쓰지 않으므로 바로 연결돼야 한다. 나갈 수 없는 서버이면 설치한 뒤 `portal.env`에 `BACKGROUND_CHECKS=false`를 넣어 변경 확인을 끈다. 이 값은 아래의 접속 점검도 함께 끈다.
- 서버가 '운영 중'인 웹사이트의 주소를 10분마다 점검한다. DNS와, 외부로 나가는 80, 443, 등록한 사이트의 포트가 막혀 있으면 사이트가 모두 장애로 보일 수 있다.
- **서버에 일반 사용자 계정을 두지 않는다.** 서버에 로그인할 수 있는 사람은 앱이 멈춘 사이에 그 포트를 가로챌 수 있다.
- 포털의 주소를 정하고, 접속할 모든 기기에서 그 이름이 서버의 IP로 연결되게 한다(사내 DNS나 각 기기의 `hosts` 파일). 이름은 포털에만 쓴다. 브라우저가 이 이름을 https로만 열기 때문이다.

Python, Node.js, MariaDB, Caddy는 설치 스크립트가 받는다. 서버에 이미 있는 MariaDB는 쓰지도 바꾸지도 않는다.

## 2. 설치

1. 이 저장소를 관리자 계정의 사용자 폴더에 받는다. 다른 사용자가 고칠 수 있는 곳에 두지 않는다. GitHub 로그인을 물으면 위의 계정으로 로그인한다.

   ```powershell
   cd $HOME
   git clone https://github.com/suhwanju-ai/vibeProgramMgmt.git portal-source
   cd portal-source
   ```

   Git이 없으면 GitHub에 로그인해 ZIP으로 받아 풀고, `backend`와 `deploy`가 바로 보이는 폴더로 이동한다. ZIP에는 버전 정보가 없어 백업에도 남지 않는다. 받은 날짜를 적어 두고 그 폴더를 보관한다. Git을 권한다.

2. 설치한다. 몇 분 걸린다.

   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1 -PublicOrigin https://portal.example.com
   ```

   `C:\Portal`에 설치되고 서비스 `PortalDB`, `PortalApp`, `PortalCaddy`가 시작된다. 서버를 켜면 자동으로 시작한다.

   | 선택 항목 | 쓰는 때 |
   |---|---|
   | `-CaddyTls admin@example.com` | 인터넷에 공개된 도메인. 인증서를 자동으로 받으므로 4번이 필요 없다. 외부에서 80과 443으로 접속할 수 있어야 한다 |
   | `-InstallDir D:\Portal` | 다른 드라이브. 드라이브 바로 아래만 된다. 이 문서의 다른 스크립트에도 똑같이 붙인다 |
   | `-DbPort 3308`, `-AppPort 8001` | 3307이나 8000을 다른 프로그램이 쓸 때 |

   실패하면 마지막에 할 일이 나온다. 공개 인증서를 받지 못해 끝에서만 실패했으면 서비스는 이미 돌고 있다. DNS와 방화벽을 고친 뒤 `update.ps1`을 실행한다.

3. **암호화 키와 인증서를 따로 보관한다.** 아래 둘은 백업에 들어가지 않는다. USB 등 백업과 다른 안전한 곳에 복사한다(예: `E:\`). 인증서 폴더는 전에 복사한 것이 있으면 이름을 바꿔 둔다. 있는 폴더에 복사하면 그 안에 섞인다.

   ```powershell
   Copy-Item C:\Portal\config\portal.env E:\portal.env
   if (Test-Path E:\portal-ca) { Write-Warning 'E:\portal-ca의 이름을 바꾸고 다시 하세요. 복사하지 않았습니다.' }
   else { Copy-Item C:\Portal\caddy\pki\authorities\local E:\portal-ca -Recurse }
   ```

   | 파일 | 잃으면 |
   |---|---|
   | `portal.env`의 `ENCRYPTION_KEYS` | 저장된 GitHub 토큰과 ModelDock 키를 되살릴 수 없다. 모두 다시 등록해야 한다 |
   | `portal-ca` 폴더 | 새 루트 인증서를 모든 기기에 설치할 때까지 접속할 수 없다 |

   둘 다 비밀이다. `portal-ca`의 `root.key`를 가진 사람은 포털을 쓰는 기기를 속일 수 있다. `portal.env`를 고치면 다시 복사한다.

4. 설치를 확인한다. 서비스, 계정, 폴더 권한, 방화벽을 읽기만 하고, 결과와 사람이 할 일(다른 기기에서 접속, 재부팅)을 `$HOME`의 `portal-verify-날짜-시각.txt`에 남긴다. 비밀 값은 넣지 않는다.

   ```powershell
   powershell -ExecutionPolicy Bypass -File C:\Portal\app\deploy\windows\verify.ps1
   ```

   쓰는 사람이 없을 때 `-TestRestart`를 붙이면 서비스를 하나씩 강제로 끝내 다시 시작하는지도 본다. 포털이 1~2분쯤 끊긴다.

## 3. 첫 관리자

`C:\Portal\app\backend`에서 실행해야 한다. 이메일, 이름, 비밀번호(10자 이상)를 차례로 묻는다. 끝나면 그 폴더에서 나온다. 창이 그 폴더에 있으면 업데이트할 때 폴더를 바꾸지 못한다. **백업을 복원할 서버라면 만들지 말고 7번으로 간다.**

```powershell
cd C:\Portal\app\backend
.\.venv\Scripts\python.exe -m app.cli --env-file C:\Portal\config\portal.env create-admin
cd $HOME
```

로그인한 뒤 할 일은 다음과 같다.

- 회원 관리(`/admin/members`): 가입한 사람을 승인한다. 메일 서버를 설정하지 않았으면 비밀번호 재설정 링크도 여기서 만든다.
- 분류 관리(`/admin/categories`), 연동과 한도(`/admin/integrations`): 분류, ModelDock 주소와 키, 한도를 정한다. ModelDock이 같은 서버에 있으면 주소는 `http://localhost:<포트>`이다.

관리자가 모두 로그인할 수 없게 되면 같은 명령을 다른 이메일로 실행한다.

## 4. 접속할 기기에 루트 인증서 설치

공개 인증서를 쓰면 건너뛴다. 인증서를 설치하지 않은 기기에는 보안 경고가 나온다.

1. 서버에서 `root.crt`를 꺼내고 지문을 적어 둔다. **`root.key`는 절대 나눠 주지 않는다.**

   ```powershell
   Copy-Item C:\Portal\caddy\pki\authorities\local\root.crt $HOME\Desktop\portal-root.crt
   (Get-PfxCertificate $HOME\Desktop\portal-root.crt).Thumbprint
   ```

2. 각 기기로 옮겨 설치한다. 받은 파일의 지문이 1과 같은지 먼저 확인한다.

   | 기기 | 방법 |
   |---|---|
   | Windows | 관리자 PowerShell에서 `certutil -addstore -f Root portal-root.crt`. 여러 대면 그룹 정책으로 배포한다 |
   | macOS | 키체인 접근의 '시스템'에 넣고, 인증서를 열어 '항상 신뢰'로 바꾼다 |
   | iPhone, iPad | 파일을 열어 프로파일을 설치한 뒤, 설정 > 일반 > 정보 > 인증서 신뢰 설정에서 켠다 |
   | Android | 설정에서 'CA 인증서'를 찾아 설치한다 |

3. 브라우저를 다시 열어 경고 없이 접속되는지 본다.

## 5. 백업

```powershell
powershell -ExecutionPolicy Bypass -File C:\Portal\app\deploy\windows\backup.ps1 D:\PortalBackup
```

서비스를 멈추지 않는다. `D:\PortalBackup\portal-날짜-시각` 폴더에 DB(`db.sql`), 올린 파일 전체(`files`)와 그 목록, 버전과 확인용 해시(`backup.json`)가 들어간다. 이름이 `.partial`로 끝나는 폴더는 만들다 만 것이라 쓸 수 없고 지워도 된다.

- **`D:\PortalBackup`은 미리 만들지 않는다.** 스크립트가 관리자만 열 수 있는 폴더로 만든다. 직접 만든 폴더는 다른 계정도 고칠 수 있어 거절한다. 드라이브 최상위(`D:\`)와 네트워크 경로도 쓸 수 없다.
- **`ENCRYPTION_KEYS`는 백업에 없다.** 2번의 3에서 따로 보관한 것이 있어야 완전히 복원된다. 백업과 같은 곳에 두지 않는다.
- 백업에는 이메일, 비밀번호 해시, 비공개 프로그램이 있다. NTFS 드라이브에 만든다.
- **다른 장비에도 복사한다.** 서버가 고장 나면 서버 안의 백업도 잃는다. 복사한 곳의 접근 권한은 직접 정한다.
- 올린 파일 전체를 매번 복사하므로, 보관할 횟수만큼 빈 공간이 필요하다.
- '서버에 없거나 내용이 다릅니다'로 끝나면 백업은 남아 있지만 그 파일은 이미 서버에서 깨진 것이다. 이전 백업의 `files`에서 같은 이름의 파일을 찾아 `C:\Portal\data\files`에 넣는다. 어디에도 없으면 포털에서 그 파일을 지우고 다시 올린다. 그대로 두면 매일 실패로 끝나 아래의 예약 작업이 오래된 백업을 지우지 않고, 디스크가 찬다. 어느 프로그램의 파일인지는 [DB에 root로 접속해](#db-비밀번호-교체) 다음으로 찾는다.

  ```sql
  SELECT p.name, f.kind, f.original_name FROM portal.program_files f JOIN portal.programs p ON p.id = f.program_id WHERE f.stored_name = '파일 이름';
  ```

### 매일 자동으로 백업하기

매일 새벽 3시에 백업하고, 성공했을 때만 14일이 지난 백업을 지우는 예다. 최근 3개는 날짜와 관계없이 남긴다. 한 번에 붙여 넣는다.

```powershell
$command = @'
$ErrorActionPreference = 'Stop'
& C:\Portal\app\deploy\windows\backup.ps1 D:\PortalBackup
Get-ChildItem D:\PortalBackup -Directory | Where-Object Name -match '^portal-\d{8}-\d{6}$' | Sort-Object Name -Descending | Select-Object -Skip 3 |
    Where-Object CreationTime -lt (Get-Date).AddDays(-14) | Remove-Item -Recurse -Force
'@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
Register-ScheduledTask -TaskName PortalBackup `
    -Action (New-ScheduledTaskAction -Execute powershell.exe -Argument "-NoProfile -ExecutionPolicy Bypass -EncodedCommand $encoded") `
    -Trigger (New-ScheduledTaskTrigger -Daily -At 03:00) `
    -Principal (New-ScheduledTaskPrincipal -UserId SYSTEM -LogonType ServiceAccount -RunLevel Highest) `
    -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries)
```

한 번 실행해 새 폴더가 생기는지 보고, 가끔 결과를 확인한다. `LastTaskResult`가 0이 아니면 실패한 것이므로 위의 백업 명령을 직접 실행해 오류를 본다.

```powershell
Start-ScheduledTask PortalBackup
Get-ScheduledTaskInfo PortalBackup | Select-Object LastRunTime, LastTaskResult
```

## 6. 업데이트와 설정 변경

1. **먼저 백업한다(5번).** DB 변경은 되돌릴 수 없다. 백업이 끝난 뒤에 다음으로 간다.
2. 새 버전을 **새 폴더**에 받는다. 쓰던 버전의 폴더는 되돌릴 때 필요하므로 지우지 않는다.
3. 새 폴더에서 실행한다.

   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\windows\update.ps1
   ```

내려받기, 빌드, 설정 검사를 끝낸 뒤에 잠깐 멈추고 바꾼다. 그 전에 실패하면 쓰던 버전이 그대로 돈다.

메일 서버 등 설정을 바꿀 때는 `notepad C:\Portal\config\portal.env`로 고치고, 쓰고 있는 버전의 폴더에서 같은 명령을 실행한다. 항목의 설명은 파일 안에 있다. `DB_*`와 `DATA_DIR`은 바꾸지 않는다.

### 업데이트가 실패해 포털이 켜지지 않을 때

`C:\Portal\logs\app`의 로그를 본다. 원인을 고칠 수 있으면 `update.ps1`을 다시 실행한다. 이전 버전으로 돌아가려면 DB가 바뀌었는지 먼저 확인한다.

```powershell
Compare-Object (Get-ChildItem '이전 폴더\backend\migrations\versions' -Name) (Get-ChildItem '새 폴더\backend\migrations\versions' -Name)
```

- 아무것도 나오지 않으면 이전 폴더에서 `update.ps1`을 실행한다.
- 파일 이름이 나오면 DB가 바뀌었거나 바뀌다 멈췄다. 이전 폴더와 업데이트 직전의 백업으로 7번을 한다.

## 7. 복원

새로 설치한 빈 포털에만 복원한다. 서버를 옮길 때, DB나 파일을 잃었을 때, 업데이트를 되돌릴 때, MariaDB의 버전을 올릴 때 모두 같다. 백업한 때보다 뒤에 바뀐 내용은 없어진다.

**내가 만들고 보관한 백업만 쓴다.** 복원은 저장 장치의 고장이나 덜 끝난 복사로 상한 백업을 찾아내 데이터를 지우기 전에 멈춘다. 누가 일부러 고친 백업은 가려내지 못한다. 고친 사람이 확인용 해시도 고칠 수 있기 때문이다.

1. 같은 서버라면 지금의 포털을 지우지 말고 옆으로 옮겨 둔다. 새 서버면 건너뛴다. 예약 백업은 이때 꺼진다. `Portal-old`가 이미 있으면 지우지 말고 다른 이름을 쓴다. 원래 데이터가 거기 있을 수 있다.

   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\windows\uninstall.ps1
   Rename-Item C:\Portal Portal-old
   ```

2. 백업한 버전이나 그보다 새 버전으로 설치한다(2번). 백업한 버전은 `backup.json`의 `app`에 있다. 괄호 안이 커밋이며, 저장소 폴더에서 `git checkout <커밋>`을 실행하면 그 버전이 된다. 커밋이 없으면 그때 쓴 폴더를 쓴다. 주소는 전과 같게 한다. **첫 관리자는 만들지 않는다.**
3. `notepad C:\Portal\config\portal.env`를 열어 `ENCRYPTION_KEYS`를 따로 보관한 `portal.env`의 값으로 바꾼다. 메일 설정(`SMTP_*`)도 옮긴다. `DB_PASSWORD` 등 나머지는 새 값을 그대로 둔다.
4. 기기에 설치한 루트 인증서를 계속 쓰려면 보관한 인증서로 바꾼다. 공개 인증서면 건너뛴다.

   ```powershell
   Stop-Service PortalCaddy
   Remove-Item C:\Portal\caddy\pki, C:\Portal\caddy\certificates -Recurse
   New-Item -ItemType Directory C:\Portal\caddy\pki\authorities
   Copy-Item E:\portal-ca C:\Portal\caddy\pki\authorities\local -Recurse
   Start-Service PortalCaddy
   ```

5. 복원한다. 회원이나 올린 파일이 하나라도 있으면 아무것도 바꾸지 않고 멈춘다.

   ```powershell
   powershell -ExecutionPolicy Bypass -File C:\Portal\app\deploy\windows\restore.ps1 D:\PortalBackup\portal-20270101-030000
   ```

   마지막에 DB의 모든 파일이 있고 내용이 맞는지 확인한다. 중간에 실패하면 포털은 꺼진 채로 있다. 화면에 나온 대로 한다. 보통은 원인을 고친 뒤 같은 명령을 다시 실행한다. 멈춘 포털은 업데이트하거나 제거하고 다시 설치해도 켜지지 않으므로, 새로 시작하려면 1부터 한다.

   파일 몇 개가 없거나 깨졌다고 멈췄고 온전한 백업이 없으면 `-IgnoreFileErrors`를 붙인다. 그 파일 없이 켜지며, 포털에서 지우고 다시 올려야 한다.

6. 로그인해 목록과 파일 내려받기를 확인하고, 연동과 한도에서 ModelDock 연결을 시험한다. 모든 사용자는 다시 로그인해야 한다. 백업할 때 진행 중이던 자동 정리는 '중단됨'이 된다.
7. 확인이 끝나면 예약 백업을 켜고(새 서버면 5번대로 새로 만들고) 옮겨 둔 폴더를 지운다. `uninstall.ps1`은 새 포털의 서비스를 지우므로 쓰지 않는다.

   ```powershell
   Enable-ScheduledTask PortalBackup
   Remove-Item C:\Portal-old -Recurse -Force
   ```

파일만 다시 확인하려면 다음을 실행한다. 아무것도 바꾸지 않는다.

```powershell
cd C:\Portal\app\backend
.\.venv\Scripts\python.exe -m app.cli --env-file C:\Portal\config\portal.env verify-files
cd $HOME
```

백업이 쓸모 있는지는 복원해 봐야 안다. 처음 한 번과 그 뒤 몇 달에 한 번, 시험용 PC에서 1~6을 해 보기를 권한다.

## 8. 제거

```powershell
Unregister-ScheduledTask PortalBackup
powershell -ExecutionPolicy Bypass -File deploy\windows\uninstall.ps1
```

서비스와 프로그램만 지운다. DB, 올린 파일, 설정, 인증서는 `C:\Portal`에 남고, 같은 버전으로 `install.ps1`을 다시 실행하면 이어서 쓴다.

모두 지우려면 `-DeleteData`를 붙인다. 폴더 이름을 입력해야 진행하며 **되돌릴 수 없다.** 백업 폴더는 지우지 않는다. 기기에 설치한 루트 인증서는 각 기기에서 지운다(Windows: `certlm.msc` > 신뢰할 수 있는 루트 인증 기관 > `Caddy Local Authority`).

## 9. 그 밖의 운영

### 상태와 로그

- `https://portal.example.com/api/health`가 200이면 앱, DB, 파일 폴더가 정상이다. 서비스는 `Get-Service Portal*`로 본다.
- 로그는 `C:\Portal\logs`의 `app`, `caddy`, `db`에 있다. 앱 로그에 `site checks look offline`이 이어지면 서버가 인터넷에 연결되지 않아 웹사이트 점검의 결과를 버리고 있는 것이다. DNS와 외부로 나가는 방화벽을 확인한다.

### 디스크 공간과 동시 올리기

포털은 **사내에서만** 접속하게 둔다. 한 회원이 동시에 올리는 파일 수에는 제한이 없고, 올리는 중인 파일은 용량 한도(기본 2GB)에 들어가지 않은 채 디스크에 쌓인다. 큰 파일 수십 개를 한꺼번에 보내면 디스크가 차서 DB까지 멈출 수 있다. 저장된 파일은 한도를 넘지 않는다.

- 드라이브의 남은 공간을 수시로 확인한다.
- 외부에 공개하기 전에는 회원당 동시 올리기와 올리는 시간을 제한하는 개발이 필요하다.

### 암호화 키 교체

`ENCRYPTION_KEYS`는 회원의 GitHub 토큰과 ModelDock 키를 암호화한다. 저장된 값을 새 키로 다시 암호화하는 명령은 없다.

1. 새 키를 만든다.

   ```powershell
   C:\Portal\app\backend\.venv\Scripts\python.exe -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
   ```

2. `portal.env`에서 `ENCRYPTION_KEYS=새 키,이전 키`로 고치고 `Restart-Service PortalApp`을 실행한다. 바꾼 `portal.env`를 다시 보관한다.
3. 연동과 한도에서 ModelDock 키를 다시 입력하고, 회원에게 GitHub 토큰을 다시 등록하게 한다. 새로 저장한 값만 새 키를 쓴다.
4. 이전 키는 남겨 둔다. 빼면 그 키로 저장한 값을 읽지 못하며, 화면에는 계속 '등록됨'으로 보인다. 이전 백업을 복원할 때도 필요하다.

키가 유출됐으면 저장된 값도 유출된 것으로 본다. ModelDock 키를 새로 발급하고, 회원에게 GitHub에서 토큰을 폐기하게 한다.

### DB 비밀번호 교체

root로 접속한다. 비밀번호를 물으면 `C:\Portal\config\db-root.txt`의 값을 넣는다. `DB_PORT`를 바꿨으면 3307 대신 그 값을 쓴다.

```powershell
& (Get-Item C:\Portal\tools\mariadb-*\bin\mariadb.exe).FullName --no-defaults --protocol=tcp -P 3307 -u root -p
```

`ALTER USER 'portal'@'localhost' IDENTIFIED BY '새 비밀번호';`를 입력하고 `exit`로 나온다. 비밀번호에는 영문, 숫자, `_`, `-`만 쓴다. `portal.env`의 `DB_PASSWORD`를 같은 값으로 고치고 `Restart-Service PortalApp`을 실행한다.

### 프로그램 버전

받는 프로그램의 버전은 `deploy\windows\tools.psd1`에 있고 `update.ps1`이 적용한다. MariaDB만 예외다. 올리려면 백업한 뒤 새 버전이 적힌 저장소로 7번을 한다.
