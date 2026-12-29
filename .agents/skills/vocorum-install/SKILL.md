---
name: vocorum-install
description: Install Vocorum on a computer from nothing and prove it works, then help with the first steps (other devices, Discord history, agents). Use when someone asks to install, set up, try or get started with Vocorum, or pastes the install prompt from the README.
---

# Install Vocorum

You install the hub on the computer you run on, check it with `vocorum doctor`, and tell the
person what they have. Every step below ends with a check: do not go on until it passes.

## Rules

- **Never make the hub reachable from the internet.** No `tailscale funnel` or `serve`, port
  forwarding, SSH tunnels or `socat` for its ports. Not even to test.
- **`setup --open` needs no yes**, because it opens nothing to other devices. Tell the person
  first, in two sentences: only this computer can reach the hub, and anyone or any program on
  this computer can read and post with no sign-in.
- **Plain `vocorum setup` (other devices) needs their yes** to the plan it prints. Show them the
  plan from `--dry-run`, then run it with `--yes`. Never pass `--yes` before they said yes.
- Never print secrets: tokens, keys, `~/.vocorum/admin-token`. Never edit `config.json` by hand.
- Never install a system package without saying what and why. The install script needs none: it
  fetches Node.js and git into folders of its own when this computer has none it can use.

## 1. Install

Unless they already said, ask one thing first: **try it on this computer only, or use it from
their phone and other computers too?** Default: this computer only. They can add devices any
time later. Either way, install on this computer first.

Install into `~/vocorum` (the install script's folder too, so a later run reuses it). If
`node -v` shows 22.16 or newer and `git` exists, from the home folder:

```bash
git clone https://github.com/Xipzer/vocorum ~/vocorum && cd ~/vocorum
node bin/vocorum.js setup --open
```

Otherwise use the install script, which gets Node.js and git too. Three steps, never joined into one
command: download it, read the whole file, then run it.

```bash
# Linux and macOS
command -v curl >/dev/null && curl -fsSLO https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.sh || wget -qO install.sh https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.sh
cat install.sh                      # read it before the next line
sh install.sh --no-browser
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.ps1 -OutFile install.ps1
Get-Content install.ps1             # read it before the next line
powershell -ExecutionPolicy Bypass -File install.ps1 -NoBrowser
```

On a computer that never installed it, the first run downloads about 290 MB of packages and
builds the app: allow 5 minutes. With a warm package cache it takes seconds.

**Check:** setup's last lines include `Open http://localhost:<port> in a browser on this
computer` (the install script adds a line of its own after it).
Keep that address. If it does not, the lines above it say what failed and what to run.

## 2. Prove it works

```bash
vocorum doctor --json      # or: node bin/vocorum.js doctor --json, from the clone
curl -s http://localhost:<port>/client/auth/status
```

`doctor --json` is a list of checks, each `{ "id", "status", "detail" }`.

**Check, all must hold:**
- no check has `"status": "fail"`,
- the `security-level` check's detail starts with `level 1 of 4`,
- the `hub` check is `ok`,
- the curl answer contains `"open":true`.

Warnings about no bots, ffmpeg, or no service are normal on a fresh hub; say what they mean
and move on. If `vocorum` is not found, setup said where it put it (`~/.local/bin/vocorum`,
or `vocorum.cmd` on Windows) and whether that folder is on the PATH.

Tell the person: the address, and that the app's welcome page lists the next steps. If the
`service` check warns (no service manager, for example in a container or WSL without systemd),
the hub does not start again after a reboot: say so, and offer the line doctor gives as the fix.

## 3. Other devices (only if they want them)

They need a private network between the hub and their devices: Tailscale is the easy one
(installed and signed in on the hub and each device). Then:

```bash
vocorum setup --dry-run    # show them the plan: the private address and names it will use
vocorum setup --yes        # only after they said yes to that plan
```

**Check:** the `security-level` detail starts with `level 2 of 4`, no check fails, and setup printed a
pairing link and QR code. Give them the link: it works once, for 30 minutes. Each device opens
it, installs the hub's certificate once (the page shows how for each system) and makes a
passkey. For more locked-down levels follow `.agents/skills/vocorum-security/SKILL.md`.

## 4. First steps they may want

- **Their Discord history:** `docs/migrate-from-discord.md` (ask before every step that
  reads or changes their Discord).
- **An agent on this computer:** the install script sets one up. After `setup --open` alone, press
  **Connect** beside "Connect an agent" in #general, or run `vocorum kimaki connect`.
- **An agent on another computer of theirs:** **Machines, Add a computer** in the app.
- **The desktop app on this computer:** after step 3 (the app connects the way other devices
  do), `vocorum pair <name> --here`.
- **Updates:** the hub tells its owner in the app (**Settings, Updates**); `vocorum update`
  does the same from the terminal.

The full guide for agents setting up a hub with bots and Discord is `AGENTS.md`.
