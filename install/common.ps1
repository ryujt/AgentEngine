# codex.ps1과 qwen.ps1이 함께 쓰는 함수 모음. 직접 실행하지 않는다.
# Windows PowerShell 5.1에서도 한글을 올바로 읽도록 UTF-8 BOM으로 저장한다.
#
# codex.ps1과 qwen.ps1은 Select-Engine으로 엔진을 고르고, 서버를 빌드하는 Build-Server와
# 공급자 설정과 함께 저장할 값을 돌려주는 Get-ExtraSettings를 정의한 뒤 Start-Engine을 부른다.
# run.ps1과 stop.ps1은 엔진마다 Start-InstalledEngine, Stop-Engine을 부른다.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$RepoDir = Split-Path -Parent $PSScriptRoot
$ConsoleDir = Join-Path $RepoDir 'console'
$BuildDir = Join-Path $PSScriptRoot '.build'
$OnWindows = $env:OS -eq 'Windows_NT'
$ExeSuffix = if ($OnWindows) { '.exe' } else { '' }
$OpenAIUrl = 'https://api.openai.com/v1'
$OllamaLocalUrl = 'http://127.0.0.1:11434'
$OllamaCloudUrl = 'https://ollama.com'

# 엔진별 값을 정한다.
function Select-Engine($Name) {
  switch ($Name) {
    'qwen' {
      $label = 'Qwen Code'; $dir = 'qwen-code'; $bin = 'target/release/chatengine-rust'
      $port = 3002; $model = 'gpt-4.1-mini'
    }
    'codex' {
      $label = 'Codex'; $dir = 'codex'; $bin = 'codex-rs/target/release/chatengine-codex'
      $port = 3003; $model = 'gpt-5'
    }
    default { throw "엔진은 codex 또는 qwen이어야 합니다: $Name" }
  }
  $script:Engine = $Name.ToLower()
  $script:EngineLabel = $label
  $script:EngineDir = Join-Path $RepoDir $dir
  $script:EngineBin = [IO.Path]::GetFullPath((Join-Path $EngineDir "$bin$ExeSuffix"))
  $script:DefaultPort = $port
  $script:DefaultOpenAIModel = $model
  $script:DataDir = if ($env:CHATENGINE_DATA_DIR) { $env:CHATENGINE_DATA_DIR } else { Join-Path $EngineDir '.chatengine' }
  # 두 엔진의 콘솔을 동시에 띄워도 서로 덮어쓰지 않도록 출력 폴더를 나눈다.
  $script:ConsoleOut = Join-Path $BuildDir "console-$Engine"
  $script:ServerLog = Join-Path $BuildDir "$Engine-server"
  $script:ConsoleLog = Join-Path $BuildDir "$Engine-console"
}

function Write-Info($Text) { Write-Host "`n==> $Text" -ForegroundColor Blue }
function Write-Caution($Text) { Write-Host "주의: $Text" -ForegroundColor Yellow }

# 외부 명령은 실패해도 예외가 나지 않으므로 종료 코드를 직접 확인한다.
function Assert-LastExit($What) {
  if ($LASTEXITCODE -ne 0) { throw "$What 실패(종료 코드 $LASTEXITCODE)" }
}

function Read-Value($Question, $Default) {
  $prompt = if ($Default) { "$Question [$Default]" } else { $Question }
  $value = Read-Host $prompt
  if ($value) { $value.Trim() } else { $Default }
}

# 입력한 값을 화면에 그대로 표시하지 않는다.
function Read-Secret($Question) {
  $secure = Read-Host $Question -AsSecureString
  (New-Object System.Net.NetworkCredential('', $secure)).Password.Trim()
}

# 이 저장소에서 실행한 서버와 콘솔을 찾는다. 다른 창에서 직접 켠 것도 포함한다.
function Get-ServerProcess {
  $name = [IO.Path]::GetFileNameWithoutExtension($EngineBin)
  @(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $EngineBin })
}

function Get-ConsoleProcess {
  # Windows PowerShell 5.1의 Get-Process에는 명령줄이 없어 CIM으로 찾는다.
  $found = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object {
    $line = "$($_.CommandLine)".TrimEnd().TrimEnd('"')
    $line.Contains('vite.js preview ') -and $line.EndsWith($ConsoleOut, [StringComparison]::OrdinalIgnoreCase)
  }
  @($found | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue })
}

