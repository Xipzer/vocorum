# AGENTS.md: setting up Vocorum for a person

You are an AI agent asked to install Vocorum for a person, move them from
Discord, set it up, and clean up their Discord. Follow the steps in order. Each
step says how to check it worked. Do not skip a check.

Only installing it, or letting someone try it? Follow
`.agents/skills/vocorum-install/SKILL.md` instead: it is shorter and ends with the
same checks. Come back here for bots, Discord and friends.

`setup` puts a `vocorum` command on PATH (`~/.local/bin`) for a hub in `~/.vocorum`.
Before that, or for a hub in another folder, run `node bin/vocorum.js` from the
checkout (with `VOCORUM_DIR=<folder>` in front for another folder; setup prints the line). Every command takes `--json`: use it and read the result.
`setup`, `doctor`, `status`, `list` and `--check` commands are safe to run twice. A command that
makes, removes or restarts something acts again each time: `pair` and `invite` make a new link,
`restart` cuts every connection again, and revoking, deleting, `discord purge`, `restore` and
`uninstall` are not undone by running them again. Read the result before you repeat one.

## Rules

- **Never expose the hub without a yes.** Vocorum must never be reachable from
  the internet. Never run `tailscale funnel`, `tailscale serve`, port forwarding
  or tunnels for it. Opening the private listener needs the person's OK in chat.
- **Never print secrets.** Bot tokens, `~/.vocorum/admin-token`, `signing-key`,
  `.env` files, the CA key and Discord tokens stay in files with mode 0600. Check
  them by name or length only. Move them between machines over SSH, never
  through chat.
- **Ask before anything that deletes or cannot be undone:**
  `discord purge --execute`, `bots revoke`, `people remove`, `devices revoke`,
  deleting anything in `~/.vocorum`.
- **Never pass `--delete-data` to `vocorum uninstall`** unless the person asked
  for their data to be deleted and an export or backup exists outside the hub
  folder.
- **Back up first.** Before an import or a purge, run
  `vocorum backup --json`. It copies the hub while it runs and prints the folder.
- **Update with `vocorum update`.** To update a hub: `vocorum update --check` to see
  what is new, then `vocorum update --yes` once the person agrees. It backs up first
  by itself and puts the old version back if anything fails. Do not run git pull and a build
  by hand unless update says the checkout is updated by hand.
- **Talk to Discord only through `vocorum discord`.** Never call Discord's API
  yourself with the token, not even to check: `discord scan` and `discord status`
  are the checks.
- **Long jobs never run in your shell.** Use `--detach` and check with
  `vocorum discord status`. A job in your shell dies when your session ends.
- **Run `vocorum doctor --json` after every step.** It names each problem and
  the command that fixes it.
- **Security levels.** To check or change how locked down a hub is, follow
  `.agents/skills/vocorum-security/SKILL.md`.
- **Trying it on one computer.** To let someone try Vocorum on one computer, use
  `vocorum setup --open` and first tell them: only this computer can reach it, and
  anyone or any program on this computer can read and post. Never add `--address`
  or `--yes` to make an open hub reachable from other devices; adding devices is
  `vocorum setup` with the person's yes. To re-run setup on an open hub without
  offering other devices, use `vocorum setup --open`. See docs/try-it.md.
- **Ask everything at the start**, with a default for each answer, then work
  without stopping.

## What to ask first

