# Install

Vocorum runs on one computer, your hub. This page puts it there, lets your phone and other computers
in, and gives them agents.

## What you need

- A computer that stays on: Linux, macOS or Windows.
- For other devices, a private network between them and the hub. Tailscale is the easy one: install it
  on the hub and on every device, and sign in with the same account. WireGuard works too. Vocorum is
  never meant to be reachable from the internet.

## 1. Install the hub

Use [the one command](try-it.md#one-command). It brings what is missing, opens Vocorum in the browser of
that computer and gives it an agent.

### By hand

You need Node.js 22.16 or newer, git and `openssl` (on Windows it comes with Git for Windows). In a
normal terminal, not as administrator:

```bash
git clone https://github.com/Xipzer/vocorum && cd vocorum
node bin/vocorum.js setup --dry-run
node bin/vocorum.js setup
```

The first `setup` only shows what it would do, once it has the packages it needs to run (about 290 MB).
The second one

- finds the hub's private address (Tailscale, then WireGuard) and makes a certificate for it,
- starts the hub as a service that comes back after a restart,
- checks everything, and prints a link and a QR code to sign in your first device.

With `--open` it lets nobody in but this computer, without signing in, as the one command does. Anyone and
any program on this computer can then use it: [Security levels](security-levels.md) says what each step
protects.

Good to know:

- **The hub's name.** On Tailscale it is the computer's name there, else `hub.home.arpa`. Look at it in the
  dry run: another first name later means a new certificate and a new passkey on every device.
- **Your data and keys:** in `~/.vocorum`. Set `VOCORUM_DIR` to keep them somewhere else.
- **The `vocorum` command:** setup adds it. Before that, or for a hub in another folder, setup prints
  the line to use.
- **Linux:** the hub starts with the computer and goes on after you log out. If your system does not let
  setup arrange that, it prints the command for it. Without systemd it runs in the background and does not start after a reboot by itself:
  `vocorum doctor` prints the line to add for that.
- **macOS and Windows:** the hub starts when you log in, and runs while you are logged in.

## 2. Let your devices in

On the hub's computer, open Vocorum and go to **Settings, Devices, Add a device**. The first time, press
**Let my devices connect**. Then say how many devices, up to ten. It shows a QR code and a short code,
for ten minutes; each device that comes in uses one place, and **End code** ends the rest.

- **With the Vocorum app:** choose **Scan QR Code** or **Enter code** in it. That is all.
- **In a browser,** over Tailscale or WireGuard, not on an open network: scan the code with the camera,
  or open the link. The page shows the steps for that kind
  of device: it installs your hub's certificate, then opens Vocorum with the code filled in. Press
  **Create passkey**. On a phone, add it to the Home Screen; notifications come only from there.

From then on you can add a device from any device that is signed in.

In a terminal, `vocorum pair my-phone` prints the link and the code; `--app` is for the app, and `--here`
for the app on the hub's own computer. To be sure that the certificate is yours, compare the fingerprint on
the page with `vocorum private status`.

## 3. Agents

The one command has given the hub's computer its agent already. Where it has none, press **Connect this
computer** in #general or in **Settings, Setup and health**. It asks first, then:

1. downloads [Kimaki](https://kimaki.dev), the program that runs your agent, and OpenCode, which
   Kimaki uses, if this computer lacks either: about 190 MB, 600 MB on disk. Kimaki comes
   [with changes for Vocorum](https://github.com/Xipzer/vocorum-kimaki) from GitHub, the rest from npm, in
   fixed versions. Each file is checked against a list that ships with Vocorum, and they go in the hub's
   own folder (`~/.vocorum/kimaki`),
2. starts it as a service, so it comes back after a restart,
3. makes it answer in #general, also what you asked there before.

Type `/login` to use your own AI plan and `/model` to pick a model. Until then your messages go to a free
model of OpenCode (opencode.ai), which has tight limits. What else Vocorum contacts: [Contacts](contacts.md).

The agent can use the files and programs of that computer, so only the hub's owner can start this,
and only there. If it stops half-way, press **Try again**: it carries on. In a terminal it is
`vocorum kimaki connect`.

### On another computer of yours

It needs no hub of its own, only a way to this one: the same Tailscale account, or the same home network.

1. Open **Machines, Add a computer** and press **Get a code**. Over Tailscale it shows a short address and a code, on a home
   network a line and a code.
2. Open the address in a browser on the other computer: it has the line, with a button that copies it. Run the line there. It
   asks for the code, gets Node.js, git and the agent if they are missing, and starts the agent. It needs no administrator.

The code works once, within 30 minutes, and five wrong ones end it. A new line ends the one before.

- **Only for your own computers.** The agents of every computer you add can run commands on the others.
- **Newest version, or a new address of the hub:** run the line again there. It needs no code.
- **Take it away:** `vocorum uninstall` there, or **Remove** under **Add a computer**. Its channels and
  messages stay on the hub.

## Update

Your hub checks for a new version every six hours. When there is one, the
hub's owner sees an update button at the bottom left of the app. It opens
**Settings, Updates**, which lists what changed.

- **Update now** does all of it with one press. The hub backs itself up, installs the new version and restarts, the page you pressed it on takes its new screens and is back at the same place, and a desktop app that has a newer version of its own installs that as well. While you are in a call, record or send a file, it waits until that is over.
- **Update the hub automatically** lets the hub install new versions by itself, when no agent is in the middle of a turn and nobody has touched the app for a minute (for that it waits twenty minutes at most). It does so three hours after the last one at the earliest, with everything new by then, so the hub does not restart over and over on a busy day. **Update now** waits for none of this.
- **Wait until no agent is working** (shown with it, on at first): turn it off and a version is installed as soon as it is ready. The apps reconnect for a few seconds. Kimaki sends again what the hub refused while it restarted, so agents carry on; a bot that does not can lose what it sent in those seconds.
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
- Each version is signed, and the hub installs none that somebody else signed. If your hub follows a fork of your own on GitHub, delete the branch `signed` there: a fork copies it and "Sync fork" does not renew it, so the hub would find nothing new. To sign your own versions, put your own keys into `src/update-trust.ts`; `null` there turns the check off.
- If Settings says that what is published "does not continue from the version this hub runs", the publisher's branch was written over. Nothing is installed, and the hub looks again by itself, so it goes on once the branch is right. If it still says so after a day, ask whoever publishes the version you cloned before you change anything.
- `vocorum config set updates off` stops the checks; `notify` turns them back on; `auto` is the same as the switch in the app. Restart the hub afterwards.
- `vocorum config set updatesApart 1` lets automatic updates follow each other after one hour instead of three; `0` installs each as soon as it is ready (0 to 24). Restart the hub afterwards.
- If you changed files in the checkout, or added your own commits, the hub does not update itself. [Give the job to your agent](update-with-an-agent.md): a ready task that takes over the newest version, keeps your changes, tests both and restarts the hub after your yes.
- If the app connected this computer's agent for you, the Kimaki and OpenCode it downloaded move with the hub. After an update the hub gets their new versions and starts the agent with them once it has no work and no open question (the page says since when that waits, and **Update now** does it at once); if they do not run, it goes back to the ones it had. `vocorum kimaki update` does it at once. An agent on this hub that was set up with a plain Kimaki from npm gets the hub's own the same way, because the plain one lacks **Queue**, **Send** and the other choices beside a message. What you installed stays on your computer as it is, a Kimaki that answers on Discord goes on with it, and one you built yourself is kept.
- A desktop app gets its own new versions from your hub. **Update now** in that app installs them too, or it does so by itself: **Update this app automatically** on the same page.

## When something goes wrong

Look at **Settings, Setup and health** first, or run `vocorum doctor`: both show the same list, only what is
wrong and how to fix it, or one line when nothing is (`--all` shows every check). Or ask your agent in
#general in your own words: it reads the same list, and these pages. Then:

| What you see | What to do |
|---|---|
| The device can't open the setup page | Check the device is on your private network. |
| Safari says the connection isn't private | Turn on full trust for Vocorum CA: the setup page says where. |
| The app's address is not found | Use the app link from the setup page, not a typed name. |
| The pairing link is refused | Links work once and expire. Make a new one. |
| Everything is slow | Something big is running, usually an import: `vocorum discord status`. |

To see every connection that reaches the hub on Linux, add
`Environment=VOCORUM_DEBUG_PRIVATE=1` to the service and read
`journalctl --user -u vocorum`. On macOS and Windows, set `VOCORUM_DEBUG_PRIVATE=1` for the
hub and read `hub.log` in the hub's folder.

On a weak line the hub sends an app no more at once than the line carries, so small answers are not
stuck behind a large file. If a line does worse with it, set `VOCORUM_PACED=off` in the same way and
restart the hub.
