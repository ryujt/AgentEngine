# 이미 설치한 서버와 콘솔을 저장된 설정으로 백그라운드에서 실행한다.
# 사용법: run.ps1 [codex|qwen]   생략하면 설치를 마친 엔진을 모두 실행한다.
param([string]$Name)
. (Join-Path $PSScriptRoot 'common.ps1')

try {
  Assert-Windows 'run.sh'
  if ($Name) {
    Select-Engine $Name
    Start-InstalledEngine
    exit 0
  }
  $found = $false
  foreach ($candidate in 'codex', 'qwen') {
    Select-Engine $candidate
    if (Test-EngineReady) { $found = $true; Start-InstalledEngine }
  }
  if (-not $found) { throw '설치한 엔진이 없습니다. 먼저 install\codex.ps1 또는 install\qwen.ps1을 실행하세요.' }
} catch {
  Write-Host "오류: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
