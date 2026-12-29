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

The backup in your folder is locked with a key. **Keep the key somewhere else than on the hub's computer:**
without it nobody can open that backup. **Settings, Backup** shows it, hands it to your password app where the device can,
and reminds you until you say that you have it.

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

On another computer (**Settings, Backup, Move** saves once more, and says the first two steps):

1. **Install Vocorum on the new one:** use the one command from the [README](../README.md#get-started), and Tailscale if
   your devices reach the hub over it.
2. **Bring it back:** plug the drive in, or sign in to your cloud folder. The first page of the new hub finds the backup
   there and asks for its key. In a terminal: `vocorum restore /media/sam/drive --replace`
3. **Give it the old computer's name,** if other devices use your hub. They look for it by that name. In the
   [Tailscale admin console](https://login.tailscale.com/admin/machines), give the old computer another name, or remove it
   if it is gone. Then open the new one's menu, "Edit machine name", and type the name the old one had. If a Vocorum app does
   not come back by itself within a minute, open a new link on that device: `vocorum pair <name> --app`.
4. **Bring what is in no backup:** your project folders. **Settings, Setup and health** names the missing ones, and clones
   those again that came from GitHub or the like: what you had not pushed is not in them. The others go to the same place in
   your home folder. And your AI plans: sign in again with `/login`. An old chat goes on in a new session, which can
   read the earlier one.

**The old computer needs nothing.** If its hub still runs and reaches the folder, it saves once more and stops: what is written
meanwhile waits in your apps and goes to the new one. If it cannot reach the folder, or comes on again weeks later, it stops by
itself: its agents end, and what it had can still be read there. What was written there after the backup stays there. A hub that has not been
updated for long does not know this: stop it with `vocorum uninstall --yes`, which keeps its data. To have the hub on the
old computer again, bring a new backup back there.

Browsers go on with nothing to redo: the hub keeps its certificate, passkeys and sign-ins, whatever address the new
computer has. Without Tailscale, let the hub's name lead to the new address: in the DNS profile or the hosts line of each
device. Once it works, wipe the old computer's hub folder: its keys stay valid.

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
