<#
.SYNOPSIS
  Builds JavBoss from this checkout and installs it over the local installation.

.DESCRIPTION
  For day-to-day personal use without a GitHub release. The script builds the
  frontend and javboss.exe the same way the release workflow does, backs up the
  installed program files, stops JavBoss, replaces javboss.exe, web and modernz,
  and starts JavBoss again. config.toml, data, logs and internal\bin (mpv,
  ffprobe, FFmpeg) are left untouched. The installed version becomes
  "<latest personal tag>+local.<commit>", so the next GitHub release still
  updates it through install-personal.ps1.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-local.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-local.ps1 -Rollback
#>
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "JavBoss"),
  # Restore the most recent backup instead of building.
  [switch]$Rollback,
  [switch]$NoStart,
  [int]$KeepBackups = 3
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$Root = Split-Path -Parent $PSScriptRoot
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
$BackupRoot = Join-Path (Split-Path -Parent $InstallDir) "JavBoss-backups"
# Program files this script owns; everything else in the install directory is kept.
$ProgramItems = @("javboss.exe", "web", "modernz", ".version")

function Write-Log {
  param([string]$Message)
  Write-Host "[javboss-local] $Message"
}

function Fail {
  param([string]$Message)
  Write-Host "[javboss-local] 错误：$Message" -ForegroundColor Red
  exit 1
}

function Resolve-Tool {
  param([string]$Name, [string[]]$Fallbacks = @())
  $command = Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($command) { return $command.Source }
  foreach ($candidate in $Fallbacks) {
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  Fail "找不到 $Name，请先安装或加入 PATH"
}

# Windows PowerShell 5.1 turns any stderr line of a native command into an error
# under "Stop", even warnings; judge native commands by their exit code instead.
function Invoke-Native {
  param([string]$File, [string[]]$Arguments)
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $File @Arguments 2>&1 | ForEach-Object { "$_" }
  } finally {
    $ErrorActionPreference = $previous
  }
}

function Invoke-Checked {
  param([string]$File, [string[]]$Arguments, [string]$WorkingDirectory, [string]$What)
  Push-Location $WorkingDirectory
  try {
    Invoke-Native $File $Arguments | ForEach-Object { Write-Host "  $_" }
    if ($LASTEXITCODE -ne 0) { Fail "$What 失败（退出码 $LASTEXITCODE）" }
  } finally {
    Pop-Location
  }
}

function Get-InstalledProcesses {
  $target = [System.IO.Path]::GetFullPath((Join-Path $InstallDir "javboss.exe"))
  @(Get-CimInstance Win32_Process -Filter "Name = 'javboss.exe'" | Where-Object {
      $_.ExecutablePath -and [System.String]::Equals(
        [System.IO.Path]::GetFullPath($_.ExecutablePath), $target,
        [System.StringComparison]::OrdinalIgnoreCase)
    })
}

function Stop-InstalledJavBoss {
  $running = Get-InstalledProcesses
  if ($running.Count -eq 0) { return }
  foreach ($process in $running) {
    Write-Log "正在退出 JavBoss（PID $($process.ProcessId)）"
    # Ask the window to close first; JavBoss keeps its library in SQLite, so a
    # forced stop afterwards cannot leave a half-written transaction behind.
    Invoke-Native "taskkill.exe" @("/PID", "$($process.ProcessId)") | Out-Null
  }
  $deadline = (Get-Date).AddSeconds(10)
  while ((Get-InstalledProcesses).Count -gt 0 -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 300
  }
  foreach ($process in Get-InstalledProcesses) {
    Write-Log "JavBoss 未在 10 秒内退出，强制结束（PID $($process.ProcessId)）"
    Stop-Process -Id $process.ProcessId -Force
  }
  $deadline = (Get-Date).AddSeconds(10)
  while ((Get-InstalledProcesses).Count -gt 0) {
    if ((Get-Date) -gt $deadline) { Fail "无法结束正在运行的 JavBoss" }
    Start-Sleep -Milliseconds 300
  }
}

function Copy-ProgramItems {
  param([string]$From, [string]$To)
  New-Item -ItemType Directory -Path $To -Force | Out-Null
  foreach ($name in $ProgramItems) {
    $source = Join-Path $From $name
    if (Test-Path -LiteralPath $source) {
      Copy-Item -LiteralPath $source -Destination (Join-Path $To $name) -Recurse -Force
    }
  }
}

function Remove-ProgramItems {
  param([string]$Dir)
  foreach ($name in $ProgramItems) {
    $target = Join-Path $Dir $name
    if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
  }
}

