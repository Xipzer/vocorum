// vocorum CLI. State lives in ~/.vocorum (VOCORUM_DIR overrides).
//
//   init [--public-url URL|none] [--tailscale-login LOGIN] [--port N]
//   start
//   bots add <machine> [--guild ID|NAME,...] [--out PATH] [--local]   mint a clientId:secret, print or write the Kimaki env once
//   bots list | bots revoke <machine>
//   bots guilds <machine> <ID|NAME,...>             set which guilds a bot is in (default: the primary one)
//   bots trust <machine> full|semi                  semi: dedicated servers only
//   bots identity <machine> <DISCORD_BOT_ID> <NAME> bind a machine's Discord bot as the owner
//   bots services <machine> <NAME,...>|none         the shared services a semi-trusted machine may use
//   shared whisper <URL>|none                       a speech-to-text server machines use through the hub
//   bots user <machine> <NAME> | --shared           the machine is its own bot user (named), or the shared bot again
//   guilds add <name> | guilds list | guilds rename <ID|NAME> <new name> | guilds primary <ID|NAME> | guilds remove <ID|NAME>
//   people invite <username> [--guild ID|NAME,...] [--tailscale-login LOGIN]   a person with a 24-hour pairing code
//   people set <username> help-in-bar on|off                                  as the person's own switch does
//   people list | people remove <username>                                   (the hub must be running)
//   machines icon <machine> avatar|guild_icon <image file|none>                 a machine's bot avatar or server icon
//   devices add <name> [--ttl 30m]                  one-time pairing code, valid 10 minutes unless --ttl
//   devices list | devices revoke <id|name>
//   dock confirmers | dock confirmer <id>
//   apps publish <dir> | apps list | apps remove <version>   Vocorum app releases the hub serves to its devices
//   apple-key add <AuthKey_….p8> --team <TEAM ID> [--key ID] [--service sandbox|production] | apple-key status | apple-key remove
//                 the owner's key for alerts to a sleeping iPhone or iPad
//   private setup --address IP [--name hub.home.arpa] [--port 17443] [--http-port 17080|off] [--allow CIDR,...]
//                 HTTPS on one private address with the hub's own CA (restart the hub after)
//   private status | private off | private retire-legacy   (stop serving the previous CA's certificate)
//   setup | doctor | guide | pair <device> | config get|set | discord scan|import|status|purge|report
//                 getting started and moving from Discord: see src/onboard-cli.ts (all take --json)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { botEnv, deviceListener, DEVICE_HTTP_PORT, DEVICE_PORT, ensureSecrets, hubPaths, initHub, loadConfig, readSecret, saveConfig, snowflake, type HubConfig } from './config.ts'
import { withOwnGit } from './git.ts'
import { checkMachineGuilds, machineGuilds, machineTrust } from './machine-trust.ts'
import { HubStore, outsideStore } from './store.ts'
import { writeWhole } from './whole-file.ts'

process.env['PATH'] = withOwnGit(process.env['PATH'] ?? '')
// Where this program's own code is kept once read (Node has taken it by now). What it starts would write there too.
delete process.env['NODE_COMPILE_CACHE']
const paths = hubPaths()
const args = process.argv.slice(2)

function flag(name: string): string | undefined {
  const index = args.indexOf(`--${name}`)
  if (index < 0) return undefined
  const value = args[index + 1]
  args.splice(index, 2)
  return value
}
function bool(name: string): boolean {
  const index = args.indexOf(`--${name}`)
  if (index < 0) return false
  args.splice(index, 1)
  return true
}

function requireConfig(): HubConfig {
  const config = loadConfig(paths)
  if (!config) {
    console.error(`No hub at ${paths.root}. Run: vocorum init`)
    process.exit(1)
  }
  return config
}

async function withStore<T>(fn: (store: HubStore) => Promise<T>): Promise<T> {
  const store = outsideStore(paths)
  await store.migrate()
  try {
    return await fn(store)
  } finally {
    store.close()
  }
}

// Tells a running hub to pick up bot and device changes.
async function reload(config: HubConfig) {
  const response = await fetch(`http://127.0.0.1:${config.port}/admin/reload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${readSecret(paths.adminToken)}` },
    signal: AbortSignal.timeout(3000),
  }).catch(() => null)
  console.error(response?.ok ? 'Running hub reloaded.' : 'Hub not running; changes apply on next start.')
}

async function guildList(store: HubStore, config: HubConfig) {
  await store.ensureGuild(config.guildId, config.guildName)
  return store.listGuilds()
}

// "Home,Friends" or ids, to guild ids; every entry must exist.
async function resolveGuilds(store: HubStore, config: HubConfig, list: string) {
  await store.ensureGuild(config.guildId, config.guildName)
  const ids: string[] = []
  for (const entry of list.split(',').map((s) => s.trim()).filter(Boolean)) {
    const guild = await store.findGuild(entry)
    if (!guild) throw new Error(`No guild "${entry}". See: guilds list`)
    ids.push(guild.id)
  }
  if (ids.length === 0) throw new Error('Name at least one guild')
  return ids
}

// Commands that need the running hub (they create Discord-side state in the twin).
async function admin(config: HubConfig, method: string, path: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${config.port}${path}`, {
    method,
    headers: { authorization: `Bearer ${readSecret(paths.adminToken)}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)
  if (!response) throw new Error('The hub is not running. Start it first.')
  const json = (await response.json().catch(() => ({}))) as { error?: string }
  if (!response.ok) throw new Error(json.error ?? `hub answered ${response.status}`)
  return json
}

