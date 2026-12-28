// "Move from Discord" (Settings, Setup and health; `vocorum discord connect`): the Kimaki that talks to
// Discord on the hub's computer and the hub's own work together, so one agent answers in both places.
//
//   ~/.kimaki, started the person's way  ─▶ stopped, how it was started written down (was)
//   the machine's bot                    ─▶ put into the Discord servers
//   the same folder, the hub's Kimaki    ─▶ kimaki-discord service ──names──▶ kimaki-data
//   the hub's agent                      ─▶ started again          ──names──▶ ~/.kimaki
//   history (import.ts)                  ─▶ after both are online, so nothing falls between
//
// The bot, its channels, threads and routines stay the person's: only the program that runs them is another,
// since a Kimaki as its makers publish it does not know a second one. `disconnect` starts that one again as it
// was and deletes nothing. discord-side.json says what was done; each step may run twice, and one that fails
// goes back to how it was.

import fs from 'node:fs'
import path from 'node:path'
import { HttpError } from '../auth.ts'
import { initHub, loadConfig, TRUSTED, type HubConfig, type HubPaths } from '../config.ts'
import { keptCommand, kimakiService } from '../kimaki-setup.ts'
import { agentCommand, readEnv, serviceManager } from '../platform.ts'
import { takeChoices } from './choices.ts'
import { detach, HubAdmin, jobs, readJson } from './local.ts'
import { kimakiLogin } from './login.ts'
import { dropOwnServer } from './one-computer.ts'
import { restOf } from './rest.ts'
import { discordPeer, going, readSide, type DiscordSide } from './side.ts'
import { keyNames, terminalKeys } from './terminal-keys.ts'
import { ableAgent, agentHere, ANSWERS_ALONE, certificate, commandOf, helpOf, isSettled, mayMove, move, ownData, portOf, running, settingsFile, STARTED_AGAIN, startDiscordSide, stopDiscordSide, switchOver } from './theirs.ts'

export const JOB = 'discord-connect'
const REPO = path.resolve(import.meta.dirname, import.meta.dirname.endsWith('dist') ? '..' : '../..')

// --- what is there

/** Whether the two are together already in a way of the person's own, which is his to change. */
export async function togetherByHand(paths: HubPaths, dataDir: string): Promise<boolean> {
  const names = (command: string[] | null) => { const at = command?.indexOf('--peer-data-dir') ?? -1; return at < 0 ? [] : command![at + 1]!.split(',').map((dir) => path.resolve(dir)) }
  if (names(await agentCommand({ name: await kimakiService(paths), pid: path.join(paths.root, 'kimaki.pid') })).includes(path.resolve(dataDir))) return true
  const at = await running(portOf(dataDir), dataDir).catch(() => null)
  return at !== null && names((await commandOf(at.pid)).command).length > 0
}

/** Once the person's devices come in, the hub names its files by another address: started again, it can read them. */
export async function trustNow(paths: HubPaths) {
  if (!discordPeer(paths) || readSide(paths)!.stage !== 'ready' || !fs.existsSync(settingsFile(paths)) || (readEnv(settingsFile(paths))[TRUSTED] ?? null) === certificate(paths)) return
  if (await notWhileUpdating(paths).then(() => false, () => true)) return
  await stopDiscordSide(paths)
  await startDiscordSide(paths)
}
/** The names of what comes along from the Terminal it was started in. */
export async function namesFromTerminal(dataDir: string): Promise<string[]> {
  const at = await running(portOf(dataDir), dataDir).catch(() => null)
  if (!at) return []
  // It takes the person's shell to know, and the page asks again and again.
  if (names?.pid !== at.pid) names = { pid: at.pid, are: terminalKeys(at.pid).then(keyNames) }
  return names.are
}
let names: { pid: number; are: Promise<string[]> } | null = null

// --- the steps

/** Whether Discord goes on by itself where nothing is copied there: so with this computer's agent, or not yet. */
export async function withoutCopy(paths: HubPaths): Promise<boolean> {
  const here = await agentHere(paths).catch(() => null)
  return here !== null && (await helpOf(keptCommand(here.env)!)).includes(ANSWERS_ALONE)
}

