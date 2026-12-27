# Terminal, machine numbers and Kimaki log

A shell on each of the hub owner's machines, inside the app, and the live numbers and log
per machine in Machines. All of it is for the hub's owner only.

## The page

Terminal is a page of its own (`#/x/terminal`), opened from a machine's card. Until a machine is ready its card
says the one next step: Turn on (a passkey), then Open; for an older Kimaki the command for the machine's own switch comes between.
Where there can be none, the card has no button and says why in a few words: Windows older than autumn 2018, PowerShell restricted by
whoever manages the computer, Kimaki run as an administrator, no bash or zsh, or a Kimaki from before there was a terminal for Windows.

On Windows the shell is PowerShell (7 where it is installed), as the person's own account and never as an administrator: what needs
more rights asks on that computer's own screen. Every rule below holds there too. As on a Mac, a program that a command started and
left alone can outlive the shell.
A running shell has a red bar with the time left and End. It goes on while the owner looks at something
else in the app, with a red mark and End in the channel list, and on a phone under the page's header. It waits two
minutes for an app that closed, reloaded or lost its network, and the app picks it up again by itself. A restart of the
hub is such a moment too, where the machine's Kimaki can hold a shell. What ran, with secrets masked, is one button away. On a touch screen a row of keys has
Esc, Tab, Ctrl, the arrows and Paste. "Ask an agent" fills in a message with what is selected on the screen, or its last
30 lines; nothing is sent before Send.

## The rules

### Good to know first

- **A new hub has no terminal yet.** It opens on its own computer without a sign-in, so anyone at that computer could use
  one. First pair another device, then let every browser pair. In the app, on the hub's computer: **Settings, Devices, Add a
  device**, finish it on that device, then press **Ask every browser to pair** on the Terminal page. By command: `vocorum setup`
  (it shows a code for the first device), then `vocorum config set localAccess off` and `vocorum restart`. Both ways refuse
  until a device has finished pairing.
- **With one device, nobody else hears of it.** Each time a terminal opens, your other devices are told. With only one
  there is no other to tell.
- **Your account is checked only over Tailscale,** and only where your hub knows which one is yours: `vocorum setup` writes it
  down. Without that, a device that reaches your private network needs its pairing and its passkey, and nothing asks whose
  account it is on.
- **On a Mac, a program can stay behind.** One that was started so that it runs on alone goes on after the terminal has
  ended. The same on a Linux where your user has no systemd. On other Linux computers it ends too.
- **What runs as you on the hub's computer counts as you.** Any such program, an agent too, can make a pairing code without a
  passkey, add a device with it, and open a terminal on your computers from there. No notice comes of a new device:
  **Settings, Devices** lists them all, and signs one out. `kimaki terminal never-from-app` on a computer keeps its switch
  to that computer alone.

### What holds for every terminal