function Start-InstalledJavBoss {
  if ($NoStart) { return }
  $exe = Join-Path $InstallDir "javboss.exe"
  Write-Log "启动 JavBoss"
  # Create the process through WMI so it does not belong to this shell's job
  # object; terminals and tools that clean up their child processes on exit
  # would otherwise stop JavBoss together with this script.
  $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine      = "`"$exe`""
    CurrentDirectory = $InstallDir
  }
  if ($created.ReturnValue -ne 0) { Fail "无法启动 JavBoss（Win32_Process.Create 返回 $($created.ReturnValue)）" }
  $port = 8655
  $config = Join-Path $InstallDir "config.toml"
  if (Test-Path -LiteralPath $config) {
    $match = Select-String -LiteralPath $config -Pattern '^\s*port\s*=\s*(\d+)' | Select-Object -First 1
    if ($match) { $port = [int]$match.Matches[0].Groups[1].Value }
  }
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    try {
      $response = Invoke-WebRequest -Uri "http://127.0.0.1:$port/auth/status" -UseBasicParsing -TimeoutSec 2
      if ($response.StatusCode -lt 500) {
        Write-Log "JavBoss 已启动：http://127.0.0.1:$port"
        return
      }
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
  Fail "JavBoss 30 秒内没有在端口 $port 响应，请查看 $InstallDir\logs"
}

function Get-LatestBackup {
  if (-not (Test-Path -LiteralPath $BackupRoot)) { return $null }
  Get-ChildItem -LiteralPath $BackupRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1
}

if (-not (Test-Path -LiteralPath (Join-Path $InstallDir "javboss.exe"))) {
  Fail "$InstallDir 下没有已安装的 JavBoss；首次安装请用 install-personal.ps1"
}

if ($Rollback) {
  $backup = Get-LatestBackup
  if (-not $backup) { Fail "没有可用的备份（$BackupRoot）" }
  Write-Log "回退到备份 $($backup.Name)"
  Stop-InstalledJavBoss
  Remove-ProgramItems -Dir $InstallDir
  Copy-ProgramItems -From $backup.FullName -To $InstallDir
  Remove-Item -LiteralPath $backup.FullName -Recurse -Force
  Write-Log "已回退到 $((Get-Content -LiteralPath (Join-Path $InstallDir '.version') -TotalCount 1))"
  Start-InstalledJavBoss
  exit 0
}

$git = Resolve-Tool "git" @("C:\Program Files\Git\cmd\git.exe")
$go = Resolve-Tool "go" @("C:\Program Files\Go\bin\go.exe")
$npm = Resolve-Tool "npm.cmd" @("C:\Program Files\nodejs\npm.cmd")
$gcc = Resolve-Tool "gcc"

# Version: the newest personal tag reachable from HEAD plus build metadata, which
# install.ps1 ignores when comparing, so the next release still counts as newer.
Invoke-Native $git @("-C", $Root, "fetch", "--tags", "--quiet", "origin") | Out-Null
$base = Invoke-Native $git @("-C", $Root, "describe", "--tags", "--abbrev=0", "--match", "v*-personal.*", "HEAD")
if ($LASTEXITCODE -ne 0 -or -not $base) {
  $installed = "$(Get-Content -LiteralPath (Join-Path $InstallDir '.version') -TotalCount 1)".Trim()
  $base = ($installed -split '\+', 2)[0]
}
$base = "$base".Trim()
$commit = "$(Invoke-Native $git @('-C', $Root, 'rev-parse', '--short', 'HEAD'))".Trim()
$dirty = if (Invoke-Native $git @("-C", $Root, "status", "--porcelain")) { ".dirty" } else { "" }
$version = "$base+local.$commit$dirty"
if ($version -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?\+[0-9A-Za-z.-]+\z') {
  Fail "无法生成有效版本号：$version"
}
Write-Log "构建 $version（来自 $Root）"

$stage = Join-Path ([System.IO.Path]::GetTempPath()) ("javboss-local-" + [System.Guid]::NewGuid().ToString())
try {
  New-Item -ItemType Directory -Path $stage -Force | Out-Null

  # Build everything before stopping JavBoss to keep the downtime short.
  $web = Join-Path $Root "web"
  if (-not (Test-Path -LiteralPath (Join-Path $web "node_modules"))) {
    Write-Log "安装前端依赖"
    Invoke-Checked $npm @("ci", "--no-audit", "--no-fund") $web "npm ci"
  }
  Write-Log "构建前端"
  Invoke-Checked $npm @("run", "build") $web "前端构建"

  Write-Log "构建 javboss.exe"
  $env:CGO_ENABLED = "1"
  $env:GOOS = "windows"
  $env:GOARCH = "amd64"
  $env:CC = $gcc
  $ldflags = "-s -w -X main.buildMode=release -X javboss/internal/common.Version=$version -H windowsgui"
  Invoke-Checked $go @("build", "-ldflags", $ldflags, "-o", (Join-Path $stage "javboss.exe"), "./cmd/server") $Root "后端构建"

  New-Item -ItemType Directory -Path (Join-Path $stage "web") -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $web "dist") -Destination (Join-Path $stage "web\dist") -Recurse -Force
  Copy-Item -LiteralPath (Join-Path $Root "modernz") -Destination (Join-Path $stage "modernz") -Recurse -Force
  Set-Content -LiteralPath (Join-Path $stage ".version") -Value $version -Encoding UTF8

  $backup = Join-Path $BackupRoot (Get-Date -Format "yyyyMMdd-HHmmss")
  Write-Log "备份当前程序文件到 $backup"
  Copy-ProgramItems -From $InstallDir -To $backup

  Stop-InstalledJavBoss
  try {
    Remove-ProgramItems -Dir $InstallDir
    Copy-ProgramItems -From $stage -To $InstallDir
  } catch {
    Write-Log "替换失败，正在恢复备份：$_"
    Remove-ProgramItems -Dir $InstallDir
    Copy-ProgramItems -From $backup -To $InstallDir
    Start-InstalledJavBoss
    Fail "安装失败，已恢复到原来的版本"
  }

  # Keep only the newest backups.
  Get-ChildItem -LiteralPath $BackupRoot -Directory | Sort-Object Name -Descending |
    Select-Object -Skip $KeepBackups | Remove-Item -Recurse -Force

  Write-Log "已安装 $version"
  Start-InstalledJavBoss
} finally {
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
}
