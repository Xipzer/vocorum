// CLI commands for getting started, migrating from Discord and checking the
// hub. Every command takes --json, so an agent can drive it and read results.
//
//   setup [--port N] [--address IP] [--name a,b] [--allow CIDR,...] [--no-service] [--dry-run] [--yes]
//   doctor | guide | restart
//   backup [DIR] [--no-files]                 a consistent copy while the hub runs
//   pair <device> [--ttl 30m] [--person <username>]   one link and a QR code for a new device
//   config get [key] | config set <key> <value>
//   discord scan [<guild id>...|all]          read only: what is there and what the bot cannot read
//   discord import <guild id>...|all [--archive DIR] [--no-files] [--detach]
//   discord status
//   discord purge <guild id> [--channels IDS] [--older-than 7d] [--authors me,bot] [--keep ID,...] [--threads] [--kimaki-keep]
//   discord purge --execute <plan id> [--detach]
//   discord report
//   kimaki connect [machine]     an agent on this computer in one go: gets Kimaki and OpenCode if needed, sets it up, points it at #general
//   kimaki update                the hub's own Kimaki and OpenCode to the versions this Vocorum names (the hub does it by itself)
//   kimaki setup <machine> [--guild ID|NAME,...] [--kimaki PATH] [--lock-port N] [--peer-data-dir DIR] [--no-service] [-- kimaki args]
//                 a Kimaki on this machine that lives on the hub, beside any Kimaki on Discord
//   admin setup [--kimaki PATH] [--model M] [--no-service] | admin status     a private Admin server with your own admin agent
//   channels list [--guild ID|NAME]
//   invite <username> [--server NAME] [--name TEXT] | welcome <username> | access <username>   friends
//   projects add <folder> [--guild ID|NAME] | projects list                    a hub Kimaki channel for a folder
//   request invite <username> [--guild ID|NAME] [--reason TEXT]       changes the owner approves with a passkey
//   request remove <username> [--guild ID|NAME]
//   request role <username> <role name> [--remove] [--guild ID|NAME]
//   request channel <channel name|id> <username|role name> [--allow view,send,...] [--deny view,...]
//   request raw <METHOD> <route> [json body]
//   requests [list] | requests deny <id> | requests undo <id>      undo files the reversing change as a new request
//   Discord token: --token-file F (mode 0600), or DISCORD_BOT_TOKEN, or --kimaki (this machine's Kimaki bot).

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_PORT, deviceListener, hubPaths, initHub, loadConfig, type HubConfig, type HubPaths } from './config.ts'
import { theirKimaki } from './discord/login.ts'
import type { Release } from './release-types.ts'

const paths = hubPaths()
const repo = path.resolve(import.meta.dirname, '..')

function parse(argv: string[]) {
  const flags: Record<string, string | true> = {}
  const positional: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--') break
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const name = arg.slice(2)
    const next = argv[i + 1]
    if (BOOLEAN.has(name) || next === undefined || next.startsWith('--')) flags[name] = true
    else {
      flags[name] = next
      i++
    }
  }
  return { flags, positional }
}
const TOKEN_HELP = `Discord token, in this order: --token-file FILE (a file only you can read, chmod 600),
the DISCORD_BOT_TOKEN environment variable, or --kimaki (this machine's Kimaki bot).
The token is never printed or written anywhere.`

export const HELP: Record<string, string> = {
  setup: `vocorum setup [--open] [--port N] [--address IP] [--name NAME,...] [--allow CIDR,...] [--no-service] [--dry-run] [--yes] [--json]

Sets up the hub on this machine in one go, and is safe to run again.
  - Checks Node 22+, the build and openssl.
  - Picks a private address: your Tailscale IP, else a WireGuard address, else this machine only.
  - Names the hub: your Tailscale machine name first (devices need no DNS setup), then hub.home.arpa.
    The certificate comes from the hub's own authority, so the names never reach public certificate logs.
  - Creates ~/.vocorum, turns on HTTPS for your own devices, installs and starts the service,
    adds a vocorum command to ~/.local/bin (for a hub in ~/.vocorum), checks everything,
    and prints a pairing link and QR code.

  --open        the quickest start, for trying it on this computer: the app opens at the
                http://localhost address setup prints (port 17100 unless another hub has it)
                with no certificate, code or passkey, and no other device can connect. Anyone
                and any program on this computer can read and post, so do not forward this
                port to other machines (ssh -L or -R, socat): whoever reaches the forward
                counts as this computer. Add your other devices later with: vocorum setup.
                Ask for pairing here too with: vocorum config set localAccess off
  --again       with --open, as the install script runs it: a hub whose devices sign in stays that way,
                a hub without an agent gets one (not with --no-agent), and only problems are shown
  --dry-run     show what it would do, change nothing
  --yes         go ahead without asking (agents: only after the person said yes)
  --here        this hub again, where another computer has it by now: with what this one had, and that one stops
  --address IP  listen on this private address instead of the one found
  --name A,B    hub names, the first is the app address
  --allow CIDR  networks allowed to connect (default: the tailnet)
  --port N      local port for a new hub (default 17100)
  --no-service  do not install a service; start it with: vocorum start`,
  talk: `vocorum talk setup [--yes] [--replace] [--no-service] [--json]
vocorum talk status [--json]
vocorum talk remove [--json]

Talk to any thread aloud: your words are posted as your message, the agent's answer is read to you.
Hearing and voice run on this computer. A preview, for Linux, Windows and Mac, in English.
setup first says what it downloads, what it needs and under which licences, and asks.

  --yes         go ahead without asking (agents: only after the person said yes to that text)
  --replace     put this Talk bot in the place of one this command did not set up
  --no-service  run it in the background; it does not start after a reboot by itself
remove stops it, takes its bot's key back and deletes all it fetched.`,
  doctor: `vocorum doctor [--all] [--json]

Checks every layer a device or bot goes through, and prints what is wrong with the command
that fixes it. What is fine is counted: --all shows it too. Read only. Exits 1 when something fails.`,
  guide: `vocorum guide

For an agent asked by somebody who is stuck with Vocorum: what is wrong here now, what helps with what
people ask, what the agent may do and what only the person may. Read only.`,
  pair: `vocorum pair <device name> [--ttl 30m] [--person USERNAME] [--app] [--here] [--json]

Makes a single-use pairing code and prints one link and a QR code. The link opens
the hub's setup page by address, which works before the device trusts anything; it
shows what to install for that device and then opens the app with the code filled in.

  --ttl 30m          how long the code works (at most 24h; default 30m)
  --person USERNAME  the first device of someone you invited (default: you). Whoever is
                     signed in adds the next one in their own app. The hub must be running
  --app              QR for the Vocorum app instead of the browser (the app checks the
                     hub's certificate itself: no profile, DNS step or passkey needed)
  --here             the Vocorum app on the hub's own computer (also the Windows side of
                     a hub in WSL): it connects over this computer's loopback, so it needs
                     no network at all. Any program or user on this computer (and on
                     Windows, for a hub in WSL) can reach that port: the paired device's
                     key is what keeps them out`,
  config: `vocorum config get [KEY] [--json]
vocorum config set KEY VALUE

Keys you can set: ownerUsername, ownerDiscordIds (your Discord user ids, comma
separated), botUsername, guildName, publicUrl (or none), tailscaleLogin (or none),
localAccess (open: this computer uses http://localhost:<port> with no code or passkey;
off: every browser pairs), updates (notify, auto or off: see vocorum update --help),
uiBundles (the folder of signed UI bundles for the desktop app, or none: docs/ui-bundles.md).
Restart the hub afterwards: vocorum restart`,
  admin: `vocorum admin setup [--kimaki PATH] [--model PROVIDER/MODEL] [--no-service] [--json]
vocorum admin status [--json]

setup makes a private server called Admin with one channel, #admin, where you ask
your own agent to run the hub in plain words: devices, people, access, privacy,
projects, backups, moving from Discord. It is a Kimaki of its own on this machine,
working in <state>/admin. Its tools are only vocorum commands: reading runs, every
change shows you the exact command to accept, and anything that widens access is
a request you approve with your passkey. Nobody else can join the Admin server and
no other bot can read or post there. status checks all of that.`,
  invite: `vocorum invite <username> [--server NAME] [--name "Display name"] [--again] [--json]

Brings a friend onto the hub. They get their own server (Friends) unless you pass
--server, so they never see your machines or their agent sessions. Prints a message
to send them (what to install, a setup link with a single-use 24-hour code, the
fingerprint to check) and your part in Tailscale: share this computer with them,
and optionally limit shared users to Vocorum's ports. Their Tailscale account is
learned when they pair; afterwards only that account works for them.
--again brings back somebody you removed, or whose code ran out, with all they wrote.
See what they can see: vocorum access <username>. Remove: vocorum people remove <username>.`,
  welcome: `vocorum welcome <username> [--again] [--json]

A fresh 24-hour link and message for someone already invited (the first code ran out,
or their device is gone). Codes from before stop working. Where they are still signed in,
--again signs those devices out. The hub must be running.`,
  access: `vocorum access <username> [--json]

What one person can see and do: servers, channels, roles, whether they can give
orders to agents, their devices and Tailscale account.`,
  projects: `vocorum projects add <folder> [--guild ID|NAME] [--json]
vocorum projects list [--json]

add makes a channel for a folder in the hub's Kimaki (from vocorum kimaki setup):
a message there starts an agent session in that folder.`,
  request: `vocorum request invite <username> [--guild ID|NAME] [--reason TEXT]
vocorum request remove <username> [--guild ID|NAME] [--reason TEXT]
vocorum request role <username> <role name> [--remove] [--guild ID|NAME]
vocorum request channel <channel> <username|role|everyone> [--allow view,send,...] [--deny view,...]
vocorum request raw <METHOD> <route> [json body]

Files a change for the owner, who approves it in the app's Inbox with a passkey.
The card describes the change in the hub's words; --reason is shown beside it.
Requests wait 24 hours. Nothing can change the Admin server this way.`,
  backup: `vocorum backup --nightly [here | off | FOLDER | sftp:USER@COMPUTER:/FOLDER] [--json]
vocorum backup [DIR] [--no-files] [--json]

--nightly: the backup the hub makes each night, by itself. here (from the start): on
this computer, without the files people sent. A folder, such as a drive, a cloud
folder or another computer: there as well, with the files, locked with a key that
is shown once here and in Settings, Backup. Only the owner chooses it: from an agent,
another computer is offered to him there. Alone it says how the last one went.
Otherwise one whole copy now, while the hub runs, into DIR (default:
<state>/backups/<time>). Files people sent are hard links on the same disk
(no extra space); --no-files leaves them out. Only its owner can read it.
Put one back with: vocorum restore DIR`,
  export: `vocorum export DIR [--json]

Everything you can read, as plain files that need nothing from Vocorum: every
server's channels and threads and your own direct messages (never other
people's), each as Markdown to read and JSON Lines to process, every stored file
under its name, and people.json. DIR must be outside the hub folder.`,
  uninstall: `vocorum uninstall [--yes] [--delete-data] [--json]

Takes this hub off this machine: stops and removes its service and its Kimaki
and admin agent services (systemd, launchd or Task Scheduler), stops background
processes, and removes the vocorum command setup made. Without --yes it only
lists what it would do. Data is kept unless --delete-data: export or back it up
first (vocorum export DIR, vocorum backup DIR). It then lists what to do by hand:
the certificate and passkey on each device, Tailscale shares, this code folder.`,
  restore: `vocorum restore DIR [--night YYYY-MM-DD] [--replace] [--here] [--json]

DIR: a backup, or the folder (or sftp: address) nightly ones are in: the newest is
taken, or that of --night, and the key asked for where it has one.
Puts a backup back: into an empty hub folder (a new machine: set VOCORUM_DIR or
use ~/.vocorum), or over the current one with --replace (what is there is moved
aside, never deleted; a hub that runs is stopped for it, and the restored one is
started). Checks the copy against the backup's manifest. Into an empty folder, then:
vocorum setup. The hub keeps its CA, so devices keep
trusting it, their passkeys and their sign-in, as long as its name stays the same.
On a new address only the name has to point there (Tailscale: give this machine
the old one's name); the Vocorum app then finds it too. Where the old computer still
runs the hub, it stops there once it runs here: that is asked first, or said with --here.
If it reaches the folder too, it saves once more before that, and that one is taken.
The backup holds the CA's key, which stays valid: once the restored hub works, wipe
the old machine's hub folder and any copy of the backup, or keep them offline.`,
  update: `vocorum update [--check] [--signed-commit] [--unsigned COMMIT] [--yes] [--json]

Shows what is new where this hub was cloned from, with each version's notes, and
installs it: a backup first, then the new code, its packages and a build, then a
restart. If any step fails, the version you had is put back and started again.
It runs by itself from then on: a closed terminal or an agent that ends does not
stop it, and vocorum update again follows the one that runs.
  --check   only say what is available; change nothing
  --yes     install without asking
  --signed-commit   print the commit to merge into a copy you changed (docs/update-with-an-agent.md)
  --unsigned COMMIT  install this one version without a signature; asks twice, for emergencies only
The hub also checks by itself every six hours (one tiny request) and tells the
owner in the app. vocorum config set updates auto installs new versions when no
agent is working; updates off stops the checks.`,
  restart: `vocorum restart

Restarts this hub's service (systemd or launchd) and waits until it answers.
Without a service (no service manager, or --no-service) it restarts the hub's
background process (hub.pid in the state folder).`,
  'discord scan': `vocorum discord scan [GUILD_ID ...|all] [--token-file FILE|--kimaki] [--json]

Read only. Shows each Discord server's channels and threads, what the bot cannot
read, whether the bot has the Message Content intent, and how long an import and a
cleanup would take.

${TOKEN_HELP}`,
  'discord import': `vocorum discord import GUILD_ID ...|all [--channels IDS] [--token-file FILE|--kimaki] [--archive DIR] [--no-files] [--no-private-threads|--private-threads] [--detach] [--json]

Copies Discord servers into the hub with their Discord ids: channels, active and
archived threads, every message, files (while Discord still has them), avatars and
server icons. History is marked read. Runs beside the hub and slows down when the hub
gets busy. Checks every channel and resumes where it stopped when run again.
Writes ~/.vocorum/import/report.json, including secrets it saw (masked).
Set your Discord user id first: vocorum config set ownerDiscordIds <id>

  --channels IDS  only these channels and their threads (comma separated)
  --detach     keep running in the background (needs --token-file or --kimaki)
  --archive D  also read an earlier archive (D/<guild>/<channel>.jsonl)
  --no-files   skip files (not recommended: Discord's file links expire)
  --no-private-threads   leave private threads on Discord: not read, not copied. Kept for these
               servers in every later import, until one says --private-threads

${TOKEN_HELP}`,
  'discord connect': `vocorum discord connect --copy|--no-copy [--detach] [--json]

Move from Discord: the Kimaki on this computer that talks to Discord and Vocorum's own
work together from now on. The same agents answer in both places, new Discord messages
come over as they are written, and the whole history follows. Your bot, its channels
and its threads stay yours; the bot is run by Vocorum's Kimaki. Run again, it goes on
where it stopped.

  --copy      also send what you write in Vocorum to Discord, which then keeps it,
              pasted passwords too
  --no-copy   only bring Discord here
  --detach    keep running in the background

Undo it with: vocorum discord disconnect`,
  'discord disconnect': `vocorum discord disconnect [--json]

Starts your own Kimaki on Discord again, the way it was before vocorum discord connect.
What came over stays in Vocorum, and nothing on Discord is deleted.`,
  'discord status': `vocorum discord status [--json]

Shows how far the import and any cleanup have got.`,
  'discord purge': `vocorum discord purge GUILD_ID [--channels IDS] [--older-than 7d] [--authors me,bot] [--keep ID,...] [--threads] [--kimaki-keep] [--token-file FILE|--kimaki] [--json]
vocorum discord purge --execute PLAN_ID [--token-file FILE|--kimaki] [--detach] [--json]

Deleting on Discord cannot be undone, so this works in two steps.
The first form only writes a plan and prints its id and what it would delete. It
only plans messages the hub already holds with their files; nothing can turn that off.
The second form runs exactly that plan, can be stopped and run again, and logs every
failure with Discord's error code.

  --older-than 7d   keep messages, and whole threads, active in this period (default 7d)
  --authors LIST    whose messages: me, bot, all, or Discord user ids (default me,bot)
  --channels IDS    only these channels and their threads
  --keep IDS        channels or threads to leave alone
  --threads         also delete threads nobody else wrote in
  --kimaki-keep     leave threads with scheduled Kimaki work alone
  --detach          run in the background; follow it with: vocorum discord status

${TOKEN_HELP}`,
  'discord report': `vocorum discord report [--json]

Writes ~/.vocorum/purge/PURGE-REPORT.md: what the hub holds, what was deleted, what
failed and why, secrets to rotate (masked), what Discord still keeps, and the steps
only you can do on Discord.`,
}

