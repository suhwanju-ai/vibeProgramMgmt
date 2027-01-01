# 여러 스크립트가 함께 쓰는 함수. 직접 실행하지 않는다. Windows PowerShell 5.1

function Invoke-Checked {
    # 외부 프로그램을 실행하고 실패하면 멈춘다. 비밀 값은 인자로 넘기지 않는다.
    param([Parameter(Mandatory)][string]$File, [string[]]$Arguments = @())
    & $File @Arguments | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "실패(종료 코드 $LASTEXITCODE): $File" }
}

function Write-Text {
    # Windows PowerShell의 Set-Content는 BOM이나 다른 인코딩을 쓰므로 직접 쓴다.
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$Text)
    [IO.File]::WriteAllText($Path, $Text, (New-Object Text.UTF8Encoding $false))
}

function Start-WithInput([Diagnostics.ProcessStartInfo]$Start) {
    # UTF-8 콘솔(chcp 65001)에서는 Start가 표준 입력에 BOM을 먼저 써서 첫 문장이 틀리게 된다.
    $encoding = [Console]::InputEncoding
    [Console]::InputEncoding = [Text.Encoding]::ASCII
    try { [Diagnostics.Process]::Start($Start) }
    finally { [Console]::InputEncoding = $encoding }
}

function New-MariaDbInstance {
    # 새 데이터 폴더와 my.ini를 만들고 계정을 정한다. 비밀번호는 표준 입력으로만 넘기며, 서버가 접속을
    # 받지 않는 bootstrap 방식이라 빈 비밀번호의 root에 접속할 수 있는 순간이 없다.
    param(
        [Parameter(Mandatory)][string]$MariaDbDir,
        [Parameter(Mandatory)][string]$DataDir,
        [Parameter(Mandatory)][string]$IniPath,
        [Parameter(Mandatory)][int]$Port,
        [Parameter(Mandatory)][string]$ErrorLog,
        [Parameter(Mandatory)][string]$RootPassword,
        [Parameter(Mandatory)][string]$PortalPassword
    )
    foreach ($password in $RootPassword, $PortalPassword) {
        if ($password -notmatch '^[A-Za-z0-9_-]+$') { throw 'DB 비밀번호는 영문, 숫자, _, -만 쓸 수 있습니다.' }
    }
    if (Test-Path $DataDir) { throw "이미 있는 데이터 폴더입니다: $DataDir" }

    Invoke-Checked "$MariaDbDir\bin\mariadb-install-db.exe" @("--datadir=$DataDir")
    Remove-Item "$DataDir\my.ini" -ErrorAction SilentlyContinue  # 아래 파일만 쓴다.
    Write-Text $IniPath @"
[mariadbd]
basedir=$($MariaDbDir -replace '\\', '/')
datadir=$($DataDir -replace '\\', '/')
log-error=$($ErrorLog -replace '\\', '/')
# 이 컴퓨터에서만 접속할 수 있다.
bind-address=127.0.0.1
port=$Port
character-set-server=utf8mb4
collation-server=utf8mb4_uca1400_as_ci
"@
    $sql = @"
FLUSH PRIVILEGES;
DELETE FROM mysql.global_priv WHERE User IN ('', 'root') AND Host <> 'localhost';
DROP DATABASE IF EXISTS test;
DELETE FROM mysql.db WHERE Db LIKE 'test%';
FLUSH PRIVILEGES;
ALTER USER 'root'@'localhost' IDENTIFIED BY '$RootPassword';
CREATE DATABASE portal CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_as_ci;
CREATE USER 'portal'@'localhost' IDENTIFIED BY '$PortalPassword';
GRANT ALL PRIVILEGES ON portal.* TO 'portal'@'localhost';
"@
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = "$MariaDbDir\bin\mariadbd.exe"
    $start.Arguments = "--defaults-file=`"$IniPath`" --bootstrap"
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $process = Start-WithInput $start
    # bootstrap은 한 줄에 문장 하나를 읽는다.
    $process.StandardInput.Write(($sql -replace "`r", '') + "`n")
    $process.StandardInput.Close()
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw "DB 계정을 만들지 못했습니다. 로그: $ErrorLog" }
}

# --- 운영 설치 ---

$Services = 'PortalDB', 'PortalApp', 'PortalCaddy'
$TrustedSids = 'S-1-5-32-544', 'S-1-5-18'  # 관리자, SYSTEM. 첫 번째가 설치 폴더의 주인이다.
$Marker = '.portal'  # install.ps1이 만든 폴더라는 표시
$RestoreMarker = 'config\restore-unfinished'  # 있으면 복원하다 멈춘 것이라 DB와 파일이 온전하지 않다. app/serve.py도 보고 시작하지 않는다.

function Assert-Administrator {
    $identity = New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw '관리자 권한으로 연 PowerShell에서 실행하세요.'
    }
}

function New-Secret([switch]$Fernet) {
    $bytes = New-Object byte[] 32
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    $random.GetBytes($bytes)
    $random.Dispose()
    if ($Fernet) { return [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_') }
    -join ($bytes | ForEach-Object { $_.ToString('x2') })
}

function Get-ServiceSid([string]$Name) {
    # 서비스마다 하나인 계정 'NT SERVICE\이름'의 SID. icacls는 서비스를 만든 뒤에만 이 SID를 받는다.
    $match = [regex]::Match((& sc.exe showsid $Name | Out-String), 'S-1-5-80(-\d+){5}')
    if (-not $match.Success) { throw "서비스 SID를 알 수 없습니다: $Name" }
    '*' + $match.Value
}

function Remove-Folder([string]$Path) {
    # 다 지우지 못하면 멈춘다. 남은 파일을 온전한 것으로 보고 쓰지 않게 한다.
    if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Recurse -Force }
}

function New-LockedFolder([string]$Path) {
    # 관리자와 SYSTEM만 열 수 있는 권한으로 만든다. 만든 뒤에 잠그면 그 틈에 다른 사용자가 파일을 넣을 수 있다.
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner((New-Object Security.Principal.SecurityIdentifier $TrustedSids[0]))
    foreach ($sid in $TrustedSids) {
        $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule (
                    (New-Object Security.Principal.SecurityIdentifier $sid), 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')))
    }
    # 그사이 누가 먼저 만들었으면 그 폴더를 그대로 둔다. 부르는 쪽이 Assert-LockedFolder로 거른다.
    [IO.Directory]::CreateDirectory($Path, $acl) | Out-Null
}

function Assert-NoForeignAccess([string]$Path, [int]$Forbidden, [string[]]$Trusted, [switch]$ThisFolderOnly) {
    $sidType = [Security.Principal.SecurityIdentifier]
    $acl = [IO.Directory]::GetAccessControl($Path)
    $owner = $acl.GetOwner($sidType).Value
    if ($Trusted -notcontains $owner) { throw "폴더의 주인이 관리자가 아닙니다. 쓰지 않습니다: $Path ($owner)" }
    foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {
        if ($rule.AccessControlType -ne 'Allow' -or $Trusted -contains $rule.IdentityReference.Value) { continue }
        if ($ThisFolderOnly -and ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { continue }
        if ([int]$rule.FileSystemRights -band $Forbidden) {
            throw "관리자가 아닌 계정이 바꿀 수 있는 폴더입니다. 쓰지 않습니다: $Path ($($rule.IdentityReference.Value))"
        }
    }
}

function Assert-LockedFolder([string]$Root) {
    # 이 폴더의 프로그램을 관리자 권한으로 실행하므로, 다른 사용자가 만들었거나 고칠 수 있는 폴더는 쓰지 않는다.
    # 권한만 고쳐 쓰면 이미 넣어 둔 파일이 남으므로 고치지 않고 멈춘다.
    $drive = [IO.Path]::GetPathRoot($Root)
    if ((New-Object IO.DriveInfo $drive).DriveFormat -notin 'NTFS', 'ReFS') { throw "폴더 권한이 없는 드라이브입니다: $drive" }
    # 드라이브에서는 이 폴더를 지우거나 이름을 바꿀 수 있는 권한(하위 항목 삭제, 권한 변경, 소유권, 전체)만 막는다.
    $trustedInstaller = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
    Assert-NoForeignAccess $drive 0x100C0040 ($TrustedSids + $trustedInstaller) -ThisFolderOnly
    # 그 사이의 폴더(백업 폴더에만 있다)는 자신을 지우거나 이름을 바꿀 수 있는 권한도 막는다.
    for ($folder = $Root; $folder -ne $drive; $folder = [IO.Path]::GetDirectoryName($folder)) {
        if ([IO.File]::GetAttributes($folder) -band [IO.FileAttributes]::ReparsePoint) { throw "링크인 폴더는 쓰지 않습니다: $folder" }
        if ($folder -ne $Root) { Assert-NoForeignAccess $folder 0x100D0040 ($TrustedSids + $trustedInstaller) -ThisFolderOnly }
    }
    # 읽기와 실행(0x1200A9) 말고는 모두 막는다.
    Assert-NoForeignAccess $Root (-bnot 0x1200A9) $TrustedSids
}

function Assert-PortalFolder([string]$Root) {
    if (-not (Test-Path -LiteralPath "$Root\$Marker")) { throw "포털이 설치된 폴더가 아닙니다: $Root" }
    Assert-LockedFolder $Root
}

function Set-PortalAcl([string]$Root) {
    # 서비스를 만든 뒤에 부른다. 서비스마다 필요한 곳만 연다. portal.env는 관리자와 앱만, db-root.txt는 관리자만 읽는다.
    $db, $app, $caddy = $Services | ForEach-Object { Get-ServiceSid $_ }
    $grants = @(
        @('.', "${db}:RX", "${app}:RX", "${caddy}:RX"),  # 이 폴더만. 아래로 이어지지 않는다.
        @('config', "${db}:RX", "${app}:RX", "${caddy}:RX"),
        @('logs', "${db}:RX", "${app}:RX", "${caddy}:RX"),
        @('tools', "${db}:(OI)(CI)RX", "${app}:(OI)(CI)RX", "${caddy}:(OI)(CI)RX"),
        @('services', "${app}:(OI)(CI)RX", "${caddy}:(OI)(CI)RX"),
        @('app', "${app}:(OI)(CI)RX"),
        @('data', "${app}:(OI)(CI)M"),
        @('mysql', "${db}:(OI)(CI)M"),
        @('caddy', "${caddy}:(OI)(CI)M"),
        @('logs\db', "${db}:(OI)(CI)M"),
        @('logs\app', "${app}:(OI)(CI)M"),
        @('logs\caddy', "${caddy}:(OI)(CI)M"),
        @('config\my.ini', "${db}:R"),
        @('config\portal.env', "${app}:R"),
        @('config\Caddyfile', "${caddy}:R"),
        @('config\caddy.env', "${caddy}:R")
    )
    foreach ($grant in $grants) {
        Invoke-Checked icacls.exe (@((Join-Path $Root $grant[0]), '/grant:r') + $grant[1..($grant.Count - 1)] + '/Q')
    }
}

function Install-Tool([string]$Root, [string]$Name) {
    # 받아서 SHA-256을 확인한 것만 쓴다. 버전마다 폴더가 달라 실행 중인 프로그램을 덮어쓰지 않는다.
    $tool = (Import-PowerShellDataFile "$PSScriptRoot\tools.psd1").Downloads[$Name]
    $target = "$Root\tools\$Name-$($tool.Version)"
    if (-not (Test-Path $target)) {
        Write-Host "$Name $($tool.Version) 받는 중"
        $work = "$Root\build\$Name"
        Remove-Folder $work
        New-Item -ItemType Directory $work | Out-Null
        $file = Join-Path $work (Split-Path $tool.Url -Leaf)
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        (New-Object Net.WebClient).DownloadFile($tool.Url, $file)
        if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $tool.Sha256) { throw "SHA-256이 다릅니다: $($tool.Url)" }
        if ($file -like '*.zip') {
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            [IO.Compression.ZipFile]::ExtractToDirectory($file, "$work\out")
        }
        else {
            New-Item -ItemType Directory "$work\out" | Out-Null
            Move-Item $file "$work\out"
        }
        # 폴더 하나로 묶인 압축 파일은 그 안을 쓴다.
        $items = @(Get-ChildItem "$work\out")
        $source = if ($items.Count -eq 1 -and $items[0].PSIsContainer) { $items[0].FullName } else { "$work\out" }
        Move-Item $source $target
        Remove-Item $work -Recurse -Force
    }
    $target
}

function Get-SourceVersion([string]$Source) {
    # 백업에 남길 앱 버전. git으로 받은 저장소면 커밋도 적는다.
    $version = (Select-String -LiteralPath "$Source\backend\pyproject.toml" -Pattern '^version = "(.+)"').Matches[0].Groups[1].Value
    if (Get-Command git.exe -ErrorAction SilentlyContinue) {
        $ErrorActionPreference = 'Continue'  # git 저장소가 아니라는 오류 출력은 예외가 아니다.
        $commit = & git.exe -C $Source rev-parse HEAD 2>$null
        if ($LASTEXITCODE -eq 0) { $version += " ($commit)" }
    }
    $version
}

function New-AppFolder([string]$Root, [string]$Source) {
    # $Root\app.new에 화면을 빌드하고 백엔드와 의존성을 설치한다. 실행 중인 앱은 건드리지 않는다.
    $uv = "$(Install-Tool $Root uv)\uv.exe"
    $node = Install-Tool $Root node
    $new = "$Root\app.new"
    $web = "$Root\build\frontend"
    foreach ($folder in $new, $web) {
        Remove-Folder $folder
        New-Item -ItemType Directory $folder | Out-Null
    }
    $saved = $env:PATH, (Get-Location).Path
    try {
        foreach ($item in 'package.json', 'package-lock.json', 'index.html', 'vite.config.ts', 'tsconfig.json', 'public', 'src') {
            Copy-Item "$Source\frontend\$item" $web -Recurse
        }
        $env:PATH = "$node;$env:PATH"
        Set-Location $web
        Invoke-Checked "$node\npm.cmd" @('ci', '--ignore-scripts', '--no-audit', '--no-fund')
        Invoke-Checked "$node\npm.cmd" @('run', 'build')
        New-Item -ItemType Directory "$new\backend", "$new\frontend", "$new\documents" | Out-Null
        Copy-Item "$web\dist" "$new\frontend" -Recurse

        foreach ($item in 'pyproject.toml', 'uv.lock', '.python-version', 'alembic.ini', 'app', 'migrations') {
            Copy-Item "$Source\backend\$item" "$new\backend" -Recurse
        }
        # AI 도움말이 읽는 안내. 원본은 저장소에만 둔다. 화면 폴더에 넣으면 누구나 받을 수 있다.
        foreach ($item in 'getting-started.html', 'user-guide.md') {
            Copy-Item "$Source\documents\$item" "$new\documents"
        }
        # backup.ps1과 restore.ps1을 관리자만 고칠 수 있는 곳에서, 설치된 앱과 같은 버전으로 실행하게 한다.
        New-Item -ItemType Directory "$new\deploy" | Out-Null
        Copy-Item "$Source\deploy\windows" "$new\deploy" -Recurse
        Write-Text "$new\version.txt" (Get-SourceVersion $Source)
        Get-ChildItem "$new\backend" -Recurse -Directory -Filter __pycache__ | Remove-Item -Recurse -Force
        # Python을 관리자 프로필이 아니라 서비스 계정이 읽을 수 있는 곳에 설치한다.
        $env:UV_PYTHON_INSTALL_DIR = "$Root\tools\python"
        $env:UV_PYTHON_PREFERENCE = 'only-managed'
        $env:UV_PYTHON = (Import-PowerShellDataFile "$PSScriptRoot\tools.psd1").Python
        $env:UV_CACHE_DIR = "$Root\build\uv-cache"
        $env:UV_LINK_MODE = 'copy'
        Invoke-Checked $uv @('sync', '--locked', '--no-dev', '--compile-bytecode', '--directory', "$new\backend")
    }
    finally {
        $env:PATH = $saved[0]
        Set-Location $saved[1]
        Remove-Item Env:UV_* -ErrorAction SilentlyContinue
        Remove-Item $web -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function New-PortalEnv([string]$Example, [string]$Path, [hashtable]$Values) {
    $lines = [IO.File]::ReadAllLines($Example) | ForEach-Object {
        $name = ($_ -split '=', 2)[0]
        if ($Values.ContainsKey($name)) { "$name=$($Values[$name])" } else { $_ }
    }
    Write-Text $Path (($lines -join "`r`n") + "`r`n")
}

function Get-EnvValue([string]$Path, [string]$Name) {
    # 앱이 쓰는 python-dotenv와 같게 읽는다: 등호 옆의 빈칸, 따옴표, 빈칸 뒤의 # 설명.
    $value = $null
    foreach ($line in [IO.File]::ReadAllLines($Path)) {
        if ($line -cnotmatch "^\s*(?:export\s+)?$Name\s*=\s*(.*)$") { continue }
        $text = $Matches[1]
        $value = if ($text -match "^'([^']*)'" -or $text -match '^"([^"]*)"') { $Matches[1] } else { ($text -replace '\s+#.*$|^#.*$', '').Trim() }
    }
    $value
}

function Get-CaddyConfig([string]$Root) {
    # portal.env에서 Caddy에 줄 값을 읽고 검사한다. 아무것도 바꾸지 않으므로 서비스를 멈추기 전에 부른다.
    $path = "$Root\config\portal.env"
    $origin = Get-EnvValue $path 'PUBLIC_ORIGIN'
    $tls = Get-EnvValue $path 'CADDY_TLS'
    $hsts = Get-EnvValue $path 'HSTS_MAX_AGE'
    if (-not $tls) { $tls = 'internal' }
    if (-not $hsts) { $hsts = '31536000' }
    if (-not $origin -or $origin -cnotmatch '^https://[a-z0-9.-]+(:\d+)?$') {
        throw "PUBLIC_ORIGIN은 https://portal.example.com 형식의 소문자 주소여야 합니다: $path"
    }
    if ($tls -notmatch '^(internal|[^\s@"{}]+@[^\s@"{}]+)$') { throw "CADDY_TLS는 internal이나 메일 주소여야 합니다: $path" }
    if ($hsts -notmatch '^\d+$') { throw "HSTS_MAX_AGE는 숫자여야 합니다: $path" }
    @{ Origin = $origin; Tls = $tls; Hsts = $hsts }
}

function Assert-AppConfig([string]$Root) {
    # 새 앱(app.new)이 portal.env를 받아들이는지 본다. DB에는 접속하지 않는다.
    Push-Location "$Root\app.new\backend"
    try { Invoke-Checked "$Root\app.new\backend\.venv\Scripts\python.exe" @('-m', 'app.serve', "$Root\config\portal.env", '--check') }
    finally { Pop-Location }
}

function Write-ServiceConfig([string]$Root, [int]$AppPort, [hashtable]$Config) {
    # 서비스 설정을 다시 만든다. Caddy의 계정은 비밀 값이 있는 portal.env를 읽지 못하므로 필요한 값만 따로 쓴다.
    Copy-Item "$PSScriptRoot\Caddyfile" "$Root\config\Caddyfile"
    Write-Text "$Root\config\caddy.env" (@(
            "PUBLIC_ORIGIN=$($Config.Origin)", "CADDY_TLS=$($Config.Tls)", "HSTS_MAX_AGE=$($Config.Hsts)", "APP_PORT=$AppPort",
            "CADDY_STORAGE=$($Root -replace '\\', '/')/caddy", ''
        ) -join "`n")
    $winsw = "$(Install-Tool $Root winsw)\WinSW-x64.exe"
    $caddy = "$(Install-Tool $Root caddy)\caddy.exe"
    foreach ($name in 'PortalApp', 'PortalCaddy') {
        $xml = [IO.File]::ReadAllText("$PSScriptRoot\$name.xml").Replace('{{ROOT}}', $Root).Replace('{{APP_PORT}}', "$AppPort").Replace('{{CADDY}}', $caddy)
        Write-Text "$Root\services\$name.xml" $xml
        Copy-Item $winsw "$Root\services\$name.exe"
    }
    Write-Text "$Root\config\app-port.txt" "$AppPort"
}

