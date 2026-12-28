# 새 버전을 설치하거나, 고친 portal.env를 적용한다. 관리자 권한으로 연 PowerShell에서, 새로 받은 저장소의 루트에서 실행한다.
#   powershell -ExecutionPolicy Bypass -File deploy\windows\update.ps1
# 먼저 백업한다. DB 변경은 앱이 시작할 때 적용되고 되돌릴 수 없다. MariaDB는 바꾸지 않는다.
# 내려받기, 빌드, 설정 검사는 서비스를 멈추기 전에 끝낸다. 거기서 실패하면 쓰던 포털은 그대로 돌아간다.
param([ValidatePattern('^[A-Za-z]:\\[A-Za-z0-9_-]+$')][string]$InstallDir = 'C:\Portal')
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Assert-Administrator

$root = $InstallDir
Assert-PortalFolder $root
if (Test-Path "$root\$RestoreMarker") { throw '복원하다 멈춘 포털은 업데이트하지 않습니다. README.md의 7번을 보고 복원을 먼저 끝내세요.' }
Get-Service $Services | Out-Null  # 하나라도 없으면 여기서 멈춘다.
$appPort = [int][IO.File]::ReadAllText("$root\config\app-port.txt")

$config = Get-CaddyConfig $root
Install-Tool $root winsw | Out-Null
Install-Tool $root caddy | Out-Null
New-AppFolder $root (Split-Path (Split-Path $PSScriptRoot))
Assert-AppConfig $root

Stop-Service PortalApp, PortalCaddy
Remove-Folder "$root\app.old"
if (Test-Path "$root\app") { Rename-Item "$root\app" 'app.old' }
Rename-Item "$root\app.new" 'app'
Write-ServiceConfig $root $appPort $config
Set-PortalAcl $root
Set-Firewall $root $config
Start-Service PortalDB
Set-Service PortalApp -StartupType Automatic  # 복원이 끝난 직후에 멈췄으면 꺼져 있다.
Start-Service PortalApp
Wait-App $root $appPort
Start-Service PortalCaddy
Wait-Https $root $config
Remove-Folder "$root\app.old"
Write-Host "업데이트했습니다: $($config.Origin)"
