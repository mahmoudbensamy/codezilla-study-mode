# Runs from Task Scheduler (as SYSTEM). If the hosts file differs from the saved
# baseline, it restores the baseline and writes a line to guard.log.

$dir   = Join-Path $env:ProgramData 'HostsGuard'
$hosts = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$good  = Join-Path $dir 'hosts.good'
$log   = Join-Path $dir 'guard.log'
$pass  = Join-Path $dir 'pass.json'       # present while a break pass is running (written by pass-start.ps1)
$saved = Join-Path $dir 'hosts.blocked'   # the full block, kept aside while the pass lasts

if (-not (Test-Path $good)) { exit 1 }

# A break pass that has run out (or whose file is unreadable) is ended here: the full block becomes the baseline
# again and the check below restores it into the hosts file.
if (Test-Path $pass) {
    try { $until = [int64](Get-Content $pass -Raw | ConvertFrom-Json).until } catch { $until = 0 }
    if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $until) {
        if (Test-Path $saved) {
            Copy-Item $saved $good -Force
            Remove-Item $pass, $saved -Force
            Add-Content -Path $log -Value ("{0} break pass ended - block restored" -f (Get-Date -Format s))
        }
        else { Add-Content -Path $log -Value ("{0} break pass expired but hosts.blocked is missing - run Apply" -f (Get-Date -Format s)) }
    }
}

for ($i = 1; $i -le 10; $i++) {
    try {
        $current  = (Get-FileHash $hosts -Algorithm SHA256).Hash
        $baseline = (Get-FileHash $good  -Algorithm SHA256).Hash
        if ($current -ne $baseline) {
            Copy-Item $good $hosts -Force
            ipconfig /flushdns | Out-Null
            Add-Content -Path $log -Value ("{0} hosts changed - restored" -f (Get-Date -Format s))
        }
        break
    }
    catch { Start-Sleep -Seconds 3 }
}
