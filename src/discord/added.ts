// "Move from Discord" on a computer that was added to a hub: its own Kimaki on Discord and its agent work together, as on
// the hub's computer (connect.ts). The servers have to be in Vocorum already: their history is read by the hub.

import { ask, typed } from '../ask.ts'
import type { HubPaths } from '../config.ts'
import { askHub } from '../join-computer.ts'
import { takeChoices } from './choices.ts'
import { discordPeer, readSide, type DiscordSide } from './side.ts'
import { ableAgent, isSettled, mayMove, move, ownData, STARTED_AGAIN, switchOver, type Found } from './theirs.ts'

type Options = { log?: (line: string) => void; code?: () => Promise<string> }

export async function connectAdded(paths: HubPaths, { log = console.log, code: read = () => typed('Code: ') }: Options = {}): Promise<DiscordSide> {
  const found = await mayMove(paths), first = !isSettled(readSide(paths))
  const { servers, copy } = await named(paths, found, read, log)
  if (!servers.length) throw new Error(`${found.servers.map((g) => g.name).join(', ')} is not in Vocorum yet. Bring it in on the hub's computer first: https://github.com/Xipzer/vocorum/blob/main/docs/migrate-from-discord.md`)
  return move(paths, { ...found, servers: servers.map((g) => ({ ...g, icon: null })) }, { copy, log }, async (at) => {
    const { machine, env } = await ableAgent(paths, copy)
    const online = async () => (await askHub(paths)).online === true
    const { ours } = await switchOver(paths, at, { machine, env, online })
    // The first time: afterwards what was chosen here since would be lost.
    if (first) takeChoices(found.dataDir, ownData(paths))
    at.say({ settled: true })
    if (!(await ours())) throw new Error(STARTED_AGAIN)
  })
}

const named = (paths: HubPaths, { bot, servers }: Pick<Found, 'bot' | 'servers'>, read: () => Promise<string>, log: (line: string) => void) =>
  askHub(paths, { discord_user_id: bot.id, name: bot.name.slice(0, 64), servers: servers.map((g) => g.id) }, read, log)

/** After the computer was added: whether the Kimaki it has comes along. */
export async function offerAdded(paths: HubPaths, log: (line: string) => void = console.log) {
  const found = await mayMove(paths).catch(() => null)
  if (!found) return
  // Removed on the hub and added again, it has another name there.
  if (discordPeer(paths)) return void (await named(paths, found, () => typed('Code: '), log))
  if (!process.stdin.isTTY) return
  log(`\n${found.bot.name} answers on Discord from this computer (${found.servers.map((g) => g.name).join(', ')}). It can answer in Vocorum too, in the same threads.`)
  log('It then runs on Vocorum\'s Kimaki. "vocorum discord disconnect" gives you yours back.')
  if (await ask('Bring it to Vocorum? [y/N] ')) said(await connectAdded(paths, { log }), log)
  else log('Later: vocorum discord connect')
}

export const said = (side: DiscordSide, log: (line: string) => void = console.log) => log(`${side.bot.name} answers on Discord and in Vocorum now: ${side.servers.map((g) => g.name).join(', ')}.`)
