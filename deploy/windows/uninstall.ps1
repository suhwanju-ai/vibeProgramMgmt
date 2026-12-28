# 서비스, 방화벽 규칙, 프로그램을 지운다. 관리자 권한으로 연 PowerShell에서 실행한다.
#   powershell -ExecutionPolicy Bypass -File deploy\windows\uninstall.ps1
# DB, 올린 파일, 설정, 인증서는 남기며 install.ps1을 다시 실행하면 이어서 쓴다.
# -DeleteData를 붙이면 그것까지 모두 지운다. 폴더 이름을 입력받아 확인하며, 자동 실행에서는 -Force로 건너뛴다.
param(
    [ValidatePattern('^[A-Za-z]:\\[A-Za-z0-9_-]+$')][string]$InstallDir = 'C:\Portal',
    [switch]$DeleteData,
    [switch]$Force
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Assert-Administrator

$root = $InstallDir
Assert-PortalFolder $root  # 다른 폴더를 잘못 적었을 때 지우지 않게 한다.
if ($DeleteData -and -not $Force) {
    Write-Host "$root 를 모두 지웁니다. 되돌릴 수 없습니다: DB, 올린 파일, 암호화 키(ENCRYPTION_KEYS), 인증서"
    if ((Read-Host "계속하려면 $root 를 입력하세요") -ne $root) { throw '취소했습니다. 아무것도 지우지 않았습니다.' }
}

# 앱이 없는 동안 예약 백업(README.md의 5번)이 돌지 않게 한다.
if (Get-ScheduledTask PortalBackup -ErrorAction SilentlyContinue) {
    Disable-ScheduledTask PortalBackup | Out-Null
    Write-Host '예약 작업 PortalBackup을 껐습니다. 다시 설치한 뒤 켜려면: Enable-ScheduledTask PortalBackup'
}
foreach ($name in 'PortalCaddy', 'PortalApp', 'PortalDB') {
    if (Get-Service $name -ErrorAction SilentlyContinue) {
        Stop-Service $name
        Invoke-Checked sc.exe @('delete', $name)
    }
}
Remove-NetFirewallRule -Name PortalCaddy -ErrorAction SilentlyContinue
foreach ($folder in 'app', 'app.new', 'app.old', 'tools', 'services', 'build') { Remove-Folder "$root\$folder" }
if ($DeleteData) {
    # 설정을 먼저, 표시를 마지막에 지운다. 잠긴 파일 때문에 멈추면 이 명령을 다시 실행한다.
    Remove-Folder "$root\config"
    Get-ChildItem -LiteralPath $root -Force | Where-Object Name -ne $Marker | ForEach-Object { Remove-Folder $_.FullName }
    Remove-Folder $root
    Write-Host "모두 지웠습니다: $root"
    exit 0
}
Write-Host "프로그램을 지웠습니다. 데이터와 설정은 남아 있습니다: $root"
