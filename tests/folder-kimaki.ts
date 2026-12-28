// A computer whose Kimaki opens folders for the hub's channels (feature projects-bind), as far as the hub and the
// app see it: its folders, which channel opens which, and what it was asked.

import { once } from 'node:events'
import { Client, GatewayIntentBits } from 'discord.js'
import type { Hub } from '../src/hub.ts'

type Asked = Record<string, string>
export async function folderKimaki(hub: Hub, machine: string, root = '/srv/work', features = ['projects', 'projects-bind']) {
  const minted = await hub.store.addBot(machine)
  const token = `${minted.clientId}:${minted.secret}`
  await hub.reload()
  const folders = new Set<string>()
  const rows = new Map<string, { directory: string; guild_id: string; made: boolean }>()
  const asked: Asked[] = []
  const it = {
    root, folders, rows, asked,
    /** Whether the channel was there as its folder was opened. */
    wasThere: [] as boolean[],
    /** So many answers but those to `check` are lost. */
    silent: 0,
    /** Before each answer. */
    pause: 0,
    copiedTo: null as string | null,
    /** Channels of its projects, and whether one conversation is on in each (feature projects-coordinator). */
    modes: new Map<string, boolean>(),
    onMessage: (_content: string) => {},
    ops: () => asked.map((d) => d['op']),
    hello: async (features: string[], chats?: string[]) => {
      const r = await call('/hub/hello', 'POST', { features, chats })
      if (r.status !== 200) throw new Error(`hello: ${r.status}`)
    },
    /** What it says to the hub, with its own token. */
    call: (path: string, method: string, body?: unknown) => call(path, method, body),
    stop: () => bot.destroy(),
  }
  const look = (d: Asked) => {
    const directory = d['directory'] ?? `${it.root}/${d['slug']}`
    const told = ([channel_id, r]: [string, { directory: string; guild_id: string }]) => ({ channel_id, guild_id: r.guild_id })
    return {
      directory, state: folders.has(directory) ? 'there' : 'free', git: false, inside: null, copied_to: it.copiedTo, root: it.root,
      channels: [...rows].filter(([, r]) => r.directory === directory).map(told),
      holds: [...rows].flatMap((row) => row[1].directory === directory ? [] : directory.startsWith(row[1].directory + '/') ? [{ ...told(row), how: 'around' }] : row[1].directory.startsWith(directory + '/') ? [{ ...told(row), how: 'in' }] : []),
    }
  }
  const answers: Record<string, (d: Asked) => [number, unknown]> = {
    check: (d) => [200, look(d)],
    bind: (d) => {
      const { directory, state } = look(d)
      const mine = rows.get(d['channel_id']!)
      if (!bot.guilds.cache.has(d['guild_id']!)) return [409, { error: 'This Kimaki is not in that server' }]
      if (mine) return mine.directory === directory ? [200, { directory, made: mine.made }] : [409, { error: 'bound to another folder' }]
      if (d['slug'] ? state !== 'free' : state !== 'there') return [409, { error: 'changed since' }]
      folders.add(directory)
      rows.set(d['channel_id']!, { directory, guild_id: d['guild_id']!, made: !!d['slug'] })
      return [200, { directory, made: !!d['slug'] }]
    },
    unbind: (d) => {
      const row = rows.get(d['channel_id']!)
      if (row?.made) folders.delete(row.directory)
      rows.delete(d['channel_id']!)
      return [200, {}]
    },
    coordinator: (d) => {
      const { channel_id: id, on } = d as { channel_id: string; on?: unknown }
      if (it.modes.has(id) && typeof on === 'boolean') it.modes.set(id, on)
      return [200, { on: it.modes.get(id) ?? null }]
    },
    root: (d) => {
      it.root = d['path']!
      return [200, { root: { path: it.root, how: 'chosen' } }]
    },
    list: () => {
      const taken = new Set([...rows.values()].map((r) => r.directory))
      const name = (dir: string) => dir.split('/').at(-1)!
      return [200, { root: { path: it.root, how: 'default' }, projects: [...rows].map(([channel_id, r]) => ({ channel_id, name: name(r.directory), directory: r.directory })), candidates: [...folders].filter((dir) => !taken.has(dir)).map((dir) => ({ path: dir, name: name(dir), kind: 'git', under_root: dir.startsWith(it.root + '/') })) }]
    },
  }
  const call = (to: string, method: string, body: unknown) => fetch(`${hub.localUrl}${to}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${hub.localUrl}/api` } }) as Client<true>
  bot.on('messageCreate', (m) => it.onMessage(m.content))
  bot.on('raw', (p: { t: string; d: Asked }) => {
    if (p.t !== 'PROJECTS') return
    asked.push(p.d)
    void (async () => {
      if (p.d['op'] === 'bind') it.wasThere.push(!!(await hub.twin.prisma.channel.findUnique({ where: { id: p.d['channel_id']! } })))
      const [status, body] = answers[p.d['op']!]!(p.d)
      if (p.d['op'] !== 'check' && it.silent > 0) return void it.silent--
      if (it.pause) await new Promise((done) => setTimeout(done, it.pause))
      await call(`/hub/projects/answers/${p.d['request']}`, 'PUT', { status, body })
    })()
  })
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  await it.hello(features)
  return it
}
