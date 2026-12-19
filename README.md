# Codezilla Study Mode: Study & Guard Manager

A Windows self-control toolkit: block distracting sites at the hosts-file level, redirect them in the browser, and keep a small allowlist of study channels and playlists that still open, in a clean YouTube-style player.

- **Hosts guard:** blocks the domains you list and restores the hosts file every N minutes if it is changed (Windows scheduled task, runs as SYSTEM).
- **Browser extension:** redirects distracting sites (for example YouTube to SoundCloud) and sends allowlisted study links to the local player.
- **Study player:** a local page at `127.0.0.1:8765` that shows allowlisted channels (Videos and Playlists tabs) and playlists, with a watch page and a playlist panel.
- **Manager GUI:** one window to edit all of the above. Changes to the hosts file only apply after you approve the Windows administrator prompt.

## Requirements

Windows 10/11, [Node.js](https://nodejs.org) 18+, and Chrome, Brave or Edge.

## Setup

1. Copy `config.example.json` to `config.json` and edit it (or edit later in the GUI).
2. Run `node generate.js`. This creates `blocked-domains.txt` and the `extension/` folder.
3. Double-click `install.bat` and approve the administrator prompt. It writes the hosts block, registers the guard task, and sets the study player to start at login.
4. In your browser open the extensions page, turn on Developer mode, and **Load unpacked** the `extension` folder (press Reload after later rule changes).
5. Open the manager with `Study Manager.bat` (it starts the player if needed and opens the GUI as an app window).

## Using the study allowlist

In the GUI, Study allowlist tab:

- Add a **channel** with its channel ID (starts with `UC`; on YouTube: About, Share, Copy channel ID). Then add its **courses** by pasting playlist links.
- Add single **playlists** by pasting their links.
- Open the YouTube link as usual; the extension sends it to the local player. Any other YouTube page still redirects.

## Break pass (carrot and stick)

YouTube stays closed unless you earn a pass by finishing a task on time.

- **Deal code (`D...`):** hands you a task with a deadline and a reward. Entering it on the Overview tab starts the clock. The deadline and the reward minutes are inside the code, so they cannot be edited on this PC.
- **Reward code (`R...`):** given to you once the task is done. Entering it (before the deadline plus a short grace) opens YouTube for the deal's minutes. Windows asks for administrator approval, then `pass-start.ps1` removes the pass groups from the hosts block and the extension switches off its YouTube rules.
- **Stick:** if the deadline plus grace passes without the reward being redeemed, no code works for the rest of that Cairo day, whatever else you finish.
- **Ends by itself:** the guard task restores the full block when `pass.json` expires (also after a reboot). Pressing Apply ends a pass early.
- **Set up once:** put a secret (`node study-player/pass.js new-secret`) in a file named `pass.secret` in the project folder. It is git-ignored. Whoever hands out codes needs the same secret.
- **Mint codes** (secret in `PASS_SECRET`): `node study-player/pass.js deal 1 +3h 30` (deal 1, deadline in 3 hours, 30 min reward; the deadline can also be `HH:MM`, Cairo time, same day) and `node study-player/pass.js reward 1`. Codes are valid only on the day they were minted and work once.
- **Config (optional):** `"pass": { "groups": ["YouTube"], "redirects": ["youtube"], "graceMinutes": 10 }`. `groups` are the blocked-domain groups that open; `redirects` are the redirect ids that switch off. The study player rules switch off too.
- **After updating:** press Apply once (it refreshes the guard and the player) and Reload the extension.

Five wrong codes lock the form for 10 minutes. Like the rest of this toolkit it is a speed bump: anyone who can read `pass.secret` or `pass-state.json` can cheat.

## Game rule (League of Legends)

The League/Riot client is closed within seconds of opening unless a match was paid for from the balance.

- **Pay:** the popup's "play a match" button takes the match price from the balance (default 10 min; may borrow within the same 30-min debt cap as site passes; at most `dailyCap` matches per Cairo day; none on a locked day). Windows asks for administrator approval once per match; that issues the ticket (`game.json`).
- **Play:** with a ticket the client may open (30 min to get into a match). A match in progress is never closed.
- **End:** when the match ends (game process gone for 30 s and the client not reporting InProgress/Reconnect, so a crash and reconnect still count as one match) the ticket is used up, a queue is cancelled through the client's local API, and the client is closed. It is never closed during ready check, champ select or a game, so there is no dodge penalty.
- **Refunds:** a match shorter than 5 min (remake), or a ticket that expired without even opening the client, gives the minutes back. A ticket that expires without a match after a power cut, sleep or Wi-Fi drop is also refunded automatically and does not count toward the daily cap.
- **Config (optional):** `"game": { "enabled": true, "price": 10, "dailyCap": 2, "armMinutes": 30 }`.
- **Needs Apply once:** `install.bat` registers the `GameGuard` task (SYSTEM) and copies `game-guard.ps1`.
- Like the rest of the toolkit it is a speed bump: an administrator can stop the task.

## Files

| File | Purpose |
| --- | --- |
| `config.json` | Your settings (not committed). Single source of truth. |
| `generate.js` | Builds the blocklist and extension rules from `config.json`. |
| `install.ps1`, `install.bat` | Applies everything to Windows (admin). |
| `uninstall.ps1`, `uninstall.bat` | Removes the hosts block and scheduled tasks. |
| `guard.ps1`, `common.ps1` | The restoring guard (also ends expired break passes) and shared helpers. |
| `pass-start.ps1` | Starts a break pass (admin). Launched by the manager after a valid code. |
| `study-player/pass.js` | Mints and checks break pass codes. |
| `study-player/server.js` | Local player, GUI server and API (127.0.0.1 only). |
| `study-player/admin.html` | The manager GUI. |
| `launch-manager.ps1`, `Study Manager.bat` | Open the GUI as an app window. |

## Security notes

The local server accepts requests only for host `127.0.0.1:8765`, requires a custom header on API calls, and rejects cross-origin writes. The GUI cannot change the hosts file by itself: Apply launches the installer through the Windows administrator prompt. This tool is a speed bump for your own impulses, not protection against a determined administrator.