# Unix의 PowerShell은 백그라운드 프로세스의 출력을 이어 주지 못해 run.ps1을 쓸 수 없다.
function Assert-Windows($Alternative) {
  if (-not $OnWindows) { throw "Windows 전용 스크립트입니다. install/$Alternative 를 사용하세요." }
}

function Test-Requirements {
  if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    throw 'Rust가 필요합니다. https://rustup.rs 에서 설치하세요.'
  }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Node.js 22 이상과 npm이 필요합니다. https://nodejs.org 에서 설치하세요.'
  }
  $version = (& node -v).TrimStart('v')
  if ([int]$version.Split('.')[0] -lt 22) {
    throw "Node.js 22 이상이 필요합니다. 현재 버전: $version"
  }
  if ($OnWindows) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    $tools = if (Test-Path $vswhere) {
      & $vswhere -products * -requiresAny -property installationPath `
        -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 Microsoft.VisualStudio.Component.VC.Tools.ARM64
    }
    if (-not $tools) {
      Write-Caution 'Visual Studio Build Tools의 "C++를 사용한 데스크톱 개발"을 찾지 못했습니다. 빌드가 실패하면 먼저 설치하세요.'
    }
  }
  # 같은 데이터 폴더를 두 서버가 함께 쓰지 않게 하고, 실행 중인 exe를 덮어쓰다 실패하지 않게 한다.
  if (@(Get-ServerProcess).Count -gt 0) {
    throw "$EngineLabel 서버가 이미 실행 중입니다. install\stop.ps1 $Engine 으로 종료하세요."
  }
}

function Install-ConsoleDeps {
  $stamp = Join-Path $ConsoleDir 'node_modules/.package-lock.json'
  if (Test-Path $stamp) {
    # renderer는 node_modules에 복사되므로 바뀌면 다시 설치해야 한다.
    $installed = (Get-Item $stamp -Force).LastWriteTimeUtc
    $sources = @(Get-Item (Join-Path $ConsoleDir 'package-lock.json')) +
      @(Get-ChildItem (Join-Path $ConsoleDir 'renderer') -Recurse -File)
    if (-not ($sources | Where-Object { $_.LastWriteTimeUtc -gt $installed })) { return }
  }
  Write-Info '콘솔 의존성 설치'
  # npm.ps1은 실행 정책에 막힐 수 있어 npm.cmd를 쓴다.
  $npm = if ($OnWindows) { 'npm.cmd' } else { 'npm' }
  & $npm --prefix $ConsoleDir ci
  Assert-LastExit '콘솔 의존성 설치'
}

function Get-SavedSettings {
  $file = Join-Path $DataDir 'settings.json'
  if (-not (Test-Path $file)) { return $null }
  try { Get-Content $file -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $null }
}

function Read-Choice($Question, $First, $Second) {
  while ($true) {
    $choice = Read-Value $Question '1'
    if ($choice -eq '1') { return $First }
    if ($choice -eq '2') { return $Second }
    Write-Caution '1 또는 2를 입력하세요.'
  }
}

# 저장된 키를 계속 쓰면 $null, 새 키를 입력하면 그 값을 돌려준다.
function Read-ApiKey($Label, $Saved) {
  if ($Saved -and $Saved.apiKey) {
    $key = Read-Secret "$Label API 키 (Enter: 저장된 키 사용)"
    if ($key) { return $key } else { return $null }
  }
  while ($true) {
    $key = Read-Secret "$Label API 키"
    if ($key) { return $key }
  }
}

# 모델 이름을 직접 입력하거나, 목록이 있으면 번호로 고른다.
function Read-Model($Default, $Models) {
  $question = '모델 이름'
  if ($Models.Count -gt 0) {
    $question = '모델 번호 또는 이름'
    Write-Host "`n사용할 수 있는 모델:"
    for ($i = 0; $i -lt $Models.Count; $i++) { Write-Host "  $($i + 1)) $($Models[$i])" }
  }
  while ($true) {
    $reply = Read-Value $question $Default
    if (-not $reply) { continue }
    if ($reply -notmatch '^[0-9]{1,6}$') { return $reply }
    $index = [int]$reply
    if ($index -ge 1 -and $index -le $Models.Count) { return $Models[$index - 1] }
    Write-Caution '목록에 없는 번호입니다.'
  }
}

