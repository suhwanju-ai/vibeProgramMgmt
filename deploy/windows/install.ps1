# 포털을 Windows 서버에 설치한다. 관리자 권한으로 연 Windows PowerShell 5.1에서, 받은 저장소의 루트에서 실행한다.
#   powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1 -PublicOrigin https://portal.example.com
# 인터넷이 필요하다. MariaDB, 앱, Caddy가 서비스 PortalDB, PortalApp, PortalCaddy로 실행된다.
# 서버에 이미 있는 MariaDB는 쓰지 않고 건드리지 않는다.
# uninstall.ps1로 지운 뒤 남은 데이터가 있으면 그 설정과 데이터를 이어서 쓴다. 실패하면 할 일을 마지막에 알려 준다.
# 첫 관리자 만들기, 루트 인증서, 백업은 README.md를 본다.
param(
    # 브라우저 주소. 경로와 끝의 /는 쓰지 않는다. 443이 아니면 포트를 붙인다.
    [Parameter(Mandatory)][ValidatePattern('^https://[a-z0-9.-]+(:\d+)?$')][string]$PublicOrigin,
    # 드라이브 바로 아래의 폴더만 받는다. 위쪽 폴더를 다른 사용자가 바꿀 수 있으면 안전하지 않다.
    [ValidatePattern('^[A-Za-z]:\\[A-Za-z0-9_-]+$')][string]$InstallDir = 'C:\Portal',
    # internal: Caddy가 만든 인증서. 메일 주소: 공개 도메인의 인증서를 자동으로 받는다.
    [string]$CaddyTls = 'internal',
    [int]$DbPort = 3307,
    [int]$AppPort = 8000
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Assert-Administrator

$started = $false
$source = Split-Path (Split-Path $PSScriptRoot)
$root = $InstallDir
$envFile = "$root\config\portal.env"
$PublicOrigin = 'https://' + ([uri]$PublicOrigin).Authority.ToLowerInvariant()  # 기본 포트를 뺀 모양
$existing = Get-Service $Services -ErrorAction SilentlyContinue
if ($existing) {
    throw "서비스가 이미 있습니다: $($existing.Name -join ', '). 업데이트는 update.ps1, 끝나지 않은 설치는 uninstall.ps1(데이터는 남음)을 실행한 뒤 다시 하세요."
}

if (-not (Test-Path -LiteralPath $root)) { New-LockedFolder $root }
Assert-LockedFolder $root  # 다른 사용자가 미리 만들어 둔 폴더를 거른다.
if (-not (Test-Path "$root\$Marker")) {
    if (Get-ChildItem -LiteralPath $root -Force) { throw "포털이 만들지 않은 폴더입니다: $root" }
    Write-Text "$root\$Marker" 'install.ps1'
}

if (Test-Path "$root\$RestoreMarker") {
    throw "복원하다 멈춘 데이터가 남아 있어 설치하지 않습니다. $root 폴더의 이름을 바꿔 두고 새로 설치한 뒤 restore.ps1로 복원하세요(README.md의 7번). 암호화 키는 $envFile 에 있습니다."
}
$reuse = Test-Path $envFile
if ($reuse) {
    # 데이터를 만든 버전과 다르면 mariadb-upgrade가 필요하므로 자동으로 이어서 쓰지 않는다.
    $version = "mariadb-$((Import-PowerShellDataFile "$PSScriptRoot\tools.psd1").Downloads.mariadb.Version)"
    if (-not (Select-String -Path "$root\config\my.ini" -SimpleMatch -Pattern "/$version" -Quiet)) {
        throw "남아 있는 DB는 $version 의 것이 아닙니다. 그 DB를 만든 버전의 저장소로 설치하세요: $root\config\my.ini"
    }
    # 남은 설정을 쓰므로 다른 값을 받으면 조용히 무시하지 않고 멈춘다.
    $given = @{ PUBLIC_ORIGIN = $PublicOrigin }
    if ($PSBoundParameters.ContainsKey('CaddyTls')) { $given.CADDY_TLS = $CaddyTls }
    if ($PSBoundParameters.ContainsKey('DbPort')) { $given.DB_PORT = "$DbPort" }
    foreach ($name in $given.Keys) {
        $kept = Get-EnvValue $envFile $name
        if ($kept -ne $given[$name]) { throw "남아 있는 설정과 다릅니다: $name=$kept. 같은 값을 주거나 $envFile 을 고친 뒤 다시 하세요. DB_PORT는 바꿀 수 없습니다." }
    }
    $DbPort = [int](Get-EnvValue $envFile 'DB_PORT')
    Write-Host "남아 있던 설정과 데이터를 씁니다: $envFile"
}
elseif (Test-Path "$root\mysql\data") {
    throw "설정 없이 DB 폴더만 있습니다: $root\mysql\data. 처음 설치하다 멈춘 것이면 uninstall.ps1 -DeleteData로 지운 뒤 다시 하세요."
}
foreach ($port in $DbPort, $AppPort, 80, ([uri]$PublicOrigin).Port) {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        throw "다른 프로그램이 $port 포트를 쓰고 있습니다."
    }
}

