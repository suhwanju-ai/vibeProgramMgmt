# 개발 환경을 준비하고 백엔드(8000)와 화면(5173)을 새 창 두 개로 띄운다. 처음 실행해도 된다.
# 운영 서버 설치는 deploy\windows\install.ps1이다(루트 README.md).
param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot)

function Invoke-Step([string]$Label, [string]$Folder, [scriptblock]$Command) {
    Write-Host "== $Label" -ForegroundColor Cyan
    Push-Location $Folder
    try {
        & $Command
        if ($LASTEXITCODE -ne 0) { throw "$Label 단계가 실패했습니다(종료 코드 $LASTEXITCODE)." }
    }
    finally { Pop-Location }
}

foreach ($tool in 'uv', 'node', 'npm') {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool 을 찾지 못했습니다. 설치한 뒤 다시 실행하세요." }
}
foreach ($port in 8000, 5173) {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        throw "$port 포트를 이미 쓰고 있습니다. 이전 개발 서버 창을 닫고 다시 실행하세요."
    }
}

$envFile = "$root\.env"
if (-not (Test-Path $envFile)) {
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $key = [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_')
    # 개발용 DB의 비밀번호는 deploy\dev-db.ps1에 정해져 있고 비밀이 아니다.
    $values = @{ PUBLIC_ORIGIN = 'http://localhost:5173'; ENCRYPTION_KEYS = $key; DB_PASSWORD = 'portal-dev'; COOKIE_SECURE = 'false'; BACKGROUND_CHECKS = 'false' }
    $lines = Get-Content "$root\.env.example" -Encoding UTF8 | ForEach-Object {
        $name = ($_ -split '=', 2)[0]
        if ($values.ContainsKey($name)) { "$name=$($values[$name])" } else { $_ }
    }
    [IO.File]::WriteAllLines($envFile, [string[]]$lines, (New-Object Text.UTF8Encoding $false))
    Write-Host "개발용 .env를 만들었습니다: $envFile"
}
New-Item -ItemType Directory -Force "$root\data" | Out-Null

Invoke-Step '개발용 DB' $root { powershell -NoProfile -ExecutionPolicy Bypass -File deploy\dev-db.ps1 start }
Invoke-Step '백엔드 패키지' "$root\backend" { uv sync }
if (-not (Test-Path "$root\frontend\node_modules")) {
    Invoke-Step '화면 패키지' "$root\frontend" { npm ci }
}
Invoke-Step 'DB 스키마' "$root\backend" { uv run --env-file ../.env alembic upgrade head }

$backend = Start-Process powershell -PassThru -WorkingDirectory "$root\backend" -ArgumentList '-NoExit', '-Command',
    'uv run --env-file ../.env uvicorn app.main:create_app --factory --reload --host 127.0.0.1 --port 8000'
$frontend = Start-Process powershell -PassThru -WorkingDirectory "$root\frontend" -ArgumentList '-NoExit', '-Command', 'npm run dev'
Write-Host "창을 열었습니다. 백엔드 PID $($backend.Id), 화면 PID $($frontend.Id)"

$deadline = (Get-Date).AddSeconds(60)
while ($true) {
    try {
        Invoke-WebRequest 'http://localhost:5173/api/health' -UseBasicParsing -TimeoutSec 5 | Out-Null
        break
    }
    catch {
        if ((Get-Date) -gt $deadline) { throw '서버가 응답하지 않습니다. 새로 열린 두 창의 오류를 확인하세요.' }
        Start-Sleep -Seconds 1
    }
}
Write-Host '준비됐습니다: http://localhost:5173' -ForegroundColor Green
Write-Host '첫 관리자(backend 폴더에서): uv run --env-file ../.env python -m app.cli create-admin'
Write-Host '끝낼 때: 두 창을 닫고 scripts\dev\stop-dev.bat'
if (-not $NoBrowser) { Start-Process 'http://localhost:5173' }
