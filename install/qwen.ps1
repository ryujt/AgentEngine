# Qwen Code 서버와 콘솔을 Docker 없이 빌드하고 실행한다.
. (Join-Path $PSScriptRoot 'common.ps1')

$Engine = 'qwen'
$EngineLabel = 'Qwen Code'
$EngineDir = Join-Path $RepoDir 'qwen-code'
$EngineBin = [IO.Path]::GetFullPath((Join-Path $EngineDir "target/release/chatengine-rust$ExeSuffix"))
$DefaultPort = 3002
$DefaultOpenAIModel = 'gpt-4.1-mini'

function Build-Server {
  Push-Location $EngineDir
  try {
    & cargo build --release --locked --target-dir (Join-Path $EngineDir 'target')
    Assert-LastExit '서버 빌드'
  } finally { Pop-Location }
}

function Get-ExtraSettings { @{} }

Start-Engine
