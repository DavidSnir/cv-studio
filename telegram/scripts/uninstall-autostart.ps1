[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$taskName = 'CV Studio Telegram'

$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if (-not $task) {
    Write-Host "Scheduled task '$taskName' is not installed."
    return
}

try {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction Stop
    Write-Host "Stopped '$taskName'."
} catch {
    Write-Warning "Could not stop '$taskName' before removing it: $($_.Exception.Message)"
}

Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
Write-Host "Removed '$taskName'. Local state, the application profile, resumes, and PDFs were not deleted."
