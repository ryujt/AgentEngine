# Codex 서버와 콘솔을 Docker 없이 빌드하고 실행한다.
. (Join-Path $PSScriptRoot 'common.ps1')

Select-Engine 'codex'

function Build-Server {
  Write-Host '처음에는 Codex 전체를 컴파일하므로 수십 분이 걸릴 수 있습니다.'
  # rust-toolchain.toml이 적용되도록 codex-rs 안에서 실행한다.
  $source = Join-Path $EngineDir 'codex-rs'
  Push-Location $source
  $originalHome = $env:CARGO_HOME
  $drive = $null
  try {
    # rusty_v8 하위 모듈의 긴 경로가 Windows의 libgit2 제한을 넘지 않도록 한다.
    if ($OnWindows) {
      $cache = if ($originalHome) { $originalHome } else { Join-Path $HOME '.cargo' }
      $cache = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($cache)
      if ($cache.Length -gt 3 -and $cache -match '^[A-Za-z]:\\') {
        [void][IO.Directory]::CreateDirectory($cache)
        foreach ($letter in 90..68) {
          $candidate = "$([char]$letter):"
          if ([IO.Directory]::GetLogicalDrives() -contains "$candidate\") { continue }
          & subst.exe $candidate $cache | Out-Null
          if ($LASTEXITCODE -eq 0) {
            $drive = $candidate
            $env:CARGO_HOME = "$drive\"
            break
          }
        }
        if (-not $drive) { Write-Caution '임시 드라이브를 만들 수 없어 기존 Cargo 경로를 사용합니다.' }
      }
    }
    & cargo build --release --locked -p chatengine-server --bin chatengine-codex --target-dir (Join-Path $source 'target')
    Assert-LastExit '서버 빌드'
  } finally {
    Pop-Location
    if ($drive) {
      $env:CARGO_HOME = $originalHome
      & subst.exe $drive /d
    }
  }
}

# Windows에서 샌드박스 방식을 정하지 않으면 Codex가 작업 폴더를 읽기 전용으로 낮춘다.
# 관리자 권한이 필요 없는 방식을 기본으로 쓰고, 이미 정한 값이 있으면 그대로 둔다.
function Get-ExtraSettings {
  $extra = @{}
  $saved = Get-SavedSettings
  if ($saved -and $saved.extraConfig) {
    foreach ($item in $saved.extraConfig.PSObject.Properties) { $extra[$item.Name] = $item.Value }
  }
  if ($extra.ContainsKey('windows')) { return @{} }
  $extra['windows'] = @{ sandbox = 'unelevated' }
  @{ extraConfig = $extra }
}

Start-Engine
