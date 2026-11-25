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
$node = (Get-Command node -ErrorAction Stop).Source
"[$(Get-Date -Format o)] Starting CV Studio Telegram with $node" | Out-File -LiteralPath $logPath -Append -Encoding utf8

# Scheduled searches need an interactive desktop for the visible Comeet browser.
# The Task Scheduler task therefore runs only at user logon, not as a service.
& $node --experimental-sqlite src/index.js *>> $logPath
exit $LASTEXITCODE