function help(key: string) {
  console.log(HELP[key] ?? Object.values(HELP).map((h) => h.split('\n')[0]).join('\n'))
}

const BOOLEAN = new Set(['help', 'job', 'apart', 'download', 'when-idle', 'open', 'again', 'check', 'replace', 'delete-data', 'app', 'here', 'signed-commit', 'no-service', 'no-agent', 'no-pair', 'remove', 'json', 'yes', 'dry-run', 'no-service', 'detach', 'no-files', 'no-private-threads', 'private-threads', 'threads', 'kimaki-keep', 'job', 'copy', 'no-copy', 'quick'])

const str = (v: string | true | undefined) => (typeof v === 'string' ? v : undefined)

export function duration(text: string): number {
  const match = /^(\d+)\s*(m|min|h|d)?$/.exec(text.trim())
  if (!match) throw new Error(`Bad duration "${text}": use 30m, 2h or 7d`)
  const unit = { m: 60_000, min: 60_000, h: 3_600_000, d: 86_400_000 }[match[2] ?? 'm']!
  return Number(match[1]) * unit
}

function requireConfig(): HubConfig {
  const config = loadConfig(paths)
  if (!config) throw new Error(`No hub at ${paths.root}. Run: vocorum setup`)
  return config
}

// The links a new device opens: the setup page by address (works before any
// trust or DNS exists), and the app with the code in the fragment, which no
// server ever logs.
// The Vocorum apps pair from their own link instead, which carries the CA's
// fingerprint: no certificate or DNS setup and no passkey on those devices.
export async function pairingLinks(config: HubConfig, code: string, { here = false }: { here?: boolean } = {}) {
  const l = config.privateListener
  if (!l) return { setup: null, app: `http://localhost:${config.port}/#pair=${code}`, native: null }
  const host = l.address.includes(':') ? `[${l.address}]` : l.address
  const { appPairLink } = await import('./private-listener.ts')
  const caCert = path.join(paths.ca, 'ca.crt')
  // here: an app on the hub's own computer, which reaches the listener on loopback.
  const native = fs.existsSync(caCert) ? appPairLink(here ? { ...l, address: '127.0.0.1' } : l, caCert, code) : null
  return { setup: l.httpPort === null ? null : `http://${host}:${l.httpPort}/?code=${code}`, app: `https://${l.names[0]}:${l.port}/#pair=${code}`, native }
}

const CONFIG_KEYS: Record<string, (value: string) => unknown> = {
  ownerUsername: (v) => v,
  ownerDiscordIds: (v) => {
    const ids = v.split(',').map((s) => s.trim()).filter(Boolean)
    if (!ids.every((id) => /^\d{17,20}$/.test(id))) throw new Error('ownerDiscordIds: Discord user ids, comma separated')
    return ids
  },
  botUsername: (v) => v,
  guildName: (v) => v,
  publicUrl: (v) => (v === 'none' ? null : new URL(v).origin),
  tailscaleLogin: (v) => (v === 'none' ? null : v),
  updates: (v) => {
    if (v !== 'off' && v !== 'notify' && v !== 'auto') throw new Error('updates: notify (tell the owner, the default), auto (also install when no agent is working) or off (never check)')
    return v === 'notify' ? null : v
  },
  updatesWhileBusy: (v) => {
    if (v !== 'on' && v !== 'off') throw new Error('updatesWhileBusy: on (automatic updates install as soon as they are ready, also while agents are working) or off (they wait until no agent is working, the default)')
    return v === 'on' ? true : null
  },
  updatesApart: (v) => {
    const hours = Number(v)
    if (!/^\d{1,2}$/.test(v) || hours > 24) throw new Error('updatesApart: the hours between two automatic updates, 0 (each as soon as it is ready) to 24 (3 is the default)')
    return hours === 3 ? null : hours
  },
  localAccess: (v) => {
    if (v !== 'open' && v !== 'off') throw new Error('localAccess: open (no code or passkey at http://localhost on this computer) or off (every browser pairs)')
    return v === 'open' ? 'open' : null
  },
  copyAlerts: (v) => {
    const id = /(?:^|\/)(\d{17,20})$/.exec(v)?.[1]
    if (!id && v !== 'none') throw new Error('copyAlerts: the id or link of the thread that is told when the live copy of this hub on another computer has stopped (docs/recovery.md), or none')
    return id ?? null
  },
  uiBundles: (v) => {
    if (v === 'none') return null
    if (!path.isAbsolute(v)) throw new Error('uiBundles: the absolute path of the folder your signer writes UI bundles to (docs/ui-bundles.md), or none')
    return path.resolve(v)
  },
}

async function discordRest(flags: Record<string, string | true>) {
  const { discordLogin } = await import('./discord/local.ts')
  const { restOf } = await import('./discord/rest.ts')
  // The bot given in the app (discord/bring.ts).
  if (flags['bring'] === true) return restOf((await import('./discord/bring.ts')).bringLogin(paths))
  return restOf(await discordLogin({ tokenFile: str(flags['token-file']), kimaki: flags['kimaki'] === true ? true : str(flags['kimaki']), stateDir: paths.root }))
}