function Register-PortalService([string]$Name, [string]$BinaryPath, [string]$DependsOn) {
    # 서비스마다 비밀번호가 없는 전용 계정(가상 계정)으로 실행하고 권한을 모두 뺀다.
    $options = @{ Name = $Name; DisplayName = $Name; BinaryPathName = $BinaryPath; StartupType = 'Automatic' }
    if ($DependsOn) { $options.DependsOn = $DependsOn }
    New-Service @options | Out-Null
    Invoke-Checked sc.exe @('config', $Name, 'obj=', "NT SERVICE\$Name")
    Invoke-Checked sc.exe @('privs', $Name, 'SeChangeNotifyPrivilege')
    # 비정상으로 끝나면 5초, 10초, 그 뒤로는 1분 뒤에 다시 시작한다.
    Invoke-Checked sc.exe @('failure', $Name, 'reset=', '86400', 'actions=', 'restart/5000/restart/10000/restart/60000')
    Invoke-Checked sc.exe @('failureflag', $Name, '1')
    $account = (Get-CimInstance Win32_Service -Filter "Name='$Name'").StartName
    if ($account -ne "NT SERVICE\$Name") { throw "서비스 계정이 다릅니다: $Name, $account" }
}

function Wait-App([string]$Root, [int]$AppPort) {
    $deadline = (Get-Date).AddMinutes(3)
    while ($true) {
        try {
            Invoke-WebRequest "http://127.0.0.1:$AppPort/api/health" -UseBasicParsing -TimeoutSec 5 | Out-Null
            return
        }
        catch {
            if ((Get-Date) -gt $deadline) { throw "앱이 시작되지 않았습니다. 로그: $Root\logs\app" }
            Start-Sleep -Seconds 2
        }
    }
}

