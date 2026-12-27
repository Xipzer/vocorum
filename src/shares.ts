// "Share with…", a person's page and Stop sharing: what the owner does with guests (guests.ts holds what is open to whom).
// All of it is the owner's alone, and there only with config.guests: else these addresses do not exist.
import { randomUUID } from 'node:crypto'
import type http from 'node:http'
import { ChannelType, MessageType } from 'discord-api-types/v10'
import { generateSnowflake, timeOf } from 'discord-digital-twin/src/snowflake'
import { P } from './access.ts'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import type { NewShare, Share, ShareKind } from './guests.ts'
import type { Hub } from './hub.ts'
import { match, readJson } from './http.ts'
import { asTyped, SAME_WORD } from './letters.ts'
import { REDACTED, maskSecrets } from './mask-secrets.ts'
import { cutTo } from './signs.ts'

const UNDO_MS = 10_000
const CODE_MS = 24 * 60 * 60_000
const PRIVATE: number = ChannelType.PrivateThread
const PUBLIC: ReadonlySet<number> = new Set([ChannelType.PublicThread, ChannelType.AnnouncementThread])
// Where words stand: an area's voice rooms are not shared with it.
const WORDS: ReadonlySet<number> = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum])
const SAID = [MessageType.Default, MessageType.Reply, MessageType.ChatInputCommand, MessageType.ContextMenuCommand]
// Read at a time, so that everything else on the hub gets its turn between.
const READ_AT_ONCE = 100

type Channel = { id: string; type: number; name: string | null; guildId: string | null; parentId: string | null; position: number }
type Item = { id: string; kind: 'channel' | 'thread'; name: string; places: string[]; threads: number | null }
type Body = Record<string, unknown>