function Get-OllamaModels($Url) {
  $response = Invoke-RestMethod "$Url/api/tags" -TimeoutSec 10 -UseBasicParsing
  # 임베딩 전용처럼 대화할 수 없는 모델은 뺀다.
  $response.models |
    Where-Object { -not $_.capabilities -or $_.capabilities -contains 'completion' } |
    ForEach-Object { $_.name } | Sort-Object
}

# 서버 설정 API로 보낼 값을 만든다.
function Read-Provider {
  Write-Info '모델 공급자 설정'
  Write-Host "  1) OpenAI`n  2) Ollama"
  $provider = Read-Choice '공급자' 'openai' 'ollama'
  $url = $OpenAIUrl
  if ($provider -eq 'ollama') {
    Write-Host "`n  1) 로컬 Ollama`n  2) Ollama Cloud"
    $url = Read-Choice 'Ollama 위치' $OllamaLocalUrl $OllamaCloudUrl
  }

  # 선택한 공급자가 저장된 설정과 같을 때만 저장된 키와 모델을 다시 쓴다.
  $saved = Get-SavedSettings
  if ($saved -and ($saved.provider -ne $provider -or $saved.apiUrl -ne $url)) { $saved = $null }

  $models = @()
  $default = ''
  if ($provider -eq 'openai') {
    $key = Read-ApiKey 'OpenAI' $saved
    $default = $DefaultOpenAIModel
  } elseif ($url -eq $OllamaLocalUrl) {
    # 로컬은 키가 필요 없다. 이전에 저장한 다른 공급자의 키는 지운다.
    $key = ''
    try { $models = @(Get-OllamaModels $url) } catch {
      throw "로컬 Ollama($url)에 연결할 수 없습니다. Ollama를 실행한 뒤 다시 시도하세요."
    }
    if ($models.Count -eq 0) { throw '설치된 Ollama 모델이 없습니다. ollama pull <모델>로 내려받은 뒤 다시 시도하세요.' }
  } else {
    $key = Read-ApiKey 'Ollama Cloud' $saved
    try { $models = @(Get-OllamaModels $url) } catch {
      Write-Caution '모델 목록을 가져오지 못했습니다. 이름을 직접 입력하세요.'
    }
  }
  if ($saved) { $default = $saved.model }

  $settings = @{ provider = $provider; apiUrl = $url; model = (Read-Model $default $models) }
  if ($null -ne $key) { $settings.apiKey = $key }
  $settings
}

function Test-PortFree($Port) {
  $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
  if ($listeners | Where-Object { $_.Port -eq $Port }) { return $false }
  # Windows가 예약한 포트 범위는 목록에 없으므로 실제로 열어 본다.
  $probe = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $Port)
  try { $probe.Start(); $true } catch { $false } finally { $probe.Stop() }
}

function Get-FreePort($Preferred, $Purpose) {
  if (Test-PortFree $Preferred) { return $Preferred }
  # 바로 다음 번호는 다른 엔진의 기본 포트일 수 있어 10000을 더한 번호부터 찾는다.
  $port = $Preferred + 10000
  while (-not (Test-PortFree $port)) { $port++ }
  Write-Caution "${Preferred}번 포트를 사용할 수 없어 ${Purpose}에 ${port}번을 사용합니다."
  $port
}

# PowerShell 7은 SetEnvironmentVariable에 $null을 넘기면 빈 값을 남기므로 직접 지운다.
function Set-EnvValue($Name, $Value) {
  if ($null -eq $Value) { Remove-Item "Env:$Name" -ErrorAction SilentlyContinue }
  else { Set-Item "Env:$Name" $Value }
}

# 환경 변수를 잠시 바꿔 실행하고 원래대로 돌린다. 값이 $null이면 지운다.
function Invoke-WithEnv($Values, $Action) {
  $previous = @{}
  foreach ($name in $Values.Keys) {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name)
    Set-EnvValue $name $Values[$name]
  }
  try { & $Action } finally {
    foreach ($name in $previous.Keys) { Set-EnvValue $name $previous[$name] }
  }
}

function Build-Console($ServerUrl) {
  Write-Info '콘솔 빌드'
  Push-Location $ConsoleDir
  try {
    Invoke-WithEnv @{ "VITE_$($Engine.ToUpper())_API_URL" = $ServerUrl; VITE_DEFAULT_BACKEND = $Engine } {
      & node node_modules/vite/bin/vite.js build --outDir $ConsoleOut --emptyOutDir --logLevel warn
    }
    Assert-LastExit '콘솔 빌드'
    # 서버 주소는 빌드할 때 콘솔에 들어가므로, run.ps1이 다시 빌드할지 판단하도록 남긴다.
    Set-Content "$ConsoleOut.url" $ServerUrl
  } finally { Pop-Location }
}