function Get-CurlArguments([string]$Root, [hashtable]$Config) {
    # 이 서버에서 Caddy에 접속할 때의 curl 인자. DNS가 아직 없어도 되도록 127.0.0.1로 잇는다.
    $arguments = @('-sS', '-f', '-m', '10', '-o', 'NUL', '--ssl-no-revoke', '--noproxy', '*')
    $address = $null
    # 주소가 IP면 Caddy가 접속받은 IP로 인증서를 고르므로 그 IP에 바로 접속한다.
    if (-not [Net.IPAddress]::TryParse(([uri]$Config.Origin).Host, [ref]$address)) { $arguments += '--connect-to', '::127.0.0.1:' }
    if ($Config.Tls -eq 'internal') { $arguments += '--cacert', "$Root\caddy\pki\authorities\local\root.crt" }
    $arguments
}

function Wait-Https([string]$Root, [hashtable]$Config) {
    # Caddy에 실제로 접속해 인증서와 응답을 확인한다.
    $arguments = Get-CurlArguments $Root $Config
    $deadline = (Get-Date).AddMinutes(2)  # 공개 인증서는 받는 데 시간이 걸린다.
    while ($true) {
        $ErrorActionPreference = 'Continue'  # curl의 오류 출력은 예외가 아니다.
        $message = & "$env:SystemRoot\System32\curl.exe" @arguments "$($Config.Origin)/api/health" 2>&1 | Out-String
        $code = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        if ($code -eq 0) { return }
        if ((Get-Date) -gt $deadline) { throw "$($Config.Origin) 에 접속되지 않습니다. 로그: $Root\logs\caddy. $message" }
        Start-Sleep -Seconds 2
    }
}

