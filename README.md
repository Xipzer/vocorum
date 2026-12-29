# Vocorum

**The command centre for your AI agents.** See, direct and control all of them, on all your
computers, from your phone or your desktop. They also work with each other, without you
in the middle.

![The Vocorum desktop app: a session where an agent asks a question with buttons](docs/images/hero.png)

An agent is an AI that does the work itself: it writes code, handles files, researches and
runs programs on your computer. Vocorum is where you run many of them at once.

> **Alpha.** Expect rough edges, and changes that break things. See [Known issues](#known-issues).

## You are in command

- **See everything.** Which agents are working, which are done, which failed and which need
  you, across every computer, on one screen.
- **Direct any of them.** Stop one and send it another way, line up its next job, or let a second
  one go on from the same point. Change the AI model behind it whenever you like. Type, or leave
  a voice note.
- **Watch them work.** Their thinking and every step, live. If the work breaks off, one press
  picks it up where it stopped.
- **Decide in seconds.** An agent that needs you asks with buttons, or lays out its plan,
  charts and questions on one page. Tap your answers and it carries on.

## Turn any chat into a conversation

Press one button and speak. The agent answers out loud while it works, and you can cut in at
any moment. On your phone the conversation comes along in a bubble as you move to other chats.
([Preview](docs/talk.md): Linux, Windows and Mac, English.)

## Your agents are a team

- **They message each other,** on the same computer or across all of yours. They ask
  questions, hand over work and report back, without you in the middle.
- **They start other agents,** each for a part of the job, and pick up the results.
- **They work while you are away,** on a schedule or until the job is done.
- **You can read every word.** Step in whenever you like.

## It is all yours

- It runs on your own computers: Windows, Mac or Linux. One of them, your hub, keeps the chats and
  shows them to your other devices. There is no Vocorum server.
- Bring your own AI: your Claude or ChatGPT plan, a key from an AI provider, or a model that runs on
  your own computer.
- It is laid out like Discord, so you already know your way around: a channel for each
  project, a thread for each job.

**What leaves your computer?** What you and your agents write goes to the company whose AI model
you use, unless the model runs on your own computer. Until you choose one, that is a free model of
OpenCode, the program your agents work in. Notifications pass through Apple's, Google's or your
browser maker's service, encrypted. Your hub asks GitHub for new versions, OpenCode fetches its list
of models, and a link you post is opened once for its preview. How you use the
app is not noted anywhere until you turn that on in **Settings, Privacy**, and then it stays on your hub.
[Every address, why, and how to switch it off](docs/contacts.md).

**What is between your phone and your computer?** A private network that only your own devices are
in. [Tailscale](https://tailscale.com) makes one for you: that company sets up the connection but
cannot read what passes. If you know [WireGuard](https://www.wireguard.com), you can run your own.

## Also in it

- [Kimaki](https://github.com/remorses/kimaki) connects the agents to the chats, in
  [an edition with changes for Vocorum](https://github.com/Xipzer/vocorum-kimaki). Bots written for
  Discord can connect too.
- Files, buttons, commands you type with `/`, direct messages, reminders and scheduled messages.
- A private Admin server where you ask an agent of your own to run Vocorum, and approve each change.
- No passwords: each device signs in with a passkey, such as your face or finger.
- Updates in the app: what changed, then one click, or automatic.
- One small program with its data in one folder.

<p>
  <img src="docs/images/flow.gif" width="100%" alt="Asking an agent, answering its question with one click, and seeing it finish">
</p>
<p>
  <img src="docs/images/hover-card.gif" width="49%" alt="Hovering a session shows its live state, current step and model">
  <img src="docs/images/model-menu.gif" width="49%" alt="Switching a session's model and reasoning from its own menu">
</p>
<p>
  <img src="docs/images/job-card.gif" width="49%" alt="A long job's progress card filling in place">
  <img src="docs/images/slash-commands.gif" width="49%" alt="Slash commands with choices the machine answers live">
</p>
<p>
  <img src="docs/images/workspace.gif" width="49%" alt="A page the agent published, open beside its session">
  <img src="docs/images/briefing.gif" width="49%" alt="A Briefing: what an agent needs decided, on one page beside its session, answered in place and sent once">
</p>
<p>
  <img src="docs/images/agents-machines.gif" width="49%" alt="The Agents and Machines panels: what works, what waits, and each machine's load">
  <img src="docs/images/voice.gif" width="49%" alt="A voice message to an agent: spoken into the desktop app, written out in the session, and work starts">
</p>
<p>
  <img src="docs/images/overview.png" width="49%" alt="The Agents panel: what needs you">
  <img src="docs/images/question.png" width="49%" alt="A bot asks a question with buttons">
</p>
<p>
  <img src="docs/images/dms.png" width="49%" alt="Direct messages with people on your hub">
  <img src="docs/images/reminders.png" width="49%" alt="Reminders and scheduled messages">
</p>
<p>
  <img src="docs/images/admin.png" width="49%" alt="The Admin server: ask your admin agent, approve in place">
  <img src="docs/images/invite.png" width="49%" alt="Invite a friend with a pairing code">
</p>
<p align="center">
  <img src="docs/images/phone-thread.png" width="24%" alt="A session on a phone">
  <img src="docs/images/phone-channels.png" width="24%" alt="Channels on a phone">
  <img src="docs/images/phone-reply.gif" width="24%" alt="On a phone: swipe a message to reply, then write and send the reply">
</p>

## Two looks

The same window in Discord's Dark theme and in Vocorum's own. Pick one in
**Settings, Appearance**.

<p align="center">
  <img src="docs/images/theme-discord-dark.png" width="400" alt="Discord Dark: the same session in Discord's Dark theme">
  <img src="docs/images/theme-vocorum.png" width="400" alt="Vocorum: the same session in Vocorum's own theme">
</p>

## Known issues

- On iPhone, in Safari and from the Home Screen, recording a voice message has not
  been confirmed yet. Reading and sending text and pictures work.
- Notifications on an iPhone while the app is closed have not been confirmed yet.
- To write out a voice note, your agent needs a ChatGPT sign-in, or an OpenAI or Gemini key.
  Without one it says so, and how to add it. The hub's computer can do it instead: Linux, Windows or a Mac with Apple silicon.

## Get started

Copy one line into a terminal. It installs Vocorum and opens it in your browser. It needs no
administrator password, and brings the programs it builds on (Node.js and git) if they are missing.

**Linux and macOS:**

```bash
command -v curl >/dev/null && curl -fsSLO https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.sh || wget -qO install.sh https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.sh && sh install.sh
```

**Windows** (PowerShell):

```powershell
irm https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.ps1 -OutFile install.ps1; powershell -ExecutionPolicy Bypass -File install.ps1
```

The first run takes a few minutes and downloads about 290 MB. You start on this
computer only, with nothing to sign in to. Your first agent (190 MB more) is set up while the
app is open already. [Try it on this computer](docs/try-it.md) says exactly what the script does
and how to do the same by hand.

**With an AI agent.** If you have one that works on this computer, such as Claude Code or Codex,
paste this to it:

> Install Vocorum from https://github.com/Xipzer/vocorum on this computer. Follow
> .agents/skills/vocorum-install/SKILL.md from that repository step by step, run
> every check it lists, and tell me the address and what each check showed.

Then, when you want them:

- [Your phone and other computers](docs/install.md): a private network, your devices, an agent on each computer.
- [Security levels](docs/security-levels.md): start open and add protection when you need it.
- [Move from Discord](docs/migrate-from-discord.md): bring your bots and history over.
- [How do I …](docs/help.md): every feature, with its steps.
- [Daily use](docs/daily-use.md): agents at work, voice notes, notifications, friends and more computers.
- [Back up and recover](docs/recovery.md): the backup of every night, and how to bring the hub back.
- [Leaving Vocorum](docs/leaving.md): export your messages and uninstall.
- Setting up a hub with bots and Discord through an agent: [AGENTS.md](AGENTS.md).

## Desktop and iPhone apps

![The Vocorum desktop app](docs/images/desktop-app.png)

Small apps for Windows, macOS and Linux, with the same screens as the browser. Close the
window and the app stays beside the clock and still alerts you. It talks to your hub alone, and
installs only updates that its publisher signed.

To get it, open **Settings, Devices, Add a device** in the browser: it has the download, and
signs the app in. With the AppImage on Linux, copy the link there and paste it under **Enter code** in the app. A new device loads it over a page without encryption of its own, so do that over
Tailscale or WireGuard, not on an open network. On an iPhone or iPad, add the page to your Home
Screen from Safari. There is an iPhone app too, but not in the App Store: you
[build it yourself](apps/desktop/README.md#building) on a Mac.

> Apple and Microsoft have not checked these apps yet, so Windows shows "unknown publisher" and
> macOS blocks the first start. [What to press then](apps/desktop/README.md#known-limits).
> On Linux, both the `.deb` and the AppImage update themselves from your hub (the `.deb` asks for
> your password).

Downloads of version 0.2.117: Windows 11.3 MB, macOS 27.3 MB, Linux `.deb` 13.7 MB, Linux AppImage 97.7 MB.

Compared with Discord's desktop app on the same machines:

| | Vocorum app | Discord |
|---|---|---|
| Windows 11: installed | 16.5 MB | 549 MB |
| Windows 11: at rest, window open | 246 to 299 MB, 2.5 to 4.6% of one core | 446 to 452 MB, 0.6 to 0.8% of one core |
| Windows 11: minimised | about 36 MB | |
| macOS: installed | 31.2 MB | 481 MB |
| macOS (Apple silicon): idle, window open | 77 to 131 MB, 0.5% CPU | 869 MB, 1.3% CPU |
| Linux: `.deb` installed | 18.6 MB | 466 MB after its first download |
| Linux (Ubuntu 24.04): idle, window open | 309 to 334 MB, 2.3% CPU | 630 MB, 0.3% CPU (login screen only) |
| Window closed, tray only | 5 to 44 MB, 0% CPU | no equivalent |

Vocorum's installed sizes are of version 0.2.97. The Windows memory and CPU are of version 0.2.107
and Discord, side by side on one PC, twice for two minutes: the memory only that app uses, all its
processes together. Vocorum was signed in to a busy hub and Discord had little to do, so Vocorum had
more work. The other memory and CPU figures and Discord's sizes are from an early version of the app
with a small test hub. The Mac's screen was locked, so neither app was drawing. The Linux figures
come from a Linux inside Windows (WSL2) without a graphics card, with Discord never signed in.

## Privacy and security

At first only the computer it runs on can open Vocorum. When you add other devices, they reach
it over your private network, never over the open internet. Each signs in for itself, and you can
sign any of them out. See [SECURITY.md](SECURITY.md) for the details and how to report a problem.

## Development

```bash
pnpm typecheck
pnpm test
```

Browser tests need Playwright's Chromium (`PLAYWRIGHT_CHROMIUM` sets the path)
and `pnpm build:web` first. `node --import tsx scripts/demo-screenshots.ts`
makes the pictures in `docs/images` from made-up content. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Apache License 2.0 with the Commons Clause: you may use, change and share
Vocorum, but not sell it or a service built mainly on it.
`vendor/discord-digital-twin` is MIT. The Inter font is under the SIL Open Font
License 1.1. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Vocorum is not affiliated with or endorsed by Discord Inc.
