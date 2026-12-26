# Install

This sets up the hub on one computer and signs in your first device.

Just want to look first? [Try it on this computer](try-it.md) with one command, with no
certificate, code or passkey. Come back here when you want your phone or other devices: your
messages stay, and you start at step 1 with `vocorum setup`.
[Security levels](security-levels.md) explains what each step protects.

## What you need

- A computer that stays on, running Linux, macOS or Windows. This is the hub.
- Node.js 22.16 or newer, git and `openssl`. `ffmpeg` is optional, for voice
  notes from phones. Setup installs the packages and builds the app by itself.
  (The install script in [Try it](try-it.md) gets Node.js for you.)
- A private network between the hub and your other devices. Tailscale is the easy one:
  install it and sign in on the hub and on every device, with the same account. WireGuard
  works too. Vocorum is never meant to be reachable from the internet. Without a private
  network, setup finds no address for other devices and offers no pairing link.

## 1. Install

```bash
git clone https://github.com/Xipzer/vocorum && cd vocorum
node bin/vocorum.js setup --dry-run
```

`--dry-run` shows what setup will do. On a fresh clone it installs the packages first
(about 290 MB), because setup needs them to run; it changes nothing else. Read it, then:

```bash
node bin/vocorum.js setup
```

Setup:

- installs the packages and builds the app (the first time, a few minutes),
- finds the hub's private address (Tailscale, then WireGuard),
- makes the hub's own certificate for that address and the machine's name,
- starts the hub as a service that comes back after a restart,
- checks everything with `doctor`,
- prints a link and a QR code to sign in your first device.

The hub uses the machine's Tailscale name only when it listens on the Tailscale
address; on any other address (for example one given with `--address`) its name
is `hub.home.arpa`. Check the names in the dry run before you go ahead. Changing the hub's first
name later means a new certificate on every device and new passkeys.

Setup also adds a `vocorum` command, so from now on you can type `vocorum`
instead of `node bin/vocorum.js`. The rest of this guide uses `vocorum`. This
only happens for a hub in `~/.vocorum`; for another folder, setup prints the
line to use (`VOCORUM_DIR=<folder> node bin/vocorum.js ...`). It makes an empty server called Home to start
with.

Your data and keys live in `~/.vocorum`. Set `VOCORUM_DIR` to keep them
somewhere else. If another hub already runs on this computer, setup picks
free ports and says so.

On Linux, run `loginctl enable-linger "$USER"` if setup asks for it, so the hub
keeps running after you log out. Without systemd (a container, or WSL without
it) setup runs the hub in the background instead. It then does not start again
after a reboot: `doctor` prints the line to add for that.

### On macOS

`openssl` is already there. Setup adds a launchd agent, so the hub starts when
you log in and comes back if it stops.

### On Windows

Install Node.js 22.16 or newer, Git for Windows (it brings `openssl`) and
Tailscale. Then, in a normal terminal (not as administrator):

```bat
git clone https://github.com/Xipzer/vocorum
cd vocorum
node bin\vocorum.js setup
```

- Setup adds a Task Scheduler task for your user. It starts the hub when you log
  in, with no window, and starts it again if it stops. The log is
  `%USERPROFILE%\.vocorum\hub.log`.
- The hub only runs while you are logged in.
- Setup adds a `vocorum` command for you.

## 2. Sign in on a device

Setup printed a pairing link and a QR code for your first device. After that, add
devices from any device that is signed in: **Settings, Devices, Add a device** shows a
QR code and a short code (it works once, for ten minutes). On the hub computer of a hub
you tried open, its own browser is signed in already, so start there.

**With the Vocorum app** (desktop, iPhone or iPad): open it and choose **Scan QR code**
or **Enter code**. That is all: the app checks the hub's certificate by itself and needs
no profile, DNS or passkey steps. A browser that is signed in on the same device can hand
over in one tap: Add a device, **Open in app**.