function Set-Firewall([string]$Root, [hashtable]$Config) {
    # Caddy만 연다. 앱과 DB는 127.0.0.1에서만 듣는다.
    Remove-NetFirewallRule -Name PortalCaddy -ErrorAction SilentlyContinue
    New-NetFirewallRule -Name PortalCaddy -DisplayName '프로그램 관리 포털 (Caddy)' -Direction Inbound -Action Allow `
        -Protocol TCP -LocalPort (@(80, ([uri]$Config.Origin).Port) | Select-Object -Unique) -Program "$(Install-Tool $Root caddy)\caddy.exe" | Out-Null
}

# --- 백업과 복원 ---

$StoredName = '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'  # 올린 파일을 저장하는 이름

function Invoke-Database([string]$Root, [string]$Program, [string[]]$Arguments, [string]$InputFile) {
    # 앱의 DB 계정으로 mariadb나 mariadb-dump를 실행한다. 이 계정은 포털의 DB만 바꿀 수 있다.
    # 비밀번호는 다른 프로세스에 보이는 명령 인자 대신 환경 변수로 넘긴다.
    $envFile = "$Root\config\portal.env"
    $base = [regex]::Match([IO.File]::ReadAllText("$Root\config\my.ini"), '(?m)^basedir=(.+?)\s*$').Groups[1].Value
    $exe = "$base/bin/$Program.exe".Replace('/', '\')
    # 이 서버 안의 연결이라 인증서를 확인하지 않는다. 그러지 않으면 비밀번호가 없다는 틀린 경고가 나온다.
    $all = @('--no-defaults', '--protocol=tcp', '--skip-ssl-verify-server-cert', "--host=$(Get-EnvValue $envFile 'DB_HOST')", "--port=$(Get-EnvValue $envFile 'DB_PORT')",
        "--user=$(Get-EnvValue $envFile 'DB_USER')", '--default-character-set=utf8mb4') + $Arguments
    $env:MYSQL_PWD = Get-EnvValue $envFile 'DB_PASSWORD'
    try {
        if ($InputFile) {
            # PowerShell의 파이프는 글자를 바꾸므로 파일의 바이트를 그대로 넘긴다.
            # binary-mode: 파일에 섞인 mariadb 명령(\! 등)을 실행하지 않는다. local-infile: 이 서버의 다른 파일을 읽지 않는다.
            $start = New-Object Diagnostics.ProcessStartInfo $exe, (($all + '--binary-mode', '--local-infile=0') -join ' ')
            $start.UseShellExecute = $false
            $start.RedirectStandardInput = $start.RedirectStandardOutput = $start.RedirectStandardError = $true
            $process = Start-WithInput $start
            $output = $process.StandardOutput.ReadToEndAsync(), $process.StandardError.ReadToEndAsync()
            $file = [IO.File]::OpenRead($InputFile)
            $copyError = $null
            try { $file.CopyTo($process.StandardInput.BaseStream) }
            catch [IO.IOException] { $copyError = $_ }  # mariadb가 먼저 끝났거나 파일을 읽지 못했다.
            finally { $file.Dispose() }
            try { $process.StandardInput.Close() } catch [IO.IOException] { }
            $process.WaitForExit()
            $code = $process.ExitCode
            # 다 넘기지 못했는데 0이면 앞부분만 들어간 것이다.
            if ($code -eq 0 -and $copyError) { throw "DB 파일을 끝까지 넘기지 못했습니다: $copyError" }
            # 실패한 문장과 오류에는 이메일이나 비밀번호 해시가 있을 수 있어 오류 번호와 줄만 보여 준다.
            if ($code -ne 0) { Write-Host ([regex]::Match(($output.Result -join "`n"), '(?m)^ERROR[^:\r\n]{0,60}').Value) }
        }
        else {
            & $exe @all
            $code = $LASTEXITCODE
        }
    }
    finally { Remove-Item Env:MYSQL_PWD }
    if ($code -ne 0) { throw "DB 명령이 실패했습니다(종료 코드 $code): $Program" }
}