async function adminBytes(config: HubConfig, path: string, body: Buffer) {
  const response = await fetch(`http://127.0.0.1:${config.port}${path}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${readSecret(paths.adminToken)}`, 'content-type': 'application/octet-stream' },
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)
  if (!response) throw new Error('The hub is not running. Start it first.')
  const json = (await response.json().catch(() => ({}))) as { error?: string }
  if (!response.ok) throw new Error(json.error ?? `hub answered ${response.status}`)
  return json
}

const ago = (ms: number | null) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) : '-')

const HELP = `vocorum: your own hub for people, devices and agents. State lives in ~/.vocorum
(set VOCORUM_DIR to keep it elsewhere).

Get started
  setup                    set up the hub on this machine (safe to run again)
  doctor                   check everything, and say how to fix what is wrong
  guide [words]            for your agent: how to help when you are stuck, or how one thing is done
  pair <device>            a link and QR code that signs a new device in
  restart                  restart the hub
  start                    run the hub in this terminal (a hub set up with --no-service, after a reboot)
  update                   see what is new and install it (--check only looks)
  backup [dir]             a consistent copy of the hub while it runs
  restore <dir>            put a backup back, here or on a new machine
  export <dir>             everything you can read, as plain files (for leaving)
  uninstall                remove the hub's services and command (data kept unless --delete-data)

Move from Discord
  discord connect          one agent on Discord and here, and the history follows
  discord disconnect       your own Kimaki on Discord again, as it was
  discord scan             what is there, and what the bot cannot read (read only)
  discord import           copy servers, channels, threads and files into the hub
  discord status           how far an import or a purge has got
  discord purge            plan, then delete, what you moved off Discord
  discord report           what moved, what was deleted, what Discord still keeps
  discord servers          which of your Discord servers the hub does not hold

Talk
  talk setup               talk to any thread aloud (preview: Linux, Windows and Mac, English; runs on this computer)
  talk status|remove       how it is, or take all of it away again
  voice-notes setup        turn voice notes into text on this computer when no AI plan can (0.8 GB)
  voice-notes remove       take that away again

Bots and machines
  kimaki connect           an agent on this computer in one go, answering in #general
  kimaki setup <machine>   a Kimaki on this machine that lives on the hub
  bots add|list|revoke|guilds|trust|identity|services|user
  shared whisper <URL>|none   speech-to-text machines use through the hub
  machines icon <machine> avatar|guild_icon <image file|none>

People and devices
  invite <name>            bring a friend: a message to send, a 24-hour link, your Tailscale steps
  access <name>            what one person can see and do
  people invite|list|set|remove
  devices add|list|revoke
  dock confirmers|confirmer    which of your devices may confirm for one that cannot
  requests [list]|deny|undo    changes agents asked for, which you approve in the app
  request invite|remove|role|channel|raw
  admin setup|status       a private Admin server where you ask your own agent to run the hub
  projects add|list        a channel for a project folder in the hub's Kimaki

Servers and settings
  guilds add|list|rename|primary|remove
  channels list            every channel, by server
  config get|set
  private setup|status|off|retire-legacy    HTTPS on one private address
  apple-key add|status|remove    alerts to an iPhone or iPad whose app is asleep

Add --help to a command for its options. Setup, doctor, pair, config and discord take --json.`