/** Setup starts the hub and its agent, and neither of these. */
async function stillStopped(paths: HubPaths) {
  const { ADMIN_MACHINE } = await import('./admin.ts')
  const off = [fs.existsSync(path.join(paths.root, 'talk')) && 'vocorum talk setup', fs.existsSync(path.join(paths.root, `${ADMIN_MACHINE}.env`)) && 'vocorum admin setup'].filter(Boolean)
  if (off.length) console.error(`Still stopped; start with: ${off.join(', ')}`)
}

export async function onboardCommand(argv: string[]): Promise<boolean> {
  // `vocorum ... | head` closes the pipe early: that is not an error.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(0)
  })
  const { flags, positional } = parse(argv)
  const [command, sub, ...rest] = positional
  if (command === 'help' && sub && (HELP[sub] || HELP[`${sub} ${rest[0]}`])) {
    help(HELP[sub] ? sub : `${sub} ${rest[0]}`)
    return true
  }
  // Anywhere, also after `--`: a request for help never runs the command.
  if (flags['help'] === true || argv.includes('--help') || argv.includes('-h')) {
    const key = command === 'discord' ? `discord ${sub}` : String(command)
    if (HELP[key]) {
      help(key)
      return true
    }
    // Never run a command when help was asked for: the main CLI prints it.
    return false
  }
  const json = flags['json'] === true
  const emit = async (value: unknown, text: () => unknown) => (json ? console.log(JSON.stringify(value, null, 1)) : await text())

  if (command === 'setup') {
    const { setup } = await import('./setup.ts')
    const result = await setup(paths, {
      port: str(flags['port']) ? Number(flags['port']) : undefined,
      address: str(flags['address']),
      names: str(flags['name'])?.split(','),
      allow: str(flags['allow'])?.split(','),
      open: flags['open'] === true,
      again: flags['again'] === true,
      pair: flags['no-pair'] !== true,
      service: flags['no-service'] !== true,
      yes: flags['yes'] === true,
      here: flags['here'] === true,
      dryRun: flags['dry-run'] === true,
      json,
      repo,
    })
    const config = loadConfig(paths)
    const links = result.pairing && config ? await pairingLinks(config, result.pairing.code) : null
    await emit({ ...result, links }, async () => {
      if (flags['dry-run']) return console.log('\nDry run: nothing changed. Run again without --dry-run.')
      const { printChecks } = await import('./doctor.ts')
      const again = flags['again'] === true
      const checks = again ? result.checks.filter((c) => c.status === 'fail') : result.checks
      if (checks.length) {
        console.log('')
        printChecks(checks)
      }
      // Nothing to open or pair with while the hub is down: say so last, where it is read.
      const failed = result.steps.find((s) => s.step === 'start' && s.status === 'failed')
      if (failed) {
        process.exitCode = 1
        console.log(`\nVocorum is set up, but ${failed.detail.replace(/\.$/, '')}.\nRun setup again. If it still does not start, see: ${failed.fix}`)
        return
      }
      const { cameBack, connectAtInstall } = await import('./connect-machine.ts')
      if (flags['no-agent'] !== true && (again || (await cameBack(paths)))) {
        if (await connectAtInstall(paths, repo).catch(() => false)) console.log('\nYour agent is being set up. The app shows how far it is.')
      }
      if (result.steps.some((step) => step.step === 'here again') && !again) await stillStopped(paths)
      if (again && result.open) return console.log(`\nOpen ${result.open} in a browser on this computer.`)
      if (result.open) console.log(`\nOpen ${result.open} in a browser on this computer. No code or passkey is needed.${result.pairing ? '' : '\nTo add your phone or another computer later: vocorum setup'}`)
      else if (again && result.devices) console.log(`\nOpen ${result.devices} in a browser on a paired device. This computer signs in too, as before.`)
      // Only the app here is paired: there is no address a browser could sign in at.
      else if (again) return console.log('\nOpen the Vocorum app on this computer. It signs in as before.\nTo add your phone or another computer later: vocorum setup')
      if (links && result.pairing) await printPairing(links, result.pairing.code, result.pairing.ttlMinutes)
      if (result.listener?.localApp) console.log('\nFor the Vocorum app on this computer: vocorum pair <a name for it> --app --here')
    })
    return true
  }
  if (command === 'admin') {
    const config = requireConfig()
    const admin = await import('./admin.ts')
    if (sub === 'setup') {
      const result = await admin.adminSetup(config, paths, { ...(str(flags['kimaki']) && { kimaki: str(flags['kimaki'])! }), ...(str(flags['model']) && { model: str(flags['model'])! }), service: flags['no-service'] !== true })
      await emit(result, () => {
        for (const s of result.steps) console.log(`✓ ${s.step.padEnd(10)} ${s.detail}`)
        console.log(`\nOpen the Admin server in the app and write in #admin, for example: "is everything ok?" or "pair my new laptop".`)
      })
      return true
    }
    if (sub === 'status' || !sub) {
      const checks = await admin.adminStatus(config, paths)
      const { printChecks } = await import('./doctor.ts')
      await emit(checks, () => printChecks(checks))
      if (checks.some((c) => c.status === 'fail')) process.exitCode = 1
      return true
    }
    throw new Error('usage: vocorum admin setup|status')
  }
  if (command === 'invite' || command === 'welcome') {
    const config = requireConfig()
    const username = sub?.toLowerCase()
    if (!username) throw new Error(`usage: vocorum ${command} <username>${command === 'invite' ? ' [--server NAME] [--name "Display name"] [--again]' : ' [--again]'}`)
    const { HubAdmin, HubRefused } = await import('./discord/local.ts')
    const { outsideStore } = await import('./store.ts')
    const { FRIENDS_SERVER, invitation, reachable } = await import('./friends.ts')
    reachable(config, flags['local'] === true)
    const inItsWords = (error: unknown): never => { throw error instanceof HubRefused && error.said ? new Error(error.said) : error }
    const admin = new HubAdmin(config, paths)
    const store = outsideStore(paths)
    let code: string
    let server: string
    try {
      await store.migrate()
      if (command === 'invite') {
        // A server of their own unless told otherwise: Home holds the machines and their agent sessions.
        const wanted = str(flags['server']) ?? FRIENDS_SERVER
        let guild = await store.findGuild(wanted)
        if (!guild && !str(flags['server'])) {
          guild = await store.addGuild(FRIENDS_SERVER)
          await admin.call('POST', '/admin/reload', {})
        }
        if (!guild) throw new Error(`No server "${wanted}". See: vocorum guilds list`)
        server = guild.name
        const invited = await admin.call<{ code: string; user: { global_name?: string | null } }>('POST', '/admin/people', { username, guilds: [guild.id], again: flags['again'] === true, ...(str(flags['name']) && { global_name: str(flags['name']) }) }, { tries: 1 }).catch(inItsWords)
        if (invited.user.global_name && !str(flags['name'])) flags['name'] = invited.user.global_name
        code = invited.code
      } else {
        const made = await admin.call<{ code: string; user: { id: string; global_name: string | null }; servers: string[] }>('POST', `/admin/people/${encodeURIComponent(username)}/code`, { again: flags['again'] === true }, { tries: 1 }).catch(inItsWords)
        if (made.user.global_name && !str(flags['name'])) flags['name'] = made.user.global_name
        code = made.code
        server = made.servers.length ? made.servers.join(', ') : 'their servers'
      }
    } finally {
      store.close()
    }
    const links = await pairingLinks(config, code)
    const result = await invitation(config, paths, { username, displayName: str(flags['name']) ?? null, server, code, hours: 24, links, local: flags['local'] === true })
    await emit(result, () => {
      console.log(`${command === 'invite' ? `Invited ${username} to ${server}.` : `A new link for ${username}.`} Send them this:\n`)
      console.log(result.message.split('\n').map((line) => `  ${line}`).join('\n'))
      console.log('\nYour part:')
      for (const step of result.owner_steps) console.log(`  - ${step}`)
    })
    return true
  }
  if (command === 'access') {
    const config = requireConfig()
    if (!sub) throw new Error('usage: vocorum access <username>')
    const { HubAdmin } = await import('./discord/local.ts')
    type Access = { username: string; owner: boolean; tailscale_login: string | null; devices: string[]; servers: Array<{ name: string; owner: boolean; roles: string[]; drives_agents: boolean; manages_people: boolean; channels: Array<{ name: string; category: string | null; send: boolean }> }> }
    const result = await new HubAdmin(config, paths).call<Access>('GET', `/admin/people/${encodeURIComponent(sub)}/access`, undefined, { tries: 1 })
    await emit(result, () => {
      console.log(`${result.username}${result.owner ? ' (owner: sees everything)' : ''}. Devices: ${result.devices.join(', ') || 'none yet'}. Tailscale: ${result.tailscale_login ?? 'learned when they pair'}.`)
      for (const g of result.servers) {
        console.log(`\n${g.name}${g.roles.length ? ` (roles: ${g.roles.join(', ')})` : ''}`)
        if (g.drives_agents) console.log('  ! can give orders to agents on your machines (a shell there)')
        if (g.manages_people) console.log('  ! can manage people or roles')
        for (const c of g.channels) console.log(`  #${c.name}${c.category ? ` in ${c.category}` : ''}${c.send ? '' : ' (read only)'}`)
      }
      if (!result.servers.length) console.log('No servers: they see nothing.')
      console.log('\nNever: the Admin server, other people\'s direct messages, devices, services, requests or hub settings.')
    })
    return true
  }
  if (command === 'channels' && (sub === 'list' || !sub)) {
    requireConfig()
    const { openTwin } = await import('./discord/local.ts')
    const twin = openTwin(paths)
    try {
      const guildArg = str(flags['guild'])
      const rows = (await twin.execute({ sql: `SELECT c.id, c.name, c.type, c.parentId, g.name AS guild FROM Channel c JOIN Guild g ON g.id = c.guildId WHERE c.type IN (0, 2, 4, 5, 15) ${guildArg ? 'AND (g.id = ? OR g.name = ?)' : ''} ORDER BY g.name, c.position`, args: guildArg ? [guildArg, guildArg] : [] })).rows
      const kinds: Record<number, string> = { 0: 'text', 2: 'voice', 4: 'category', 5: 'announcement', 15: 'forum' }
      const list = rows.map((r) => ({ id: String(r['id']), name: String(r['name'] ?? ''), kind: kinds[Number(r['type'])] ?? String(r['type']), category: r['parentId'] ? String(rows.find((x) => String(x['id']) === String(r['parentId']))?.['name'] ?? '') : null, server: String(r['guild']) }))
      await emit(list, () => {
        for (const c of list) console.log(`${c.server}\t${c.kind === 'category' ? '' : '#'}${c.name}\t${c.kind}${c.category ? `\tin ${c.category}` : ''}\t${c.id}`)
      })
    } finally {
      twin.close()
    }
    return true
  }
  if (command === 'projects') {
    const config = requireConfig()
    const { projects } = await import('./admin.ts')
    const result = await projects(config, paths, sub === 'add' ? { add: rest[0] ?? '', ...(str(flags['guild']) && { guild: str(flags['guild'])! }) } : {})
    await emit(result, () => {
      if (sub === 'add') console.log(`Channel #${result.added?.channel ?? '?'} for ${result.added?.directory ?? rest[0]}.`)
      else for (const p of result.list) console.log(`#${p.channel}\t${p.directory}`)
    })
    return true
  }
  if (command === 'backup' && flags['job'] === true) {
    // Started by the hub (night-copy.ts), and over when the hub's line to it is.
    const { constants, setPriority } = await import('node:os')
    try { setPriority(constants.priority.PRIORITY_LOW) } catch {}
    const stop = new AbortController()
    for (const event of ['disconnect', 'SIGTERM', 'SIGINT']) process.once(event, () => stop.abort())
    process.channel?.unref()
    await (await import('./night-copy.ts')).tonight(paths, stop.signal, flags['last'] === true)
    return true
  }
  if (command === 'backup' && flags['nightly'] !== undefined) {
    requireConfig()
    const { choose, chooseFolder, offerPlace, readChoice, readState, sayHere, sayThere } = await import('./night-copy.ts')
    const to = str(flags['nightly'])
    if (to === 'here' || to === 'off') choose(paths, to)
    else if (to) {
      // Its key is for the owner's eyes: an agent's command has no terminal.
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        const offered = offerPlace(paths, to) ? ' It is offered there now: he presses Use.' : ''
        throw new Error(`A folder is chosen by the owner: in the app under Settings, Backup, or by typing this in a terminal.${offered}`)
      }
      const key = await chooseFolder(paths, to.startsWith('sftp:') || to.startsWith('~') ? to : path.resolve(to))
      console.log(`Its key: ${key}\nKeep it somewhere else than on this computer: without it nobody can open that backup.`)
    }
    const choice = readChoice(paths), state = readState(paths)
    await emit({ ...choice, here: state.here, there: state.there }, () => {
      console.log(choice.off ? 'No backup is made at night.' : `A backup is made each night: on this computer${choice.folder ? `, and in ${choice.folder}` : ''}.`)
      for (const [name, went, say] of [['On this computer', state.here, sayHere], [state.there?.folder, state.there, (why: Parameters<typeof sayThere>[0]) => sayThere(why, state.there!.folder)]] as const) if (went) console.log(`${name}: ${went.at ? `last ${new Date(went.at).toLocaleString()}, ${((went.bytes ?? 0) / 1e6).toFixed(0)} MB` : 'none yet'}${went.why ? `. ${say(went.why)}` : ''}`)
    })
    return true
  }
  if (command === 'backup') {
    requireConfig()
    const { backup } = await import('./backup.ts')
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)
    const dir = path.resolve(sub ?? path.join(paths.root, 'backups', stamp))
    const result = await backup(paths, dir, { files: flags['no-files'] !== true })
    const c = result.manifest.counts
    await emit({ backup: result.dir, ...result.manifest, seconds: result.seconds }, () => {
      console.log(`Backed up to ${result.dir} in ${result.seconds.toFixed(1)} s: ${c.messages} messages, ${c.attachments} stored files, ${c.devices} devices, ${c.bots} bots, ${c.kimaki_sessions} Kimaki sessions.`)
      if (dir.startsWith(path.join(paths.root, 'backups'))) console.log('It is on this disk. To survive a dead disk or machine, copy it elsewhere, for example: tar -C ' + path.dirname(dir) + ' -cf ~/vocorum-backup.tar ' + path.basename(dir))
    })
    return true
  }
  if (command === 'restore') {
    if (!sub) throw new Error('usage: vocorum restore <backup folder> [--night DATE] [--replace]')
    const { agentWaits, hubAnswers, isBackup, restore, roomForOne } = await import('./backup.ts')
    const { storeIn } = await import('./restic.ts')
    // A folder of nightly ones: one is laid out first, while a hub that is here still runs.
    const store = storeIn(sub)
    if (flags['replace'] !== true) await roomForOne(paths)
    if (store) for (const event of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(event, () => process.exit(1))
    const { typed: question } = await import('./ask.ts')
    let key: Promise<string> | undefined
    const { takeOver, unpack } = await import('./night-copy.ts'), ask = () => key ??= question('Its key: ', { secret: true, output: process.stderr })
    let night = store ? await unpack(paths, store, { night: str(flags['night']), ask }) : null, from = night?.dir ?? sub
    isBackup(from)
    // Laid out by the hub, for a press in the app (bring-back.ts).
    const laidOut = takeOver(from)
    // A hub that runs here makes room, its agents too; whichever is in the folder afterwards is started.
    const ran = flags['replace'] === true && (await hubAnswers(paths))
    // Asked before anything here changes: the hub may run elsewhere now, and stops there once it runs here.
    const { beforeItRuns, canSave, readMoved, runsNow, stays } = await import('./moved.ts'), { caFiles } = await import('./ca.ts')
    const now = ran ? await runsNow(paths, path.resolve(from)) : null, its = caFiles(hubPaths(path.resolve(from)).ca)
    // Who names a night wants that one.
    const saves = Boolean(night && !flags['night'] && now?.there?.in_charge && now.there.can && await canSave(its, now.name, now.place, night.store))
    const first = now && beforeItRuns(now.place, now.went, now.there, saves)
    if (first && flags['here'] !== true) {
      console.error(first)
      if (json || !process.stdin.isTTY || !(await (await import('./ask.ts')).ask('Bring it back here? [y/N] '))) throw new Error('Nothing was changed. Once the person said yes: the same command with --here')
    }
    if (now && night && store && saves) {
      console.error('It saves once more there...')
      const last = await (await import('./last-night.ts')).lastNight(paths, night, { folder: store, key: ask, now })
      if (!last) throw new Error(`It could not, and goes on there. Nothing was changed. Without what was written since: the same command with --night ${night.at.toLocaleDateString('sv')}`)
      night = last
      from = last.dir
    }
    // Laid out and saved by the hub here, for a press in the app: the other one waits.
    else if (now) stays(its, now.name, now.place)
    const cli = path.join(repo, 'bin/vocorum.js')
    // As it can be typed here: a computer that has its Node.js from the install script finds no `node`, and before setup no `vocorum`.
    const { WINDOWS } = await import('./platform.ts')
    const typed = `${WINDOWS ? '& ' : ''}${[process.execPath, cli].map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(' ')}`
    const startAgain = (here = false) => {
      const run = spawnSync(process.execPath, [cli, 'setup', '--open', '--again', ...(here ? ['--here'] : [])], { stdio: ['ignore', json ? 2 : 'inherit', 'inherit'], windowsHide: true })
      if (run.status !== 0) process.exitCode = 1
    }
    const stayOff = () => stillStopped(paths)
    if (ran) {
      const { runsByHand } = await import('./connect-machine.ts')
      const byHand = await runsByHand(loadConfig(paths)!, paths)
      if (byHand) throw new Error(`The agent ${byHand} on this computer was set up by hand and works in the folder that is to be moved. Stop it the way it was set up, then run this again.`)
      console.error('Stopping the hub that runs here.')
      await (await import('./leave.ts')).stopAll(loadConfig(paths), paths, repo)
    }
    // A setup goes on without its hub.
    else if (flags['replace'] === true) await (await import('./background-jobs.ts')).endJobs(paths)
    const result = await restore(paths, path.resolve(from), { replace: flags['replace'] === true }).catch(async (error: unknown) => {
      if (ran) {
        // On a full disk the hub still starts, without its agent.
        try { agentWaits(paths) } catch {}
        startAgain()
        await stayOff()
      }
      throw error
    })
    const { isHere } = await import('./setup.ts')
    const elsewhere = result.address && !loadConfig(paths)?.privateListener?.own && !isHere(result.address)
    await emit({ ...result, address_on_this_machine: !elsewhere }, () => {
      if (night) console.log(`The backup of ${night.at.toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })}.`)
      console.log(`Restored into ${result.root} in ${result.seconds.toFixed(1)} s: ${result.counts.messages} messages, ${result.counts.attachments} stored files, ${result.counts.devices} devices, ${result.counts.bots} bots, ${result.counts.kimaki_sessions} Kimaki sessions. CA ${result.ca_fingerprint?.slice(0, 23)}…`)
      if (result.moved_aside) console.log(`What was there before is in ${result.moved_aside}.`)
      if (result.discord_comes) console.log('Your Kimaki on Discord stays with this computer: what was written there comes into this hub too.')
      if (result.without_files) console.log('Pictures and other files people sent are not in this backup: the one on this computer leaves them out. One in a folder of yours has them.')
      if (!night && !laidOut) console.log(`${result.from} still holds the hub's keys: keep it as private as the hub, or delete it once the hub runs.`)
      for (const p of result.problems) console.log(`  ! ${p}`)
      if (!ran) console.log(`\nNext: ${typed} setup${readMoved(paths)?.to ? ' --here' : ''} (installs the service here, starts the hub and its agent, and checks everything; it keeps the names and the certificate authority).`)
      if (elsewhere) {
        const name = result.names[0] ?? result.address!
        console.log(`\nYour devices look for ${name}, which was another computer. So that they find this one, with nothing to install:`)
        console.log(name.endsWith('.ts.net') ? `  1. Open https://login.tailscale.com/admin/machines and give the old computer another name, or remove it.\n  2. In the menu of this one: Edit machine name, ${name.split('.')[0]}.` : `  Let ${name} lead to this computer, in the DNS profile or the hosts line of each device.`)
        console.log('A Vocorum app that does not come back by itself within a minute takes a new link: vocorum pair <name> --app')
        console.log('The old computer stops its hub by itself when it comes on, and keeps its data. Its folder and copies of this backup hold the certificate authority: wipe them, or keep them offline.')
      }
    })
    if (ran) {
      startAgain(first !== null)
      await stayOff()
    }
    if (result.problems.length) process.exitCode = 1
    return true
  }
  if (command === 'export') {
    const config = requireConfig()
    if (!sub) throw new Error('usage: vocorum export <folder>')
    const { exportHub } = await import('./leave.ts')
    const result = await exportHub(config, paths, path.resolve(sub))
    await emit(result, () => console.log(`Exported ${result.messages} messages (${result.channels} channels, ${result.threads} threads, ${result.direct_messages} direct message conversations, in ${result.servers} servers) and ${result.files} files, to ${result.dir} in ${result.seconds.toFixed(1)} s. Start with README.txt.${result.files_missing ? ` ${result.files_missing} files were never stored on the hub; README.txt lists them.` : ''}`))
    return true
  }
  if (command === 'uninstall') {
    const { loadConfig } = await import('./config.ts')
    const { uninstall } = await import('./leave.ts')
    const deleteData = flags['delete-data'] === true
    const result = await uninstall(loadConfig(paths), paths, { execute: flags['yes'] === true, deleteData, repo })
    await emit(result, () => {
      if (flags['yes'] !== true) console.log('vocorum uninstall would:')
      for (const s of result.steps) console.log(`  ${s.done ? 'done' : '-'} ${s.detail}`)
      if (!result.steps.length) console.log('  nothing: no service, process or command of this hub here.')
      if (flags['yes'] !== true) console.log(`\nNothing changed. Run again with --yes to do it${deleteData ? '' : ' (data is kept; add --delete-data to delete it, after vocorum export <folder> or vocorum backup <folder> outside it)'}.`)
      console.log('\nBy hand:')
      for (const line of result.by_hand) console.log(`  - ${line}`)
    })
    return true
  }
  // Started by the hub itself, once another computer has it (moved.ts).
  if (command === 'stepped-back') {
    const { readMoved } = await import('./moved.ts')
    const { updating } = await import('./background-jobs.ts')
    while (updating(paths)) await new Promise((resolve) => setTimeout(resolve, 5000))
    // By hand, or here again meanwhile: its agents stay.
    if (!readMoved(paths)?.to) return true
    await (await import('./leave.ts')).stopAgents(loadConfig(paths), paths, repo)
    if (flags['restart'] === true) await (await import('./setup.ts')).restartHub(paths, repo)
    return true
  }
  if (command === 'restart') {
    requireConfig()
    const { restartHub } = await import('./setup.ts')
    const done = await restartHub(paths, repo)
    await emit({ restarted: done.unit, seconds: done.seconds }, () => console.log(`Restarted ${done.unit}; answering after ${done.seconds.toFixed(1)} s.`))
    return true
  }
  if (command === 'update') {
    requireConfig()
    const updates = await import('./updates.ts')
    const when = (iso: string) => iso.slice(0, 10)
    const told = (c: { blocked: string | null; blockedBy?: string }) => [c.blocked, c.blockedBy && `${c.blockedBy}\nFor your agent: docs/update-with-an-agent.md`].filter(Boolean).join('\n')
    const show = (releases: Release[]) => {
      for (const r of releases) {
        if (r.news) {
          for (const { text } of r.news) console.log(`\n${when(r.date)}  ${text}`)
          continue
        }
        console.log(`\n${when(r.date)}  ${r.title}`)
        for (const note of r.notes) console.log(`  - ${note}`)
      }
    }
    if (flags['signed-commit'] === true) {
      const next = await updates.toMerge(repo)
      await emit(next, () => {
        if (next && !next.checked) console.error('Not checked: nothing here is signed yet, so this is the newest version on the page it came from.')
        console.log(next ? next.commit : 'nothing newer')
      })
      return true
    }
    if (flags['unsigned'] !== undefined) {
      const commit = str(flags['unsigned']) ?? ''
      if (!process.stdin.isTTY) throw new Error('This is done by a person at the hub\'s own computer, in a terminal.')
      console.log('Nobody has checked this version. Whoever made it can do anything on this computer that you can.\nDo this only when somebody you trust gave you this id, by voice or in person, and told you why.')
      const { typed } = await import('./ask.ts')
      if ((await typed('Type the id again to install it: ')) !== commit) {
        console.log('Nothing changed.')
        return true
      }
      // Only here, where somebody typed it: a closed window does not end it half-way.
      process.on('SIGHUP', () => {})
      const result = await updates.apply(paths, repo, { unsigned: commit, log: (line) => console.log(line) })
      if (result?.status === 'failed') process.exitCode = 1
      return true
    }
    const apart = await import('./update-apart.ts')
    // Only as startUpdater asks it: what may be run without a question (--check) never installs.
    if (flags[apart.APART] === true && flags['yes'] === true && flags['check'] !== true) {
      apart.staysAwake()
      if ((await updates.apply(paths, repo, { log: (line) => console.log(line) }))?.status === 'failed') process.exitCode = 1
      return true
    }
    // From here on it goes on without this command, which only says how far it is.
    const follow = async (since: number, start?: () => Promise<unknown>) => {
      if (!json) console.log('It goes on by itself, also when this command ends. To follow it again: vocorum update')
      let last = ''
      const run = await apart.follow(paths, { since, log: (line) => json ? (last = line) : console.log(line) }, start)
      await emit(run ?? { status: 'failed', error: last }, () => {})
      if (run?.status !== 'done') process.exitCode = 1
      return true
    }
    if (flags['check'] !== true && updates.updating(paths)) {
      if (!json) console.log('An update is running already.')
      return follow(updates.lastRun(paths)?.started_at ?? 0)
    }
    const checked = await (flags['check'] === true ? updates.check : updates.lookToInstall)(paths, repo)
    if (!checked.supported) {
      await emit(checked, () => console.log(`${checked.reason}\nFor your agent: docs/update-with-an-agent.md`))
      return true
    }
    if (flags['check'] === true || checked.available.length === 0 || checked.blocked) {
      await emit(checked, () => {
        if (checked.available.length === 0) return console.log(checked.blocked ? told(checked) : `Up to date: ${checked.current.title} (${when(checked.current.date)}).`)
        console.log(`${checked.available.length === 1 ? 'A new version is' : `${checked.available.length} new versions are`} available. You have: ${checked.current.title} (${when(checked.current.date)}).`)
        show(checked.available)
        console.log(checked.blocked ? `\nNot installed: ${told(checked)}` : '\nInstall with: vocorum update')
      })
      if (checked.blocked && flags['check'] !== true) process.exitCode = 1
      return true
    }
    if (!json) {
      console.log(`${checked.available.length === 1 ? 'A new version is' : `${checked.available.length} new versions are`} available.`)
      show(checked.available)
      console.log('\nUpdating backs up the hub, installs the new version and restarts it (people see "reconnecting" for a few seconds). If it fails, the version you have now is put back.')
    }
    if (flags['yes'] !== true) {
      if (!process.stdin.isTTY) throw new Error('Run again with --yes to install it.')
      const { ask } = await import('./ask.ts')
      if (!(await ask('Update now? [y/N] '))) {
        console.log('Nothing changed.')
        return true
      }
    }
    return follow(Date.now(), () => apart.startUpdater(paths, repo))
  }
  if (command === 'doctor') {
    const { doctor, printChecks } = await import('./doctor.ts')
    const checks = await doctor(paths, { repo })
    await emit(checks, () => printChecks(checks, flags['all'] === true))
    if (checks.some((c) => c.status === 'fail')) process.exitCode = 1
    return true
  }
  if (command === 'guide') {
    const { guide } = await import('./guide.ts'), { doctor } = await import('./doctor.ts')
    const config = loadConfig(paths), asked = [sub, ...rest].join(' ').trim()
    if (asked) {
      console.log((await import('./help/say.ts')).howTo(asked, `http://localhost:${config?.port ?? DEFAULT_PORT}`))
      return true
    }
    const checks = await doctor(paths, { repo }).catch(() => null)
    console.log(guide({ repo, root: paths.root, owner: config ? [...new Set([config.ownerUserId, ...(config.ownerDiscordIds ?? [])])] : [], here: config?.localAccess === 'open' ? `http://localhost:${config.port}` : null, wrong: checks && checks.filter((c) => c.status === 'warn' || c.status === 'fail') }))
    return true
  }
  if (command === 'pair') {
    const name = [sub, ...rest].join(' ').trim()
    if (!name) throw new Error('usage: pair <device name> [--ttl 30m]')
    const config = requireConfig()
    // A code is no use where no device can connect: the link would be one only this computer has.
    // A loopback listener (localApp) is for the app on this computer only (--here).
    if (config.privateListener?.localApp && flags['here'] !== true) {
      const { OTHER_DEVICES } = await import('./setup.ts')
      throw new Error(`Only this computer can reach this hub. For the Vocorum app here: vocorum pair ${name} --app --here. ${OTHER_DEVICES}`)
    }
    if (!config.privateListener) throw new Error(`No other device can reach this hub yet${config.localAccess === 'open' ? ': it is open on this computer only' : ''}. Add your devices with: vocorum setup (it shows the private address it will use, asks, and prints the first pairing link).`)
    const ttlMs = duration(str(flags['ttl']) ?? '30m')
    if (ttlMs > 24 * 3_600_000) throw new Error('A pairing code lives at most 24 hours')
    const { outsideStore } = await import('./store.ts')
    const store = outsideStore(paths)
    await store.migrate()
    let code: string
    try {
      const person = str(flags['person'])?.toLowerCase()
      const { HubAdmin, HubRefused, openTwin } = await import('./discord/local.ts')
      const twin = person ? openTwin(paths) : null
      const himself = !twin || (await twin.execute({ sql: 'SELECT 1 FROM User WHERE username = ? AND id = ?', args: [person!, config.ownerUserId] }).finally(() => twin.close())).rows.length > 0
      // Somebody else's: as a new code for them in the app, never beside a device they have.
      if (himself) code = await store.createPairing(name, { ttlMs })
      else code = (await new HubAdmin(config, paths).call<{ code: string }>('POST', `/admin/people/${encodeURIComponent(person!)}/code`, { device: name, ttl_ms: ttlMs }, { tries: 1 })
        .catch((error: unknown) => { throw error instanceof HubRefused && error.said ? new Error(error.said) : error })).code
    } finally {
      store.close()
    }
    const here = flags['here'] === true
    const links = await pairingLinks(config, code, { here })
    await emit({ device: name, code, expires_in_minutes: ttlMs / 60_000, links, app_installers: links.setup ? await appInstallers() : [] }, () => printPairing(links, code, ttlMs / 60_000, flags['app'] === true || here, here))
    return true
  }
  if (command === 'config') {
    if (sub === 'get' || sub === undefined) {
      const config = requireConfig()
      const key = rest[0]
      const value = key ? (config as Record<string, unknown>)[key] : config
      await emit(value ?? null, () => console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2)))
      return true
    }
    if (sub === 'set') {
      const current = requireConfig()
      const [key, ...value] = rest
      const parseValue = key ? CONFIG_KEYS[key] : undefined
      if (!key || !parseValue || value.length === 0) throw new Error(`usage: config set <key> <value>. Keys: ${Object.keys(CONFIG_KEYS).join(', ')}`)
      const closes = key === 'localAccess' && value.join(' ') === 'off'
      const updated = closes ? await (await import('./local-access.ts')).closeLocalAccess(paths) : initHub(paths, { [key]: parseValue(value.join(' ')) } as Partial<HubConfig>)
      await emit({ [key]: (updated as Record<string, unknown>)[key], restart: true }, () => console.log(`${key} set. Restart the hub to apply: vocorum restart`))
      return true
    }
    throw new Error('usage: config get [key] | config set <key> <value>')
  }
  if (command === 'voice-notes') {
    const { fetchRecogniser, removeRecogniser, setupJob, voiceNotePaths } = await import('./voice-note-setup.ts')
    if (sub === 'write') {
      const { runWriter, startRecogniser } = await import('./voice-note-writer.ts')
      const { root, program, model } = voiceNotePaths(paths)
      await runWriter(() => startRecogniser({ program, model, dir: root }))
      return true
    }
    if (sub === 'setup' && typeof flags['for-app'] === 'string') return (await setupJob(paths, flags['for-app']), true)
    if (sub === 'setup') {
      requireConfig()
      let told = 0
      await fetchRecogniser(paths, (share) => { if (!json && Math.floor(share * 10) > told) console.log(`  ${(told = Math.floor(share * 10)) * 10}%`) })
      await emit({ on: true }, () => console.log('Voice notes that no AI plan here can listen to are turned into text on this computer now. To take it away again: vocorum voice-notes remove'))
      return true
    }
    if (sub === 'remove') {
      const { root } = voiceNotePaths(paths)
      const there = removeRecogniser(paths)
      await emit({ removed: there }, () => console.log(there ? `${root} is deleted, with the program and the model in it.` : 'Voice notes are not turned into text here, so there is nothing to remove.'))
      return true
    }
    throw new Error('usage: voice-notes setup | voice-notes remove')
  }
  if (command === 'talk') {
    const { talkRemove, talkSetup, talkStatus } = await import('./talk-setup.ts')
    if (sub === 'run') {
      const { talkRun } = await import('./talk-run.ts')
      await talkRun(requireConfig(), paths)
      return true
    }
    if (sub === 'setup') {
      const strength = flags['best'] === true ? 'best' : flags['light'] === true ? 'light' : undefined
      if (typeof flags['for-app'] === 'string') {
        const { talkSetupJob } = await import('./talk-choice.ts')
        await talkSetupJob(requireConfig(), paths, strength ?? 'light', flags['for-app'])
        return true
      }
      const { ask } = await import('./ask.ts')
      const agree = async (terms: string) => {
        if (!json) console.log(terms)
        return flags['yes'] === true || (process.stdin.isTTY && !json ? ask('Download it and go on? [y/N] ') : false)
      }
      const done = await talkSetup(requireConfig(), paths, { agree, strength, replace: flags['replace'] === true, service: flags['no-service'] !== true, say: (line) => { if (!json) console.log(line) } })
      await emit(done ?? { cancelled: true }, () => console.log(done
        ? `Talk is on: ${done.service}.\n${done.slow ? `${done.slow}\n` : ''}Open a thread in the app and press the headphones button in its header. The browser or app asks for the microphone the first time.\nAfter you add a server, run this again so that it can be used there too.`
        : 'Nothing was changed. To go on without the question: vocorum talk setup --yes'))
      return true
    }
    if (sub === 'remove') {
      const done = await talkRemove(loadConfig(paths), paths)
      await emit({ done }, () => console.log(done.length ? done.map((line) => `${line}.`).join('\n') : 'Talk is not set up here, so there is nothing to remove.'))
      return true
    }
    if (sub === 'status') {
      const status = await talkStatus(paths)
      await emit(status, () => console.log(status.ready ? `Talk is on and ready.${status.slow ? ` ${status.slow}` : ''}` : status.running ? 'Talk is starting.' : (status.problem ?? `Talk is set up but does not run. What it said is in ${status.log}. To start it: vocorum talk setup`)))
      return true
    }
    throw new Error('usage: talk setup [--best|--light] [--yes] [--replace] [--no-service] | talk status | talk remove')
  }
  if (command === 'kimaki' && sub === 'setup') {
    const machine = rest[0]
    if (!machine) throw new Error('usage: kimaki setup <machine> [--guild ID|NAME,...] [--kimaki PATH] [--lock-port N] [--peer-data-dir DIR] [--no-service]')
    const config = requireConfig()
    const extra = argv.includes('--') ? argv.slice(argv.indexOf('--') + 1) : []
    const guildNames = str(flags['guild'])?.split(',') ?? []
    const { outsideStore } = await import('./store.ts')
    const store = outsideStore(paths)
    await store.migrate()
    const guilds: string[] = []
    let first = false
    try {
      await store.ensureGuild(config.guildId, config.guildName)
      // The first machine's Kimaki answers in Home #general (kimaki-general.ts); later ones keep their own channels.
      first = (await store.listBots()).filter((b) => !b.revokedAt && b.machine !== 'talk' && b.machine !== 'admin' && b.machine !== machine).length === 0 && !config.generalAgent
      for (const g of guildNames) {
        const found = await store.findGuild(g.trim())
        if (!found) throw new Error(`No server "${g}". See: vocorum guilds list`)
        guilds.push(found.id)
      }
    } finally {
      store.close()
    }
    const { hasPrograms, installPrograms, kimakiSetup } = await import('./kimaki-setup.ts')
    // The hub's own, also where a Kimaki is installed here: that one lacks what the app shows.
    if (str(flags['kimaki']) === undefined && !(await hasPrograms(paths))) {
      if (!json) console.log('Getting Kimaki and OpenCode into the hub\'s folder...')
      await installPrograms(paths)
    }
    const result = await kimakiSetup(config, paths, { machine, guilds, kimaki: str(flags['kimaki']), lockPort: str(flags['lock-port']) ? Number(flags['lock-port']) : undefined, peerDataDir: str(flags['peer-data-dir']), general: first, service: flags['no-service'] !== true, extraArgs: extra })
    await emit(result, () => {
      console.log(`Hub bot "${machine}" ${result.resumed ? 'was made before and is used again' : 'made'}. Its token is only in ${result.envFile} (0600).`)
      console.log(result.unit ? `Service: ${result.unit} (started). Log: ${result.log}` : `Start it with:\n  ${result.command}`)
      console.log(`It uses its own data folder (${result.dataDir}) and lock port ${result.lockPort}, so it never answers for a Kimaki on Discord.`)
      if (first && !result.unit) console.log(`Once it has started, make it answer in Home #general: vocorum kimaki general ${machine}`)
      if (!first) console.log('Then, in the hub, in its first channel: connect your AI plan with /login, then pick your usual model with /model. Until then a fresh Kimaki uses a free model with tight limits.')
    })
    if (first && result.unit) await kimakiGeneralCommand(config, machine, json)
    return true
  }
  if (command === 'kimaki' && sub === 'connect') {
    const { connectMachine } = await import('./connect-machine.ts')
    const result = await connectMachine(requireConfig(), paths, { machine: rest[0], log: (line) => { if (!json) console.log(line) } })
    await emit(result, () => console.log(`${result.machine} is connected. Open #general, connect your AI plan with /login, pick a model with /model, then ask it anything.`))
    return true
  }
  if (command === 'kimaki' && sub === 'update') {
    const { updateAgent, updateFromInside } = await import('./agent-update.ts')
    if (flags['download'] !== true && (await updateFromInside(paths))) {
      await emit({ updated: false, started: true }, () => console.log('The agent is being updated in the background. What it works on ends now, and it is back by itself in a few minutes.'))
      return true
    }
    const done = await updateAgent(requireConfig(), paths, { download: flags['download'] === true, whenIdle: flags['when-idle'] === true, log: (line) => { if (!json) console.log(line) } })
    await emit({ updated: done === true, ...(done === 'later' && { later: true }) }, () => console.log(done === 'later' ? 'The agent works. It gets the new versions when it does not.' : !done ? 'The hub\'s own Kimaki and OpenCode are the versions this Vocorum names, or it has none of its own.' : flags['download'] === true ? 'Downloaded. The agent gets them when it is not working.' : 'The agent runs with the new versions.'))
    return true
  }
  if (command === 'kimaki' && sub === 'general') {
    const machine = rest[0]
    if (!machine) throw new Error('usage: kimaki general <machine>   (its Kimaki answers in Home #general)')
    await kimakiGeneralCommand(requireConfig(), machine, json)
    return true
  }
  if (command === 'request' || command === 'requests') {
    await requestCommand(command, sub, rest, flags, json)
    return true
  }
  if (command === 'discord') {
    await discordCommand(sub, rest, flags, json, argv)
    return true
  }
  return false
}

