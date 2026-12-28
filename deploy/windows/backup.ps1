# 포털의 DB와 올린 파일을 백업한다. 서비스를 멈추지 않는다. 관리자 권한으로 연 PowerShell이나 SYSTEM의 예약 작업에서 실행한다.
#   powershell -ExecutionPolicy Bypass -File C:\Portal\app\deploy\windows\backup.ps1 D:\PortalBackup
# <경로>는 관리자만 고칠 수 있는 폴더여야 한다. 없으면 그렇게 만들므로 미리 만들지 않는다.
# <경로>\portal-날짜-시각 폴더를 새로 만든다. 이전 백업은 지우지 않는다. 실패하면 만들던 폴더를 지우고 오류로 끝난다.
# portal.env(ENCRYPTION_KEYS)와 Caddy의 루트 인증서는 넣지 않는다. 백업과 다른 곳에 따로 보관한다(README.md).
param(
    [Parameter(Mandatory)][string]$Path,
    [ValidatePattern('^[A-Za-z]:\\[A-Za-z0-9_-]+$')][string]$InstallDir = 'C:\Portal'
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Assert-Administrator

$root = $InstallDir
Assert-PortalFolder $root
if (Test-Path "$root\$RestoreMarker") { throw '복원하다 멈춘 포털은 백업하지 않습니다. README.md의 7번을 보고 복원을 먼저 끝내세요.' }
$parent = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path).TrimEnd('\')
if ("$parent\" -like "$root\*") { throw "설치 폴더 밖에 백업하세요. 포털을 지울 때 함께 지워집니다: $parent" }
if ($parent -notmatch '^[A-Za-z]:\\') { throw "이 서버의 드라이브에 있는 폴더를 적으세요(예: D:\PortalBackup). 드라이브 최상위(D:\)와 네트워크 경로는 쓸 수 없습니다: $Path" }
# 다른 계정(앱의 서비스 계정도)이 고칠 수 있는 폴더면 가짜 백업을 넣거나 백업을 숨길 수 있다.
if (-not (Test-Path -LiteralPath $parent)) { New-LockedFolder $parent }
try { Assert-LockedFolder $parent }
catch { throw "$_`n백업 폴더는 관리자만 고칠 수 있어야 합니다. 아직 없는 폴더를 적으면 그렇게 만듭니다: $parent" }

$started = Get-Date
$target = "$parent\portal-$($started.ToString('yyyyMMdd-HHmmss'))"
$work = "$target.partial"  # 끝까지 만든 백업만 .partial이 없다.
if ((Test-Path -LiteralPath $target) -or (Test-Path -LiteralPath $work)) { throw "이미 있는 폴더입니다: $target" }
# 백업에는 이메일과 비밀번호 해시가 있다. 관리자와 SYSTEM만 열 수 있게 만든다.
New-LockedFolder $work
try {
    Assert-NoForeignAccess $work -1 $TrustedSids

    # DB가 먼저다. 그 뒤에 올린 파일은 더 들어갈 뿐이고, 지운 파일은 24시간 남아 있어 빠지지 않는다.
    Push-Location -LiteralPath $work
    try {
        # DROP TABLE을 넣지 않아, 테이블이 있는 DB에 잘못 넣으면 덮어쓰지 않고 실패한다.
        Invoke-Database $root 'mariadb-dump' @('--single-transaction', '--hex-blob', '--skip-add-drop-table', '--result-file=db.sql', (Get-EnvValue "$root\config\portal.env" 'DB_NAME'))
    }
    finally { Pop-Location }
    if (-not (Test-DumpComplete "$work\db.sql")) { throw 'DB를 끝까지 내려받지 못했습니다.' }

    $code = Invoke-AppCli $root @('backup-files', "$work\files")
    if ($code -notin 0, 3) { throw '파일을 복사하지 못했습니다.' }
    if ((Get-Date) - $started -gt [TimeSpan]::FromHours(23)) { throw '24시간 안에 끝나지 않아 지운 파일이 빠졌을 수 있습니다.' }

    $revision = [regex]::Match([IO.File]::ReadAllText("$work\db.sql"), "INSERT INTO ``alembic_version`` VALUES\s*\('(\w+)'\)").Groups[1].Value
    if (-not $revision) { throw 'DB의 Alembic 버전을 알 수 없습니다.' }
    Write-Text "$work\backup.json" ([ordered]@{
            created      = $started.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
            app          = [IO.File]::ReadAllText("$root\app\version.txt")
            alembic      = $revision
            # 복원하기 전에 백업이 상하지 않았는지 확인하는 값
            db_sha256    = (Get-FileHash -LiteralPath "$work\db.sql" -Algorithm SHA256).Hash
            files_sha256 = (Get-FileHash -LiteralPath "$work\files.sha256" -Algorithm SHA256).Hash
        } | ConvertTo-Json)
    Rename-Item -LiteralPath $work (Split-Path $target -Leaf)
}
catch {
    Remove-Folder $work
    throw
}
# 이 파일들 때문에 나머지까지 백업하지 못하는 일은 없게, 백업은 남기고 오류로 알린다.
if ($code -eq 3) { throw "백업했지만 위 파일은 서버에 없거나 내용이 다릅니다: $target" }
Write-Host "백업했습니다: $target"