1. Which computer runs the hub? It should stay on (Linux, macOS or Windows).
2. Which private network reaches it: Tailscale (default), WireGuard, or other?
3. Which devices will they use (iPhone, Mac, Android, Windows, Linux)?
4. Which machines run bots, and which bots (Kimaki or other discord.js bots)?
5. Moving from Discord? Which servers or channels (default: all), their Discord
   user id (default: the server owner's id from `discord scan`, if they own it),
   and whether to clean up Discord afterwards (default: no).
6. May you open the private listener on the hub's private address, so other
   devices can reach it? (Needs a yes. Without one, use `vocorum setup --open`:
   this computer only, see docs/try-it.md. With a yes, run `vocorum setup` after
   they have seen its plan.)

## 1. Prerequisites

```bash
node --version          # 22.16 or newer
openssl version
which ffmpeg            # optional, voice notes from phones
```

On Windows, check first for Node.js 22.16 or newer and Git for Windows (it
brings `openssl`). Never use an administrator terminal for setup. Run commands
as `node bin\vocorum.js ...` until setup has added `vocorum.cmd`.

## 2. Install

```bash
git clone https://github.com/Xipzer/vocorum && cd vocorum   # skip if already cloned
node bin/vocorum.js setup --dry-run --json   # setup installs and builds by itself
```

Show the person the plan: the address, the names, the allowed networks and the
service file. When they say yes:

```bash
node bin/vocorum.js setup --yes --json
vocorum doctor --json
```

What setup does:

- Picks the address from `tailscale ip -4`, else a WireGuard (`wg*`) interface,
  else loopback only. Never a wildcard. Override with `--address`.
- Uses the machine's Tailscale name first, then `hub.home.arpa`. The
  certificate comes from the hub's own CA, limited to exactly those names, so
  nothing appears in public certificate logs and devices need no DNS setup.
- Writes a systemd user service (macOS: a launchd agent; Windows: a Task
  Scheduler task for the user, which runs only while they are logged in) only if none exists,
  then starts it. It never overwrites a unit someone wrote by hand.
- No service manager (a container, WSL without systemd): it starts the hub in
  the background instead (`hub.pid`, `hub.log` in the state folder). It does
  not come back after a reboot; doctor prints the `@reboot` line to add.
  `vocorum restart` works either way.
- Another hub on the machine: it takes the next free ports and says so in the plan.
- Prints a 30-minute pairing link and QR code if no device is paired yet.

Get the names right the first time. Changing the first name later means a new
CA, reinstalling the certificate on every device and new passkeys, because a
passkey is tied to the name. Running `setup` again keeps an existing hub's
names and prints the command to switch, with that warning.

Setup starts an empty server called Home. After an import the person has Home
plus their old servers.

Check: `doctor` exits 0 (warnings are fine; read them). On Linux, if it warns
about linger, run `loginctl enable-linger "$USER"`. With `--address 127.0.0.1`
a name check may fail: the hub's Tailscale name points at the Tailscale address.

Data lives in `~/.vocorum` (`VOCORUM_DIR` overrides): folder 0700, secrets 0600.

## 3. Sign in their devices

```bash
vocorum pair <device name> --json      # 30 minutes; --ttl up to 24h
```

It prints the pairing code, a setup link by IP address
(`http://<IP>:17080/?code=...`), a QR code and an app link. The setup page opens
the app with the code filled in. Give the person the code too, in case they
need to type it. The ports are 17443 and 17080 here and below; an older hub may
have 47443 and 47080 and keeps them: `vocorum private status` shows which.
Always start a device at the setup link: it works before the
device trusts the hub or knows its name.

Give the person these steps for their device:

- **iPhone or iPad:** open the setup link in Safari. Download the profile, then
  Settings, Profile Downloaded, Install. Then Settings, General, About,
  Certificate Trust Settings, turn on Vocorum CA. Back in Safari open the app
  from the setup page, tap Pair this device, create the passkey. Then Share, Add to Home
  Screen. Notifications only work from the home screen app.
- **Mac:** open the setup link in Safari, download the Mac profile, install it in
  System Settings, General, Device Management. Open the app link, pair, then
  File, Add to Dock.
- **Windows, Linux, Android:** download `vocorum-ca.crt` from the setup page,
  add it as a trusted certificate, open the app link and pair.

Check: `vocorum devices list --json` shows the device with a recent last seen
time.

## 4. Connect bots

Look first: `vocorum bots list --json`. The install script gives the hub machine its agent
already. Each machine gets its own bot token. For any other bot, mint one with:

```bash
vocorum bots add <machine> --out ~/.vocorum/<machine>.env
```

The file holds the bot's token (shown once, stored hashed) and the hub's
address.

- **No agent on the hub machine yet:** `vocorum kimaki connect` gets Kimaki and
  OpenCode (fixed, checked versions) into `~/.vocorum/kimaki` if either is missing, then does what `kimaki setup` does and points it at
  Home #general. Run it again after a failure. In the app it is **Connect**, beside "Connect an agent" in #general.
- **A Kimaki of the person's own on the hub machine, instead of that one:**
  `vocorum kimaki setup <machine> --kimaki <path>` mints the bot token into `~/.vocorum/<machine>.env`, makes the data folder
  `~/.vocorum/kimaki-data`, picks a free `KIMAKI_LOCK_PORT`, writes the
  `kimaki-hub` service (with `KillMode=mixed`) and starts it. The hub's CA goes into that `.env` file,
  also when the devices are added later. It refuses
  if the machine already has a hub bot or the service exists. On its first start Kimaki opens an
  onboarding thread and starts a model run on a free model with a low limit:
  set the person's usual model with `/model` in the app. A plain Kimaki from npm is replaced by the hub's
  own copy after the next update (it lacks Queue and Send); one they built themselves stays.
- **An agent on another machine of theirs:** **Machines, Add a computer** in the app makes one line to
  run there. By hand, for a Kimaki that is there already: copy the `.env` file and `~/.vocorum/ca/ca.crt`
  over SSH, set `NODE_EXTRA_CA_CERTS` to the CA file, and check the machine
  reaches the hub before starting Kimaki:
  `curl --cacert ca.crt https://<hub name>:17443/client/auth/status`.
- **Other discord.js bots:** log in with the token from the file and set
  `rest: { api: '<hub URL>/api' }` on the client.
- One Kimaki talks to one place. Running the same Kimaki on Discord and Vocorum
  at once is not supported in upstream Kimaki.

To write the Kimaki service by hand instead, see the unit `kimaki setup` writes
in `~/.config/systemd/user/kimaki-hub.service`. Keep `KillMode=mixed`: without
it a stop kills Kimaki twice and the unit ends as failed.

Check: `vocorum bots list --json` shows the bot. In the app the machine's
category appears. A message in a project channel gets an answer in a new thread.

## 4b. Hand the hub to the person's own admin agent

Once the hub runs and has an agent, offer this.

```bash
vocorum admin setup --model <their usual model> --json
vocorum admin status --json
```

It makes a private server called Admin with one channel, #admin, and a Kimaki
of its own that runs the hub through `vocorum` commands only. The person then
writes there in plain words: "is everything ok?", "invite sam", "pair my new
phone", "back up", "undo that".

Tell them how it behaves:

- Reading runs straight away (doctor, lists, status, backup).
- Any other change shows them the exact command to accept or deny.
- Anything that gives someone more access waits in the Inbox for their passkey.

Why other people's words cannot drive it: only the owner and the admin bot are
in the Admin server, the admin bot is in no other server, and the agent cannot
read messages, files outside its folder, the web or any other shell command.

Check: `vocorum admin status --json` is all ok.

## 5. Move history from Discord

Do this before any cleanup, and when nobody is pairing a device.

```bash
vocorum config set ownerDiscordIds <their Discord user id> && vocorum restart
vocorum discord scan all --kimaki --json
```

The Discord user id: Discord, Settings, Advanced, Developer Mode on, right click
their name, Copy User ID. `scan` prints each server's owner id; if the person
owns the server, that is theirs. Without it their old messages show under their
Discord name; it can be set later and the import run again.

Token: `--kimaki` uses this machine's Kimaki bot. Otherwise `--token-file <file>`
(mode 0600) or `DISCORD_BOT_TOKEN`. With `--detach`, use a file or `--kimaki`.

With no server id, `scan` covers every server the bot is in. Read the scan with
the person:

- Message Content intent off: other people's messages would import empty. They
  turn it on in the Discord developer portal, the app, Bot, Privileged Gateway
  Intents. "Could not check" means Discord did not show the setting: if other
  people's messages arrive empty, that is why.
- Channels the bot cannot read: give the bot access on Discord, or accept they
  stay behind.
- The time estimate.

Then:

```bash
vocorum discord import all --kimaki --detach --json
vocorum discord status --json
```

- `--channels <id,id>` limits it to some channels, for example to try it on
  one channel first. Pass the server id with it, not `all`.
- It runs outside the hub, in small batches, and slows down when the hub is
  busy.
- It keeps Discord's ids, copies files, avatars and icons, and marks old
  history as read.
- It can be stopped and resumed. A channel only counts as done when every
  message and file arrived.
- Secrets it finds are masked in `~/.vocorum/import/report.json`. Tell the
  person which ones to change.

Check: `discord status` says finished with no gaps, with the message and file
counts per server. `doctor` shows no import gaps. Open old threads in the app:
messages and pictures load.

Imported Discord members join with `vocorum welcome <username>`, never
`vocorum invite` (that makes a separate account without their roles). Check the
import's administrator list before welcoming anyone. See
[docs/communities.md](docs/communities.md).

## 6. Configure

```bash
vocorum config get --json
vocorum config set ownerUsername <name>        # then: vocorum restart
vocorum guilds add '<server name>'             # one per former Discord server
vocorum bots guilds <machine> 'Home,<server name>'
vocorum machines icon <machine> avatar <image>
```

Changes that give someone more access go through a request. The owner approves
it in the app with their passkey. You never approve.

```bash
vocorum request invite <username> --guild Home --reason '<why>'
vocorum request role <username> <role name>
vocorum request channel <channel> <username|role> --allow view,send
vocorum request remove <username>
vocorum requests list --json
```

- Requests wait 24 hours, then expire.
- The hub writes the approval card from the change itself. Your `--reason` is
  shown beside it; there is no summary of your own.
- `vocorum channels list` shows channel ids. `vocorum projects add <folder>`
  gives a project folder its own channel on the hub's Kimaki.
- Only the owner can create or give the `kimaki` and `no-kimaki` roles. Anyone
  who can talk to Kimaki can run commands on that machine.
- `doctor` lists everyone besides the owner who can drive agents.

Be honest with the person about one limit: an agent running as the same OS user
as the hub can read the hub's files. Requests protect against mistakes and
injected instructions, not against a hostile agent. Running the hub as its own
OS user is the real boundary.

## 6b. Invite friends

```bash
vocorum invite <name> --name "<Their name>" --json
```

Send the friend the message it prints and give the owner their part: share the
hub computer with the friend in Tailscale. Optionally limit shared users to
Vocorum's ports with a grant:
`{"src": ["autogroup:shared"], "dst": ["<hub ip>"], "ip": ["17443", "17080"]}`.

- Friends get the Friends server by default, never Home (machines and agent
  sessions) and never Admin.
- The hub learns the friend's Tailscale account at pairing; only that account
  works for them afterwards.
- `vocorum welcome <name>` for a fresh link, `vocorum access <name> --json` to
  check what they can see, `vocorum people remove <name>` to remove them (then
  the owner revokes the share).
- A hub still named `hub.home.arpa` needs the profile or a hosts line on the
  friend's device. A fresh setup does not.

## 7. Clean up Discord

Only if the person asked, and only after the import finished with no gaps.

```bash
vocorum discord purge <guild id> --kimaki --json
```

This writes a plan and changes nothing. By default it covers their messages and
their bot's older than 7 days (`--older-than`, `--authors me,bot`). Threads in
use are left whole. `--threads` also deletes threads nobody else wrote in.
`--kimaki-keep` keeps threads with scheduled Kimaki work.

`--channels <id,id>` limits the plan to some channels. To clear everything in
a channel, including other people's messages and new ones:
`--channels <id> --older-than 0d --authors all --threads`. The channel itself
stays on Discord, empty; the person deletes it there if they want.

Show the person the summary, including what is not touched and why. Messages
from other bots and webhooks are left alone; the plan names them and gives the
`--authors` line that would include them. Get a clear yes. Then run the command
the plan prints (`next` in the JSON; it carries the token flag you used):

```bash
vocorum discord purge --execute <plan id> --kimaki --detach --json
vocorum discord status --json
vocorum discord report --json
```

- It only deletes what the hub already holds, with its files. There is no
  override. Never delete Discord messages any other way.
- It deletes messages with secrets first.
- Expect a few hundred deletions a minute. With `--threads`, agent threads
  nobody else wrote in go in one request each: 400,000 messages take about an
  hour and a quarter instead of about 11 hours. The import of that size takes
  about half an hour.
- Give the person `~/.vocorum/purge/PURGE-REPORT.md`. It lists failures, secrets
  to change, what Discord still keeps, and the last steps they do by hand.
- Tell them to change every secret ever posted on Discord, and to reset their
  Discord bot tokens once they stop using Discord.

## Failures

| What you see | Cause | Fix |
|---|---|---|
| A device never appears in `devices list` | It never reached the hub | Check its VPN. From another device: `curl -m5 http://<hub IP>:17080/` |
| Safari says the connection is not private | Certificate not fully trusted | iPhone: Certificate Trust Settings. Mac: Keychain Access, Vocorum CA, Always Trust |
| The app name is not found on a device | Device opened a name it cannot resolve | Start at the setup link by IP, then use its app link |
| `doctor` warns the hub is slow | A long job is running, usually an import | Wait, check `discord status` |
| Imported messages from others are empty | Message Content intent was off | Turn it on, run the import again |
| Your old messages show under a Discord name | `ownerDiscordIds` not set | `config set ownerDiscordIds`, run the import again |
| `Location not found` from Kimaki | A project folder moved | `kimaki project add <new path>` |
| `Free usage limit reached` | New Kimaki data folder on a free model | Set the model with `/model` |
| Kimaki unit ends as failed on stop | No `KillMode=mixed` | Add it |
| Bots on other machines cannot load files | No public URL | `vocorum config set publicUrl https://<hub name>:17443`, then `vocorum restart` |
| 421 Misdirected Request | The host name is not one of the hub's | Use a name from `vocorum private status` |
| A purge plan skips messages | Their files are not in the hub yet | Run the import again, then plan again |
| An approved request was wrong | | `vocorum requests undo <id>`; the owner approves the undo |

Lessons from real setups:

- Import before you purge. Files deleted on Discord before the import are gone.
- Keep the hub answering: check `doctor` during long jobs.
- When several agents edit the same repo, stage changes by hunk, not by file.