async function kimakiGeneralCommand(config: HubConfig, machine: string, json: boolean) {
  if (!json) console.log('Waiting for Kimaki to make its first channel (the first start installs OpenCode, which can take a few minutes)...')
  const { kimakiGeneral } = await import('./kimaki-general.ts')
  const done = await kimakiGeneral(config, paths, { machine })
  if (json) return console.log(JSON.stringify(done, null, 1))
  {
    console.log(`Its Kimaki answers in Home #general${done.created ? ' (made just now)' : ''}.${done.removed.length ? ' Its own empty channel is gone.' : ''}${done.kept.length ? ' Its own channel has messages, so it is kept.' : ''}`)
    console.log('Ask anything in #general. Connect your AI plan there first: /login, then /model.')
  }
}

const SYSTEMS: Record<string, string> = { darwin: 'Mac', windows: 'Windows', linux: 'Linux' }

// Desktop app installers published with `vocorum apps publish`; the setup page offers them while the code is valid.
async function appInstallers() {
  const { AppReleases } = await import('./app-releases.ts')
  try {
    return new AppReleases(paths.apps).installers().map((i) => ({ platform: i.platform, version: i.version, file: i.file, size: i.size }))
  } catch {
    return []
  }
}

async function printPairing(links: { setup: string | null; app: string; native: string | null }, code: string, minutes: number, forApp = false, here = false) {
  const { qrTerminal } = await import('./qr.ts')
  const lasts = `Code ${code} works once, for ${minutes} minutes.`
  const installers = links.setup ? await appInstallers() : []
  const offer = installers.length ? `The setup page also has the Vocorum app for ${[...new Set(installers.map((i) => SYSTEMS[i.platform.split('-')[0]!] ?? i.platform))].join(', ')} (${installers[0]!.version}), while this code is valid.` : null
  if (here && links.native) {
    console.log(`\nPair the Vocorum app on this computer. ${lasts}\nOpen this link here (with the app installed):\n  ${links.native}`)
    return
  }
  if (forApp && links.native) {
    console.log(`\nPair the Vocorum app. ${lasts}\n`)
    console.log(qrTerminal(links.native))
    console.log(`Scan it with the phone's camera, or open this on the device:\n  ${links.native}`)
    if (offer) console.log(`\nApp not installed yet? ${offer}\n  ${links.setup}`)
    return
  }
  const first = links.setup ?? links.app
  console.log(`\nPair a device. ${lasts}\n`)
  console.log(qrTerminal(first))
  console.log(`Scan it with the device's camera, or open:\n  ${first}`)
  if (links.setup) console.log(`That page shows what to install, then opens Vocorum with the code filled in.${offer ? `\n${offer}` : ''}\n\nAlready set up?   ${links.app}`)
  if (links.native) console.log(`The Vocorum app?  vocorum pair <device> --app (on this computer: --here)`)
  // The hub in WSL: Windows on the same PC cannot reach WSL's private address, only its loopback.
  if (links.native && process.platform === 'linux' && /microsoft/i.test((() => { try { return fs.readFileSync('/proc/version', 'utf8') } catch { return '' } })())) console.log(`The app on this PC's Windows side: vocorum pair windows --here`)
}

