# Game guard: League of Legends only runs on a paid match ticket. Runs forever as SYSTEM (registered by install.ps1).
#  - No ticket: the Riot/League client is closed within seconds of opening. It asks the client what it is doing first
#    (LCU gameflow phase), so a queue is cancelled cleanly and nothing is closed during ready check, champ select or a game
#    (closing then would be a dodge and could earn a ban).
#  - Ticket (game.json, written by game-start.ps1 after the minutes were paid): the client may open.
#    The match is over when the game process has been gone for 30 s and the client does not report InProgress/Reconnect
#    (a crash + reconnect still counts as one match). Then the ticket is used up, a queue is cancelled and the client closed.
#    A match shorter than 5 min is a remake: the minutes are refunded.
#    A ticket that was never used within its window expires; if the client was never even opened it is refunded.
$dir     = Join-Path $env:ProgramData 'HostsGuard'
$ticket  = Join-Path $dir 'game.json'
$results = Join-Path $dir 'game-results.log'
$log     = Join-Path $dir 'guard.log'
$clients = 'RiotClientServices','RiotClientUx','RiotClientUxRender','RiotClientCrashHandler','LeagueClient','LeagueClientUx','LeagueClientUxRender'
$gameProc = 'League of Legends'
$endGraceMs = 30000
$remakeMs   = 300000
$holdPhases = 'ReadyCheck','ChampSelect','GameStart','InProgress','Reconnect'   # never close the client in these
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Net.ServicePointManager]::ServerCertificateValidationCallback = { $true }   # the client's local API uses a self-signed certificate
function Now { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
function Save-Ticket($t) { [IO.File]::WriteAllText($ticket, ($t | ConvertTo-Json -Compress), $utf8) }
function Add-Result($t, $refund, $why) {
    $line = (@{ id = $t.id; endedAt = (Now); why = $why; refund = [bool]$refund } | ConvertTo-Json -Compress)
    Add-Content -Path $results -Value $line -Encoding UTF8
    Add-Content -Path $log -Value ("{0} game {1}: {2}{3}" -f (Get-Date -Format s), $t.id, $why, $(if ($refund) { ' (refund)' } else { '' }))
}
function Stop-Clients { Get-Process -Name $clients -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue }

# Talks to the running client's local API. Returns $null when the client is not running or does not answer.
function Invoke-Lcu($method, $path) {
    try {
        $ux = Get-CimInstance Win32_Process -Filter "Name='LeagueClientUx.exe'" -ErrorAction Stop | Select-Object -First 1
        if (-not $ux) { return $null }
        $port = [regex]::Match($ux.CommandLine, '--app-port=(\d+)').Groups[1].Value
        $tok  = [regex]::Match($ux.CommandLine, '--remoting-auth-token=([\w-]+)').Groups[1].Value
        if (-not $port -or -not $tok) { return $null }
        $req = [Net.HttpWebRequest]::Create("https://127.0.0.1:$port$path")
        $req.Method = $method; $req.Timeout = 2500
        $req.Headers.Add('Authorization', 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("riot:$tok")))
        $resp = $req.GetResponse()
        $text = (New-Object IO.StreamReader($resp.GetResponseStream())).ReadToEnd(); $resp.Close()
        return $text
    } catch { return $null }
}
function Get-Phase { $p = Invoke-Lcu 'GET' '/lol-gameflow/v1/gameflow-phase'; if ($p) { return $p.Trim('"') } else { return $null } }
function Stop-Queue { Invoke-Lcu 'DELETE' '/lol-lobby/v2/lobby/matchmaking/search' | Out-Null }

# No ticket, or the ticket was just used up: cancel a queue, and close the client unless it is in the middle of a match.
function Lock-Client($phase) {
    if ($phase -in $holdPhases) { return }
    if ($phase -eq 'Matchmaking') { Stop-Queue; return }   # closed on the next pass, after the queue is gone
    Stop-Clients
}

# Interruptions (power cut, sleep, Wi-Fi drop) while a ticket waits for its match: a ticket that then expires
# without a match is refunded even if the client was opened. A guard restart (reboot) or a loop gap over 60 s
# (sleep / power off) counts, and so does the network going down.
$lastLoop = Now
$bootCheck = $true

while ($true) {
    try {
        $inGame = [bool](Get-Process -Name $gameProc -ErrorAction SilentlyContinue)
        $anyClient = [bool](Get-Process -Name $clients -ErrorAction SilentlyContinue)
        $t = $null
        if (Test-Path $ticket) { try { $t = Get-Content $ticket -Raw | ConvertFrom-Json } catch { $t = $null } }
        $now = Now

        if (-not $t) {
            if (-not $inGame -and $anyClient) { Lock-Client (Get-Phase) }
        }
        elseif ($t.state -eq 'armed' -and -not $t.interrupted -and ($bootCheck -or ($now - $lastLoop) -gt 60000 -or -not [System.Net.NetworkInformation.NetworkInterface]::GetIsNetworkAvailable())) {
            $t | Add-Member interrupted $true -Force; Save-Ticket $t
        }
        elseif ($t.state -eq 'armed') {
            if ($inGame) { $t.state = 'inmatch'; $t | Add-Member startedAt $now -Force; $t | Add-Member lastSeen $now -Force; Save-Ticket $t }
            elseif ($now -gt [int64]$t.armedUntil) {
                Add-Result $t ((-not $t.clientSeen) -or $t.interrupted) $(if ($t.interrupted) { 'expired without a match (power/network interruption)' } else { 'expired without a match' })
                Remove-Item $ticket -Force; if ($anyClient) { Lock-Client (Get-Phase) }
            }
            elseif ($anyClient -and -not $t.clientSeen) { $t | Add-Member clientSeen $true -Force; Save-Ticket $t }
        }
        elseif ($t.state -eq 'inmatch') {
            $phase = if ($anyClient -and -not $inGame) { Get-Phase } else { $null }
            if ($inGame -or $phase -in 'InProgress', 'Reconnect') { $t.lastSeen = $now; Save-Ticket $t }
            elseif (($now - [int64]$t.lastSeen) -gt $endGraceMs) {
                $dur = [int64]$t.lastSeen - [int64]$t.startedAt
                Add-Result $t ($dur -lt $remakeMs) ("match ended after {0} s" -f [int]($dur / 1000))
                Remove-Item $ticket -Force; if ($anyClient) { Lock-Client $phase }
            }
        }
    }
    catch { Add-Content -Path $log -Value ("{0} game-guard error: {1}" -f (Get-Date -Format s), $_.Exception.Message) }
    $lastLoop = Now; $bootCheck = $false
    Start-Sleep -Seconds 3
}