function Invoke-AppCli([string]$Root, [string[]]$Arguments) {
    # 설치된 앱의 관리 명령을 실행하고 종료 코드를 돌려준다. 3은 없거나 내용이 다른 파일이 있다는 뜻이다.
    Push-Location "$Root\app\backend"
    $env:PYTHONIOENCODING = "cp$([Console]::OutputEncoding.CodePage):replace"
    try { & "$Root\app\backend\.venv\Scripts\python.exe" -m app.cli --env-file "$Root\config\portal.env" @Arguments | Out-Host }
    finally {
        Remove-Item Env:PYTHONIOENCODING
        Pop-Location
    }
    $LASTEXITCODE
}

function Test-DumpComplete([string]$Path) {
    # mariadb-dump는 끝까지 쓴 파일의 마지막 줄에만 이 말을 적는다.
    $stream = [IO.File]::OpenRead($Path)
    try {
        $buffer = New-Object byte[] ([Math]::Min(200, $stream.Length))
        [void]$stream.Seek(-$buffer.Length, 'End')
        [void]$stream.Read($buffer, 0, $buffer.Length)
    }
    finally { $stream.Dispose() }
    [Text.Encoding]::ASCII.GetString($buffer) -match '-- Dump completed'
}

function Assert-BackupContent([string]$Backup, $Info, [switch]$IgnoreFileErrors) {
    # 백업한 뒤로 내용이 바뀌지 않았는지 본다. 데이터를 지우기 전에 부른다. 저장 장치의 고장이나 덜 끝난 복사를 찾는다.
    # 일부러 고친 사람은 backup.json도 고칠 수 있으므로 변조는 찾지 못한다.
    if ((Get-FileHash -LiteralPath "$Backup\db.sql" -Algorithm SHA256).Hash -ne $Info.db_sha256) { throw "db.sql이 백업한 뒤에 바뀌었습니다. 다른 백업을 쓰세요: $Backup" }

    # backup.ps1은 이름이 UUID인 일반 파일만 만든다. 링크를 따라가 다른 파일을 복사하지 않는다.
    $files = Get-Item -LiteralPath "$Backup\files" -Force
    if (-not $files.PSIsContainer -or $files.LinkType) { throw "files가 폴더가 아니거나 링크입니다: $Backup" }
    $found = @{}
    foreach ($item in Get-ChildItem -LiteralPath $files.FullName -Force) {
        if ($item.PSIsContainer -or $item.LinkType -eq 'SymbolicLink' -or $item.Name -cnotmatch $StoredName) { throw "백업에 없어야 할 항목입니다: $($item.FullName)" }
        $found[$item.Name] = $true
    }
    $problems = @()
    if ((Get-FileHash -LiteralPath "$Backup\files.sha256" -Algorithm SHA256).Hash -ne $Info.files_sha256) { $problems += 'files.sha256: 파일 목록이 바뀌었습니다.' }
    foreach ($line in [IO.File]::ReadAllLines("$Backup\files.sha256")) {
        $hash, $name = $line -split '  ', 2
        if (-not $name -or -not $found.ContainsKey($name)) { $problems += "${name}: 파일이 없습니다."; continue }
        $found.Remove($name)
        if ((Get-FileHash -LiteralPath "$Backup\files\$name" -Algorithm SHA256).Hash -ne $hash) { $problems += "${name}: 내용이 바뀌었습니다." }
    }
    foreach ($name in $found.Keys) { $problems += "${name}: 목록에 없는 파일입니다." }
    $problems | ForEach-Object { Write-Host "오류: $_" }
    if ($problems -and -not $IgnoreFileErrors) { throw "백업한 뒤에 파일이 바뀌었습니다. 다른 백업을 쓰거나, 위 파일 없이 복원하려면 -IgnoreFileErrors를 붙이세요: $Backup" }
}