// The Discord app his sign-in for the server check uses: this machine's Kimaki app (--kimaki), or
// --client-id with --secret-file (a file only he can read).
async function discordApp(flags: Record<string, string | true>): Promise<{ client_id: string; client_secret: string }> {
  const id = str(flags['client-id'])
  const file = str(flags['secret-file'])
  if (id && file) return { client_id: id, client_secret: fs.readFileSync(file, 'utf8').trim() }
  if (flags['kimaki'] === undefined) throw new Error('Pass --kimaki (this machine\'s Kimaki app) or --client-id ID --secret-file FILE')
  const { createClient } = await import('@libsql/client')
  const db = createClient({ url: `file:${path.join(typeof flags['kimaki'] === 'string' ? flags['kimaki'] : theirKimaki(), 'kimaki.db')}` })
  try {
    const row = (await db.execute("SELECT client_id, client_secret FROM bot_tokens WHERE client_id IS NOT NULL AND client_secret IS NOT NULL ORDER BY (bot_mode = 'self_hosted') DESC, last_used_at DESC LIMIT 1")).rows[0]
    if (!row || typeof row['client_id'] !== 'string' || typeof row['client_secret'] !== 'string') throw new Error('Kimaki has no saved app id and secret')
    return { client_id: row['client_id'], client_secret: row['client_secret'] }
  } finally {
    db.close()
  }
}

