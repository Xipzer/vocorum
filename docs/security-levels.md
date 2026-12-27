# Security levels

Start as open as you like and add protection when you need it. Each level keeps
your messages and adds to the one before. Nothing here is ever reachable from
the internet: the hub only listens on this computer and, if you ask, on your
private network. One thing you can switch on yourself is different: while a
[pass](passes.md) is alive, whoever has its link can speak to one small, locked
program over a relay. It is off until you name a relay.

| Level | Who can get in | What it costs you | How |
|---|---|---|---|
| **1. Open on this computer.** | Anyone and any program on this computer. No other device, unless you forward the port yourself: do not. | Nothing: no certificate, code or passkey. | `vocorum setup --open` |
| **2. Your devices, paired.** | Devices you paired, over your private network (Tailscale, WireGuard or your own address). This computer too if it is still open. | Once per device: install the hub's certificate, enter a one-use code, make a passkey. | **Settings, Devices, Add a device**, or `vocorum setup` |
| **3. Every browser pairs.** | Only paired devices. Being at this computer is no longer enough. | This computer pairs like any other device. | `vocorum config set localAccess off` |
| **4. Tied to your accounts.** | Paired devices that are also on the right Tailscale account: yours for you, each friend's for them. | Devices must be signed in to Tailscale. | Automatic when setup finds Tailscale. Otherwise `vocorum config set tailscaleLogin <login>` |

What you get from level 2 up, without doing anything:

- **Private network only.** The hub answers on one private address and only to the networks you allow.
- **Its own certificate authority.** The hub's names never appear in public certificate logs.
- **One passkey per device.** Lose a phone and you sign out that device alone (**Settings, Devices**): its alerts, calls, terminal and the codes it made for
  other devices end at once, and you are told which devices were added, which people were invited and how many passes were made on it. What it had already loaded stays on it until it
  asks the hub again.
- **One account per person.** People you invite see only the servers and channels you give them. See "Invite a friend" in [Daily use](daily-use.md).
- **Agents ask first.** Your admin agent can look, but shows you each change before it makes it. What gives somebody more access waits for your passkey.

The app on iPhone, iPad, Mac and Windows can also lock itself: it then asks for Face ID, Touch ID, Windows Hello or
the device's own code when you come back to it. It is off until you switch it on, on each device: **Lock Vocorum** in **Settings, Privacy**.

The Vocorum desktop app on the hub computer itself (or on Windows, for a hub in WSL)
pairs at level 3 with `vocorum pair <name> --here`.

## Going back down

Every step is a command on the hub computer, so only someone at that computer
can loosen it. `vocorum config set localAccess open` makes this computer open
again. To remove the device listener, open this computer first, then run
`vocorum private off`: it refuses otherwise, because no browser could get in.
**Settings, Setup and health** says which level you are on and how to get to the
next one; `vocorum doctor --all` says it in a terminal.

## What Vocorum does not do yet

- **End-to-end encryption.** The hub can read your messages. Search, notifications and bots depend on that. Keep the hub on a computer you control.
- **Running the hub as its own system user,** so other programs under your account cannot read its files.
