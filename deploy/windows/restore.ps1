# backup.ps1로 만든 백업을 새로 설치한 빈 포털에 복원한다. 관리자 권한으로 연 PowerShell에서 실행한다.
#   powershell -ExecutionPolicy Bypass -File C:\Portal\app\deploy\windows\restore.ps1 D:\PortalBackup\portal-20270101-030000
# 회원이나 올린 파일이 하나라도 있으면 아무것도 바꾸지 않고 멈춘다. 첫 관리자를 만들기 전에 실행한다.
# 백업한 서버의 ENCRYPTION_KEYS를 portal.env에 먼저 넣는다(README.md).
# 백업한 뒤에 바뀐 db.sql이나 파일이 있으면 데이터를 지우기 전에 멈춘다. 일부러 고친 백업은 가려내지 못하므로 믿는 백업만 쓴다.
# 중간에 실패하면 포털은 꺼져 있다. 원인을 고친 뒤 같은 명령을 다시 실행하면 처음부터 다시 복원한다.
param(
    [Parameter(Mandatory)][string]$Path,
    [ValidatePattern('^[A-Za-z]:\\[A-Za-z0-9_-]+$')][string]$InstallDir = 'C:\Portal',
    # 없거나 깨진 파일이 있어도 나머지로 포털을 켠다.
    [switch]$IgnoreFileErrors
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Assert-Administrator

$hint = $null
trap {
    if ($hint) { Write-Host "`n$hint" }  # 검사에서 멈췄으면 그 오류만 보여 준다.
    break
}
$root = $InstallDir
Assert-PortalFolder $root
Get-Service $Services | Out-Null  # 하나라도 없으면 여기서 멈춘다.
$appPort = [int][IO.File]::ReadAllText("$root\config\app-port.txt")
$config = Get-CaddyConfig $root
$database = Get-EnvValue "$root\config\portal.env" 'DB_NAME'
if ($database -notmatch '^\w+$') { throw "DB_NAME을 쓸 수 없습니다: $database" }

if (-not (Test-Path -LiteralPath $Path)) { throw "백업 폴더가 없습니다: $Path" }
$backup = (Resolve-Path -LiteralPath $Path).ProviderPath.TrimEnd('\')
foreach ($item in 'backup.json', 'db.sql', 'files', 'files.sha256') {
    if ($backup -like '*.partial' -or -not (Test-Path -LiteralPath "$backup\$item")) { throw "끝까지 만든 백업이 아닙니다: $backup" }
}
if (-not (Test-DumpComplete "$backup\db.sql")) { throw "DB 백업의 뒷부분이 없습니다: $backup\db.sql" }
$info = [IO.File]::ReadAllText("$backup\backup.json") | ConvertFrom-Json
if ($info.alembic -notmatch '^\w+$' -or -not (Test-Path "$root\app\backend\migrations\versions\$($info.alembic)_*.py")) {
    throw "설치된 앱보다 새 버전의 백업입니다. 그 버전이나 더 새 버전을 설치하세요: 앱 $($info.app), DB $($info.alembic)"
}

function Assert-EmptyPortal {
    # 회원이 없으면 프로그램도 파일도 없다. 설치 직후에는 빈 테이블만 있다.
    # 앞의 복원이 멈춘 뒤로 앱을 켜지 않았으면 덜 복원된 데이터뿐이라 지워도 된다. 앱은 표시가 있으면 시작하지 않지만,
    # 누가 서비스 설정을 바꿨으면 표시를 믿지 않고 확인한다.
    if ((Test-Path "$root\$RestoreMarker") -and (Get-Service PortalApp).StartType -eq 'Disabled') { return }
    $tables = Invoke-Database $root 'mariadb' @('-N', '-B', '-e', "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$database'")
    $users = if ([int]$tables) { Invoke-Database $root 'mariadb' @('-N', '-B', '-e', 'SELECT COUNT(*) FROM users', $database) } else { 0 }
    if ([int]$users -or (Get-ChildItem "$root\data\files" -Force -ErrorAction SilentlyContinue)) {
        throw "비어 있지 않은 포털입니다. 회원이나 올린 파일이 있어 아무것도 바꾸지 않았습니다. 새로 설치한 포털에 복원하세요(README.md의 7번): $root"
    }
}

Assert-BackupContent $backup $info -IgnoreFileErrors:$IgnoreFileErrors
Start-Service PortalDB
Assert-EmptyPortal
Stop-Service PortalApp, PortalCaddy
try { Assert-EmptyPortal }  # 확인하고 멈추는 사이에 가입했을 수 있다.
catch {
    Start-Service PortalApp, PortalCaddy
    throw
}

$hint = '복원하지 못했습니다. 포털은 꺼져 있습니다. 원인을 고친 뒤 같은 명령을 다시 실행하세요.'
# 서버를 다시 켜도 온전하지 않은 데이터로 앱이 시작되지 않게 한다.
Set-Service PortalApp -StartupType Disabled
Write-Text "$root\$RestoreMarker" $backup

Write-Host "복원하는 중: $backup (앱 $($info.app))"
Invoke-Database $root 'mariadb' @('-e', "DROP DATABASE IF EXISTS $database; CREATE DATABASE $database CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_as_ci")
Invoke-Database $root 'mariadb' @($database) -InputFile "$backup\db.sql"
# 백업할 때의 로그인과 재설정 링크가 되살아나지 않게 하고, 끝나지 않은 자동 정리를 끝낸다.
Invoke-Database $root 'mariadb' @('-e', ("DELETE FROM sessions; DELETE FROM password_reset_tokens; " +
        "UPDATE import_jobs SET status = 'failed', error_code = 'INTERRUPTED', finished_at = UTC_TIMESTAMP(3) " +
        "WHERE status IN ('queued', 'fetching', 'awaiting_consent', 'summarizing')"), $database)

Remove-Folder "$root\data\files"
New-Item -ItemType Directory "$root\data\files" | Out-Null
Get-ChildItem -LiteralPath "$backup\files" -File -Force | ForEach-Object { Copy-Item -LiteralPath $_.FullName "$root\data\files" }
$code = Invoke-AppCli $root @('verify-files')
if ($code -eq 3 -and $IgnoreFileErrors) { Write-Host '위 파일은 내려받을 수 없습니다. 프로그램에서 지우고 다시 올리세요.' }
elseif ($code -eq 3) { throw '파일이 DB와 맞지 않습니다. 온전한 백업을 쓰거나, 위 파일 없이 켜려면 -IgnoreFileErrors를 붙이세요.' }
elseif ($code -ne 0) { throw '파일을 확인하지 못했습니다. 이 백업은 쓸 수 없습니다.' }

# 여기부터는 온전한 데이터다. 다시 실행해도 지우지 않는다.
Remove-Item "$root\$RestoreMarker"
$hint = "데이터는 모두 복원했지만 포털을 켜지 못했습니다. 로그($root\logs)를 보고 원인을 고친 뒤, 설치에 쓴 저장소 폴더에서 update.ps1을 실행하세요. restore.ps1은 다시 실행하지 않습니다."
Set-Service PortalApp -StartupType Automatic
Start-Service PortalApp  # 이전 버전의 백업이면 이때 마이그레이션한다.
Wait-App $root $appPort
Start-Service PortalCaddy
Wait-Https $root $config
Write-Host "복원했습니다: $($config.Origin). 모든 사용자가 다시 로그인해야 합니다."
Write-Host "ENCRYPTION_KEYS가 백업한 서버와 다르면 저장된 GitHub 토큰과 ModelDock 키를 읽지 못합니다(README.md)."
