# 실행 중인 서버와 콘솔을 종료한다. codex.ps1이나 qwen.ps1로 켠 것도 종료한다.
# 사용법: stop.ps1 [codex|qwen]   생략하면 모두 종료한다.
param([string]$Name)
. (Join-Path $PSScriptRoot 'common.ps1')

try {
  Assert-Windows 'stop.sh'
  $names = if ($Name) { @($Name) } else { @('codex', 'qwen') }
  $found = $false
  foreach ($candidate in $names) {
    Select-Engine $candidate
    if (Stop-Engine) { $found = $true; Write-Info "$EngineLabel 서버와 콘솔을 종료했습니다." }
  }
  if (-not $found) { Write-Host '실행 중인 서버나 콘솔이 없습니다.' }
} catch {
  Write-Host "오류: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
