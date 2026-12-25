# Try it on this computer first

The quickest way to see Vocorum. No certificate, no pairing code, no passkey.

## One command

**Linux and macOS:**

```bash
curl -fsSLO https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.sh || wget -qO install.sh https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.sh && sh install.sh
```

**Windows** (PowerShell):

```powershell
irm https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.ps1 -OutFile install.ps1; powershell -ExecutionPolicy Bypass -File install.ps1
```

The script:

1. uses the Node.js on this computer if it is 22.16 or newer. Otherwise it downloads the
   official Node.js 24, checks it against its published checksum and keeps it in its own folder
   (`~/.vocorum-node`, or `%LOCALAPPDATA%\vocorum-node` on Windows), changing nothing else,
2. uses the git on this computer, or gets one, checked against a checksum in the script and kept in
   its own folder: on Linux and macOS the build GitHub Desktop brings along (`~/.vocorum-git`), on
   Windows Git's own portable build (`%LOCALAPPDATA%\vocorum-git`),
3. clones Vocorum into `~/vocorum` (`VOCORUM_HOME` picks another folder),
4. runs `vocorum setup --open`, which installs the packages (about 290 MB), builds the app
   and starts the hub as a service, so it comes back after a reboot,
5. sets up an AI agent if the hub has none: Kimaki and OpenCode (about 190 MB), in the
   hub's folder. It can use this computer as you do: your files and programs. The app shows how
   far it is. Add `--no-agent` (`-NoAgent` on Windows) to
   skip that,
6. opens the app in your browser. Add `--no-browser` (`-NoBrowser` on Windows) to skip that.

To remove all of it: `vocorum uninstall --delete-data` lists what goes, and does it with `--yes`.

Run it again any time: it sets the hub up again and keeps your messages.

## By hand

You need Node.js 22.16 or newer and git.

```bash
git clone https://github.com/Xipzer/vocorum && cd vocorum
node bin/vocorum.js setup --open
```

Then open the address it prints (http://localhost:17100, or 17200 and so on if another hub
has that port) in a browser on the same computer and write a message.

`--dry-run` shows what setup would do. On a fresh clone it still installs the packages first,
because setup needs them to run; it changes nothing else.

If you set it up with `--no-service`, it does not come back after a reboot: run
`vocorum restart`, or run `vocorum setup --open` again without `--no-service` to install the
service.

## What "open" means

- Only this computer can reach the hub. No phone and no other computer can connect.
- Anyone and any program on this computer can read and post, with no sign-in.
- Don't forward its port to another machine (for example with an SSH tunnel or a port forwarder). That would let the other machine in with no sign-in too.

That is fine for trying it out on a computer you trust. It is your choice at
setup: a hub set up without `--open` always asks every browser to pair.

`vocorum doctor` says "Local access: open" for as long as it is on.

## When you want more

Each step adds to what you have. Your messages stay.

- **Your Discord history:** see [Move from Discord](migrate-from-discord.md). It works the same on an open hub.
- **Your phone or another computer:** in the browser on this computer, open Settings, Devices, Add a device. It leads you to Tailscale if you have no private network yet, then lets your devices in with one press and shows the code for the first. In a terminal, `vocorum setup` does the same: it shows which private address it will open and asks before it does. Then it prints a pairing link. Either way each device installs the hub's certificate once and makes its own passkey, as in [Install](install.md). This computer stays open at http://localhost. If this computer is on Tailscale, setup uses its Tailscale address, and your devices must be signed in to the same Tailscale account; the plan says so.
- **An agent on another computer of yours:** Machines, Add a computer ([how it works](install.md#on-another-computer-of-yours)).
- **The Vocorum desktop app on this computer:** the app connects the way other devices do, so in the browser on this computer open Settings, Devices, Add a device, download it there and press Open in app. The browser needs none of this.
- **Pairing on this computer too:** run `vocorum config set localAccess off`, then `vocorum restart`. From then on this computer pairs like any other device, at the hub's own address. Add a device with `vocorum setup` and finish pairing it first: until then the command refuses, because no browser could get in.
- **Open again:** `vocorum config set localAccess open`, then `vocorum restart`.

[Security levels](security-levels.md) lists every level, from open to locked down.

## For agents

Follow `.agents/skills/vocorum-install/SKILL.md`: it installs the hub this way and lists the
checks that prove it works.