// Said wherever a computer is added.
const ONLY_YOURS = 'Only for your own computers. The agents of every computer you add can run commands on the others.'
const COMMAND_HELP: Record<string, string> = {
  init: 'vocorum init [--public-url URL|none] [--tailscale-login LOGIN] [--port N]\n\nCreates ~/.vocorum, or updates it. vocorum setup does this and more.',
  start: 'vocorum start\n\nRuns the hub in this terminal. The service does this for you after vocorum setup.',
  bots: `vocorum bots add <machine> [--guild ID|NAME,...] [--out PATH] [--local]
vocorum bots list
vocorum bots revoke <machine>
vocorum bots guilds <machine> <ID|NAME,...>
vocorum bots trust <machine> full|semi
vocorum bots identity <machine> <DISCORD_BOT_ID> <NAME>
vocorum bots services <machine> <NAME,...>|none
vocorum bots user <machine> <NAME> | --shared

add makes a bot login for a machine and prints it once (or writes it to --out).
${ONLY_YOURS}
guilds sets which servers the bot is in (default: Home for full, none for semi).
trust semi removes Home, Admin and shared memberships. Only dedicated servers are allowed.
The machine cannot join servers, set its Discord identity or start services for the hub.
identity assigns a Discord bot to a machine through the running hub.
services: the shared services (vocorum shared) a semi-trusted machine may use; full machines use all.`,
  shared: `vocorum shared whisper <URL>|none

A service on this computer that machines use through the hub with their own login, so they need
no other port: https://<hub>/hub/shared/whisper as KIMAKI_WHISPER_URL, the machine's bot login as
KIMAKI_WHISPER_API_KEY. URL is the server's OpenAI API, like http://127.0.0.1:8000/v1. Only its
models list and transcriptions pass.`,
  people: `vocorum people invite <username> [--guild ID|NAME,...] [--tailscale-login LOGIN] [--again]
vocorum people list
vocorum people set <username> help-in-bar on|off
vocorum people remove <username>

invite makes an account with a pairing code that works for 24 hours. --again brings back somebody you
removed, or whose code ran out. set is the person's own switch in Settings, Appearance: the question
mark in the title bar of their computers. The hub must be running.`,
  devices: `vocorum devices add <name> [--ttl 30m]
vocorum devices list
vocorum devices revoke <id|name>

add makes a single-use pairing code (10 minutes unless --ttl). vocorum pair also prints a QR code.`,
  guilds: 'vocorum guilds add <name>\nvocorum guilds list\nvocorum guilds rename <ID|NAME> <new name>\nvocorum guilds primary <ID|NAME>   make a server the hub holds its home\nvocorum guilds remove <ID|NAME>    remove a server and everything in it (back up first)',
  machines: "vocorum machines icon <machine> avatar|guild_icon <image file|none>\n\nSets a machine's bot picture or its server icon.",
  discord: `vocorum discord connect    one agent on Discord and here, and the history follows
vocorum discord disconnect your own Kimaki on Discord again, as it was
vocorum discord scan       what is there, and what the bot cannot read (read only)
vocorum discord import     copy servers into the hub
vocorum discord status     how far an import or a purge has got
vocorum discord purge      plan, then delete, what you moved off Discord
vocorum discord report     what moved, what was deleted, what Discord still keeps
vocorum discord servers    which of your Discord servers the hub does not hold

Add --help to each for its options, for example: vocorum discord import --help`,
  kimaki: `vocorum kimaki connect [machine] [--no-service]
  Gives this computer an agent: finds Kimaki or installs it in the hub's folder, makes its bot, starts
  it and points it at Home #general. Run it again after a failure: it carries on where it stopped.
vocorum kimaki update
  Brings the Kimaki and OpenCode the hub installed for itself to the versions this Vocorum names. The
  hub does this by itself after an update, when the agent is not working; this does it at once. An
  agent set up with a plain Kimaki from npm goes to the hub's own, which has what the app shows; that
  one stays as it is. One you built yourself, or a newer one, is kept.
vocorum kimaki setup <machine> [--guild ID|NAME,...] [--kimaki PATH] [--lock-port N] [--peer-data-dir DIR] [--no-service] [-- kimaki args]

Runs a Kimaki on this machine that lives on the hub, beside any Kimaki on Discord.`,
  requests: `vocorum requests [list]
vocorum requests deny <id>
vocorum requests undo <id>

Changes agents asked for. You approve them in the app with your passkey; undo files the
reversing change as a new request.`,
  request: `vocorum request invite <username> [--guild ID|NAME] [--reason TEXT]
vocorum request role <username> <role name> [--remove] [--guild ID|NAME]
vocorum request channel <channel name|id> <username|role name> [--allow view,send,...] [--deny view,...]
vocorum request raw <METHOD> <route> [json body]

Asks the owner for a change. Nothing happens until they approve it in the app.`,
  dock: `vocorum dock confirmers
vocorum dock confirmer <id>

confirmer lets one of your signed-in devices confirm Dock acts for a computer that cannot confirm
itself, such as one with Linux. Ids are in vocorum devices list. The mark ends when the device is
signed out, and is in no backup: give it again after a restore.`,
  'apple-key': `vocorum apple-key add <AuthKey_....p8> --team <TEAM ID> [--key ID] [--service sandbox|production]
vocorum apple-key status
vocorum apple-key remove [--service sandbox|production]

Your own key for Apple's push service: alerts then reach an iPhone or iPad whose app is asleep.
add copies the file you downloaded from Apple into the hub's folder, where only the hub reads it, and
the running hub uses it at once; delete the download after. The key id is read from the file's name.
sandbox (the default) is for an app installed from this project, production for TestFlight or the
App Store. The key is in no backup: add it again after a restore.`,
  private: `vocorum private setup --address IP [--name hub.home.arpa] [--port 17443] [--http-port 17080|off] [--allow CIDR,...]
vocorum private status
vocorum private off
vocorum private retire-legacy

setup serves HTTPS on one private address with the hub's own certificate (restart the hub after).
retire-legacy stops serving the previous certificate after a change of names.`,
}

