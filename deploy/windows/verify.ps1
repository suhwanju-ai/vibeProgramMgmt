# 설치한 포털이 이슈 #23의 남은 완료 조건을 만족하는지 확인하고 결과를 파일로 남긴다. 관리자 권한으로 연 PowerShell에서 실행한다.
#   powershell -ExecutionPolicy Bypass -File C:\Portal\app\deploy\windows\verify.ps1
# 읽기만 하며 아무것도 바꾸지 않는다. -TestRestart를 붙일 때만 서비스의 프로세스를 하나씩 강제로 끝내고, 앱을 멈췄다 켠다.
# 그동안 포털이 1~2분쯤 끊긴다. 비밀 값은 화면과 파일에 쓰지 않는다. 실패가 있으면 1로 끝난다.
param(
    [ValidatePattern('^[A-Za-z]:\\[A-Za-z0-9_-]+$')][string]$InstallDir = 'C:\Portal',
    [string]$ResultPath = "$HOME\portal-verify-$(Get-Date -Format 'yyyyMMdd-HHmmss').txt",
    [switch]$TestRestart
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
Assert-Administrator

$root = $InstallDir
Assert-PortalFolder $root
$envFile = "$root\config\portal.env"
$config = Get-CaddyConfig $root
$appPort = [int][IO.File]::ReadAllText("$root\config\app-port.txt")
$dbPort = [int](Get-EnvValue $envFile 'DB_PORT')
$httpsPort = ([uri]$config.Origin).Port
$lines = New-Object Collections.Generic.List[string]
$count = @{ '통과' = 0; '실패' = 0; '사람' = 0 }

function Write-Line([string]$Text) { $lines.Add($Text); Write-Host $Text }
function Write-Result([string]$State, [string]$Text) { $count[$State]++; Write-Line "[$State] $Text" }
function Test-Item([string]$Text, [scriptblock]$Check) {
    # $Check는 문제를 한 줄씩 돌려준다. 확인하지 못한 것도 실패로 적는다.
    try { $problems = @(& $Check) } catch { $problems = @("확인하지 못했습니다: $_") }
    if ($problems) { Write-Result '실패' "$Text - $($problems -join ' / ')" } else { Write-Result '통과' $Text }
}

# --- 읽기 ---

function Get-ServiceInfo([string]$Name) {
    # sc.exe의 출력은 Windows의 언어에 따라 달라 레지스트리를 읽는다.
    $service = Get-CimInstance Win32_Service -Filter "Name='$Name'"
    if (-not $service) { throw "서비스가 없습니다: $Name" }
    $key = Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$Name"
    # SERVICE_FAILURE_ACTIONS: 4바이트 값 5개(네 번째가 개수) 뒤에 (종류, 기다리는 밀리초)가 이어진다. 종류 1이 다시 시작이다.
    $restarts = @()
    $bytes = $key.FailureActions
    if ($bytes) {
        for ($i = 0; $i -lt [BitConverter]::ToInt32($bytes, 12); $i++) {
            $restarts += "$([BitConverter]::ToInt32($bytes, 20 + 8 * $i)):$([BitConverter]::ToInt32($bytes, 24 + 8 * $i))"
        }
    }
    [pscustomobject]@{
        State = $service.State; StartMode = $service.StartMode; Account = $service.StartName; ProcessId = [int]$service.ProcessId; ExitCode = $service.ExitCode
        Privileges = $key.RequiredPrivileges -join ','; Restarts = $restarts -join ','; RestartOnError = $key.FailureActionsOnNonCrashFailures -eq 1
    }
}

function Get-ProcessTree([int]$ProcessId) {
    # WinSW가 띄운 Python과 Caddy까지 포함한다.
    $all = @(Get-CimInstance Win32_Process)
    $all | Where-Object ProcessId -eq $ProcessId
    $parents = @($ProcessId)
    while ($parents) {
        $children = @($all | Where-Object { $parents -contains $_.ParentProcessId -and $_.ProcessId -ne $_.ParentProcessId })
        $children
        $parents = @($children | ForEach-Object ProcessId)
    }
}

function Get-ProcessSid($Process) { (Invoke-CimMethod -InputObject $Process -MethodName GetOwnerSid).Sid }

function Get-AccessProblems([string]$Path, [hashtable]$Allowed) {
    # 관리자와 SYSTEM 말고는 $Allowed(SID → 허용하는 권한)만 있어야 한다. 상속받은 권한도 본다.
    $sidType = [Security.Principal.SecurityIdentifier]
    $acl = if (Test-Path -LiteralPath $Path -PathType Container) { [IO.Directory]::GetAccessControl($Path) } else { [IO.File]::GetAccessControl($Path) }
    $seen = @{}
    foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {
        $sid = $rule.IdentityReference.Value
        if ($rule.AccessControlType -ne 'Allow') { "$Path 거부 규칙: $sid"; continue }
        if ($TrustedSids -contains $sid) { continue }
        $extra = [int]$rule.FileSystemRights
        if ($Allowed.ContainsKey($sid)) { $seen[$sid] = $true; $extra = $extra -band -bnot $Allowed[$sid] }
        if ($extra) { "$Path 에 없어야 할 권한: $sid $($rule.FileSystemRights)" }
    }
    foreach ($sid in $Allowed.Keys) { if (-not $seen[$sid]) { "$Path 에 필요한 권한이 없음: $sid" } }
}

function Invoke-Https([string]$Path) {
    # 응답 헤더를 돌려준다. 인증서가 틀리거나 오류 응답이면 멈춘다.
    $ErrorActionPreference = 'Continue'  # curl의 오류 출력은 예외가 아니다.
    $output = & "$env:SystemRoot\System32\curl.exe" @(Get-CurlArguments $root $config) -D - "$($config.Origin)$Path" 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { throw "HTTPS로 접속되지 않습니다: $($output.Trim())" }
    $output
}

function Test-Healthy {
    try {
        Invoke-WebRequest "http://127.0.0.1:$appPort/api/health" -UseBasicParsing -TimeoutSec 5 | Out-Null
        Invoke-Https '/api/health' | Out-Null
        $true
    }
    catch { $false }
}

# --- 강제 종료와 중지 (-TestRestart) ---

function Test-Restart([string]$Name, [int]$Port) {
    # 포트를 듣는 프로세스를 끝낸다. PortalApp에서는 WinSW가 아니라 그 아래의 Python이다.
    $before = (Get-ServiceInfo $Name).ProcessId
    $target = (Get-NetTCPConnection -LocalPort $Port -State Listen | Select-Object -First 1).OwningProcess
    if (@(Get-ProcessTree $before | ForEach-Object ProcessId) -notcontains $target) { return "$Port 포트를 듣는 프로세스가 $Name 의 것이 아니라 끝내지 않았습니다" }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    Stop-Process -Id $target -Force
    while ($watch.Elapsed.TotalSeconds -lt 150) {
        Start-Sleep -Seconds 1
        $now = Get-ServiceInfo $Name
        if ($now.State -eq 'Running' -and $now.ProcessId -ne $before -and (Test-Healthy)) {
            Write-Line "       $Name 회복: $([Math]::Round($watch.Elapsed.TotalSeconds))초"
            return
        }
    }
    "150초 안에 다시 시작하지 않았습니다. Start-Service $Name 으로 켜고 $root\logs 와 이벤트 뷰어를 보세요"
}

function Test-GracefulStop {
    # 본문을 반만 보낸 요청이 처리 중일 때 서비스를 멈춘다. 나머지를 보내면 응답이 끝까지 와야 한다.
    # 본문이 형식에 맞지 않아 422로 끝나므로 로그인을 시도하지 않고 횟수로도 세지 않는다.
    $client = New-Object Net.Sockets.TcpClient '127.0.0.1', $appPort
    try {
        $stream = $client.GetStream()
        $stream.ReadTimeout = 20000
        $head = "POST /api/auth/login HTTP/1.1`r`nHost: 127.0.0.1`r`nOrigin: $($config.Origin)`r`nContent-Type: application/json`r`nContent-Length: 2`r`nConnection: close`r`n`r`n{"
        $bytes = [Text.Encoding]::ASCII.GetBytes($head)
        $stream.Write($bytes, 0, $bytes.Length)
        Start-Sleep -Seconds 1
        $watch = [Diagnostics.Stopwatch]::StartNew()
        Stop-Service PortalApp -NoWait
        Start-Sleep -Seconds 3
        if ((Get-ServiceInfo PortalApp).State -eq 'Stopped') { '처리 중인 요청을 기다리지 않고 끝났습니다' }
        $stream.WriteByte([byte][char]'}')
        $answer = (New-Object IO.StreamReader $stream).ReadToEnd()
        if ($answer -notmatch '^HTTP/1\.1 422 ') { '처리 중이던 요청의 응답이 오지 않았습니다' }
        while ((Get-ServiceInfo PortalApp).State -ne 'Stopped' -and $watch.Elapsed.TotalSeconds -lt 40) { Start-Sleep -Milliseconds 500 }
        $end = Get-ServiceInfo PortalApp
        if ($end.State -ne 'Stopped' -or $end.ExitCode -ne 0) { "정상으로 끝나지 않았습니다: $($end.State), 종료 코드 $($end.ExitCode)" }
        Write-Line "       PortalApp 중지: $([Math]::Round($watch.Elapsed.TotalSeconds))초(요청을 붙잡은 3초 포함)"
    }
    finally {
        $client.Close()
        # 아직 멈추는 중이면 시작하지 못하므로 끝나기를 더 기다린다.
        for ($i = 0; $i -lt 30 -and (Get-ServiceInfo PortalApp).State -eq 'Stop Pending'; $i++) { Start-Sleep -Seconds 1 }
        Start-Service PortalApp
        Wait-App $root $appPort
    }
}

# --- 확인 ---

Write-Line "포털 설치 확인  $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
$os = Get-CimInstance Win32_OperatingSystem
Write-Line "$($os.Caption) $($os.Version), 앱 $([IO.File]::ReadAllText("$root\app\version.txt")), $($config.Origin)"

Write-Line "`r`n1. 서비스 3개가 시작한다"
foreach ($name in $Services) {
    Test-Item "$name 실행 중, 자동 시작" {
        $info = Get-ServiceInfo $name
        if ($info.State -ne 'Running') { "상태: $($info.State)" }
        if ($info.StartMode -ne 'Auto') { "시작 유형: $($info.StartMode)" }
    }
}
Test-Item 'DB 스키마가 설치된 앱의 마지막 버전' {
    $wanted = (Get-ChildItem "$root\app\backend\migrations\versions\*.py" -Name | Sort-Object | Select-Object -Last 1) -replace '_.*$'
    $found = Invoke-Database $root 'mariadb' @('-N', '-B', '-e', 'SELECT version_num FROM alembic_version', (Get-EnvValue $envFile 'DB_NAME'))
    if ("$found" -ne $wanted) { "DB $found, 앱 $wanted" }
}
Test-Item '/api/health 200 (앱, HTTPS)' { if (-not (Test-Healthy)) { "응답하지 않습니다. 로그: $root\logs" } }
Test-Item '화면에 HSTS와 CSP' {
    $headers = Invoke-Https '/'
    if ($config.Hsts -ne '0' -and $headers -notmatch "(?im)^strict-transport-security: max-age=$($config.Hsts)\s*$") { 'HSTS가 없습니다' }
    if ($headers -notmatch "(?im)^content-security-policy: default-src 'self'") { 'CSP가 없습니다' }
}

Write-Line "`r`n2. 전용 저권한 계정으로 실행하고 portal.env는 관리자와 앱만 읽는다"
foreach ($name in $Services) {
    Test-Item "$name 의 계정은 NT SERVICE\$name, 특권 없음, 모든 프로세스가 그 계정" {
        $info = Get-ServiceInfo $name
        if ($info.Account -ne "NT SERVICE\$name") { "계정: $($info.Account)" }
        if ($info.Privileges -ne 'SeChangeNotifyPrivilege') { "특권: $($info.Privileges)" }
        $sid = (Get-ServiceSid $name).TrimStart('*')
        $tree = @(if ($info.ProcessId) { Get-ProcessTree $info.ProcessId })
        if (-not $tree) { '프로세스가 없습니다' }
        foreach ($process in $tree) { if ((Get-ProcessSid $process) -ne $sid) { "$($process.Name)($($process.ProcessId))의 계정이 다릅니다" } }
    }
}
Test-Item 'portal.env는 관리자, SYSTEM, PortalApp(읽기)만. db-root.txt는 관리자, SYSTEM만' {
    Get-AccessProblems $envFile @{ (Get-ServiceSid PortalApp).TrimStart('*') = 0x120089 }
    Get-AccessProblems "$root\config\db-root.txt" @{}
}
Test-Item '데이터와 프로그램 폴더의 권한' {
    $db, $app, $caddy = $Services | ForEach-Object { (Get-ServiceSid $_).TrimStart('*') }
    $read = 0x1200A9; $modify = 0x1301BF
    Get-AccessProblems $root @{ $db = $read; $app = $read; $caddy = $read }
    Get-AccessProblems "$root\config" @{ $db = $read; $app = $read; $caddy = $read }
    Get-AccessProblems "$root\tools" @{ $db = $read; $app = $read; $caddy = $read }
    Get-AccessProblems "$root\services" @{ $app = $read; $caddy = $read }
    Get-AccessProblems "$root\app" @{ $app = $read }
    Get-AccessProblems "$root\data" @{ $app = $modify }
    Get-AccessProblems "$root\mysql" @{ $db = $modify }
    Get-AccessProblems "$root\caddy" @{ $caddy = $modify }
}

Write-Line "`r`n3. 방화벽은 80, $httpsPort 만 열고 다른 기기는 실제 IP로 센다"
Test-Item "방화벽 규칙 PortalCaddy는 TCP 80, $httpsPort, caddy.exe만" {
    $rule = @(Get-NetFirewallRule -PolicyStore ActiveStore -Name PortalCaddy)
    if ($rule.Count -ne 1 -or "$($rule[0].Enabled)/$($rule[0].Direction)/$($rule[0].Action)" -ne 'True/Inbound/Allow') { '켜진 인바운드 허용 규칙이 아닙니다'; return }
    $port = $rule[0] | Get-NetFirewallPortFilter
    $opened = (@($port.LocalPort) | Sort-Object { [int]$_ }) -join ','
    if ($port.Protocol -ne 'TCP' -or $opened -ne ((80, $httpsPort | Sort-Object -Unique) -join ',')) { "열린 포트: $($port.Protocol) $opened" }
    $program = ($rule[0] | Get-NetFirewallApplicationFilter).Program
    if ($program -notlike "$root\tools\caddy-*\caddy.exe" -or -not (Test-Path -LiteralPath $program)) { "프로그램: $program" }
}
Test-Item '방화벽이 켜져 있고 들어오는 연결을 기본으로 막음' {
    foreach ($item in Get-NetFirewallProfile -PolicyStore ActiveStore) {
        if ("$($item.Enabled)" -ne 'True' -or "$($item.DefaultInboundAction)" -eq 'Allow') { "$($item.Name): 켜짐 $($item.Enabled), 기본 $($item.DefaultInboundAction)" }
    }
}
Test-Item '앱과 DB의 포트나 포털의 다른 프로그램을 여는 규칙이 없음' {
    # 모든 포트를 여는 규칙은 다른 프로그램의 것일 수 있어 보지 않는다. 앱과 DB는 아래처럼 127.0.0.1에서만 듣는다.
    $open = @{}
    Get-NetFirewallRule -PolicyStore ActiveStore -Direction Inbound -Action Allow -Enabled True | Where-Object Name -ne 'PortalCaddy' | ForEach-Object { $open[$_.InstanceID] = $_.DisplayName }
    foreach ($item in Get-NetFirewallPortFilter -PolicyStore ActiveStore) {
        if ($open.ContainsKey($item.InstanceID) -and (@($item.LocalPort) -contains "$appPort" -or @($item.LocalPort) -contains "$dbPort")) { "$($open[$item.InstanceID]): $($item.LocalPort -join ',')" }
    }
    foreach ($item in Get-NetFirewallApplicationFilter -PolicyStore ActiveStore) {
        if ($open.ContainsKey($item.InstanceID) -and $item.Program -like "$root\*") { "$($open[$item.InstanceID]): $($item.Program)" }
    }
}
Test-Item "앱($appPort)과 DB($dbPort)는 127.0.0.1에서만, Caddy는 80과 $httpsPort 에서만 들음" {
    $wanted = @{ PortalDB = @($dbPort); PortalApp = @($appPort); PortalCaddy = @(80, $httpsPort | Sort-Object -Unique) }
    foreach ($name in $Services) {
        $ids = @(Get-ProcessTree (Get-ServiceInfo $name).ProcessId | ForEach-Object ProcessId)
        $listening = @(Get-NetTCPConnection -State Listen | Where-Object { $ids -contains $_.OwningProcess })
        $ports = @($listening | ForEach-Object LocalPort | Sort-Object -Unique) -join ','
        if ($ports -ne ($wanted[$name] -join ',')) { "$name 이 듣는 포트: $ports" }
        if ($name -ne 'PortalCaddy') { $listening | Where-Object LocalAddress -ne '127.0.0.1' | ForEach-Object { "$name 이 듣는 주소: $($_.LocalAddress)" } }
    }
}
Write-Result '사람' '다른 기기의 실제 IP: 아래 가'

Write-Line "`r`n4. 죽거나 서버를 다시 켜면 다시 시작하고, 중지할 때 처리 중인 요청을 끝낸다"
foreach ($name in $Services) {
    Test-Item "$name 의 복구 설정: 5초, 10초, 1분 뒤 다시 시작" {
        $info = Get-ServiceInfo $name
        if ($info.Restarts -ne '1:5000,1:10000,1:60000') { "복구 동작: $($info.Restarts)" }
        if (-not $info.RestartOnError) { '오류로 멈췄을 때 복구하지 않습니다' }
    }
}
# 부팅한 뒤 10분 안에 시작했고 그 전에 설치했으면 서버를 켤 때 시작한 것으로 본다.
$booted = @(foreach ($name in $Services) {
        $id = (Get-ServiceInfo $name).ProcessId
        $process = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
        if ($id -and $process.CreationDate -gt $os.LastBootUpTime -and $process.CreationDate -lt $os.LastBootUpTime.AddMinutes(10)) { $name }
    })
if ($booted.Count -eq 3 -and (Get-Item -LiteralPath "$root\config\app-port.txt").LastWriteTime -lt $os.LastBootUpTime) {
    Write-Result '통과' "서버를 켠 뒤($($os.LastBootUpTime.ToString('MM-dd HH:mm'))) 세 서비스가 모두 시작됨"
}
else { Write-Result '사람' '서버를 켤 때 자동 시작: 아래 나' }
if ($TestRestart) {
    Test-Item 'PortalDB를 강제로 끝내면 다시 시작' { Test-Restart PortalDB $dbPort }
    Test-Item 'PortalApp을 강제로 끝내면 다시 시작' { Test-Restart PortalApp $appPort }
    Test-Item 'PortalCaddy를 강제로 끝내면 다시 시작' { Test-Restart PortalCaddy $httpsPort }
    Test-Item 'PortalApp을 멈추면 처리 중인 요청을 끝낸 뒤 종료 코드 0' { Test-GracefulStop }
}
else { Write-Result '사람' '강제 종료 뒤 재시작과 중지: 아래 다' }

Write-Line @"

사람이 할 일
가. 실제 IP: 휴대폰 등 기기 A에서 없는 이메일로 틀린 로그인을 6번 해 횟수 제한 안내가 나오게 한다. 바로 기기 B에서 같은
    이메일로 로그인한다. B에 횟수 제한이 아니라 이메일이나 비밀번호가 틀렸다는 안내가 나오면 통과다. A와 B가 공유기 하나를 거쳐 서버에
    오면 IP가 같아 구분되지 않으므로 서버와 같은 네트워크에서 한다. 기기 B의 PowerShell에서 다음이 모두 False인지도 본다.
      Test-NetConnection 서버IP -Port $appPort -InformationLevel Quiet;  Test-NetConnection 서버IP -Port $dbPort -InformationLevel Quiet
나. 재부팅: 서버를 '다시 시작'하고 로그인하지 않은 채 다른 기기에서 접속되는지 본다. 그 뒤 이 스크립트를 스위치 없이 다시 실행한다.
다. 재시작: 쓰는 사람이 없을 때 이 스크립트에 -TestRestart를 붙여 실행한다. 포털이 1~2분쯤 끊긴다.
결과: 가 [      ]  나 [      ]  다 [      ]   확인한 사람과 날짜 [                    ]

통과 $($count['통과']), 실패 $($count['실패']), 사람이 확인 $($count['사람'])
"@
[IO.File]::WriteAllText($ResultPath, (($lines -join "`r`n") -replace "(?<!`r)`n", "`r`n") + "`r`n", (New-Object Text.UTF8Encoding $true))
Write-Host "결과 파일: $ResultPath"
if ($count['실패']) { exit 1 }
