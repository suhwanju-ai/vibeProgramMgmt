# 전체 검사. -E2E를 주면 Playwright까지 돌린다(Chrome, 15분 안팎). 개발용 DB가 없으면 띄운다.
param([switch]$E2E)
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

Invoke-Step '개발용 DB' $root { powershell -NoProfile -ExecutionPolicy Bypass -File deploy\dev-db.ps1 start }
Invoke-Step 'ruff check' "$root\backend" { uv run ruff check }
Invoke-Step 'ruff format' "$root\backend" { uv run ruff format --check }
Invoke-Step 'mypy' "$root\backend" { uv run mypy }
Invoke-Step 'pytest' "$root\backend" { uv run pytest -q }
if (-not (Test-Path "$root\frontend\node_modules")) {
    Invoke-Step '화면 패키지' "$root\frontend" { npm ci }
}
Invoke-Step 'tsc' "$root\frontend" { npm run typecheck }
Invoke-Step 'Vitest' "$root\frontend" { npm test }
if ($E2E) {
    $env:E2E_CHANNEL = 'chrome'
    Invoke-Step 'Playwright' "$root\frontend" { npm run test:e2e }
}
Write-Host '모두 통과했습니다.' -ForegroundColor Green
