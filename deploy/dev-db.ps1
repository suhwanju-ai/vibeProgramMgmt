# 개발과 시험용 MariaDB. 설치된 MariaDB의 실행 파일로 전용 인스턴스를 127.0.0.1:3399에 띄운다.
# 관리자 권한은 필요 없다. 컴퓨터에 있는 MariaDB 서비스와 그 데이터는 쓰지 않는다. 운영에 쓰지 않는다.
#   시작: powershell -ExecutionPolicy Bypass -File deploy\dev-db.ps1 start    (처음이면 만든다)
#   중지: powershell -ExecutionPolicy Bypass -File deploy\dev-db.ps1 stop
#   삭제: powershell -ExecutionPolicy Bypass -File deploy\dev-db.ps1 delete   (데이터가 모두 지워진다)
param(
    [Parameter(Mandatory)][ValidateSet('start', 'stop', 'delete')][string]$Action,
    [string]$MariaDbDir
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\windows\common.ps1"

$home_ = Join-Path (Split-Path $PSScriptRoot) '.dev-db'
$ini = "$home_\my.ini"
$pidFile = "$home_\server.pid"
$port = 3399
# 개발용이라 비밀이 아니다. backend/tests/conftest.py와 frontend/e2e/server.py의 기본값과 같아야 한다.
$rootPassword = 'portal-dev-root'
$portalPassword = 'portal-dev'

function Get-Server {
    # 이 스크립트가 띄운 프로세스. PID는 다시 쓰일 수 있으므로 시작 시각까지 맞아야 한다.
    if (-not (Test-Path $pidFile)) { return }
    $id, $started = (Get-Content $pidFile) -split ' '
    $process = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($process -and $process.ProcessName -eq 'mariadbd' -and "$($process.StartTime.Ticks)" -eq $started) { $process }
}

function Invoke-Admin([string]$Command) {
    $env:MYSQL_PWD = $rootPassword
    # 준비되기 전의 접속 오류는 화면에 보이지 않게 한다.
    try { cmd /c "`"$MariaDbDir\bin\mariadb-admin.exe`" --no-defaults --protocol=tcp -h 127.0.0.1 -P $port -u root $Command >nul 2>&1" }
    finally { Remove-Item Env:MYSQL_PWD }
    $LASTEXITCODE -eq 0
}

if (-not $MariaDbDir) {
    $found = Get-ChildItem "$env:ProgramFiles\MariaDB *" -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-Path "$($_.FullName)\bin\mariadbd.exe" } |
        Sort-Object { [version]($_.Name -replace '^MariaDB ', '') } | Select-Object -Last 1
    if (-not $found) { throw 'MariaDB를 찾지 못했습니다. -MariaDbDir로 폴더를 알려 주세요.' }
    $MariaDbDir = $found.FullName
}

$server = Get-Server
if ($Action -eq 'start') {
    if ($server) { Write-Host "이미 실행 중입니다. PID $($server.Id)"; exit 0 }
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        throw "다른 프로그램이 $port 포트를 쓰고 있습니다."
    }
    if (-not (Test-Path $ini)) {
        if (Test-Path $home_) { throw "만들다 만 폴더가 있습니다. delete를 먼저 실행하세요: $home_" }
        New-Item -ItemType Directory $home_ | Out-Null
        New-MariaDbInstance -MariaDbDir $MariaDbDir -DataDir "$home_\data" -IniPath "$home_\new.ini" -Port $port `
            -ErrorLog "$home_\error.log" -RootPassword $rootPassword -PortalPassword $portalPassword
        Rename-Item "$home_\new.ini" 'my.ini'  # 끝까지 만들었다는 표시
    }
    $server = Start-Process "$MariaDbDir\bin\mariadbd.exe" "--defaults-file=`"$ini`"" -WindowStyle Hidden -PassThru
    Write-Text $pidFile "$($server.Id) $($server.StartTime.Ticks)"
    $deadline = (Get-Date).AddSeconds(60)
    while (-not (Invoke-Admin 'ping')) {
        if ($server.HasExited -or (Get-Date) -gt $deadline) { throw "시작하지 못했습니다. 로그: $home_\error.log" }
        Start-Sleep -Milliseconds 300
    }
    Write-Host "시작했습니다. 127.0.0.1:$port, PID $($server.Id)"
    exit 0
}

# 데이터를 쓰고 있는 서버가 있으면 지우지 않는다.
if (-not $server -and (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) {
    throw "$port 포트를 쓰는 프로그램이 있지만 $pidFile 과 맞지 않습니다. 직접 확인해 멈춘 뒤 다시 실행하세요."
}
if ($server) {
    Invoke-Admin 'shutdown' | Out-Null
    if (-not $server.WaitForExit(30000)) { Stop-Process -Id $server.Id -Force; $server.WaitForExit() }
    Write-Host '중지했습니다.'
}
Remove-Item $pidFile -ErrorAction SilentlyContinue
if ($Action -eq 'delete' -and (Test-Path $home_)) {
    Remove-Item $home_ -Recurse -Force
    Write-Host "삭제했습니다: $home_"
}