# 백그라운드에서는 숨긴 창을 따로 만들어 이 창을 닫아도 계속 실행되게 한다.
function Get-WindowOption($Background) {
  if (-not $Background) { return @{ NoNewWindow = $true } }
  @{ WindowStyle = 'Hidden' }
}

# 셸이나 .env의 공급자 값이 섞이지 않게 비우고 시작한 뒤, 선택한 값을 설정 API로 저장한다.
function Start-Server($Port, $ConsoleUrl, $Background) {
  Write-Info "$EngineLabel 서버 시작"
  $values = @{
    HOST = '127.0.0.1'
    PORT = "$Port"
    CHATENGINE_ROOT = $EngineDir
    CHATENGINE_DATA_DIR = $DataDir
    CHATENGINE_ENV_FILE = (Join-Path $BuildDir 'no-env-file')
    CHATENGINE_CORS_ORIGIN = $ConsoleUrl
  }
  foreach ($name in 'LLM_PROVIDER', 'MODEL', 'OPENAI_API_KEY', 'OPENAI_MODEL', 'OPENAI_BASE_URL',
    'OLLAMA_API_KEY', 'OLLAMA_MODEL', 'OLLAMA_ENDPOINT', 'CHATENGINE_PROVIDER_API_KEY',
    'CHATENGINE_MODEL', 'CHATENGINE_API_URL', 'CHATENGINE_API_TOKEN', 'CODEX_API_KEY') {
    $values[$name] = $null
  }
  $window = Get-WindowOption $Background
  Invoke-WithEnv $values {
    Start-Process $EngineBin -WorkingDirectory $EngineDir -PassThru @window `
      -RedirectStandardOutput "$ServerLog.out.log" -RedirectStandardError "$ServerLog.err.log"
  }
}

function Start-Console($Port, $Background) {
  Write-Info '콘솔 시작'
  $arguments = "node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port $Port --strictPort --outDir `"$ConsoleOut`""
  $window = Get-WindowOption $Background
  Start-Process (Get-Command node -CommandType Application | Select-Object -First 1).Source `
    -ArgumentList $arguments -WorkingDirectory $ConsoleDir -PassThru @window `
    -RedirectStandardOutput "$ConsoleLog.out.log" -RedirectStandardError "$ConsoleLog.err.log"
}

function Wait-Ready($Url, $Process, $Name, $LogBase) {
  for ($i = 0; $i -lt 120; $i++) {
    if ($Process.HasExited) {
      Get-Content "$LogBase.out.log", "$LogBase.err.log" -Tail 20 -Encoding UTF8 -ErrorAction SilentlyContinue | Write-Host
      throw "$Name 시작에 실패했습니다."
    }
    try { $null = Invoke-WebRequest $Url -TimeoutSec 2 -UseBasicParsing; return } catch { Start-Sleep -Milliseconds 500 }
  }
  throw "$Name 응답이 60초 안에 오지 않았습니다."
}

function Save-Settings($ServerUrl, $Settings) {
  $body = [Text.Encoding]::UTF8.GetBytes(($Settings | ConvertTo-Json -Depth 20))
  try {
    $null = Invoke-RestMethod "$ServerUrl/api/settings" -Method Patch -Body $body `
      -ContentType 'application/json' -UseBasicParsing
  } catch { throw "모델 설정을 저장하지 못했습니다. $($_.Exception.Message) $($_.ErrorDetails.Message)" }
}

function Stop-Child($Process) {
  if (-not $Process -or $Process.HasExited) { return }
  # Ctrl+C는 같은 콘솔의 자식에게도 전달되므로 스스로 끝날 시간을 잠시 준다.
  if (-not $Process.WaitForExit(3000)) {
    Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
  }
}

function Write-Status($ServerUrl, $ConsoleUrl, $Settings) {
  Write-Info "$EngineLabel 실행 중"
  Write-Host "  콘솔:   $ConsoleUrl"
  Write-Host "  서버:   $ServerUrl"
  Write-Host "  로그:   $ServerLog.err.log"
  Write-Host "  모델:   $($Settings.model) ($($Settings.provider), $($Settings.apiUrl))"
}

# codex.ps1이나 qwen.ps1로 빌드와 설정을 마쳤는지 확인한다.
function Test-EngineReady {
  (Test-Path $EngineBin) -and (Test-Path (Join-Path $DataDir 'settings.json'))
}

# 빌드한 서버와 콘솔을 저장된 설정으로 백그라운드에서 실행한다.
function Start-InstalledEngine {
  if (-not (Test-EngineReady)) {
    throw "$EngineLabel 설치가 끝나지 않았습니다. 먼저 install\$Engine.ps1을 실행하세요."
  }
  if (@(Get-ServerProcess).Count -gt 0 -and @(Get-ConsoleProcess).Count -gt 0) {
    Write-Info "$EngineLabel 서버와 콘솔이 이미 실행 중입니다."
    return
  }
  # 한쪽만 남아 있으면 정리하고 함께 다시 시작한다.
  $null = Stop-Engine
  $null = New-Item $BuildDir -ItemType Directory -Force
  $serverPort = Get-FreePort $DefaultPort '서버'
  $consolePort = Get-FreePort 4173 '콘솔'
  $serverUrl = "http://127.0.0.1:$serverPort"
  $consoleUrl = "http://127.0.0.1:$consolePort"
  $builtFor = if (Test-Path "$ConsoleOut.url") { (Get-Content "$ConsoleOut.url" -Raw).Trim() }
  if (-not (Test-Path (Join-Path $ConsoleOut 'index.html')) -or $builtFor -ne $serverUrl) {
    Build-Console $serverUrl
  }

  $server = $null
  $console = $null
  $started = $false
  try {
    $server = Start-Server $serverPort $consoleUrl $true
    Wait-Ready "$serverUrl/api/health" $server "$EngineLabel 서버" $ServerLog
    $console = Start-Console $consolePort $true
    Wait-Ready $consoleUrl $console '콘솔' $ConsoleLog
    $started = $true
  } finally {
    if (-not $started) { $null = Stop-Engine }
  }
  Write-Status $serverUrl $consoleUrl (Get-SavedSettings)
  Write-Host "`n종료하려면 install\stop.ps1 $Engine 을 실행하세요."
}

# 종료한 것이 있으면 $true를 돌려준다.
function Stop-Engine {
  $processes = @(Get-ConsoleProcess) + @(Get-ServerProcess)
  if ($processes.Count -eq 0) { return $false }
  # Windows에는 숨긴 창의 프로세스에 종료를 부탁할 방법이 없어 바로 끝낸다.
  $processes | Stop-Process -Force -ErrorAction SilentlyContinue
  foreach ($process in $processes) { $null = $process.WaitForExit(5000) }
  $true
}

function Start-Engine {
  $null = New-Item $BuildDir -ItemType Directory -Force
  $server = $null
  $console = $null
  try {
    Test-Requirements
    Write-Info "$EngineLabel 서버 빌드"
    Build-Server
    Install-ConsoleDeps

    $settings = Read-Provider
    $extra = Get-ExtraSettings
    foreach ($name in $extra.Keys) { $settings[$name] = $extra[$name] }

    $serverPort = Get-FreePort $DefaultPort '서버'
    $consolePort = Get-FreePort 4173 '콘솔'
    $serverUrl = "http://127.0.0.1:$serverPort"
    $consoleUrl = "http://127.0.0.1:$consolePort"
    Build-Console $serverUrl

    $server = Start-Server $serverPort $consoleUrl $false
    Wait-Ready "$serverUrl/api/health" $server "$EngineLabel 서버" $ServerLog
    Save-Settings $serverUrl $settings
    $console = Start-Console $consolePort $false
    Wait-Ready $consoleUrl $console '콘솔' $ConsoleLog

    Write-Status $serverUrl $consoleUrl $settings
    Write-Host "`n콘솔을 열면 $EngineLabel 서버가 선택되어 있습니다. 종료하려면 Ctrl+C를 누르세요."
    while (-not $server.HasExited -and -not $console.HasExited) { Start-Sleep -Seconds 1 }
    # Ctrl+C를 받은 자식이 먼저 끝나 이 줄에 올 수도 있다.
    throw "서버 또는 콘솔이 종료되었습니다. 직접 종료한 것이 아니라면 로그를 확인하세요: $ServerLog.err.log"
  } catch {
    Write-Host "오류: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
  } finally {
    if ($server -or $console) { Write-Host "`n서버와 콘솔을 종료합니다." }
    Stop-Child $console
    Stop-Child $server
  }
}
