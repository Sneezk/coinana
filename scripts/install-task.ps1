<#
    Registreert de scanner als Windows-taak die bij inloggen start.

    Bewust bij inloggen en niet bij systeemstart: dat laatste vraagt om een
    opgeslagen wachtwoord, en dat is het niet waard voor een dataverzamelaar.

    Installeren:    powershell -ExecutionPolicy Bypass -File scripts\install-task.ps1
    Verwijderen:    powershell -ExecutionPolicy Bypass -File scripts\install-task.ps1 -Remove
    Status:         Get-ScheduledTask -TaskName coingrabbering
    Nu starten:     Start-ScheduledTask -TaskName coingrabbering
    Stoppen:        Stop-ScheduledTask  -TaskName coingrabbering
#>

param(
    [string]$Mode = 'balanced',
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$taskName = 'coingrabbering'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runner = Join-Path $projectRoot 'scripts\run-forever.ps1'

if ($Remove) {
    try {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
        Write-Output "Taak '$taskName' verwijderd."
    } catch {
        Write-Output "Geen taak '$taskName' gevonden."
    }
    return
}

if (-not (Test-Path $runner)) {
    throw "Runner niet gevonden op $runner"
}

$node = (Get-Command node -ErrorAction SilentlyContinue)
if ($null -eq $node) {
    throw 'node staat niet in PATH. De taak zou dan bij inloggen meteen falen.'
}

$action = New-ScheduledTaskAction `
    -Execute 'powershell.exe' `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$runner`" -Mode $Mode" `
    -WorkingDirectory $projectRoot

$trigger = New-ScheduledTaskTrigger -AtLogOn

# De taak mag onbeperkt draaien en moet niet stoppen als de laptop op accu gaat.
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 5)

try { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false } catch {}

Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Description "Solana token scanner en outcome tracker (mode: $Mode)" | Out-Null

Write-Output "Taak '$taskName' geregistreerd in mode $Mode."
Write-Output ''
Write-Output "  Nu starten:  Start-ScheduledTask -TaskName $taskName"
Write-Output "  Logs:        $projectRoot\logs"
Write-Output ''
Write-Output 'Let op: de taak draait alleen zolang je bent ingelogd en de machine wakker is.'
Write-Output 'Windows-slaapstand pauzeert hem. Voor echte 24/7 dekking hoort dit op een VPS.'
