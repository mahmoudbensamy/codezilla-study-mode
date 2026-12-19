#Requires -RunAsAdministrator
<#
  Starts a break pass: unblocks the pass groups in the hosts file for a limited time.
  Launched by the manager (through the Windows administrator prompt) after a valid code was entered.
  The guard (guard.ps1) ends the pass when pass.json expires, so the block comes back even if nobody is around.
#>
param(
    [ValidateRange(1, 240)][int]$Minutes = 60,
    [Parameter(Mandatory)][ValidatePattern('^\d{4}-\d{2}-\d{2}_\d+$')][string]$CodeId,
    [Parameter(Mandatory)][ValidatePattern('^[\p{L}\p{N} ._,-]+$')][string]$Groups,   # site groups to open, comma separated
    [switch]$Extend   # add minutes to the pass that is already running (same groups only)
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $root 'common.ps1')

$good   = Join-Path $script:DataDir 'hosts.good'
$saved  = Join-Path $script:DataDir 'hosts.blocked'
$pass   = Join-Path $script:DataDir 'pass.json'
$all    = Join-Path $root 'blocked-domains.txt'   # the full blocklist in "# --- Group ---" sections (made by generate.js)

if (-not (Test-Path $good)) { throw 'HostsGuard is not installed. Run install.bat first.' }
if ($Extend -and (Test-Path $pass)) {
    $j = Get-Content $pass -Raw | ConvertFrom-Json
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ([int64]$j.until -le $now) { throw 'The running pass already expired.' }
    foreach ($g in @($Groups -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })) { if (@($j.groups) -notcontains $g) { throw "Group $g is not open." } }
    $j.until = [int64]$j.until + ($Minutes * 60000)
    [IO.File]::WriteAllText($pass, ($j | ConvertTo-Json -Compress), $script:Utf8NoBom)
    Write-Host "Break pass extended by $Minutes min."
    exit 0
}
if (Test-Path $pass)        { throw 'A break pass is already running.' }
if (-not (Test-Path $all))  { throw 'blocked-domains.txt is missing. Run generate.js (or Apply) first.' }

# Domains that stay blocked: every section of the blocklist except the groups being opened.
$open  = @($Groups -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$known = New-Object System.Collections.Generic.List[string]
$keep  = New-Object System.Collections.Generic.List[string]
$cur   = ''
foreach ($l in [IO.File]::ReadAllLines($all, [Text.Encoding]::UTF8)) {
    $t = $l.Trim()
    if ($t -match '^# --- (.+) ---$') { $cur = $Matches[1]; $known.Add($cur); continue }
    if (-not $t -or $t.StartsWith('#')) { continue }
    if ($open -notcontains $cur) { $keep.Add($t.ToLower()) }
}
if (-not $open.Count) { throw 'No site group given.' }
foreach ($g in $open) { if ($known -notcontains $g) { throw "Unknown site group: $g" } }

# Pause the guard so it cannot undo the edit halfway. If anything fails before pass.json is written, the guard
# comes back with the old baseline and simply restores the full block.
Disable-ScheduledTask -TaskName $script:TaskName | Out-Null
Stop-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
try {
    Copy-Item $good $saved -Force                      # remember the full block for when the pass ends
    $lines = Get-HostsWithoutBlock
    Add-HostsBlock $lines $keep.ToArray()
    Write-Hosts $lines
    Invoke-Retry { Copy-Item $script:HostsPath $good -Force } | Out-Null   # the open state is the baseline for now
    $loadGrace = 30   # free seconds so page loading is not paid for from the minutes
    $until = [DateTimeOffset]::UtcNow.AddSeconds($Minutes * 60 + $loadGrace).ToUnixTimeMilliseconds()
    [IO.File]::WriteAllText($pass, (@{ until = $until; id = $CodeId; groups = @($open) } | ConvertTo-Json -Compress), $script:Utf8NoBom)
    ipconfig /flushdns | Out-Null
    Write-Host "Break pass $CodeId started for $Minutes min ($($open -join ', '))."
}
finally {
    Enable-ScheduledTask -TaskName $script:TaskName | Out-Null
}
