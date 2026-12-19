#Requires -RunAsAdministrator
<#
  Issues a one-match League of Legends ticket. Launched by the manager (through the Windows administrator prompt)
  after the minutes were taken from the balance. game-guard.ps1 (SYSTEM) enforces it.
#>
param(
    [Parameter(Mandatory)][ValidatePattern('^\d{4}-\d{2}-\d{2}_G\d+$')][string]$CodeId,
    [ValidateRange(5, 120)][int]$ArmMinutes = 30   # time allowed to open the client and get into a match
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $root 'common.ps1')
$ticket = Join-Path $script:DataDir 'game.json'
if (-not (Get-ScheduledTask -TaskName 'GameGuard' -ErrorAction SilentlyContinue)) { throw 'GameGuard is not installed. Press Apply (install.bat) first.' }
if (Test-Path $ticket) { throw 'A match ticket is already active.' }
$until = [DateTimeOffset]::UtcNow.AddMinutes($ArmMinutes).ToUnixTimeMilliseconds()
[IO.File]::WriteAllText($ticket, (@{ id = $CodeId; state = 'armed'; armedUntil = $until } | ConvertTo-Json -Compress), $script:Utf8NoBom)
Write-Host "Match ticket $CodeId issued ($ArmMinutes min to start)."