const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,4}/g
const PHONE = /(?<![\w./-])(?:\+\d{1,3}[ .-]?|0)(?:\(?\d{1,5}\)?[ .-]?){2,5}\d{2,4}(?![\w/-])/g
// A British postcode, or a house number with the kind of street it stands in.
const ADDRESS = /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b|\b\d{1,4}[a-z]? (?:[A-Z][\w'-]+ ){1,3}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Court|Close|Square|Terrace|Gardens|Place|Way)\b/g
const count = (text: string, what: RegExp) => [...text.matchAll(what)].length
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Names as they stand in words made by asTyped. In Chinese and Korean two signs are a whole name, in Latin a part of many words. */
const spoken = (names: string[]) => new RegExp(`(?<!${SAME_WORD})(?:${names.map((name) => escaped(asTyped(name))).join('|')})(?!${SAME_WORD})`, 'gu')
const isName = (name: string | null) => !!name && name.length > (/[\p{scx=Han}\p{Script=Hangul}]/u.test(name) ? 1 : 2)

export class Shares {
  private undos = new Map<string, { until: number; was: Share; gone: string[] }>()

  constructor(private readonly hub: Hub) {}

  private get prisma() {
    return this.hub.twin.prisma
  }

  async handle(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    if (!this.hub.guests.on || !this.hub.access.isHubOwner(v.userId)) return undefined
    const { method } = req
    let params: Record<string, string> | null
    if (method === 'POST' && pathname === '/client/shares/look') return this.look(await readJson(req))
    if (method === 'POST' && pathname === '/client/shares/found') return this.found(await readJson(req), () => req.socket.destroyed)
    if (method === 'GET' && pathname === '/client/shares/readers') return this.readers()
    if (method === 'POST' && pathname === '/client/shares') return this.make(v, await readJson(req))
    if (method === 'POST' && (params = match('/client/shares/undo/:undo', pathname))) return this.undo(params['undo']!)
    if (method === 'DELETE' && (params = match('/client/shares/:share', pathname))) return this.stop(params['share']!, new URL(req.url ?? '/', 'http://x').searchParams.get('only'))
    if (method === 'GET' && (params = match('/client/people/:id/shares', pathname))) return this.person(params['id']!)
    if (method === 'POST' && (params = match('/client/people/:id/view', pathname))) return this.hub.views.make(v, params['id']!)
    if (method === 'POST' && (params = match('/client/people/:id/later', pathname))) return this.answer(params['id']!, await readJson(req))
    return undefined
  }

  private channels(): Promise<Channel[]> {
    return this.hub.twin.channels.all()
  }

  // What was pressed, as the single channels and threads he can tick. `kind` says what the ids are.
  private async pressed(body: Body): Promise<{ kind: ShareKind; category: string | null; items: Array<Item & { guildId: string }>; refused: string[]; ids: string[]; all: Channel[] }> {
    const { kind, ids } = body
    if (kind !== 'thread' && kind !== 'channel' && kind !== 'category') throw new HttpError(400, 'kind must be thread, channel or category')
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((id) => typeof id === 'string' && /^\d{1,20}$/.test(id))) throw new HttpError(400, 'ids must be a list of ids')
    const all = await this.channels(), byId = new Map(all.map((c) => [c.id, c]))
    const rows = [...new Set(ids as string[])].map((id) => {
      const c = byId.get(id)
      if (!c?.guildId || !this.hub.guildIds.has(c.guildId) || c.guildId === this.hub.options.config.adminGuildId) throw new HttpError(404, 'Unknown channel')
      return c
    })
    const fits = (c: Channel) => (kind === 'thread' ? PUBLIC.has(c.type) || c.type === PRIVATE : kind === 'channel' ? WORDS.has(c.type) : WORDS.has(c.type) || c.type === ChannelType.GuildCategory)
    if (!rows.every(fits)) throw new HttpError(400, `Not a ${kind}`)
    const area = kind === 'category' ? (rows[0]!.type === ChannelType.GuildCategory ? rows[0]!.id : String(body['category_id'] ?? rows[0]!.parentId)) : null
    const wanted = area && rows[0]!.type === ChannelType.GuildCategory ? this.inArea(all, area) : rows
    if (area && !wanted.every((c) => c.parentId === area)) throw new HttpError(400, 'Not in that category')
    return {
      kind, category: area, all, ids: ids as string[], refused: wanted.filter((c) => c.type === PRIVATE).map((c) => c.id),
      items: wanted.filter((c) => c.type !== PRIVATE).map((c) => {
        const threads = kind === 'thread' ? null : all.filter((x) => x.parentId === c.id && PUBLIC.has(x.type)).map((x) => x.id)
        return { id: c.id, kind: threads ? 'channel' as const : 'thread' as const, name: c.name ?? '', guildId: c.guildId!, places: [c.id, ...(threads ?? [])], threads: threads?.length ?? null }
      }),
    }
  }

  private inArea(all: Channel[], area: string) {
    return all.filter((c) => c.parentId === area && WORDS.has(c.type)).sort((a, b) => a.position - b.position)
  }

  // --- before he shares

  // Members and guests, and nobody else: not who only wrote on Discord, was named in a message or signed in once.
  private async people(places: string[]) {
    const guests = this.hub.guests.all()
    const pending = await this.hub.community.pending()
    const members = [...new Set((await this.prisma.guildMember.findMany({ where: { guildId: { in: [...this.hub.guildIds] }, user: { bot: false } }, select: { userId: true } })).map((m) => m.userId))].filter((id) => !this.hub.access.isHubOwner(id) && !this.hub.guests.is(id) && !pending.has(id))
    const names = new Map((await this.prisma.user.findMany({ where: { id: { in: [...guests, ...members] } } })).map((u) => [u.id, u.globalName ?? u.username]))
    const out: Array<{ id: string; name: string; guest: boolean; sees: boolean }> = guests.flatMap((id) => (names.has(id) ? [{ id, name: names.get(id)!, guest: true, sees: places.length > 0 && places.every((p) => this.hub.guests.opens(id, p)?.from === null) }] : []))
    // A member cannot be given a rule here: he is named only where there is nothing left to give.
    for (const id of members) {
      const view = await this.hub.access.view(id)
      if (places.length && places.every((p) => ((view.channels.get(p) ?? 0n) & P.READ_MESSAGE_HISTORY) !== 0n)) out.push({ id, name: names.get(id)!, guest: false, sees: true })
    }
    return out
  }

  async look(body: Body) {
    const { items, refused } = await this.pressed(body)
    const counted = []
    for (const item of items) {
      let messages = 0, files = 0
      for (const id of item.places) {
        const [row] = await this.prisma.$queryRawUnsafe<Array<{ messages: number | bigint; files: number | bigint }>>('SELECT (SELECT count(*) FROM "Message" WHERE "channelId" = ?) AS messages, (SELECT count(*) FROM "Message" m JOIN hub_message_files f ON f.message_id = m."id" WHERE m."channelId" = ? AND f.snapshot = 0) AS files', id, id)
        messages += Number(row?.messages ?? 0)
        files += Number(row?.files ?? 0)
      }
      counted.push({ id: item.id, name: item.name, threads: item.threads, messages, files })
    }
    return { people: await this.people(items.flatMap((i) => i.places)), items: counted, refused: refused.map((id) => ({ id, why: 'private' })) }
  }

  /** What "Everything so far" would show, counted and never repeated: keys (which are covered for him), addresses, phone
   *  numbers and email, and the names of other people here. It reads all of it, so it stops when nobody waits any more. */
  async found(body: Body, gone: () => boolean) {
    const { items } = await this.pressed(body)
    const owner = this.hub.access.owner
    const pending = await this.hub.community.pending()
    const friends = await this.prisma.user.findMany({ where: { bot: false, id: { notIn: [owner, ...pending] } }, select: { username: true, globalName: true } })
    const names = friends.flatMap((u) => { const said = [...new Set([u.globalName, u.username])].filter((n): n is string => isName(n)); return said.length ? [{ name: said[0]!, at: spoken(said) }] : [] })
    const out = []
    for (const item of items) {
      const sum = { id: item.id, keys: 0, places: 0, friends: 0, names: [] as string[] }
      for (const channelId of item.places) {
        for (let after = '';;) {
          const rows: Array<{ id: string; content: string; components: string }> = await this.prisma.message.findMany({ where: { channelId, type: { in: SAID }, ...(after && { id: { gt: after } }) }, orderBy: { id: 'asc' }, take: READ_AT_ONCE, select: { id: true, content: true, components: true } })
          for (const { content, components } of rows) {
            const text = components.length > 2 ? `${content}\n${components}` : content
            if (!text) continue
            sum.keys += maskSecrets(text).split(REDACTED).length - text.split(REDACTED).length
            sum.places += count(content, EMAIL) + count(content, PHONE) + count(content, ADDRESS)
            const words = asTyped(content)
            for (const { name, at } of names) {
              const n = count(words, at)
              if (n && !sum.names.includes(name)) sum.names.push(name)
              sum.friends += n
            }
          }
          await new Promise((resolve) => setImmediate(resolve))
          if (gone()) throw new HttpError(499, 'Nobody waits for this')
          if (rows.length < READ_AT_ONCE) break
          after = rows.at(-1)!.id
        }
      }
      out.push(sum)
    }
    return { items: out }
  }

  // --- sharing, stopping

  async make(v: Viewer, body: Body) {
    const { from, files } = body
    if (from !== 'now' && from !== 'start') throw new HttpError(400, 'from must be now or start')
    if (typeof files !== 'boolean') throw new HttpError(400, 'files must be true or false')
    const { kind, category, items, refused, all, ids } = await this.pressed(body)
    if (refused.length) throw new HttpError(400, 'A private thread cannot be shared')
    if (!items.length) throw new HttpError(400, 'Nothing to share')
    const name = body['new_name'] === undefined ? null : typeof body['new_name'] === 'string' ? cutTo(body['new_name'].trim(), 32) : ''
    if (name === '' || (name === null) !== (typeof body['user_id'] === 'string')) throw new HttpError(400, 'user_id or new_name')
    if (name === null && !this.hub.guests.here(body['user_id'] as string)) throw new HttpError(404, 'Unknown guest')
    // The time a message written at this moment would show, for all of it: with a clock that is or was wrong, what stands
    // there already can show a later one than the clock.
    const at = from === 'now' ? timeOf(generateSnowflake()).getTime() : null
    const made: NewShare[] = [...new Set(items.map((i) => i.guildId))].map((guildId) => {
      const here = items.filter((i) => i.guildId === guildId)
      return { kind, guildId, refs: category ? [category] : here.map((i) => i.id), items: here.flatMap((i) => i.places), from: at, files,
        // The channels he left out: they are not new ones to ask about later.
        ...(category && { declined: this.inArea(all, category).map((c) => c.id).filter((id) => !ids.includes(id) && !ids.includes(category)) }) }
    })
    const userId = name === null ? (body['user_id'] as string) : await this.hub.guests.make(await this.username(name), name)
    try {
      const shares = await this.hub.guests.add(userId, made)
      const person = name === null ? undefined : { id: userId, name, ...(await this.code(v, userId, name)) }
      return { shares: shares.map((s) => s.id), ...(person && { person }) }
    } catch (error) {
      // A guest without a share is not left behind.
      if (name !== null) await this.hub.guests.end(userId)
      throw error
    }
  }

  private async username(name: string) {
    const base = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 24) || 'guest'
    for (let n = 1; ; n++) {
      const username = n === 1 && base.length > 1 ? base : `${base}${n}`
      if (!(await this.prisma.user.findFirst({ where: { username }, select: { id: true } }))) return username
    }
  }

  private async code(v: Viewer, userId: string, name: string) {
    const code = await this.hub.store.createPairing(`${name}'s first device`, { userId, ttlMs: CODE_MS, madeBy: v.device.id })
    return { code, expires_at: Date.now() + CODE_MS, ways: this.hub.codeWays(code) }
  }

  /** Out the moment this answers. `only`: this thread or channel of the share alone, with the threads in it. */
  async stop(id: string, only: string | null) {
    const inside = only === null ? null : new Set([only, ...(await this.channels()).filter((c) => c.parentId === only).map((c) => c.id)])
    const was = await this.hub.guests.change(id, (share) => {
      if (inside && !share.items.includes(only!)) throw new HttpError(404, 'Not in this share')
      return inside && { ...share, items: share.items.filter((x) => !inside.has(x)), declined: [...share.declined, ...share.items.filter((x) => inside.has(x))] }
    })
    const now = Date.now()
    for (const [key, u] of this.undos) if (u.until < now) this.undos.delete(key)
    const undo = randomUUID()
    this.undos.set(undo, { until: now + UNDO_MS, was, gone: inside ? was.items.filter((x) => inside.has(x)) : was.items })
    return { undo, undo_ms: UNDO_MS }
  }

  async undo(undo: string) {
    const kept = this.undos.get(undo)
    if (!kept || kept.until < Date.now()) throw new HttpError(410, 'It is too late to undo this')
    await this.hub.guests.restore(kept.was, kept.gone)
    this.undos.delete(undo)
    return null
  }

  // --- who reads what

  /** Of every channel and thread that is open to a guest: to whom, and by which share. */
  async readers() {
    const there = new Set((await this.channels()).map((c) => c.id))
    const names = await this.names(this.hub.guests.all())
    const out: Record<string, Array<{ user_id: string; name: string; share: string }>> = {}
    for (const [id, name] of names) for (const share of this.hub.guests.of(id)) for (const item of share.items) if (there.has(item)) (out[item] ??= []).push({ user_id: id, name, share: share.id })
    return out
  }

  private async names(ids: string[]) {
    return new Map((await this.prisma.user.findMany({ where: { id: { in: ids } } })).map((u) => [u.id, u.globalName ?? u.username]))
  }

  // Made since in an area or a channel that is shared: shut until he says yes, and gathered here.
  private later(shares: Share[], all: Channel[]) {
    const known = new Set(shares.flatMap((s) => [...s.items, ...s.declined]))
    return shares.flatMap((share) => all.filter((c) => {
      if (known.has(c.id) || c.guildId !== share.guildId) return false
      if (PUBLIC.has(c.type)) return share.kind !== 'thread' && share.items.includes(c.parentId ?? '')
      return share.kind === 'category' && WORDS.has(c.type) && c.parentId === share.refs[0]
    }).map((c) => ({ share, channel: c })))
  }

  async person(id: string) {
    if (!this.hub.guests.here(id)) throw new HttpError(404, 'Unknown guest')
    const name = (await this.names([id])).get(id)
    if (name === undefined) throw new HttpError(404, 'Unknown guest')
    const all = await this.channels(), byId = new Map(all.map((c) => [c.id, c]))
    const nameOf = (x: string | null | undefined) => (x ? byId.get(x)?.name ?? null : null)
    const devices = (await this.hub.store.listDevices()).filter((d) => !d.revokedAt && d.userId === id)
    const code = devices.length ? null : await this.hub.store.openCode(id)
    // In the order he shared them: one that comes back by Undo stands where it stood.
    const shares = this.hub.guests.of(id).sort((a, b) => a.madeAt - b.madeAt)
    const shown = shares.flatMap((s) => {
      const open = s.items.filter((x) => byId.has(x))
      if (!open.length) return []
      const threads = s.kind === 'thread', first = byId.get(open[0]!)!
      const channels = open.filter((x) => WORDS.has(byId.get(x)!.type))
      return [{
        id: s.id, kind: s.kind, guild_id: s.guildId, files: s.files, from: s.from,
        name: threads ? (open.length > 1 ? `${open.length} threads` : first.name ?? '') : nameOf(s.refs[0]) ?? '',
        in: threads ? nameOf(first.parentId) : s.kind === 'channel' ? nameOf(byId.get(s.refs[0]!)?.parentId) : null,
        count: s.kind === 'category' ? channels.length : null, of: s.kind === 'category' ? this.inArea(all, s.refs[0]!).length : null,
        ...(threads && { items: open.map((x) => ({ id: x, name: nameOf(x) ?? '' })) }),
      }]
    })
    return {
      id, name, guest: true,
      devices: devices.map((d) => ({ id: d.id, name: d.name })), last_seen: devices.reduce<number | null>((max, d) => (d.lastSeenAt && d.lastSeenAt > (max ?? 0) ? d.lastSeenAt : max), null),
      ...(code !== null && { code: { expires_at: code } }),
      shares: shown,
      later: this.later(shares, all).map(({ channel: c }) => ({ id: c.id, kind: PUBLIC.has(c.type) ? 'thread' : 'channel', name: c.name ?? '', in: nameOf(c.parentId) })),
    }
  }

  /** His answer to what was made since. An id that waits no longer is passed over: two windows may answer. */
  async answer(id: string, body: Body) {
    if (!this.hub.guests.here(id)) throw new HttpError(404, 'Unknown guest')
    const list = (value: unknown) => new Set(Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [])
    const yes = list(body['yes']), no = list(body['no'])
    const all = await this.channels()
    const waits = this.later(this.hub.guests.of(id), all).filter(({ channel: c }) => yes.has(c.id) || no.has(c.id))
    for (const share of new Set(waits.map((w) => w.share))) {
      const mine = waits.filter((w) => w.share === share).map((w) => w.channel)
      const opened = mine.filter((c) => !no.has(c.id)).flatMap((c) => [c.id, ...all.filter((x) => x.parentId === c.id && PUBLIC.has(x.type)).map((x) => x.id)])
      await this.hub.guests.change(share.id, (now) => ({ ...now, items: [...new Set([...now.items, ...opened])], declined: [...now.declined, ...mine.filter((c) => no.has(c.id)).map((c) => c.id)] }))
    }
    return { yes: waits.filter((w) => !no.has(w.channel.id)).map((w) => w.channel.id), no: waits.filter((w) => no.has(w.channel.id)).map((w) => w.channel.id) }
  }

  /** Something was made here: his page counts one more where a guest reads the place it stands in. */
  grew(made: { parent_id?: string | null }) {
    if (!this.hub.guests.on || !made.parent_id) return
    for (const id of this.hub.guests.all()) if (this.hub.guests.of(id).some((s) => s.kind !== 'thread' && (s.refs.includes(made.parent_id!) || s.items.includes(made.parent_id!)))) this.hub.guests.told(id)
  }
}