async function discordCommand(sub: string | undefined, rest: string[], flags: Record<string, string | true>, json: boolean, argv: string[]) {
  const emit = async (value: unknown, text: () => unknown) => (json ? console.log(JSON.stringify(value, null, 1)) : await text())
  const guilds = rest.length === 0 || rest[0] === 'all' ? ('all' as const) : rest
  if (sub === 'connect') {
    const copy = flags['copy'] === true
    if (copy === (flags['no-copy'] === true)) throw new Error('Also send what you write in Vocorum to Discord? Say --copy or --no-copy.')
    const { connectDiscord, startDiscordJob } = await import('./discord/connect.ts')
    if (flags['detach'] === true) return emit({ detached: true, message: await startDiscordJob(paths, ['connect', copy ? '--copy' : '--no-copy']) }, () => console.log('Running in the background. Follow it in the app, or in discord-connect.log in the hub\'s folder.'))
    const side = await connectDiscord(requireConfig(), paths, { copy, job: flags['job'] === true, log: (line) => { if (!json) console.log(line) } })
    return emit({ servers: side.servers, copy: side.copy }, () => console.log(`${side.bot.name} answers on Discord and in Vocorum now: ${side.servers.map((g) => g.name).join(', ')}. The history follows; see how far it is with: vocorum discord status`))
  }
  if (sub === 'disconnect') {
    const { disconnectDiscord } = await import('./discord/theirs.ts')
    requireConfig()
    const done = await disconnectDiscord(paths, { job: flags['job'] === true })
    return emit({ disconnected: done }, () => console.log(done ? 'Your own Kimaki runs on Discord again. What came over stays here.' : 'Discord is not connected.'))
  }
  if (sub === 'scan') {
    const { scan } = await import('./discord/import.ts')
    const result = await scan(await discordRest(flags), guilds)
    await emit(result, () => {
      console.log(`Bot: ${result.bot.name} (${result.bot.id})`)
      if (result.message_content_intent === false) console.log('PROBLEM: the bot has no Message Content intent, so other people\'s text arrives empty. Turn it on: Discord developer portal, your app, Bot, Privileged Gateway Intents, Message Content.')
      if (result.message_content_intent === null) console.log('Message Content intent: could not check (Discord did not show this bot\'s settings). If other people\'s messages import empty, turn it on in the developer portal, then import again.')
      for (const g of result.guilds) {
        console.log(`\n${g.name} (${g.id}): ${g.channels} channels in ${g.categories} categories, ${g.threads} threads (${g.thread_messages} messages in threads)`)
        if (g.owner_id && !(loadConfig(paths)?.ownerDiscordIds ?? []).includes(g.owner_id)) console.log(`  owner: ${g.owner_id}. If that is you: vocorum config set ownerDiscordIds ${g.owner_id}`)
        if (g.unreadable.length) console.log(`  the bot cannot read ${g.unreadable.length}: ${g.unreadable.slice(0, 10).join(', ')}${g.unreadable.length > 10 ? ', …' : ''}`)
        const c = g.community
        console.log(`  comes across: ${c.voice_channels ? `${c.voice_channels} voice channels (not their text chat), ` : ''}${c.roles} roles, ${c.member_list ? 'the member list with everyone\'s roles' : 'no member list'}, permissions of ${c.channels_with_permissions} channels, ${c.emoji} custom emoji${c.forums ? `, ${c.forums} forums (posts as threads, no tags)` : ''}${c.private_threads ? `, ${c.private_threads} private threads` : ''}, pins and reactions`)
        if (!c.member_list) console.log('  PROBLEM: no member list (and no roles per person, or who is in private threads) without the Server Members intent: Discord developer portal, your app, Bot, Privileged Gateway Intents, Server Members.')
        if (c.stage_channels) console.log(`  stays on Discord: ${c.stage_channels} stage or directory channels`)
      }
      console.log(`\nImport takes about ${result.estimate.import_minutes} minute${result.estimate.import_minutes === 1 ? '' : 's'} plus channel history; deleting its threads from Discord later (purge --threads) about ${result.estimate.purge_hours < 1 ? `${Math.max(1, Math.round(result.estimate.purge_hours * 60))} minutes` : `${result.estimate.purge_hours} hours`}, plus about 2 minutes per 1000 channel messages.`)
      console.log('Next: vocorum discord import <guild id> (or all) --detach')
    })
    return
  }
  if (sub === 'import') {
    const config = requireConfig()
    if (flags['detach'] === true) {
      if (process.env['DISCORD_BOT_TOKEN'] && !flags['token-file'] && !flags['kimaki']) throw new Error('With --detach, pass the token as --token-file (a file only you can read) or use --kimaki, so it never sits in a service definition.')
      const { detach } = await import('./discord/local.ts')
      const message = await detach(paths, 'import', argv)
      await emit({ detached: true, message }, () => console.log(message))
      return
    }
    if (!(config.ownerDiscordIds ?? []).length) console.error('Note: your own Discord user id is not set, so your Discord messages will show under your Discord name, not as you. Set it first with: vocorum config set ownerDiscordIds <your Discord user id> (then restart the hub).')
    const { importDiscord } = await import('./discord/import.ts')
    const report = await importDiscord(await discordRest(flags), config, paths, { guilds, quick: flags['quick'] === true, channels: (str(flags['channels']) ?? '').split(',').filter(Boolean), archive: str(flags['archive']), privateThreads: flags['no-private-threads'] === true ? false : flags['private-threads'] === true ? true : undefined, files: flags['no-files'] !== true, log: json ? () => {} : console.log })
    await emit(report, () => {
      const gaps = Object.values(report.guilds).reduce((n, g) => n + Object.keys(g.gaps).length + g.files_failed, 0)
      console.log(gaps ? `\nSome messages or files did not arrive. Run the same command again; it resumes.` : `\nEverything arrived. Report: ${path.join(paths.root, 'import', 'report.json')}`)
      const admins = Object.values(report.guilds).flatMap((g) => g.community?.admins ?? [])
      const others = [...new Set(admins)].filter((a) => a !== 'you')
      if (others.length) console.log(`\nPeople who are administrators on Discord, and so on the hub once they join: ${others.slice(0, 20).join(', ')}${others.length > 20 ? ', …' : ''}.`)
      if (Object.values(report.guilds).some((g) => g.community?.members)) console.log('Members came across without a way to sign in. For each person who should join: vocorum welcome <their Discord username> (vocorum people list shows them), then send them what it prints.')
      if (report.secrets.length) console.log(`\n${report.secrets.length} secret${report.secrets.length === 1 ? "" : "s"} appeared in Discord messages. Rotate them (vocorum discord report lists them, masked).`)
    })
    return
  }
  if (sub === 'status') {
    const { readJson } = await import('./discord/local.ts')
    const { statusOf } = await import('./discord/purge.ts')
    const imported = readJson<Record<string, unknown> | null>(path.join(paths.root, 'import', 'report.json'), null)
    const purges = statusOf(paths)
    const { jobs } = await import('./discord/local.ts')
    const background = await jobs(paths)
    await emit({ import: imported, purges, jobs: background }, () => {
      for (const j of background) console.log(`${j.name}: ${j.running ? 'running' : 'not running'} (started ${j.started.slice(0, 16)}${j.unit ? `, ${j.unit}` : ''})${j.running ? '' : `. Last line of ${j.log}: ${j.last}`}`)
      if (imported) {
        const report = imported as { finished: string | null; guilds: Record<string, { name: string; complete: number; channels: number; threads: number; messages_created: number; files_copied: number; files_missing: number; gaps: object }> }
        console.log(`Import ${report.finished ? `finished ${report.finished.slice(0, 16)}` : 'running (or stopped; run it again to resume)'}`)
        for (const g of Object.values(report.guilds)) console.log(`  ${g.name}: ${g.complete} of ${g.channels + g.threads} complete, ${g.messages_created} new messages in the last run, ${g.files_copied} files copied, ${g.files_missing} gone on Discord, ${Object.keys(g.gaps).length} with gaps`)
      } else console.log('No import yet.')
      for (const p of purges) console.log(`Purge ${p.plan} (${p.guild}): ${p.deleted} of ${p.planned} deleted, ${p.already_gone ?? 0} were already gone, ${p.failed} failed, ${p.threads_deleted} threads. ${p.finished ? 'Finished' : 'Running or stopped'}.`)
    })
    return
  }
  if (sub === 'purge') {
    const config = requireConfig()
    const { executePlan, loadPlan, makePlan, refuseWhileClosed, summarise } = await import('./discord/purge.ts')
    refuseWhileClosed()
    const planId = str(flags['execute'])
    if (planId) {
      const plan = loadPlan(paths, planId)
      if (flags['detach'] === true) {
        const { detach } = await import('./discord/local.ts')
        const message = await detach(paths, `purge-${planId}`, argv)
        await emit({ detached: true, plan: planId, message }, () => console.log(message))
        return
      }
      const progress = await executePlan(await discordRest(flags), paths, plan, { log: json ? () => {} : console.log })
      await emit(progress, () => console.log(`Deleted ${progress.deleted}, threads ${progress.threads_deleted}, failed ${progress.failed}${progress.failed ? ` (${JSON.stringify(progress.failures_by_code)}). Run the same command again to retry` : ''}. Then: vocorum discord report`))
      return
    }
    const guild = rest[0]
    if (!guild || !/^\d{1,20}$/.test(guild)) throw new Error('usage: discord purge <guild id> [--channels IDS] [--older-than 7d] [--authors me,bot] [--keep ID,...] [--threads] [--kimaki-keep]')
    const plan = await makePlan(await discordRest(flags), config, paths, {
      guild,
      olderThanDays: duration(str(flags['older-than']) ?? '7d') / 86_400_000,
      authors: (str(flags['authors']) ?? 'me,bot').split(','),
      keep: (str(flags['keep']) ?? '').split(',').filter(Boolean),
      threads: flags['threads'] === true,
      kimakiKeep: flags['kimaki-keep'] === true,
      ...(str(flags['channels']) && { channels: str(flags['channels'])!.split(',').filter(Boolean) }),
    })
    const summary = summarise(plan)
    const token = typeof flags['token-file'] === 'string' ? ` --token-file ${flags['token-file']}` : flags['kimaki'] ? ' --kimaki' : ''
    const next = `vocorum discord purge --execute ${plan.id}${token} --detach`
    await emit({ ...summary, next }, () => {
      console.log(`Plan ${plan.id} for ${summary.guild}: delete ${summary.messages} messages in ${summary.channels} channels and threads (${summary.with_secrets} with secrets first), and ${summary.threads_to_delete} threads. About ${summary.estimate_minutes} minute${summary.estimate_minutes === 1 ? "" : "s"}.`)
      if (summary.with_threads_option) console.log(`With --threads, ${summary.with_threads_option.threads} threads nobody else wrote in (${summary.with_threads_option.messages} of these messages) go whole, one request each: about ${summary.with_threads_option.estimate_minutes} minutes. The threads then disappear from Discord too.`)
      const s = summary.not_touched
      console.log(`Not touched: ${s.other_authors} by other people, ${s.recent} too recent, ${s.kept} in kept threads, ${s.not_copied} whose files the hub does not have yet, ${s.not_from_discord} written in the hub.`)
      if (s.not_copied) console.log('Copy those files first: vocorum discord import <guild id>, then plan again.')
      const bots = summary.other_authors.filter((a) => a.bot)
      if (bots.length) console.log(`Left as other people's, but bots or webhooks: ${bots.map((a) => `${a.name} (${a.id}, ${a.messages})`).join(', ')}. To include them: --authors me,bot,${bots.map((a) => a.id).join(',')}`)
      console.log(`Deleting on Discord cannot be undone. When the person has read this, run: ${next}`)
    })
    return
  }
  // Which of his Discord servers the hub does not hold, from his own view (discord-servers.ts).
  if (sub === 'servers') {
    const config = requireConfig()
    const { HubAdmin } = await import('./discord/local.ts')
    const admin = new HubAdmin(config, paths)
    if (flags['app'] !== undefined) {
      const app = await discordApp(flags)
      const set = await admin.call<{ redirect_uri: string }>('POST', '/admin/discord/app', app)
      await emit(set, () => console.log(`Discord app set. In the Discord developer portal, under this app's OAuth2 redirects, add: ${set.redirect_uri}`))
      return
    }
    const inventory = await admin.call<import('./discord-servers.ts').ServerInventory>('GET', '/admin/discord/servers')
    await emit(inventory, () => {
      if (!inventory.app) return console.log('No Discord app is set for the check: vocorum discord servers --app --kimaki')
      if (!inventory.checked_at) console.log('Your server list has not been read yet: Settings, Setup and health, in the app. The hub\'s servers:')
      else console.log(`Your servers, as Discord listed them ${inventory.checked_at.slice(0, 16)}, and the hub's:`)
      for (const g of inventory.servers) {
        const counts = g.channels_discord === null ? '' : `, ${g.channels_hub ?? 0} of ${g.channels_discord} channels and threads${g.gaps ? `, ${g.gaps} with gaps` : ''}${g.files_left ? `, ${g.files_left} files to try again` : ''}`
        const reach = g.state === 'missing' ? (g.reach.length ? `, reached by ${g.reach.map((r) => r.bot.name).join(', ')}` : ', no bot that told the hub its servers is in it') : ''
        console.log(`  ${g.name} (${g.id}): ${g.state}${counts}${reach}`)
      }
    })
    return
  }
  if (sub === 'report') {
    const { writeReport } = await import('./discord/purge.ts')
    const file = writeReport(paths)
    await emit({ report: file }, () => console.log(`${fs.readFileSync(file, 'utf8')}\nWritten to ${file}`))
    return
  }
  throw new Error('usage: discord scan|import|status|purge|report|servers (see vocorum help)')
}