**In a browser**, on the device, connected to your private network:

1. Scan the QR code with the camera, or open the link. It opens the hub's setup page.
2. Install the certificate so the device trusts your hub:
   - **iPhone or iPad:** download the profile, then Settings, Profile
     Downloaded, Install. Then Settings, General, About, Certificate Trust
     Settings, and turn on Vocorum CA.
   - **Mac:** download the Mac profile and install it in System Settings,
     General, Device Management.
   - **Windows, Linux, Android:** download `vocorum-ca.crt` and add it as a
     trusted certificate.
3. Open the app from the setup page (Safari on Apple devices). The pairing code
   is already filled in: choose Pair this device and create the passkey.
4. Add it to your home screen (iPhone: Share, Add to Home Screen) or Dock (Mac:
   File, Add to Dock).
5. Turn on notifications in the app's settings if you want them.

Next time, the device signs in with its passkey.

From a terminal on the hub, `vocorum pair my-phone` prints the same kind of link
(`--app` for the app, see [apps/desktop/README.md](../apps/desktop/README.md)).

Using the Vocorum app on the hub computer itself (or on Windows when the hub runs
in WSL)? Run `vocorum pair <name> --here` and open the link on that computer.
Any program or user on that computer (and on Windows, for a hub in WSL) can reach
that port; the paired device's key is what keeps them out.

The setup page shows a fingerprint. If you want to be sure the certificate is
yours, compare it with `vocorum private status` on the hub.

## 3. Connect an agent

On the hub's computer, open Vocorum and choose **Connect this computer** in
#general, or in **Settings, Setup and health**. It asks first, then:

1. downloads [Kimaki](https://kimaki.dev), the program that runs your agent, and OpenCode, which
   Kimaki uses, if this computer lacks either: about 190 MB, 600 MB on disk. Kimaki comes
   [with changes for Vocorum](https://github.com/Xipzer/vocorum-kimaki) from GitHub, the rest from npm, in
   fixed versions. Each file is checked against a list that ships with Vocorum
   (`src/agent-programs`), and they go in the hub's own folder (`~/.vocorum/kimaki`),
2. gives it its own bot and starts it as a service, so it comes back after a reboot,
3. makes it answer in #general, also what you asked there before. The first start can take a few
   minutes.

Your agent greets you there with a fixed text. It asks no model before you have written your first
message. Type `/login` to use your own AI plan and `/model` to pick a model. Until then your messages
go to a free model of OpenCode (opencode.ai), which has tight limits. What else Vocorum contacts: [Contacts](contacts.md).

The agent can use the files and programs of that computer, so only the hub's owner can start this,
and only there: on a phone the same place says how far it is. In a terminal it is
`vocorum kimaki connect`. If it stops half-way, press **Try again** or run the command again: it
carries on and makes no second bot.

### On another computer of yours

It needs no hub of its own, only a way to this one: the same Tailscale account, or the same home network.

1. In Vocorum open **Machines** and choose **Add a computer**. It shows one line and a code.
2. Run the line on the other computer. It asks for the code, gets Node.js, git and the agent if they
   are missing, and starts the agent. It needs no administrator.

The code works once, within 30 minutes, and five wrong ones end it. A new line ends the one before.

- **Only for your own computers.** The agents of every computer you add can run commands on the others.
- **Newest version, or a new address of the hub:** run the line again there. It needs no code.
- **Take it away:** `vocorum uninstall` there, or **Remove** under Add a computer. Its channels and
  messages stay on the hub.

## Check it works

```bash
vocorum doctor
vocorum devices list    # your device, and when it was last seen
```

`doctor` checks every part and, for anything wrong, prints the command that
fixes it.

## Update

Your hub checks for a new version every six hours. When there is one, the
hub's owner sees an update button at the bottom left of the app. It opens
**Settings > Updates**, which lists what changed.

- **Update now** does all of it with one press. The hub backs itself up, installs the new version and restarts, the page you pressed it on takes its new screens and is back at the same place, and a desktop app that has a newer version of its own installs that as well. While you are in a call, record or send a file, it waits until that is over.
- **Update automatically** lets the hub install new versions by itself, when no agent is in the middle of a turn. It does so three hours after the last one at the earliest, with everything new by then, so the hub does not restart over and over on a busy day. **Update now** waits for none of this.
- **Wait until no agent is working** (shown with it, on by default): turn it off and a version is installed as soon as it is ready. The apps reconnect for a few seconds. Kimaki sends again what the hub refused while it restarted, so agents carry on; a bot that does not can lose what it sent in those seconds.
- **Check now** asks straight away, and installs what it finds.

From a terminal on the hub computer:

```bash
vocorum update --check   # what is new, nothing changes
vocorum update           # shows what is new, asks, installs
```

If an update fails at any step, the hub goes back to the version it had and
starts again, with everything it took in while the update ran. The reason is in
`update.log` in the hub's folder, and the backup taken before it is in
`backups/pre-update-<time>` (the three newest are kept).

Good to know:

- An update in which only the app is new goes in while the hub runs on: open windows take it by themselves, and nothing restarts.
- Updates come from the place you cloned the hub from, on the branch you cloned (usually main). Every check, including `--check`, asks it once with one small request; nothing else is sent.
- Each version is signed, and the hub installs none that somebody else signed. **If your hub follows a fork of your own on GitHub,** delete the branch `signed` there: a fork copies it and "Sync fork" does not renew it, so the hub would find nothing new. To sign your own versions, put your own keys into `src/update-trust.ts`; `null` there turns the check off.
- If Settings says that what is published "does not continue from the version this hub runs", the publisher's branch was written over. Nothing is installed, and the hub looks again by itself, so it goes on once the branch is right. If it still says so after a day, ask whoever publishes the version you cloned before you change anything.
- `vocorum config set updates off` stops the checks; `notify` turns them back on; `auto` is the same as the switch in the app. Restart the hub afterwards.
- `vocorum config set updatesApart 1` lets automatic updates follow each other after one hour instead of three; `0` installs each as soon as it is ready (0 to 24). Restart the hub afterwards.
- If you changed files in the checkout, or added your own commits, the hub does not update itself. [Give the job to your agent](update-with-an-agent.md): a ready task that takes over the newest version, keeps your changes, tests both and restarts the hub after your yes.
- If the app connected this computer's agent for you, the Kimaki and OpenCode it downloaded move with the hub. After an update the hub gets their new versions and starts the agent with them once it has no work and no open question (the page says since when that waits, and **Update now** does it at once); if they do not run, it goes back to the ones it had. `vocorum kimaki update` does it at once. A Kimaki or OpenCode you installed yourself is left alone.
- A desktop app gets its own new versions from your hub. **Update now** in that app installs them too, or it does so by itself: **Automatic updates** on the same page.

## When something goes wrong

Run `vocorum doctor` first. Then:

| What you see | What to do |
|---|---|
| The device can't open the setup page | Check the device is on your private network. |
| Safari says the connection isn't private | Turn on full trust for Vocorum CA (step 2). |
| The app's address is not found | Use the app link from the setup page, not a typed name. |
| The pairing link is refused | Links work once and expire. Run `pair` again. |
| Everything is slow | Something big is running, usually an import. Check `discord status`. |

To see every connection that reaches the hub on Linux, add
`Environment=VOCORUM_DEBUG_PRIVATE=1` to the service and read
`journalctl --user -u vocorum`. On macOS and Windows, set `VOCORUM_DEBUG_PRIVATE=1` for the
hub and read `hub.log` in the hub's folder.

On a weak line the hub sends an app no more at once than the line carries, so small answers are not
stuck behind a large file. If a line does worse with it, set `VOCORUM_PACED=off` in the same way and
restart the hub.
