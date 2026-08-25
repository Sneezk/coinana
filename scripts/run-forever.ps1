<#
    Houdt de scanner draaiend en start hem opnieuw als hij valt.

    Een crash mag geen gat in de dataset slaan: elke ronde die niet draait is
    een uitkomst die je nooit meer kunt meten. De backoff loopt op zodat een
    kapotte API niet in een herstartlus verandert.

    Handmatig starten:  powershell -ExecutionPolicy Bypass -File scripts\run-forever.ps1
    Als taak:           scripts\install-task.ps1
#>

param(
    [string]$Mode = 'balanced'
)

$ErrorActionPreference = 'Continue'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

$logDir = Join-Path $projectRoot 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }

$minBackoff = 10
$maxBackoff = 300
$backoff = $minBackoff
$restarts = 0

function Write-Log {
    param([string]$Message)
    $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    $line = "$stamp  [runner] $Message"
    Write-Output $line
    $logFile = Join-Path $logDir ("runner-" + (Get-Date -Format 'yyyy-MM-dd') + ".log")
    Add-Content -Path $logFile -Value $line -Encoding utf8
}

Write-Log "Start in mode $Mode, project $projectRoot"

while ($true) {
    $started = Get-Date
    $logFile = Join-Path $logDir ("scanner-" + (Get-Date -Format 'yyyy-MM-dd') + ".log")

    # stderr wordt meegenomen in hetzelfde logbestand; node schrijft warnings daarheen.
    & node src/cli/index.ts run --mode $Mode *>&1 | Tee-Object -FilePath $logFile -Append
    $exitCode = $LASTEXITCODE

    $ranMinutes = ((Get-Date) - $started).TotalMinutes

    if ($exitCode -eq 0) {
        Write-Log "Netjes gestopt (exit 0). Runner stopt ook."
        break
    }

    $restarts++
    Write-Log "Proces stopte met exit $exitCode na $([math]::Round($ranMinutes,1)) minuten (herstart #$restarts)"

    # Draaide hij lang genoeg, dan was het een incident en niet iets structureels.
    if ($ranMinutes -gt 10) {
        $backoff = $minBackoff
    } else {
        $backoff = [math]::Min($backoff * 2, $maxBackoff)
    }

    Write-Log "Opnieuw starten over $backoff seconden"
    Start-Sleep -Seconds $backoff
}
