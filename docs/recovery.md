# Back up and recover your hub

Your hub makes a backup of itself every night. With one of them you can bring it back, here or on another
computer, with every phone and laptop still signed in.

## Where the backup goes

**Settings, Backup** shows the last one, and lets you choose:

| | |
| --- | --- |
| **On the hub's computer** | From the first day. In `~/.vocorum/backups/nightly`, without the files people sent. It helps after a mistake, not when the disk dies. |
| **Also in a folder I choose** | A drive, a cloud folder, or another computer's folder that is mounted. With the files. |
| **Off** | None is made. |

The backup in your folder is locked with a key. **Write the key down somewhere else than on the hub's computer:**
without it nobody can open that backup. You can see it again in **Settings, Backup**.

- It is made after 03:30, or soon after the next start if the computer was off. Seven nights and four weeks are kept.
- A drive that is not plugged in is no fault: the next night catches up.
- The hub tells you when none has worked for three days, and when the folder you chose has had none for two weeks.
  **Machines, Stats** says so too, and as soon as one failed.
- What you delete, a message or a secret, stays in the nightly backups for up to five weeks, and the one on the hub's
  computer is not locked.
- `vocorum backup --nightly` says the same in a terminal. There you can also choose another computer that you reach
  by SSH without a password: `vocorum backup --nightly sftp:sam@example.com:/backups/vocorum`. Run by an agent, that
  chooses nothing: **Settings, Backup** then offers you the place, and you press **Use**.

So far the nightly one has been tried with a hub on Linux only. A whole copy and bringing it back work on Windows and on a Mac too.

`vocorum backup ~/vocorum-backup` makes one whole copy at once, for example before a change you are unsure of. It is
not locked and holds the hub's keys: keep it as private as the hub.

## Bring it back

On the same computer, for example the hub of last night:

```
vocorum restore ~/.vocorum/backups/nightly --replace
```

Give it your folder instead, and it asks for the key. `--night 2030-01-31` takes an earlier night. The hub that is
there is stopped and moved aside, never deleted, and the one from the backup is started.

On another computer:

1. **Install Vocorum there:** use the one command from the [README](../README.md#get-started), and Tailscale if your
   devices reach the hub over it.
2. **Give it the old computer's name and address,** if other devices use your hub: in the Tailscale admin console,
   remove the old computer, rename the new one to its name, and set its IPv4 to the old one's (Machines, the computer's
   menu, Edit machine IPv4).
3. **Stop the old hub,** if it still runs: `vocorum uninstall --yes` there keeps its data. Two hubs with the same agent
   would run each routine twice, and messages of [friends](connect.md) would reach now one, now the other.
4. **Restore,** from the drive or the cloud folder: `vocorum restore /media/sam/drive --replace`
5. **Bring what is in no backup:** your project folders, to the same place in your home folder (`vocorum doctor` names
   the missing ones), and your AI plans: sign in again with `/login`. An old chat goes on with a new session, as
   OpenCode keeps its own on each computer.

Every device goes on with nothing to redo. Once it works, wipe the old computer's hub folder: its keys stay valid.

### If the new computer cannot have the old address

Run `vocorum setup --address <its Tailscale address>` after step 4. The hub keeps its CA and its name, so:
- **Browsers:** they keep their certificate, passkey and sign-in once the hub's name points at the new address. On Tailscale, rename the new computer to the old one's name. With `hub.home.arpa`, update the DNS profile or the hosts line on each device.
- **Desktop and iPhone apps:** they need a new link: run `vocorum pair <name> --app` and open it on the device.

Bots on other computers also need the new address (`vocorum bots add` again, or edit their env file).

### Without Vocorum

The nightly backups are ordinary [restic](https://restic.net) ones. restic 0.17 or newer opens them by itself, and asks
for the key as Settings shows it:

```
restic -r "/media/sam/drive/Vocorum backup" restore latest --target ~/vocorum-backup
restic -r ~/.vocorum/backups/nightly --insecure-no-password restore latest --target ~/vocorum-backup
```

What comes out is a whole backup: `vocorum restore ~/vocorum-backup`. It holds the hub's keys, so delete it afterwards.

## The live copy

This is no backup, and the hub does not make it. If you run something that copies the hub's folder to another computer all the time, it can tell the hub about it. After each whole copy that the other computer has confirmed, it writes `~/.vocorum/replicas.json`:

```json
{ "attic": { "cutAt": 1797902505966, "stopped": null, "verify": { "ok": true, "at": 1797900000000, "seconds": 41 } } }
```

- `cutAt`: the moment the copy shows, in Unix milliseconds. Write it only once the other computer has confirmed all of it.
- `stopped`: why none is made now, if you know: `off` (on purpose), `away` (it does not answer), `disk` (its disk is full), `limit` (your own size limit, with `"limit": <bytes>` beside it) or `failed`.
- `verify`: the last test restore, if you make them.
- `unit`: the systemd service that makes the copies, if there is one. **Ask agent** on that line then goes to the thread that looks after it.

The app shows it and its age as **Live copy** on the card of its computer, under **Machines, Stats**. To be told when one stops, name a thread, then restart the hub:

```bash
vocorum config set copyAlerts <thread id or link>
vocorum restart
```

The hub then says there when the newest copy is six hours old, once more each day while that lasts, and when it is up to date again. It goes by the age alone, so it notices a copy program that has died too. A copy that is `off` says nothing. The message wakes no agent.
