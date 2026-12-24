# Back up and recover your hub

Everything your hub is fits in one folder: messages, files, people, devices,
bots, its certificate authority (CA) and its keys. Back it up, keep the copy
somewhere else, and you can bring the hub back on another computer with every
phone and laptop still signed in.

## Back up

```
vocorum backup ~/vocorum-backup-2026-11-25
```

This makes a consistent copy while the hub runs. It holds:
- both databases;
- the settings and keys;
- the CA;
- the hub's Kimaki data (its sessions and their threads);
- every stored file.

It takes about a second for a small hub. On the same disk, stored files are linked rather than copied, so they take no extra space.

A backup on the hub's own disk does not survive that disk dying. Copy it to another computer or drive:

```
tar -C ~ -cf /media/usb/vocorum-backup.tar vocorum-backup-2026-11-25
```

The backup holds the hub's keys: keep it as private as the hub itself.

### A copy that is always up to date

If you run something that copies the hub's folder to another computer all the time, it can tell the hub about it. After each whole copy that the other computer has confirmed, it writes `~/.vocorum/replicas.json`:

```json
{ "attic": { "cutAt": 1797902505966, "stopped": null, "verify": { "ok": true, "at": 1797900000000, "seconds": 41 } } }
```

- `cutAt`: the moment the copy shows, in Unix milliseconds. Write it only once the other computer has confirmed all of it.
- `stopped`: why none is made now, if you know: `off` (on purpose), `away` (it does not answer), `disk` (its disk is full), `limit` (your own size limit, with `"limit": <bytes>` beside it) or `failed`.
- `verify`: the last test restore, if you make them.
- `unit`: the systemd service that makes the copies, if there is one. Ask agent on that line then goes to the thread that looks after it.

The app shows each copy and its age on the card of its computer, under Machines, Stats. To be told when one stops, name a thread, then restart the hub:

```bash
vocorum config set copyAlerts <thread id or link>
vocorum restart
```

The hub then says there when the newest copy is six hours old, once more each day while that lasts, and when it is up to date again. It goes by the age alone, so it notices a copy program that has died too. A copy that is `off` says nothing. The message wakes no agent.

## Recover on another computer

1. **Install Vocorum there** with the one command from the [README](../README.md#get-started). A hub with nothing in it starts; the next steps put yours in its place. If your devices reach the hub over Tailscale, install that too.
2. **Give it the old hub's network identity**, if other devices use your hub. It is what keeps every device trusting it:
   - In the Tailscale admin console, remove the old computer.
   - Rename the new one to the old one's name.
   - Set its IPv4 address to the old one's (Machines, the computer's menu, Edit machine IPv4).
3. **Stop the hub on the old computer**, if it still runs: `vocorum uninstall --yes` there keeps its data. Two hubs with the same agent would run each routine twice.
4. **Copy the backup here and restore it.** Give `restore` the full path of the unpacked folder:
   ```
   tar -C ~ -xf vocorum-backup.tar
   vocorum restore ~/vocorum-backup-2026-11-25 --replace
   ```
   - It stops the hub that runs here, moves its folder aside (nothing is deleted), and puts yours into `~/.vocorum`. To use another folder, set `VOCORUM_DIR` for every command.
   - It checks the copy against the backup's list of contents and says what it restored.
   - It starts your hub with its address, names and CA, and its agent. If the hub's address is not one of this computer's, it says what to do first and the command that starts it.
   - Folders of your channels that lay in your home folder on the old computer are looked for at the same place in the new one.
5. **Bring what is not in a backup:**
   - Your project folders: copy them to the same place in your home folder. `vocorum doctor` names those that are missing.
   - Your AI plans: sign in again with `/login`. What the agents remember of their sessions stays with OpenCode on the old computer; an old chat goes on with a new session.
6. **Clean up.** The unpacked backup still holds the hub's keys. Keep it as private as the hub, or delete it once the hub runs.

That's all. Every device keeps working without anything to redo: the same address, the same certificate, its passkey and its saved sign-in. Bots and Kimaki keep their tokens.

### If the new computer cannot have the old address

Run `vocorum setup --address <its Tailscale address>` after step 4. The hub keeps its CA and its name, so:
- **Browsers** keep their certificate, passkey and sign-in once the hub's name points at the new address. On Tailscale, rename the new computer to the old one's name. With `hub.home.arpa`, update the DNS profile or the hosts line on each device.
- **Desktop and iPhone apps** need a new link: run `vocorum pair <name> --app` and open it on the device.

Bots on other computers also need the new address (`vocorum bots add` again, or edit their env file).

Once the restored hub works, wipe the old computer's hub folder and any copy of the backup, or keep them offline: they hold the CA key, which stays valid.

## Time it takes

Measured on a small hub (343 messages, 3 files) backed up on Linux and restored on a Mac:
- **Backup:** 0.4 s.
- **Copy to the Mac:** 0.5 s.
- **Restore and setup:** 1.1 s.

The same phone (its saved sign-in and its passkey), the bot and the certificate all worked on the restored hub.

A large hub is mostly its stored files. Copying them takes as long as your disk or network does; the rest is seconds.

## What is not in the backup

- Kimaki on Discord keeps its own data in `~/.kimaki`. Back that up separately if you use it.
- OpenCode's sessions live in OpenCode's own folders on each computer.
- Earlier backups, and logs.