- **Two switches.** The hub's, per machine (Settings; turning it on needs a fresh passkey or app-key
  confirm), and the machine's own in its Kimaki settings. Either off: no terminal. "Turn on" turns both, with that one
  confirm, where the machine's Kimaki takes it (`terminal-switch`); an older one, and one set to `kimaki terminal
  never-from-app`, is turned on there.
- **A confirm per session**, for that machine (purpose `terminal:<machine>`), good once.
- **Private network only**, on a hub at security level 3 or more (every browser pairs). Checked at every
  open; a session ends if the level drops. On a hub below that the page has the press that gets there, **Ask every
  browser to pair** ([Security levels](security-levels.md)).
- **Short-lived.** A session ends after 15 minutes without a key or a paste, 2 hours in all, two minutes after the app
  went, when the device is removed or logs out, when a switch goes off, or when its machine's Kimaki restarts. What the
  screen answers a program by itself, the focus and the mouse are no keys (`src/terminal-typed.ts`, and the same rule in
  Kimaki). One session per machine: a new confirm takes it over. Ending it kills the shell's whole process group.
- **Two minutes to come back.** Only the device that opened a session finds it again, over the private network, with
  its own sign-in and no new confirm: everything that ends a session is asked first. It gets a new stream token, good
  once, and the older stream is cut.
- **A minute for the hub.** When the line between hub and machine goes (every update restarts the hub), a bot that said
  `terminal-keep` holds the shell for 60 s from the hub's last word, and takes no input for it. The hub knows it again by a
  random secret, new each time, of which it stores the SHA-256 alone, and only from the machine that had it. Before that it
  asks all that ends a session: both switches, the level, the device, its owner, 15 minutes, 2 hours, two minutes without
  the app, by the longer count of hub and bot. Whatever is ended meanwhile never comes back, nor does a shell from a backup.
  While no hub is there, the machine's own switch (`kimaki terminal off`) ends it. With an older Kimaki the shell ends with the line.
- **Recorded, not kept.** The hub relays the bytes and stores none of them: the last 256 KB the shell showed are held
  in memory while it runs, to draw its screen again. It records who opened a
  session, when, from which device, when it ended and why, and each command line the machine's shell
  ran, as the machine reports it, through the secret masker, also what ran while the line was gone, or that this is not known. What a no-echo prompt reads is never sent.
- **Removed by the owner.** It is kept until then. Remove in What ran wipes one session from the hub's database, after one question. Backups made
  before still have it ([Back up and recover your hub](recovery.md)), and the shell's own history on that computer is not touched.
- **Told.** Every open notifies the owner's other devices.

## Bot side (machine credential, as every /hub route)

### Hello
`POST /hub/hello {features: [..., "terminal", "machine-stats", "machine-log"]}`. Send `terminal` only
while the machine's own Kimaki switch is on (and hello again when it changes). The hub answers the
features it has.

### Terminal relay
- The hub dispatches `TERMINAL_RELAY {}` over the gateway; the bot opens a WebSocket
  `GET /hub/terminal/relay` with its credential (as the site relay). A newer socket replaces an older (closed with 4000).
- hub -> bot `{t: "TERMINAL_OPEN", d: {session, cols, rows, keep?}}`: spawn a PTY as the user (login shell,
  home folder), its own process group. Answer `TERMINAL_READY {session}` or `TERMINAL_END {session, error}`.
- Bytes both ways as binary frames: 4 bytes session number (uint32 big-endian), then the bytes.
- hub -> bot `TERMINAL_RESIZE {session, cols, rows}`.
- bot -> hub `TERMINAL_COMMAND {session, line}`: each command line as the shell runs it (preexec hook),
  nothing else. Never keystrokes, never what a no-echo prompt reads. The hub masks and keeps it.
- Either side `TERMINAL_END {session, code?, error?}`. On the hub's END the bot kills the whole group.
- The bot also ends a session by itself after 15 min with no key or paste or 2 h in all (the hub does too).

A bot that said `terminal-keep` gets a `keep` with each open, and holds that shell when its line goes: closed with 1012
(the hub restarts) or without a word, or nothing heard for 45 s. Closed with 4000, or opened without a `keep`: it ends.
- It dials the relay itself as soon as the hub is back. Its first word on every socket is
  `TERMINAL_HELD {keep, open_ms, idle_ms, away_ms, ended?}` (`ended`: why the shell ended meanwhile), or `{}` when it holds none.
- hub -> bot `TERMINAL_KEPT {session, keep}`: the shell goes on under this new number, with a new `keep`. The bot sends the last
  256 KB it showed, a `TERMINAL_COMMAND` for each line that ran meanwhile (`{session, missing: true}` when there were
  more than it keeps), then `TERMINAL_READY`, or `TERMINAL_END` for one that ended.
- hub -> bot `TERMINAL_END {held: true}`: it is over. Without either answer the 60 s run on.

### Machine numbers
- When someone opens Machines the hub dispatches `MACHINE_STATS {every_s: 1}`, so the first numbers
  come after a second, and `{every_s: 10}` to each machine once they have. It gives out no sample older
  than 30 s.
- The hub dispatches `MACHINE_STATS {every_s: 10}` while someone watches Machines and
  `MACHINE_STATS {every_s: 0}` about 30 s after the last look.
- While watched the hub says `MACHINE_STATS {every_s: 10}` again every 30 s; a bot that hears nothing
  for 60 s stops by itself, so a hub that stopped never leaves a machine sampling.
- While on, the bot sends `PUT /hub/machines/stats` every `every_s` seconds:
  `{cpu: [percent per core, 0-100], mem: {used, total}, disk: {used, total}}` (bytes; disk = the home
  folder's file system). The hub stamps the time.

### Kimaki log
- The hub dispatches `MACHINE_LOG {request, lines: 200}`; the bot answers
  `PUT /hub/machines/log/<request> {lines: [{at (ms), level ("info"|"warn"|"error"), text}]}`, the newest
  last. The hub masks every line and waits up to 5 s for the answer.

### Its services
- The hub dispatches `MACHINE_SERVICES {request}` to a bot that said `machine-services`; the bot answers
  `PUT /hub/machines/services/<request> {services: [{unit, description, status, since, memory, restarts, error}]}`, or
  `{error}` where it cannot tell, as on Windows (the app then gets a 409 with `reason: "cannot_tell"`). The hub keeps the known fields, masks the words and waits up to 10 s. To look at only:
  there is no route that starts, stops or changes a service of another machine.

## Client side (owner only)

| Route | Answer |
|---|---|
| `GET /client/machines/live` | `{machines: [{name, cpu: number[], mem: {used,total}, disk: {used,total}, at}]}`; polling it keeps sampling on |
| `GET /client/machines/:m/log` | `{lines: [{at, level, text}]}`, masked; 504 when the bot does not answer in 5 s, 409 when it is offline |
| `GET /client/machines/:m/services` | `{services: [...]}` as above; 504 and 409 as for the log |
| `GET /client/machines/:m/terminal` | `{hub_on, machine_on, switches, missing?, online, level_ok, session: {opened_at, device} \| null}`; `missing`: why there can be none, as its Kimaki says (`old`, `shell`, `trying`, `admin`, `locked`, `part`), or `windows`: its Kimaki is from before there was one |
| `POST /client/machines/:m/terminal/confirm {action: "switch"\|"open"}` | step-up options (passkey, or app key with `challenge`) |
| `PUT /client/machines/:m/terminal {on, ...confirm}` | turning on needs the confirm (`terminal-switch:<m>`); off needs none. A machine that said `terminal-switch` (`switches`) has its own switch turned with it, by `TERMINAL_SWITCH {request, at, on}`, which the machine takes once and for 60 s; it says so with a hello, for which the hub waits up to 10 s (504 when it was to go on) |
| `POST /client/machines/:m/terminal/open {...confirm, cols, rows}` | `{session, token}`; purpose `terminal:<m>`; ends a session already open there |
| WebSocket `/client/terminal?session=&token=` | the stream: binary = bytes; text `{t: "resize", cols, rows}` from the app; from the hub `{t: "live"}` after what the shell showed before (the app answers no program's question from there), and `{t: "end", reason}`, with `moved` when another window has it now |
| `POST /client/machines/:m/terminal/back` | `{session, token, open_ms}` for the device that opened it, while it waits; 503 while its machine is on the way back to the hub (ask again), 404 when there is none. `session.left` in the state says there is |
| `POST /client/machines/:m/terminal/close {session?}` | ends the open session, also one that waits; with its number that one alone, so the app can say it again until the hub has answered |
| `GET /client/machines/:m/terminal/history` | `{entries: [{session, kind: "open"\|"command"\|"note"\|"close", text, device, at}]}`, newest first |
| `DELETE /client/machines/:m/terminal/history/:session` | what ran in that session, and that it was, is wiped |

Refusals: 403 not the owner; 409 `{reason}` for `hub_off`, `machine_off`, `offline`, `level` (security
level below 3), `not_private` (not on the private listener). The stream token is good once, for that
device and machine.