async function main() {
  const { onboardCommand } = await import('./onboard-cli.ts')
  if (await onboardCommand(args)) return
  // --help never runs a command: the command's own options, else the overview.
  if (args.includes('--help') || args.includes('-h') || args[0] === 'help') {
    const topic = args[0] === 'help' ? args[1] : args[0]
    console.log((topic && COMMAND_HELP[topic]) || HELP)
    return
  }
  const publicUrl = flag('public-url')
  const tailscaleLogin = flag('tailscale-login')
  const port = flag('port')
  const envFile = flag('out')
  const local = bool('local')
  const address = flag('address')
  const listenName = flag('name')
  const httpPort = flag('http-port')
  const allow = flag('allow')
  const guildFlag = flag('guild')
  const ttl = flag('ttl')
  const personLogin = tailscaleLogin
  const team = flag('team')
  const keyId = flag('key')
  const service = flag('service') ?? 'sandbox'
  const [command, sub, name] = args

  switch (`${command ?? ''} ${sub ?? ''}`.trim()) {
    case 'init':
    case `init ${sub}`: {
      const config = initHub(paths, {
        ...(publicUrl !== undefined && { publicUrl: publicUrl === 'none' ? null : publicUrl }),
        ...(tailscaleLogin !== undefined && { tailscaleLogin: tailscaleLogin === 'none' ? null : tailscaleLogin }),
        ...(port !== undefined && { port: Number(port) }),
      })
      console.log(`Hub at ${paths.root}`)
      console.log(`  guild ${config.guildName} (${config.guildId}), port ${config.port}`)
      console.log(`  public URL: ${config.publicUrl ?? 'none (loopback only)'}`)
      console.log(`  Tailscale login: ${config.tailscaleLogin ?? 'not set: every human request is rejected'}`)
      return
    }
    case 'start': {
      // Before anything that can fail: ports held for a hub that does not start would leave everybody waiting.
      ;(await import('./open-door.ts')).takeDoors()
      // Beside everything that follows, on other threads.
      ;(await import('discord-digital-twin/src/query-compiler')).queryCompiler().catch(() => {})
      const { foreignData, portTaken, quietEnvironment, rehearsal } = await import('./rehearsal.ts')
      if (rehearsal()) {
        quietEnvironment(paths.root)
        await (await import('./update-trust.ts')).provesItself()
      }
      const { install, source } = await import('./updates.ts')
      const version = path.resolve(import.meta.dirname, '..')
      const owner = source(version).dataOf?.(version)
      const refused = foreignData(owner, paths.root)
      if (refused) throw new Error(refused)
      // Before anything is read that a computer which stopped without a word may have left broken.
      const { mend, putBack } = await import('./last-good.ts'), back = mend(paths)
      if (back.length) console.error(`vocorum: ${putBack(back)}`)
      const config = requireConfig()
      ensureSecrets(paths)
      const taken = portTaken(owner || path.join(os.homedir(), '.vocorum'), paths.root, config.port)
      if (taken) throw new Error(taken)
      // The folder is this start's before an update's databases are copied or put back in it.
      const { holdFolder } = await import('./folder-owner.ts')
      holdFolder(paths)
      // Before anything that can fail: what the last hub left is off the disk whatever becomes of this start.
      const left = (await import('./carried.ts')).pickUp(paths)
      const { undoCut, undone } = await import('./update-cut.ts')
      const cut = await undoCut(paths, version, install).catch((error: Error) => console.error(`vocorum: the update that was cut off is not undone: ${error.message}`))
      if (cut) console.log(`vocorum: ${undone(cut)}`)
      if (cut?.again) {
        const { backgroundPid, restartApart } = await import('./setup.ts')
        if (backgroundPid(paths) !== null) await restartApart(paths)
        process.exit(1)
      }
      // What an update left for this start: copy the databases before a new version opens them,
      // or put them back after one failed. When that cannot be done whole, the hub does not start.
      const { beforeStart, leaveHelper } = await import('./update-stage.ts')
      await leaveHelper(paths).catch((error: Error) => console.error(`vocorum: ${error.message}`))
      for (const line of await beforeStart(paths)) console.log(`vocorum: ${line}`)
      const { Hub } = await import('./hub.ts')
      const hub = new Hub({ paths, config, left })
      // A bug in one request must not take every bot and device down with it.
      process.on('uncaughtException', (error) => console.error('[vocorum] uncaught', error))
      process.on('unhandledRejection', (error) => console.error('[vocorum] unhandled rejection', error))
      // The disk refused what the hub wrote (log-sync.ts): what is there is found out by starting
      // again. Every service manager does that after an exit like this one; a hub run in the
      // background has none, and is restarted by a process of its own.
      const { onRefused } = await import('discord-digital-twin/src/log-sync')
      const { backgroundPid, restartApart } = await import('./setup.ts')
      onRefused(() => {
        console.error('vocorum: starting again, because the disk refused what was written')
        if (backgroundPid(paths) !== null) return void restartApart(paths)
        // Long enough for the answers that say it is not saved to leave.
        setTimeout(() => process.exit(1), 500)
      })
      await hub.start()
      ;(await import('./first-start.ts')).renewNotes(paths)
      console.log(`vocorum listening on ${hub.localUrl} (loopback only)`)
      let stopping = false
      const stop = async () => {
        if (stopping) return
        stopping = true
        // Never hang a restart: whatever has not closed after 5s is cut.
        setTimeout(() => {
          console.error('vocorum: stop took over 5s, exiting anyway')
          process.exit(0)
        }, 5000).unref()
        const started = performance.now()
        await hub.stop()
        console.log(`vocorum stopped in ${Math.round(performance.now() - started)} ms`)
        process.exit(0)
      }
      process.on('SIGINT', stop)
      process.on('SIGTERM', stop)
      return
    }
    case 'bots add': {
      const config = requireConfig()
      if (!name) throw new Error('usage: bots add <machine> [--guild ID|NAME,...] [--out PATH] [--local]')
      const bot = await withStore(async (store) => {
        const guildIds = guildFlag ? await resolveGuilds(store, config, guildFlag) : []
        return store.addBot(name, guildIds.length ? guildIds : undefined)
      })
      const env = botEnv(config, bot, { local })
      if (envFile) {
        writeWhole(envFile, `${env}\n`)
        console.error(`Wrote the Kimaki env for "${name}" to ${envFile} (0600). It is not shown again.`)
      } else {
        console.error(`Kimaki env for "${name}". Shown once; store it as a 0600 env file on that machine:\n`)
        console.log(env)
      }
      if (machineTrust(config, name) === 'full') console.error(`\n${ONLY_YOURS}\nA friend's computer gets a server of its own: vocorum bots trust ${name} semi, and then vocorum bots guilds ${name} <that server>.`)
      await reload(config)
      return
    }
    case 'bots list': {
      const config = requireConfig()
      const { bots, guilds, memberships, users } = await withStore(async (store) => ({ bots: await store.listBots(), guilds: await guildList(store, config), memberships: await store.botGuilds(), users: await store.botUsers() }))
      const guildName = (id: string) => guilds.find((g) => g.id === id)?.name ?? id
      for (const bot of bots) {
        const ids = machineGuilds(config, memberships, bot.machine, new Set(guilds.map((g) => g.id)))
        const services = Object.entries(config.semiServices ?? {}).find(([m]) => m.toLowerCase() === bot.machine.toLowerCase())?.[1] ?? []
        const trust = machineTrust(config, bot.machine) === 'semi' ? `\tsemi-trusted${services.length ? ` (uses ${services.join(', ')})` : ''}` : ''
        console.log(`${bot.machine}\tclient ${bot.clientId.slice(0, 8)}…\tcreated ${ago(bot.createdAt)}\t${bot.revokedAt ? `revoked ${ago(bot.revokedAt)}` : 'active'}${trust}\tin ${ids.length ? ids.map(guildName).join(', ') : 'no server'}${users.has(bot.machine) ? `\tas "${users.get(bot.machine)!.name}"` : ''}`)
      }
      if (bots.length === 0) console.log('No bots.')
      return
    }
    case 'bots revoke': {
      const config = requireConfig()
      if (!name) throw new Error('usage: bots revoke <machine>')
      const revoked = await withStore((store) => store.revokeBot(name))
      console.log(revoked ? `Revoked bot "${name}".` : `No active bot "${name}".`)
      await reload(config)
      return
    }
    case 'bots identity': {
      const config = requireConfig()
      const display = args.slice(4).join(' ').trim()
      if (!name || !args[3] || !display) throw new Error('usage: bots identity <machine> <DISCORD_BOT_ID> <NAME>')
      await admin(config, 'POST', `/admin/mirror/machine-bots/${encodeURIComponent(name)}`, { discord_user_id: args[3], name: display })
      console.log(`Discord bot set for "${name}".`)
      return
    }
    case 'bots trust': {
      const config = requireConfig()
      const level = args[3]
      if (!name || (level !== 'full' && level !== 'semi')) throw new Error('usage: bots trust <machine> full|semi')
      const others = (config.semiTrusted ?? []).filter((m) => m.toLowerCase() !== name.toLowerCase())
      config.semiTrusted = level === 'semi' ? [...others, name.toLowerCase()] : others
      await withStore(async (store) => {
        const known = new Set((await guildList(store, config)).map((g) => g.id))
        saveConfig(paths, config)
        if (level === 'full') return console.log(`"${name}" is fully trusted.`)
        const removed = await store.pruneBotGuilds(config, known)
        const kept = machineGuilds(config, await store.botGuilds(), name, known)
        console.log(`"${name}" is semi-trusted: ${kept.length ? `${kept.length} dedicated server(s)` : 'no server'}. Removed ${removed} unsafe membership(s).`)
      })
      await reload(config)
      return
    }
    case 'bots services': {
      const config = requireConfig()
      const list = args[3]
      if (!name || !list) throw new Error('usage: bots services <machine> <NAME,...>|none')
      const names = list === 'none' ? [] : list.split(',').map((n) => n.trim()).filter(Boolean)
      const unknown = names.filter((n) => !config.sharedServices || !Object.hasOwn(config.sharedServices, n))
      if (unknown.length) throw new Error(`No shared service called ${unknown.join(', ')} (vocorum shared)`)
      const others = Object.fromEntries(Object.entries(config.semiServices ?? {}).filter(([m]) => m.toLowerCase() !== name.toLowerCase()))
      config.semiServices = names.length ? { ...others, [name.toLowerCase()]: names } : others
      saveConfig(paths, config)
      console.log(names.length ? `"${name}" may use: ${names.join(', ')} (when semi-trusted; full machines use all).` : `"${name}" uses no shared service when semi-trusted.`)
      await reload(config)
      return
    }
    case 'shared whisper': {
      const config = requireConfig()
      if (!name) throw new Error('usage: shared whisper <URL>|none')
      const others = Object.fromEntries(Object.entries(config.sharedServices ?? {}).filter(([n]) => n !== 'whisper'))
      if (name !== 'none' && !/^https?:\/\/[^\s]+$/.test(name)) throw new Error('URL: the server\'s OpenAI API, like http://127.0.0.1:8000/v1')
      config.sharedServices = name === 'none' ? others : { ...others, whisper: { kind: 'whisper', url: name } }
      saveConfig(paths, config)
      console.log(name === 'none' ? 'No shared whisper service.' : `Machines transcribe through the hub: /hub/shared/whisper -> ${name}`)
      await reload(config)
      return
    }
    case 'bots guilds': {
      const config = requireConfig()
      const list = args.slice(3).join(' ')
      if (!name || !list) throw new Error('usage: bots guilds <machine> <ID|NAME,...>')
      await withStore(async (store) => {
        if (!(await store.listBots()).some((b) => b.machine === name && !b.revokedAt)) throw new Error(`No active bot "${name}".`)
        await store.setBotGuilds(name, await resolveGuilds(store, config, list))
      })
      console.log(`Bot "${name}" is now in: ${list}`)
      await reload(config)
      return
    }
    case 'bots user': {
      const config = requireConfig()
      const rest = args.slice(3)
      const shared = rest.includes('--shared')
      const display = rest.filter((a) => a !== '--shared').join(' ').trim()
      if (!name || shared === Boolean(display)) throw new Error('usage: bots user <machine> <NAME> | --shared')
      if (display.length > 32) throw new Error('NAME is at most 32 characters')
      await withStore(async (store) => {
        if (!(await store.listBots()).some((b) => b.machine === name && !b.revokedAt)) throw new Error(`No active bot "${name}".`)
        await store.setBotUser(name, shared ? null : display, snowflake)
      })
      console.log(shared ? `Bot "${name}" is the shared bot again.` : `Bot "${name}" is its own bot user, "${display}". Its token is unchanged; it reconnects as that user.`)
      await reload(config)
      return
    }
    case 'guilds add': {
      const config = requireConfig()
      const guildName = args.slice(2).join(' ')
      if (!guildName) throw new Error('usage: guilds add <name>')
      const guild = await withStore(async (store) => {
        await store.ensureGuild(config.guildId, config.guildName)
        return store.addGuild(guildName)
      })
      console.log(`Added guild "${guild.name}" (${guild.id}). Add bots with: bots guilds <machine> <guilds>`)
      await reload(config)
      return
    }
    case 'guilds list': {
      const config = requireConfig()
      const guilds = await withStore((store) => guildList(store, config))
      for (const guild of guilds) console.log(`${guild.id}\t${guild.name}${guild.id === config.guildId ? '\t(primary)' : ''}`)
      return
    }
    case 'guilds primary': {
      const config = requireConfig()
      if (!name) throw new Error('usage: guilds primary <ID|NAME>')
      const { choosePrimary } = await import('./home-server.ts')
      const chosen = await withStore(async (store) => {
        const home = choosePrimary(await guildList(store, config), config, args.slice(2).join(' '))
        checkMachineGuilds(config, await store.botGuilds(), null, [home.guildId])
        return home
      })
      initHub(paths, chosen)
      if (config.semiTrusted?.length) await reload(config)
      console.log(`"${chosen.guildName}" is the home server. Restart the hub to apply: vocorum restart`)
      return
    }
    case 'guilds remove': {
      const config = requireConfig()
      const sure = args.includes('--yes')
      const key = args.slice(2).filter((a) => a !== '--yes').join(' ')
      if (!key) throw new Error('usage: guilds remove <ID|NAME> [--yes] (back up first: vocorum backup)')
      const { pickServer } = await import('./home-server.ts')
      const guild = await withStore(async (store) => pickServer(await guildList(store, config), key))
      const will = (await admin(config, 'GET', `/admin/guilds/${guild.id}`)) as { channels: number; messages: number }
      if (!sure) {
        console.log(`"${guild.name}" (${guild.id}): ${will.channels} channels and threads, ${will.messages} messages. Removing it cannot be undone; its stored files stay on disk.`)
        console.log(`To remove it: vocorum guilds remove ${guild.id} --yes`)
        return
      }
      const removed = (await admin(config, 'DELETE', `/admin/guilds/${guild.id}`)) as { channels: number; messages: number }
      console.log(`Removed "${guild.name}" (${guild.id}): ${removed.channels} channels and threads, ${removed.messages} messages. Its stored files stay on disk.`)
      return
    }
    case 'guilds rename': {
      const config = requireConfig()
      const newName = args.slice(3).join(' ')
      if (!name || !newName) throw new Error('usage: guilds rename <ID|NAME> <new name>')
      await withStore(async (store) => {
        await store.ensureGuild(config.guildId, config.guildName)
        const guild = await store.findGuild(name)
        if (!guild) throw new Error(`No guild "${name}".`)
        await store.renameGuild(guild.id, newName)
      })
      console.log(`Renamed to "${newName}".`)
      await reload(config)
      return
    }
    case 'people invite': {
      const config = requireConfig()
      if (!name) throw new Error('usage: people invite <username> [--guild ID|NAME,...] [--tailscale-login LOGIN] [--again]')
      const guilds = guildFlag ? await withStore((store) => resolveGuilds(store, config, guildFlag)) : []
      const invite = (await admin(config, 'POST', '/admin/people', { username: name, guilds, tailscale_login: personLogin, again: bool('again') })) as { user: { username: string; id: string }; code: string }
      console.log(`Invited ${invite.user.username} (${invite.user.id}). Pairing code for their first device (single use, 24 hours): ${invite.code}`)
      const listener = config.privateListener
      if (listener) console.log(`They open https://${listener.names[0]}:${listener.port} (after installing the profile from http://${listener.address}:${listener.httpPort ?? DEVICE_HTTP_PORT}), choose "Pair this device" and create a passkey.`)
      if (!personLogin) console.log('No Tailscale login set: they can only connect from a network the private listener allows without Tailscale.')
      return
    }
    case 'people list': {
      const config = requireConfig()
      const { people } = (await admin(config, 'GET', '/admin/people')) as { people: Array<{ username: string; owner: boolean; guilds: string[]; devices: string[]; tailscale_login: string | null }> }
      for (const p of people) console.log(`${p.username}${p.owner ? ' (owner)' : ''}\tin ${p.guilds.join(', ') || 'no guild'}\tdevices: ${p.devices.join(', ') || 'none'}\tTailscale: ${p.tailscale_login ?? '-'}`)
      return
    }
    case 'people set': {
      const config = requireConfig(), [setting, value] = args.slice(3)
      if (!name || setting !== 'help-in-bar' || (value !== 'on' && value !== 'off')) throw new Error('usage: people set <username> help-in-bar on|off')
      const now = (await admin(config, 'POST', `/admin/people/${encodeURIComponent(name)}/settings`, { help_in_bar: value === 'on' })) as { username: string; help_in_bar: boolean }
      console.log(`${now.username}: Help in the top bar is ${now.help_in_bar ? 'on' : 'off'}, on all their computers.`)
      return
    }
    case 'people remove': {
      const config = requireConfig()
      if (!name) throw new Error('usage: people remove <username>')
      await admin(config, 'DELETE', `/admin/people/${encodeURIComponent(name)}`)
      console.log(`Removed ${name}: devices signed out and out of every guild. Their messages stay.`)
      return
    }
    case 'machines icon': {
      const config = requireConfig()
      const [kind, file] = args.slice(3)
      if (!name || !kind || !file) throw new Error('usage: machines icon <machine> avatar|guild_icon <image file|none>')
      const path = `/admin/machine-icons/${encodeURIComponent(name)}/${encodeURIComponent(kind)}`
      const result = file === 'none' ? await admin(config, 'DELETE', path) : await adminBytes(config, path, fs.readFileSync(file))
      console.log(JSON.stringify(result))
      return
    }
    case 'apps publish': {
      if (!name) throw new Error('usage: apps publish <dir with release.json, installers and .sig files>')
      const { AppReleases } = await import('./app-releases.ts')
      const result = new AppReleases(paths.apps).publish(name)
      console.log(`Published Vocorum ${result.version} (${result.files} files). Signed-in apps see it on their next update check.`)
      return
    }
    case 'apps list': {
      const { AppReleases } = await import('./app-releases.ts')
      const releases = new AppReleases(paths.apps).list()
      for (const r of releases) console.log(`${r.version}\t${r.pub_date}\t${Object.keys(r.files).join(', ')}`)
      if (releases.length === 0) console.log('No app releases.')
      return
    }
    case 'apps remove': {
      if (!name) throw new Error('usage: apps remove <version>')
      const { AppReleases } = await import('./app-releases.ts')
      console.log(new AppReleases(paths.apps).remove(name) ? `Removed ${name}.` : `No release ${name}.`)
      return
    }
    case 'devices add': {
      const config = requireConfig()
      if (!name) throw new Error('usage: devices add <name> [--ttl 30m]')
      const { duration } = await import('./onboard-cli.ts')
      const ttlMs = ttl ? duration(ttl) : 10 * 60_000
      if (ttlMs > 24 * 3_600_000) throw new Error('A pairing code lives at most 24 hours')
      const code = await withStore((store) => store.createPairing(name, { ttlMs }))
      console.log(`Pairing code for "${name}" (single use, ${Math.round(ttlMs / 60_000)} minutes): ${code}`)
      const listener = config.privateListener
      if (listener) {
        if (listener.httpPort !== null) console.log(`New device: open http://${listener.address.includes(':') ? `[${listener.address}]` : listener.address}:${listener.httpPort} first to install the hub's certificate profile.`)
        console.log(`Then open https://${listener.names[0]}:${listener.port}, choose "Pair this device" and create a passkey.`)
        const { appPairLink } = await import('./private-listener.ts')
        const { caFiles } = await import('./ca.ts')
        const link = appPairLink(listener, caFiles(paths.ca).caCert, code)
        if (link) {
          const { qrTerminal } = await import('./qr.ts')
          console.log(`Vocorum app: scan this or open ${link}`)
          console.log(qrTerminal(link))
        }
      } else {
        console.log(`Open ${config.publicUrl ?? `http://localhost:${config.port}`} on the device, choose "Pair this device" and create a passkey.`)
      }
      return
    }
    case 'apple-key add': {
      requireConfig()
      if (!name || !team || (service !== 'sandbox' && service !== 'production')) throw new Error('usage: apple-key add <AuthKey_....p8> --team <TEAM ID> [--key ID] [--service sandbox|production]')
      const { keepAppleKey } = await import('./apple-push.ts')
      keepAppleKey(paths.applePush, service, name, { id: keyId, team })
      console.log(`Apple's ${service} key is in the hub's folder. Delete the file you downloaded.`)
      return
    }
    case 'apple-key status': {
      requireConfig()
      const { ApplePush } = await import('./apple-push.ts')
      const apple = new ApplePush(paths.applePush)
      for (const which of ['sandbox', 'production'] as const) console.log(`${which}\t${{ none: 'not set', ready: 'set', 'open to others': 'set, but others on this computer can read it: not used', unreadable: 'set, but not a key the hub can use', refused: 'refused by Apple' }[apple.state(which)]}`)
      return
    }
    case 'apple-key remove': {
      requireConfig()
      if (service !== 'sandbox' && service !== 'production') throw new Error('usage: apple-key remove [--service sandbox|production]')
      const { dropAppleKey } = await import('./apple-push.ts')
      dropAppleKey(paths.applePush, service)
      console.log(`Apple's ${service} key is removed from the hub's folder.`)
      return
    }
    case 'private setup': {
      const config = requireConfig()
      if (!address) throw new Error('usage: private setup --address IP [--name hub.home.arpa] [--port 17443] [--http-port 17080|off] [--allow CIDR,...]')
      const { PrivateListener, assertSpecificAddress } = await import('./private-listener.ts')
      assertSpecificAddress(address)
      // Names and allow list carry over from a listener for devices only: the loopback one for the
      // app on this computer (localhost, 127.0.0.1 alone) would make this one no device can reach.
      const before = deviceListener(config)
      const privateListener = {
        address,
        port: port ? Number(port) : (config.privateListener?.port ?? DEVICE_PORT),
        httpPort: httpPort === 'off' ? null : httpPort ? Number(httpPort) : (config.privateListener?.httpPort ?? DEVICE_HTTP_PORT),
        names: listenName ? listenName.split(',') : (before?.names ?? ['hub.home.arpa']),
        // Default: the tailnet range (and the address's own /32 for other private networks).
        allowedCidrs: allow ? allow.split(',') : (before?.allowedCidrs ?? ['100.64.0.0/10', 'fd7a:115c:a1e0::/48']),
      }
      const listener = new PrivateListener(privateListener, paths.ca, { attach: () => {}, tailscaleLogins: () => new Map() })
      const ca = await listener.prepare({ reissueBroad: true })
      if (ca.rotated) console.log(`New CA for ${privateListener.names.join(', ')}. The previous certificate keeps serving its old names and connections by address, so current devices keep working. New names need the new profile; once every device has it, run: vocorum private retire-legacy`)
      else if (ca.reissued) console.log(`The old CA could sign any name under ${ca.broad.join(', ')}: replaced it with one limited to ${privateListener.names.join(', ')}. Remove the old Vocorum profile from every device and install the new one.`)
      const { fingerprint } = await import('./ca.ts')
      initHub(paths, { privateListener })
      console.log(`Private listener: https://${privateListener.names[0]}:${privateListener.port} on ${address} (only from ${privateListener.allowedCidrs.join(', ')})`)
      console.log(`CA fingerprint (SHA-256): ${fingerprint(listener.files.caCert)}`)
      console.log('Restart the hub to apply.')
      return
    }
    case 'private status': {
      const config = requireConfig()
      const listener = config.privateListener
      if (!listener) return console.log('Private listener: off (loopback only).')
      const { caFiles, fingerprint, hasLegacy } = await import('./ca.ts')
      const files = caFiles(paths.ca)
      if (hasLegacy(files)) console.log(`Previous CA still served for its old names and for connections by address (fingerprint ${fingerprint(files.legacy.caCert)}). Once every device has the new CA: vocorum private retire-legacy`)
      console.log(`Private listener: https://${listener.names[0]}:${listener.port} on ${listener.address}, enrolment ${listener.httpPort === null ? 'off' : `http port ${listener.httpPort}`}`)
      console.log(`Allowed networks: ${listener.allowedCidrs.join(', ')}`)
      if (fs.existsSync(files.caCert)) console.log(`CA fingerprint (SHA-256): ${fingerprint(files.caCert)}`)
      return
    }
    case 'private retire-legacy': {
      const { caFiles, hasLegacy } = await import('./ca.ts')
      const files = caFiles(paths.ca)
      if (!hasLegacy(files)) return console.log('No previous CA in use.')
      await fs.promises.rename(files.legacy.dir, `${files.legacy.dir}.retired-${new Date().toISOString().replace(/[:.]/g, '-')}`)
      console.log('The previous CA is no longer served. Restart the hub to apply; devices that only trust it must install the new profile.')
      return
    }
    case 'private off': {
      // Without the listener, only localhost reaches the hub: unless it is open there, nobody could get in.
      const config = requireConfig(), was = deviceListener(config)
      if (config.localAccess !== 'open') throw new Error('Nothing changed: without the private listener no browser could reach this hub. Open it on this computer first: vocorum config set localAccess open')
      initHub(paths, { privateListener: null })
      console.log('Private listener off. Restart the hub to apply. The CA stays in place for a later setup.')
      // Its devices look for it where it was, and a new listener would take the ports of a new hub.
      if (was) console.log(`To turn it on again as it was: vocorum private setup --address ${was.address} --name ${was.names.join(',')} --port ${was.port} --http-port ${was.httpPort ?? 'off'} --allow ${was.allowedCidrs.join(',')}`)
      return
    }
    case 'devices list': {
      const devices = await withStore((store) => store.listDevices())
      for (const device of devices) console.log(`${device.id}\t${device.name}\tcreated ${ago(device.createdAt)}\tlast seen ${ago(device.lastSeenAt)}\t${device.revokedAt ? `revoked ${ago(device.revokedAt)}` : 'active'}`)
      if (devices.length === 0) console.log('No devices.')
      return
    }
    case 'devices revoke': {
      const config = requireConfig()
      if (!name) throw new Error('usage: devices revoke <id|name>')
      const ids = await withStore((store) => store.revokeDevice(name))
      console.log(ids.length ? `Revoked ${ids.length === 1 ? "1 device" : `${ids.length} devices`}; signed out.` : `No active device "${name}".`)
      await reload(config)
      return
    }
    // Which devices may confirm a Dock act for a computer that cannot (dock-confirm.ts). By hand, by id: a name can lie.
    case 'dock confirmers':
    case 'dock confirmer': {
      const config = requireConfig()
      const file = path.join(paths.root, 'dock.db')
      if (!fs.existsSync(file)) throw new Error('Dock is off on this hub.')
      const devices = (await withStore((store) => store.listDevices())).filter((d) => !d.revokedAt)
      const { DockStore } = await import('./dock.ts')
      const { confirmers, markConfirmer } = await import('./dock-confirm.ts')
      const { outsideWriter } = await import('./switch-fence.ts')
      // As outsideStore: not into a copy that an update's switch may throw away.
      const release = outsideWriter(paths)
      try {
        const dock = await DockStore.open(file)
        try {
          if (sub === 'confirmer') {
            const device = devices.find((d) => d.id === name)
            if (!device || (device.userId !== null && device.userId !== config.ownerUserId)) throw new Error('usage: dock confirmer <id>, one of your own signed-in devices. See: devices list')
            if (!(await withStore((store) => store.canConfirm(device.id)))) throw new Error(`"${device.name}" has no passkey, Touch ID, Face ID or Windows Hello to confirm with.`)
            await markConfirmer(dock, device.id, null)
          }
          const marked = await confirmers(dock)
          for (const m of marked) console.log(`${m.device}\t${devices.find((d) => d.id === m.device)?.name ?? 'signed out'}\tsince ${ago(m.at)}`)
          if (marked.length === 0) console.log('No device may confirm for others.')
        } finally {
          dock.close()
        }
      } finally {
        release()
      }
      return
    }
    default:
      if (command) console.error(`Unknown command: ${args.join(' ')}\n`)
      // Typed alone by who does not know any more where it was.
      const hub = command ? null : loadConfig(paths)
      if (hub?.localAccess === 'open') console.log(`Open Vocorum in a browser on this computer: http://localhost:${hub.port}\n`)
      console.log(HELP)
      process.exit(command ? 1 : 0)
  }
}

// The built program is one file, and Talk's hearing starts that file anew as a program of its own (talk/hearing.ts).
if (process.argv[2] === 'talk-hearing' && process.send) await import('./talk/hearing.ts')
else main().catch((error: Error) => {
  console.error(error.message)
  process.exit(1)
})
