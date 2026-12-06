$ErrorActionPreference = 'Stop'

$telegramDir = Split-Path -Parent $PSScriptRoot
$localDir = Join-Path $telegramDir '.local'
$logPath = Join-Path $localDir 'telegram.log'
New-Item -ItemType Directory -Force -Path $localDir | Out-Null

# Keep the launcher log bounded without deleting the previous run's evidence.
if ((Test-Path -LiteralPath $logPath) -and (Get-Item -LiteralPath $logPath).Length -gt 5MB) {
    Move-Item -LiteralPath $logPath -Destination "$logPath.1" -Force
}

Set-Location -LiteralPath $telegramDir

# Node cannot launch npm's opencode.cmd shim, so the client's own "opencode serve" start fails with ENOENT.
# Putting the real executable's folder on PATH lets the bot start the service itself.
$opencodeBin = Join-Path $env:APPDATA 'npm\node_modules\@opencode\cli\bin'
if (Test-Path -LiteralPath (Join-Path $opencodeBin 'opencode.exe')) { $env:PATH = "$opencodeBin;$env:PATH" }
$node = (Get-Command node -ErrorAction Stop).Source
"[$(Get-Date -Format o)] Starting CV Studio Telegram with $node" | Out-File -LiteralPath $logPath -Append -Encoding utf8

# Scheduled searches need an interactive desktop for the visible Comeet browser.
# The Task Scheduler task therefore runs only at user logon, not as a service.
& $node --experimental-sqlite src/index.js *>> $logPath
exit $LASTEXITCODE