export async function connectDiscord(config: HubConfig, paths: HubPaths, { copy, dataDir, log = () => {}, history = true, job }: { copy: boolean; dataDir?: string; log?: (line: string) => void; history?: boolean; job?: boolean }): Promise<DiscordSide> {
  const first = !isSettled(readSide(paths))
  const { connectMachine, otherTry, runs } = await import('../connect-machine.ts')
  const found = await mayMove(paths, dataDir), servers = found.servers.map((g) => g.id)
  return move(paths, found, { copy, log, job }, async (at) => {
    // The install begins one by itself, and whoever moves right after it finds that one still at work.
    await otherTry(paths, log)
    if (!(await agentHere(paths))) {
      log('Setting up the agent on this computer first...')
      await connectMachine(config, paths, { log })
    }
    const { machine, env } = await ableAgent(paths, copy)
    const hub = new HubAdmin(config, paths)
    log(`${found.bot.name} is in ${found.servers.map((g) => g.name).join(', ')}.`)
    if (found.you) initHub(paths, { ownerDiscordIds: [...new Set([...(loadConfig(paths)?.ownerDiscordIds ?? []), found.you.id])] })
    // Their threads are here before the first word is said in one: an answer in a thread the hub lacks is drawn nowhere.
    const { importDiscord } = await import('./import.ts')
    await importDiscord(restOf((await kimakiLogin(found.dataDir))!), loadConfig(paths)!, paths, { guilds: servers, layout: true, log: () => {} })
    await joinServers(config, paths, machine, servers)
    await hub.call('POST', '/admin/reload', {})
    if (found.you) await hub.call('POST', '/admin/mirror/owner', found.you)
    // Its answers on Discord are this agent's own: the history has them once.
    await hub.call('POST', `/admin/mirror/machine-bots/${encodeURIComponent(machine)}`, { discord_user_id: found.bot.id, name: found.bot.name.slice(0, 64) })
    await hub.call('POST', '/admin/discord/copy', { copy })

    const { ours, agentBack } = await switchOver(paths, at, { machine, env, online: () => runs(config, paths, machine) })
    // The first time: afterwards what was chosen here since would be lost.
    if (first) {
      takeChoices(found.dataDir, ownData(paths))
      const { restartHub } = await import('../setup.ts')
      if (await dropOwnServer(paths, { machine, theirs: found.dataDir, own: ownData(paths), servers, restart: () => restartHub(paths, REPO) })) log('The empty server Vocorum came with is gone.')
      await agentBack(() => runs(loadConfig(paths)!, paths, machine))
      at.say({ settled: true })
    }
    if (history) {
      at.say({ stage: 'history' })
      await startHistory(paths, found.dataDir)
    }
    // One that asks the registry first, or waits by a rule of its own, comes later than it was looked for above.
    if (!(await ours())) throw new Error(STARTED_AGAIN)
  })
}

async function joinServers(config: HubConfig, paths: HubPaths, machine: string, ids: string[]) {
  const { outsideStore } = await import('../store.ts')
  const store = outsideStore(paths)
  try {
    await store.migrate()
    const now = (await store.botGuilds()).get(machine) ?? []
    await store.setBotGuilds(machine, [...new Set([...(now.length ? now : [config.guildId]), ...ids])])
  } finally {
    store.close()
  }
}

export type Read = { channels: number; threads: number; complete: number; whole?: boolean; unreadable?: string[]; files_failed?: number; files_refused?: number; gaps?: Record<string, { missing: number }> }
type Reads = Record<string, Read | undefined>
/** How far each server was read, from the import's report. */
export const readsOf = (paths: HubPaths) => readJson<{ guilds?: Reads }>(path.join(paths.root, 'import', 'report.json'), {}).guilds ?? {}

/** What the last run could not get of a server. `refused`: files Discord names and does not give out, whoever asks again. */
export type Lacks = { messages: number; files: number; refused: number }
export function lacksOf(read: Read | undefined): Lacks | null {
  const refused = read?.files_refused ?? 0, files = Math.max(0, (read?.files_failed ?? 0) - refused), messages = Object.values(read?.gaps ?? {}).reduce((n, g) => n + g.missing, 0)
  return messages + files + refused ? { messages, files, refused } : null
}
/** Another run may get it. */
export const comesAgain = (lacks: Lacks | null) => lacks !== null && lacks.messages + lacks.files > 0

/** When what did not come is asked for again: after ten minutes, then each time twice as long, for some two days. */
export const AGAIN_MS = 10 * 60_000
export const againAfter = (tries: number) => (tries < 8 ? AGAIN_MS * 2 ** tries : Infinity)

/** What Discord has and the hub lacks. `quick`: only the chats with something newer than the last run read, once all was read. */
export async function startHistory(paths: HubPaths, dataDir: string, { quick: wanted = false } = {}) {
  const reads = readsOf(paths), quick = wanted && (readSide(paths)?.servers ?? []).every((g) => reads[g.id]?.whole)
  if ((await jobs(paths)).some((job) => job.name === 'import' && job.running)) return
  await detach(paths, 'import', ['discord', 'import', 'all', '--kimaki', dataDir, ...(quick ? ['--quick'] : [])])
}

/** Neither the other's agents nor the hub are stopped under it. */
export async function notWhileUpdating(paths: HubPaths) {
  const { agentUpdating } = await import('../agent-update.ts'), { updating } = await import('../updates.ts')
  if (agentUpdating(paths)) throw new HttpError(409, 'The agent is being updated. It comes back by itself.')
  if (updating(paths)) throw new HttpError(409, 'Vocorum is being updated. Try again in a moment.')
}

/** Starts it as a job of its own: it stops and starts agents, and goes on while the hub restarts. */
export async function startDiscordJob(paths: HubPaths, argv: string[]) {
  if (going(readSide(paths))) return
  await notWhileUpdating(paths)
  await detach(paths, JOB, ['discord', ...argv, '--job'], { unit: (await serviceManager()) !== null })
}
