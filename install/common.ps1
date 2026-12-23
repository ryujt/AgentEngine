# codex.ps1과 qwen.ps1이 함께 쓰는 함수 모음. 직접 실행하지 않는다.
# Windows PowerShell 5.1에서도 한글을 올바로 읽도록 UTF-8 BOM으로 저장한다.
#
# 호출하는 스크립트가 정하는 값:
#   $Engine              콘솔의 서버 식별자(qwen | codex)
#   $EngineLabel         화면에 표시할 이름
#   $EngineDir           서버 폴더(설정·작업 공간의 기준)
#   $EngineBin           빌드된 실행 파일의 절대 경로
#   $DefaultPort         서버 기본 포트
#   $DefaultOpenAIModel
#   Build-Server         서버를 빌드하는 함수
#   Get-ExtraSettings    공급자 설정과 함께 저장할 값을 돌려주는 함수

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
  $name = [IO.Path]::GetFileNameWithoutExtension($EngineBin)
  if (Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $EngineBin }) {
    throw "$EngineLabel 서버가 이미 실행 중입니다. 실행한 창에서 Ctrl+C로 종료하세요."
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

function Build-Console($ServerUrl, $OutDir) {
  Write-Info '콘솔 빌드'
  Push-Location $ConsoleDir
  try {
    Invoke-WithEnv @{ "VITE_$($Engine.ToUpper())_API_URL" = $ServerUrl; VITE_DEFAULT_BACKEND = $Engine } {
      & node node_modules/vite/bin/vite.js build --outDir $OutDir --emptyOutDir --logLevel warn
    }
    Assert-LastExit '콘솔 빌드'
  } finally { Pop-Location }
}

# 셸이나 .env의 공급자 값이 섞이지 않게 비우고 시작한 뒤, 선택한 값을 설정 API로 저장한다.
function Start-Server($Port, $ConsoleUrl, $LogBase) {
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
  Invoke-WithEnv $values {
    Start-Process $EngineBin -WorkingDirectory $EngineDir -NoNewWindow -PassThru `
      -RedirectStandardOutput "$LogBase.out.log" -RedirectStandardError "$LogBase.err.log"
  }
}

function Start-Console($Port, $OutDir) {
  Write-Info '콘솔 시작'
  $arguments = "node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port $Port --strictPort --outDir `"$OutDir`""
  Start-Process (Get-Command node -CommandType Application | Select-Object -First 1).Source `
    -ArgumentList $arguments -WorkingDirectory $ConsoleDir -NoNewWindow -PassThru
}

function Wait-Ready($Url, $Process, $Name) {
  for ($i = 0; $i -lt 120; $i++) {
    if ($Process.HasExited) { throw "$Name 시작에 실패했습니다." }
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

function Start-Engine {
  $script:DataDir = if ($env:CHATENGINE_DATA_DIR) { $env:CHATENGINE_DATA_DIR } else { Join-Path $EngineDir '.chatengine' }
  $null = New-Item $BuildDir -ItemType Directory -Force
  $logBase = Join-Path $BuildDir "$Engine-server"
  $consoleOut = Join-Path $BuildDir "console-$Engine"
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
    Build-Console $serverUrl $consoleOut

    $server = Start-Server $serverPort $consoleUrl $logBase
    try { Wait-Ready "$serverUrl/api/health" $server "$EngineLabel 서버" } catch {
      Get-Content "$logBase.out.log", "$logBase.err.log" -Tail 20 -Encoding UTF8 -ErrorAction SilentlyContinue | Write-Host
      throw
    }
    Save-Settings $serverUrl $settings
    $console = Start-Console $consolePort $consoleOut
    Wait-Ready $consoleUrl $console '콘솔'

    Write-Info '실행 중'
    Write-Host "  콘솔:   $consoleUrl"
    Write-Host "  서버:   $serverUrl"
    Write-Host "  로그:   $logBase.err.log"
    Write-Host "  모델:   $($settings.model) ($($settings.provider), $($settings.apiUrl))"
    Write-Host "`n콘솔을 열면 $EngineLabel 서버가 선택되어 있습니다. 종료하려면 Ctrl+C를 누르세요."
    while (-not $server.HasExited -and -not $console.HasExited) { Start-Sleep -Seconds 1 }
    # Ctrl+C를 받은 자식이 먼저 끝나 이 줄에 올 수도 있다.
    throw "서버 또는 콘솔이 종료되었습니다. 직접 종료한 것이 아니라면 로그를 확인하세요: $logBase.err.log"
  } catch {
    Write-Host "오류: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
  } finally {
    if ($server -or $console) { Write-Host "`n서버와 콘솔을 종료합니다." }
    Stop-Child $console
    Stop-Child $server
  }
}
