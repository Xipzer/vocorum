// Days in which he did not look: a made-up hub on a clock of its own, where his agents go on, ask, fail and write to him.
// `startAway(days)` stands at the moment he leaves, with everything read; what is said next is said after that, `at` goes on to a
// later moment, and `back` is the moment he comes back: the clock is the real one again.
import type { BrowserContext, Page } from 'playwright-core'
import { ChannelType, type Message, type TextChannel, type ThreadChannel } from 'discord.js'
import { vi } from 'vitest'
import { ownClock } from './clock-kit.ts'
import { startFold, type Size } from './fold-kit.ts'
import { pairedDevice, waitFor } from './helpers.ts'

export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const FOOT = '-# *kimaki ⋅ main ⋅ 2m 10s ⋅ 31% ⋅ claude-opus-5-5*'

export async function startAway(days: number, { threads: many = 40 } = {}) {
  const now = Date.now(), left = now - days * DAY
  ownClock()
  vi.setSystemTime(left - 2 * HOUR)
  let clock = left - 2 * HOUR
  /** What is said next is said then. Never back: ids go up. */
  const at = (when: number) => { clock = Math.max(clock + 1100, Math.round(when)); vi.setSystemTime(clock) }
  const f = await startFold()
  const { bot, credential, kimaki, website } = f.demo, guild = kimaki.guild, botId = bot.user!.id
  const paired = await pairedDevice(f.hub, 'desk')
  /** His computer; the hub it speaks to is the one of now, also after a restart. */
  const desk = Object.create(paired, { hub: { get: () => f.hub } }) as typeof paired
  const json = (path: string, method = 'GET', body?: unknown) => desk.json(path, { method, ...(body !== undefined && { json: body as object }) }) as Promise<any>
  const hubCall = async (path: string, method: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${f.hub.localUrl}${path}`, { method, headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
    return res.json().catch(() => null)
  }
  const says = (channelId: string, content: string, userId = botId, more: object = {}) => { at(clock + 1100); return f.hub.twin.simulateUserMessage({ channelId, userId, content, ...more } as never) as Promise<{ id: string }> }
  const threads: ThreadChannel[] = []
  const make = async (parent: TextChannel, name: string) => { at(clock + 1500); const t = await parent.threads.create({ name }) as ThreadChannel; threads.push(t); at(clock + 1200); await t.send(`Begun: ${name}.\n${FOOT}`); return t }
  const rooms: TextChannel[] = [kimaki, website]
  for (const name of ['garden', 'harbour', 'lighthouse']) { at(clock + 1500); rooms.push(await guild.channels.create({ name, type: ChannelType.GuildText, parent: kimaki.parentId! }) as TextChannel) }
  for (let i = 0; i < many; i++) await make(rooms[i % rooms.length]!, `Job ${i + 1}`)
  const { user: robin } = await json(`/client/guilds/${guild.id}/invites`, 'POST', { username: 'robin' })
  const dm = (await json('/client/dms', 'POST', { user_id: robin.id })).id as string
  await says(dm, 'See you when you are back.', robin.id)
  // Everything up to here he has read.
  const read = async () => { const state = await json('/client/state'); const ids = [...state.channels, ...state.threads].filter((c: any) => c.last_message_id); await json('/client/read', 'PUT', { read: Object.fromEntries(ids.map((c: any) => [c.id, c.last_message_id])) }) }
  await waitFor(() => threads.every((t) => f.hub.sessions.summaryOf(t.id)?.machine), { timeout: 60_000 })
  await read()
  at(left)

  const question = (t: ThreadChannel, text: string) => { at(clock + 1100); return t.send({ content: `**Question:** ${text}`, components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Yes', custom_id: 'yes' }, { type: 2, style: 2, label: 'No', custom_id: 'no' }] }] as never }) as Promise<Message> }
  const fails = (t: ThreadChannel, text: string) => { at(clock + 1100); return t.send(`Error: ${text}`) }
  const form = (t: ThreadChannel, title: string) => { at(clock + 1100); return hubCall(`/hub/workspace/${t.id}/items/${title.toLowerCase().replace(/\W+/g, '-')}`, 'PUT', { title, sections: [{ title: 'Needs you', items: ['one', 'two'].map((id) => ({ id, title: `Question ${id}`, choices: [{ label: 'Yes' }, { label: 'No' }] })) }] }, { 'x-ws-kind': 'briefing' }) }
  const mention = (t: { id: string }, text: string) => says(t.id, `<@${f.owner}> ${text}`)

  /** His device from then on: what it keeps stays with it, and its clock goes with the hub's. */
  const device = async (size: Size, storage: Record<string, string | null> = {}, options: object = {}) => {
    const p = await f.page(size, storage, { ...(size === 'phone' && { touch: true }), ...options } as never)
    await p.clock.install({ time: clock })
    return { p, context: p.context() as BrowserContext }
  }
  /** He is back: the hub's clock and his device's are the real ones again. */
  const back = async (...pages: Page[]) => {
    vi.useRealTimers()
    clock = Date.now()
    for (const p of pages) if (!p.isClosed()) await p.clock.setSystemTime(Date.now())
  }
  const stop = async () => { vi.useRealTimers(); await f.stop() }
  return { f, now, left, at, rooms, threads, robin, dm, desk, json, hubCall, says, make, question, fails, form, mention, read, device, back, stop }
}
export type Away = Awaited<ReturnType<typeof startAway>>
