# Deploy the discussion-room plugin to its runtime location and point Paseo at it.
#
# Paseo loads the plugin from D:\tools\paseo-room-plugin, never from this repository,
# so editing shell\room-plugin changes nothing on B until this script runs again.
# Same shape as install-plugin.ps1 (the workbench), which stays untouched.
#
#   powershell -ExecutionPolicy Bypass -File shell\tools\install-room-plugin.ps1
#   powershell -ExecutionPolicy Bypass -File shell\tools\install-room-plugin.ps1 -Uninstall
#
# Re-running is an update, not an error. config.json is only ever changed through
# the Paseo CLI, and only the discussion-room entry.

[CmdletBinding()]
param(
  [string]$Source = '',
  [string]$Target = 'D:\tools\paseo-room-plugin',
  [string]$PluginId = 'discussion-room',
  [string]$Paseo = 'C:\Program Files\Paseo\resources\bin\paseo.cmd',
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

if (-not $Source) {
  $here = Split-Path -Parent $MyInvocation.MyCommand.Path
  $Source = Join-Path (Split-Path -Parent $here) 'room-plugin'
}

function Fail($message) { Write-Host "FAIL  $message" -ForegroundColor Red; exit 1 }
function Step($message) { Write-Host "==>   $message" }

# The CLI writes its trust banner to stderr; judge every call by its exit code.
function Paseo-Cli {
  param([string[]]$Arguments)
  $previous = $ErrorActionPreference
  $previousEncoding = $null
  $ErrorActionPreference = 'Continue'
  try {
    # 0.15.4: GBK decoding of Chinese user paths can consume a JSON backslash.
    try {
      $previousEncoding = [Console]::OutputEncoding
      [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    } catch {}
    $output = & $Paseo @Arguments
  } finally {
    if ($null -ne $previousEncoding) {
      try { [Console]::OutputEncoding = $previousEncoding } catch {}
    }
    $ErrorActionPreference = $previous
  }
  return [pscustomobject]@{ Code = $LASTEXITCODE; Text = ($output | Out-String) }
}

function Paseo-Plugins {
  $listed = Paseo-Cli @('plugin', 'ls', '--json')
  if ($listed.Code -ne 0) { Write-Host $listed.Text; Fail "plugin ls exit $($listed.Code)" }
  # PowerShell 5.1 collapses a piped ConvertFrom-Json array to one element; bind it first.
  $parsed = ConvertFrom-Json $listed.Text
  return @($parsed)
}

if (-not (Test-Path -LiteralPath $Paseo)) { Fail "Paseo CLI not found: $Paseo" }

if ($Uninstall) {
  $existing = Paseo-Plugins | Where-Object { $_.id -eq $PluginId }
  if ($existing) {
    Step "paseo plugin remove $PluginId"
    $removed = Paseo-Cli @('plugin', 'remove', $PluginId)
    Write-Host $removed.Text
    if ($removed.Code -ne 0) { Fail "plugin remove exit $($removed.Code)" }
  } else { Step "$PluginId is not configured" }
  if (Test-Path -LiteralPath $Target) { Step "delete $Target"; Remove-Item -LiteralPath $Target -Recurse -Force }
  Write-Host "OK    $PluginId removed" -ForegroundColor Green
  exit 0
}

if (-not (Test-Path -LiteralPath (Join-Path $Source 'paseo-plugin.json'))) { Fail "not a plugin directory: $Source" }
if (-not (Test-Path -LiteralPath (Join-Path $Source 'node_modules\@getpaseo\client'))) { Fail "run npm install in $Source first" }

# node_modules travels with the copy: Paseo's plugin compiler resolves the SDK type
# imports from the plugin directory itself. The probe, the spikes, tests, tools and
# the development documents stay in the repository.
Step "copy $Source -> $Target"
$log = Join-Path $env:TEMP 'install-room-plugin-robocopy.log'
robocopy $Source $Target /MIR /XD probe spike selftest verify tests tools .git /XF README.md RECORD.md DELIVERY.md *.log /NFL /NDL /NJH /NJS /NP /R:2 /W:1 /LOG:$log | Out-Null
$code = $LASTEXITCODE
if ($code -ge 8) { Get-Content $log -Tail 20; Fail "robocopy exit $code" }
# /MIR does not purge what /XD excluded, so an earlier deploy can leave these behind.
foreach ($excluded in @('probe', 'spike', 'selftest', 'verify', 'tests', 'tools')) {
  $stale = Join-Path $Target $excluded
  if (Test-Path -LiteralPath $stale) {
    Step "remove stale $excluded from the deployed copy"
    Remove-Item -LiteralPath $stale -Recurse -Force
  }
  if (Test-Path -LiteralPath $stale) { Fail "$excluded must not be in the deployed copy" }
}
$files = Get-ChildItem -LiteralPath $Target -Recurse -File | Measure-Object -Property Length -Sum
Step ("deployed {0} files, {1:N1} MB" -f $files.Count, ($files.Sum / 1MB))

$expected = (Resolve-Path -LiteralPath $Target).Path.TrimEnd('\')

# plugin install refuses an id that already exists, so a move is remove-then-install;
# when the path is already right the configuration is left alone and the plugin reloaded.
$existing = Paseo-Plugins | Where-Object { $_.id -eq $PluginId }
if ($existing -and $existing.path.TrimEnd('\') -ne $expected) {
  Step "paseo plugin remove $PluginId (was $($existing.path))"
  $removed = Paseo-Cli @('plugin', 'remove', $PluginId)
  if ($removed.Code -ne 0) { Write-Host $removed.Text; Fail "plugin remove exit $($removed.Code)" }
  $existing = $null
}
if (-not $existing) {
  Step "paseo plugin install $Target"
  $installed = Paseo-Cli @('plugin', 'install', $Target, '--id', $PluginId, '--json')
  if ($installed.Code -ne 0) { Write-Host $installed.Text; Fail "plugin install exit $($installed.Code)" }
}

Step "paseo plugin reload $PluginId"
$reloaded = Paseo-Cli @('plugin', 'reload', $PluginId)
if ($reloaded.Code -ne 0) { Write-Host $reloaded.Text; Fail "plugin reload exit $($reloaded.Code)" }

$entry = Paseo-Plugins | Where-Object { $_.id -eq $PluginId }
if (-not $entry) { Fail "$PluginId is not configured after install" }
if ($entry.path.TrimEnd('\') -ne $expected) { Fail "plugin path is $($entry.path), expected $expected" }
if (-not $entry.enabled) {
  Step "paseo plugin enable $PluginId"
  $enabled = Paseo-Cli @('plugin', 'enable', $PluginId)
  if ($enabled.Code -ne 0) { Write-Host $enabled.Text; Fail "plugin enable exit $($enabled.Code)" }
  $entry = Paseo-Plugins | Where-Object { $_.id -eq $PluginId }
}
if ($entry.status -ne 'running') {
  $logs = Paseo-Cli @('plugin', 'logs', $PluginId)
  Write-Host $logs.Text
  Fail "$PluginId status is $($entry.status)"
}

Write-Host ""
Write-Host "OK    $PluginId running from $($entry.path)" -ForegroundColor Green