$started = $true
trap {
    if (-not $started) { break }  # 위의 검사에서 멈췄으면 그 오류만 보여 준다.
    Write-Host "`n설치하지 못했습니다. 원인을 고친 뒤 다음을 실행하세요."
    if (Get-Service $Services -ErrorAction SilentlyContinue) { Write-Host '  1. uninstall.ps1 (데이터와 설정은 남습니다)  2. 같은 install.ps1 명령' }
    elseif ((Test-Path "$root\mysql\data") -and -not (Test-Path $envFile)) { Write-Host '  1. uninstall.ps1 -DeleteData (아직 데이터가 없습니다)  2. 같은 install.ps1 명령' }
    else { Write-Host '  같은 install.ps1 명령' }
    if ($reuse) { Write-Host '남겨 둔 DB와 파일은 그대로 있습니다. -DeleteData를 쓰면 모두 지워지므로 쓰지 마세요.' }
    break
}

# 남은 프로그램은 믿지 않고 모두 새로 받는다.
foreach ($folder in 'app', 'app.new', 'app.old', 'tools', 'services', 'build') { Remove-Folder "$root\$folder" }
foreach ($folder in 'config', 'tools', 'services', 'build', 'data', 'caddy', 'mysql', 'logs\db', 'logs\app', 'logs\caddy') {
    New-Item -ItemType Directory "$root\$folder" -Force | Out-Null
}
New-AppFolder $root $source
$mariadb = Install-Tool $root mariadb

if (-not $reuse) {
    $dbPassword = New-Secret
    $rootPassword = New-Secret
    New-MariaDbInstance -MariaDbDir $mariadb -DataDir "$root\mysql\data" -IniPath "$root\config\my.ini" -Port $DbPort `
        -ErrorLog "$root\logs\db\error.log" -RootPassword $rootPassword -PortalPassword $dbPassword
    # mariadb-install-db가 설치한 사람의 계정에 직접 준 권한을 없앤다.
    Invoke-Checked icacls.exe @("$root\mysql\data", '/reset', '/T', '/Q')
    Write-Text "$root\config\db-root.txt" $rootPassword
    New-PortalEnv "$source\.env.example" $envFile @{
        PUBLIC_ORIGIN = $PublicOrigin; ENCRYPTION_KEYS = New-Secret -Fernet; CADDY_TLS = $CaddyTls
        DB_HOST = '127.0.0.1'; DB_PORT = $DbPort; DB_NAME = 'portal'; DB_USER = 'portal'; DB_PASSWORD = $dbPassword
        DATA_DIR = "$root\data".Replace('\', '/')  # uv의 --env-file은 \를 지운다.
    }
}
$config = Get-CaddyConfig $root
Assert-AppConfig $root
Rename-Item "$root\app.new" 'app'
Write-ServiceConfig $root $AppPort $config

Register-PortalService PortalDB "`"$mariadb\bin\mariadbd.exe`" `"--defaults-file=$root\config\my.ini`" `"PortalDB`""
Register-PortalService PortalApp "`"$root\services\PortalApp.exe`"" PortalDB
Register-PortalService PortalCaddy "`"$root\services\PortalCaddy.exe`""
Set-PortalAcl $root
Set-Firewall $root $config
Start-Service PortalDB
Start-Service PortalApp
Wait-App $root $AppPort
Start-Service PortalCaddy
Wait-Https $root $config
Write-Host "설치했습니다: $($config.Origin)"
Write-Host "$envFile 의 ENCRYPTION_KEYS를 백업과 다른 안전한 곳에 따로 보관하세요."
$task = Get-ScheduledTask PortalBackup -ErrorAction SilentlyContinue
if ($task -and $task.State -eq 'Disabled') {
    Write-Warning '예약 작업 PortalBackup이 꺼져 있습니다. 백업을 다시 하려면: Enable-ScheduledTask PortalBackup'
}
if ($config.Tls -eq 'internal') {
    Write-Host "접속할 기기에 설치할 루트 인증서: $root\caddy\pki\authorities\local\root.crt"
}
