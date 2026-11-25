[CmdletBinding()]
param(
    [switch]$StartNow
)

$ErrorActionPreference = 'Stop'
$taskName = 'CV Studio Telegram'
$telegramDir = Split-Path -Parent $PSScriptRoot
$startScript = Join-Path $PSScriptRoot 'start-bot.ps1'
$envPath = Join-Path $telegramDir '.env'

if (-not (Test-Path -LiteralPath $startScript)) {
    throw "Launcher not found: $startScript"
}
if (-not (Test-Path -LiteralPath $envPath)) {
    Write-Warning "telegram/.env is missing. Copy telegram/.env.example to telegram/.env and set TELEGRAM_BOT_TOKEN and TELEGRAM_USER_ID before starting."
}

$node = Get-Command node -ErrorAction Stop
$nodeVersion = [version]((& $node.Source --version).TrimStart('v'))
if ($nodeVersion -lt [version]'22.14.0') {
    throw "Node.js 22.14 or newer is required; found $nodeVersion."
}

$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $powershell)) {
    $powershell = (Get-Command powershell.exe -ErrorAction Stop).Source
}

$action = New-ScheduledTaskAction `
    -Execute $powershell `
    -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$startScript`"" `
    -WorkingDirectory $telegramDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 5)

Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings `
    -Description 'Starts the local CV Studio Telegram bot in this user session so scheduled digests and the visible Comeet browser work.' `
    -Force | Out-Null

Write-Host "Installed scheduled task '$taskName' for $user."
Write-Host "Launcher log: $(Join-Path $telegramDir '.local\telegram.log')"
if ($StartNow) {
    Start-ScheduledTask -TaskName $taskName
    Write-Host "Started '$taskName'. Telegram should respond within a few seconds; use /status to check backends."
} else {
    Write-Host "The bot will start at the next Windows logon. Use -StartNow to start it now."
}