const PERMISSION_NAMES: Record<string, string> = {
  view: 'VIEW_CHANNEL', send: 'SEND_MESSAGES', history: 'READ_MESSAGE_HISTORY', threads: 'SEND_MESSAGES_IN_THREADS', files: 'ATTACH_FILES', react: 'ADD_REACTIONS', commands: 'USE_APPLICATION_COMMANDS', manage: 'MANAGE_CHANNELS', 'manage-messages': 'MANAGE_MESSAGES', 'manage-threads': 'MANAGE_THREADS', pin: 'PIN_MESSAGES',
}

// Where the app opens a request's card (shown inline in a chat message, or in the Inbox).
function requestLink(config: HubConfig, id: string) {
  const l = deviceListener(config)
  return `${l ? `https://${l.names[0]}:${l.port}` : `http://localhost:${config.port}`}/#/requests/${id}`
}

async function requestCommand(command: string, sub: string | undefined, rest: string[], flags: Record<string, string | true>, json: boolean) {
  const config = requireConfig()
  const { HubAdmin, openTwin } = await import('./discord/local.ts')
  const admin = new HubAdmin(config, paths)
  const emit = async (value: unknown, text: () => unknown) => (json ? console.log(JSON.stringify(value, null, 1)) : await text())
  if (command === 'requests') {
    if (sub === 'undo') {
      const id = rest[0]
      if (!id) throw new Error('usage: requests undo <id>')
      const created = await admin.call<{ id: string; summary: string }>('POST', `/admin/requests/${encodeURIComponent(id)}/undo`, { origin: process.env['OPENCODE_SESSION_ID'] ? `agent session ${process.env['OPENCODE_SESSION_ID']}` : 'cli' }, { tries: 1 })
      const link = requestLink(config, created.id)
      await emit({ ...created, link }, () => console.log(`Request ${created.id}: ${created.summary}. It waits for the owner's approval like any other.\nApprove: ${link}`))
      return
    }
    if (sub === 'deny') {
      const id = rest[0]
      if (!id) throw new Error('usage: requests deny <id>')
      await emit(await admin.call('POST', `/admin/requests/${encodeURIComponent(id)}/deny`, {}, { tries: 1 }), () => console.log(`Denied ${id}.`))
      return
    }
    const listed = await admin.call<{ requests: Array<{ id: string; status: string; summary: string; origin: string; created_at: number }> }>('GET', '/admin/requests', undefined, { tries: 1 })
    const requests = listed.requests.map((r) => ({ ...r, ...(r.status === 'pending' && { link: requestLink(config, r.id) }) }))
    await emit(requests, () => {
      for (const r of requests) console.log(`${r.id}\t${r.status}\t${new Date(r.created_at).toISOString().slice(0, 16)}\t${r.summary}\t(from ${r.origin})${r.status === 'pending' ? `\t${requestLink(config, r.id)}` : ''}`)
      if (!requests.length) console.log('No requests.')
    })
    return
  }
  const twin = openTwin(paths)
  const one = async (sql: string, args: string[]) => (await twin.execute({ sql, args })).rows[0]
  try {
    const guildArg = str(flags['guild'])
    const guild = guildArg ? await one('SELECT id, name FROM Guild WHERE id = ? OR name = ?', [guildArg, guildArg]) : await one('SELECT id, name FROM Guild WHERE id = ?', [config.guildId])
    if (!guild) throw new Error(`No server "${guildArg}"`)
    const guildId = String(guild['id'])
    const person = async (name: string) => {
      const row = await one('SELECT id, username FROM User WHERE (username = ? OR id = ?) AND bot = 0', [name.toLowerCase(), name])
      if (!row) throw new Error(`No person "${name}" on the hub`)
      return String(row['id'])
    }
    let input: { method: string; route: string; body: unknown; summary: string }
    if (sub === 'invite') {
      const username = rest[0]
      if (!username) throw new Error('usage: request invite <username> [--guild ID|NAME]')
      input = { method: 'POST', route: `/client/guilds/${guildId}/invites`, body: { username }, summary: `Invite ${username} to ${guild['name']}` }
    } else if (sub === 'remove') {
      const name = rest[0]
      if (!name) throw new Error('usage: request remove <username> [--guild ID|NAME]')
      input = { method: 'DELETE', route: `/client/guilds/${guildId}/members/${await person(name)}`, body: {}, summary: '' }
    } else if (sub === 'role') {
      const [name, ...roleWords] = rest
      const roleName = roleWords.join(' ')
      if (!name || !roleName) throw new Error('usage: request role <username> <role name> [--remove] [--guild ID|NAME]')
      const userId = await person(name)
      const role = await one('SELECT id, name FROM Role WHERE guildId = ? AND lower(name) = lower(?)', [guildId, roleName])
      if (!role) throw new Error(`No role "${roleName}" in ${guild['name']}`)
      const member = await one('SELECT roles FROM GuildMember WHERE guildId = ? AND userId = ?', [guildId, userId])
      if (!member) throw new Error(`${name} is not in ${guild['name']}`)
      const roles = new Set(JSON.parse(String(member['roles'])) as string[])
      if (flags['remove'] === true) roles.delete(String(role['id']))
      else roles.add(String(role['id']))
      input = { method: 'PUT', route: `/client/guilds/${guildId}/members/${userId}/roles`, body: { roles: [...roles] }, summary: `${flags['remove'] === true ? 'Take' : 'Give'} the role ${role['name']} ${flags['remove'] === true ? 'from' : 'to'} ${name} in ${guild['name']}` }
    } else if (sub === 'channel') {
      const [channelArg, target] = rest
      if (!channelArg || !target) throw new Error('usage: request channel <channel name|id> <username|role name> [--allow view,send] [--deny view]')
      const channel = await one('SELECT id, name FROM Channel WHERE guildId = ? AND (id = ? OR name = ?) AND type IN (0, 4, 5, 15)', [guildId, channelArg, channelArg.replace(/^#/, '')])
      if (!channel) throw new Error(`No channel "${channelArg}" in ${guild['name']}`)
      const role = await one('SELECT id FROM Role WHERE guildId = ? AND lower(name) = lower(?)', [guildId, target === 'everyone' ? '@everyone' : target])
      const targetId = role ? String(role['id']) : target === 'everyone' ? guildId : await person(target)
      const { P } = await import('./access.ts')
      const bits = (list: string | undefined) =>
        (list ?? '').split(',').filter(Boolean).reduce((acc, name) => {
          const key = PERMISSION_NAMES[name] ?? name.toUpperCase()
          const bit = (P as Record<string, bigint>)[key]
          if (bit === undefined) throw new Error(`Unknown permission "${name}". Use: ${Object.keys(PERMISSION_NAMES).join(', ')}`)
          return acc | bit
        }, 0n)
      const allow = bits(str(flags['allow']) ?? (flags['deny'] ? '' : 'view,send,history,threads'))
      const deny = bits(str(flags['deny']))
      input = { method: 'PUT', route: `/client/channels/${channel['id']}/permissions/${targetId}`, body: { type: role || target === 'everyone' ? 0 : 1, allow: String(allow), deny: String(deny) }, summary: `#${channel['name']}: ${allow ? `allow ${str(flags['allow']) ?? 'view,send,history,threads'}` : ''}${allow && deny ? ', ' : ''}${deny ? `deny ${str(flags['deny'])}` : ''} for ${target}` }
    } else if (sub === 'raw') {
      const [method, route, body] = rest
      if (!method || !route) throw new Error('usage: request raw <METHOD> <route> [json body]')
      input = { method, route, body: body ? JSON.parse(body) : {}, summary: str(flags['summary']) ?? `${method} ${route}` }
    } else throw new Error('usage: request invite|remove|role|channel|raw ... (see vocorum help)')
    // Never taken from a flag: the card says where a request came from, and an agent must not choose it.
    const origin = process.env['OPENCODE_SESSION_ID'] ? `agent session ${process.env['OPENCODE_SESSION_ID']}` : 'cli'
    const created = await admin.call<{ id: string; summary: string }>('POST', '/admin/requests', { ...input, reason: str(flags['reason']) ?? '', origin }, { tries: 1 })
    const link = requestLink(config, created.id)
    await emit({ ...created, link }, () => console.log(`Request ${created.id}: ${created.summary}\nIt waits for the owner, who approves it with a passkey (24 hours).\nApprove: ${link}`))
  } finally {
    twin.close()
  }
}
