// The red number of an app whose window is closed: the same as that of an open one. The app cannot count it, as it is told
// only of what makes a sound, and of nothing he settles elsewhere. So the hub counts and says the whole number:
// - what red-number.ts counts of his chats, always from the hub itself;
// - what the page counts beside that (agents that wait for him, requests, reminders, failed runs). Some of it he let go on
//   that device alone, and an edition has its own, so the page says what it counts, and from then on the hub adds what has
//   come since and leaves out the agents that no longer wait.
// Only apps that can show and clear it are told (`badge: 1` in alerts.hello).
// Each number has an order, higher for a newer one: what comes through Apple can come late, or before what was sent first,
// and an older one never wins.

import type { DeviceConnection } from './events.ts'
import type { Hub } from './hub.ts'
import { rehearsal } from './rehearsal.ts'
import { mentionsUser, type Counted } from './red-number.ts'
import { compareSnowflakes } from 'discord-digital-twin/src/snowflake'
import { snowflake } from './today.ts'

// What comes together is counted once.
const SOON_MS = 500
// iOS lets two or three pushes without an alert through in an hour. Sent more often they would hold each other back.
const APART_MS = 20 * 60_000
// What changes within this time is one push. An alert that comes in it carries the number, and there is none.
const GATHER_MS = 60_000
// How many numbers an app says it has set since it was here last.
const SET_AT_MOST = 100
// The chats of which a sleeping app is told that he read them, the last ones.
const READ_AT_MOST = 30
const ALERTED_AT_MOST = 200
const THREADS_AT_MOST = 500
// How long an alert waits for its number at most.
const BESIDE_MS = 300

/** `id`: another with each word of a page; the app repeats the last one when it connects again. `beside`: all but his chats
 *  and the threads. `threads`: those with an agent or a form that waits for him. `known`: what waited when the page said it. */
type Said = { id: string; beside: number; threads: string[]; known: string[] }
export type IconNumber = { badge: number; order: number }
type Device = {
  userId: string
  said: Said | null
  /** Told last on the line it has now. */
  told: IconNumber | null
  /** Brought last by Apple, or shown by its page as that went out of sight; null while its page counts. */
  pushed: IconNumber | null
  /** Both on the monotonic clock: the last quiet push, and since when what Apple brought is not true. */
  pushedAt: number
  wrongAt: number | null
  /** As it was counted last. */
  is: number | null
  /** Chats of which it got an alert, and those of them he has read elsewhere since, up to which message. */
  alerted: Set<string>
  read: Map<string, string>
}
type Needy = { id: string; state?: string; removed?: boolean }
// One thing that waits. Those of one thread count once.
type Thing = { key: string; thread?: string }
const asleep = (userId: string, said: Said | null): Device => ({ userId, said, told: null, pushed: null, pushedAt: -Infinity, wrongAt: null, is: null, alerted: new Set(), read: new Map() })

const DIRECT = new Set(['MESSAGE_ACK', 'MENTIONS_DISMISSED', 'MENTIONS_RESTORED', 'NOTIFICATION_SETTINGS_UPDATE', 'REMINDER_DUE', 'REMINDER_UPDATE', 'REMINDER_DELETE', 'SCHEDULE_UPDATE'])
const OWNERS = new Set(['REQUEST_CREATE', 'REQUEST_UPDATE', 'LOGIN_NEWS'])

export class IconNumbers {
  private readonly devices = new Map<string, Device>()
  private readonly soon = new Map<string, { timer: NodeJS.Timeout; at: number }>()
  // Sessions that wait or failed, as last heard.
  private readonly needs = new Set<string>()
  // Chats an alerted message was deleted in while others there were still unread.
  private readonly withdrawn = new Set<string>()
  private unobserve: (() => void) | null = null
  private unlisten: (() => void) | null = null
  private order = 0
  readonly times = { gather: GATHER_MS, apart: APART_MS, beside: BESIDE_MS }

  constructor(private readonly hub: Hub) {}

  async start() {
    const { db } = this.hub.store
    await db.execute('CREATE TABLE IF NOT EXISTS icon_numbers (device_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, said TEXT)')
    await db.execute('DELETE FROM icon_numbers WHERE device_id NOT IN (SELECT id FROM devices WHERE revoked_at IS NULL)')
    const columns = (await db.execute('PRAGMA table_info(icon_numbers)')).rows.map((r) => r['name'])
    for (const column of ['pushed', 'alerts']) if (!columns.includes(column)) await db.execute(`ALTER TABLE icon_numbers ADD COLUMN ${column} TEXT`)
    for (const row of (await db.execute('SELECT device_id, user_id, said, pushed, alerts FROM icon_numbers')).rows) {
      const device = asleep(String(row['user_id']), row['said'] == null ? null : JSON.parse(String(row['said'])) as Said)
      if (row['pushed'] != null) device.pushed = JSON.parse(String(row['pushed'])) as IconNumber
      if (row['alerts'] != null) {
        const { alerted, read } = JSON.parse(String(row['alerts'])) as { alerted: string[]; read: Array<[string, string]> }
        device.alerted = new Set(alerted)
        device.read = new Map(read)
      }
      this.devices.set(String(row['device_id']), device)
      // Also with a clock that was ahead before the restart: a sleeping app takes nothing that is not newer.
      this.order = Math.max(this.order, device.pushed?.order ?? 0)
    }
    for (const s of this.hub.sessions.list()) this.needy(s)
    this.unobserve = this.hub.twin.observeDispatches((event, data) => {
      if (!this.devices.size || !event.startsWith('MESSAGE_')) return
      const gone = event === 'MESSAGE_DELETE' || event === 'MESSAGE_DELETE_BULK'
      if (!gone && event !== 'MESSAGE_CREATE' && event !== 'MESSAGE_UPDATE') return
      const message = data as Counted & { channel_id: string }
      if (gone) void this.unsaid(message.channel_id).catch((error) => console.error('[icon number]', error))
      for (const userId of this.people())
        if (gone || message.mention_roles?.length || mentionsUser(message, userId) || this.hub.dms.isMember(userId, message.channel_id)) this.changed(userId)
    })
    // A chat that is gone or no longer his takes what waited in it along.
    this.unlisten = this.hub.access.onChange(() => { for (const userId of this.people()) this.changed(userId) })
  }

  stop() {
    this.unobserve?.()
    this.unlisten?.()
    for (const { timer } of this.soon.values()) clearTimeout(timer)
    this.soon.clear()
  }

  /** Whose number a closed app shows. */
  people() {
    return new Set([...this.devices.values()].map((d) => d.userId))
  }

  /** An event of the hub: whose number it can move. */
  heard(event: string, data: unknown, userId?: string) {
    // Kept also while no device shows a number: one that comes later is told when an agent waits no more.
    if (event === 'SESSION_STATE' && !this.needy(data as Needy)) return
    if (!this.devices.size) return
    if (event === 'MESSAGE_ACK' && userId) this.read(userId, data as { channel_id: string; message_id: string | null; manual?: boolean })
    if (DIRECT.has(event)) return userId ? this.changed(userId) : undefined
    if (OWNERS.has(event)) return this.changed(this.hub.options.config.ownerUserId)
    if (event === 'SESSION_STATE' || event === 'WORKSPACE_FORM') for (const person of this.people()) this.changed(person)
  }

  // Whether it can move a number: the agent waits or failed, or did until now.
  private needy(s: Needy) {
    if (s.removed || (s.state !== 'waiting' && s.state !== 'failed')) return this.needs.delete(s.id)
    this.needs.add(s.id)
    return true
  }

  // Read on another device: what a sleeping one still shows of that chat is over.
  private read(userId: string, { channel_id, message_id, manual }: { channel_id: string; message_id: string | null; manual?: boolean }) {
    // What he read last was followed by one that was deleted.
    if (message_id && !manual && this.withdrawn.delete(channel_id)) void this.unsaid(channel_id).catch((error) => console.error('[icon number]', error))
    for (const [id, device] of this.devices) {
      // Marked unread again: its alerts stay.
      if (manual || !message_id) {
        if (device.userId === userId && device.read.delete(channel_id)) this.keepAlerts(id, device)
        continue
      }
      if (device.userId === userId && (device.alerted.has(channel_id) || device.read.has(channel_id))) this.over(id, device, channel_id, message_id)
    }
  }

  // A message that was deleted is never read: once nothing else there waits for him, its alert is over with it.
  private async unsaid(chat: string) {
    const devices = [...this.devices].filter(([, d]) => d.alerted.has(chat))
    if (!devices.length) return
    // As of before the look: what is written meanwhile is not over.
    const now = snowflake(Date.now()), last = await this.hub.twin.prisma.message.findFirst({ where: { channelId: chat }, orderBy: { id: 'desc' }, select: { id: true } })
    for (const [id, device] of devices) {
      const read = (await this.hub.store.readState(device.userId))[chat]
      if (last && !(read && compareSnowflakes(last.id, read) <= 0)) { this.withdrawn.add(chat); continue }
      if (!(await this.things(device.userId)).some((thing) => thing.thread === chat)) this.over(id, device, chat, now)
    }
  }

  private over(deviceId: string, device: Device, chat: string, upTo: string) {
    device.alerted.delete(chat)
    device.read.delete(chat)
    device.read.set(chat, upTo)
    if (device.read.size > READ_AT_MOST) device.read.delete(device.read.keys().next().value!)
    this.keepAlerts(deviceId, device)
  }

  // A chat that was deleted, or that he may no longer see, is never read: its alerts are over all the same, up to this moment,
  // as he may get it back. A list that cannot be read, or one without any server, says nothing of what is gone. Looked at as
  // a push goes: an open page forgets what is over here, but takes no alert of such a chat away itself.
  private async gone(deviceId: string, device: Device) {
    // As of before the list: a chat made meanwhile can have an alert already, and is not in it yet.
    const had = [...device.alerted]
    const view = await this.hub.access.view(device.userId).catch(() => null)
    if (!view?.guilds.size) return
    for (const chat of had) if (!view.listed.has(chat)) this.over(deviceId, device, chat, snowflake(Date.now() + 1))
  }

  /** An app is here again, and whether it shows the number it is told. It adds one for each alert itself until it hears a
   *  number on this line, so one comes at once, also when it is 0. */
  async here(c: DeviceConnection, shows: boolean, set?: unknown) {
    const device = this.devices.get(c.deviceId)
    if (!shows || this.hub.guests.is(c.userId)) {
      if (this.devices.delete(c.deviceId)) await this.hub.store.db.execute({ sql: 'DELETE FROM icon_numbers WHERE device_id = ?', args: [c.deviceId] })
      return
    }
    if (device?.userId === c.userId) {
      device.told = null
      // Those that came through Apple while it was away, each with the time it was set at, by its own clock.
      for (const one of Array.isArray(set) ? set.slice(-SET_AT_MOST) : [])
        if (Array.isArray(one) && Number.isSafeInteger(one[0]) && Number.isSafeInteger(one[1])) this.note(c.deviceId, c.userId, 'set', { order: one[0], ms: one[1] })
    } else {
      this.devices.set(c.deviceId, asleep(c.userId, null))
      await this.keep(c.deviceId)
    }
    this.changed(c.userId, 0)
  }

  /** What its page says of itself with its focus. */
  async page(c: DeviceConnection, waits: unknown) {
    const device = this.devices.get(c.deviceId)
    if (!device || device.userId !== c.userId) return
    // The page shows its own number now and takes away what is over, whatever Apple brought before. The alert of a chat he
    // has not read stays there, also once the app sleeps again: it is over when that chat is read.
    if (c.visible) {
      this.stands(c.deviceId, device, null)
      if (device.read.size) {
        device.read.clear()
        this.keepAlerts(c.deviceId, device)
      }
    }
    const { id, beside, threads } = (waits ?? {}) as { id?: unknown; beside?: unknown; threads?: unknown }
    if (typeof id === 'string' && id && id.length <= 64 && id !== device.said?.id && Number.isSafeInteger(beside) && (beside as number) >= 0 && Array.isArray(threads)) {
      // Of this moment: the page has heard of all that waits by now, or says it again when it has.
      const said: Said = (device.said = { id, beside: beside as number, threads: threads.filter((t): t is string => typeof t === 'string' && /^\d{1,20}$/.test(t)).slice(0, THREADS_AT_MOST), known: [] })
      said.known = (await this.things(c.userId)).map((thing) => thing.key)
      if (device.said === said) await this.keep(c.deviceId)
      this.changed(c.userId)
    }
    if (c.visible || device.pushed) return
    // It went out of sight with the right number on it: nothing to push until that changes.
    const number = (await this.beside(c.userId)).get(c.deviceId)
    if (number && !c.visible && !device.pushed) this.stands(c.deviceId, device, number)
  }

  // What stands on its icon while it sleeps, kept over a restart: else each would get a push then, with a number it has.
  private stands(deviceId: string, device: Device, number: IconNumber | null) {
    if (!device.pushed && !number) return
    device.pushed = number
    void this.hub.store.db.execute({ sql: 'UPDATE icon_numbers SET pushed = ? WHERE device_id = ?', args: [number && JSON.stringify(number), deviceId] }).catch((error) => console.error('[icon number]', error))
  }

  // Over a restart too: an alert from before it is over as well once its chat is read elsewhere.
  private keepAlerts(deviceId: string, { alerted, read }: Device) {
    const alerts = alerted.size || read.size ? JSON.stringify({ alerted: [...alerted], read: [...read] }) : null
    void this.hub.store.db.execute({ sql: 'UPDATE icon_numbers SET alerts = ? WHERE device_id = ?', args: [alerts, deviceId] }).catch((error) => console.error('[icon number]', error))
  }

  private keep(deviceId: string) {
    const { userId, said } = this.devices.get(deviceId)!
    return this.hub.store.db.execute({ sql: 'INSERT INTO icon_numbers (device_id, user_id, said) VALUES (?, ?, ?) ON CONFLICT(device_id) DO UPDATE SET user_id = excluded.user_id, said = excluded.said, pushed = CASE user_id WHEN excluded.user_id THEN pushed END, alerts = CASE user_id WHEN excluded.user_id THEN alerts END', args: [deviceId, userId, said && JSON.stringify(said)] })
  }

  // What waits for him beside his chats, as the page counts it (App.tsx useInboxCount).
  private async things(userId: string): Promise<Thing[]> {
    const { sessions, access, workspace, store, requests, planUsage } = this.hub
    const { listed } = await access.view(userId), read = await store.readState(userId)
    const things: Thing[] = []
    for (const s of sessions.list()) if (listed.has(s.id)) {
      if (s.state === 'waiting') things.push({ thread: s.id, key: `asks ${s.id} ${s.ask?.messageId ?? s.since}` })
      // One he has read the end of calls him no more (inbox-alerts.ts).
      if (s.state === 'failed' && !(s.lastMessageId && read[s.id] && compareSnowflakes(s.lastMessageId, read[s.id]!) <= 0)) things.push({ key: `failed ${s.id} ${s.since}` })
    }
    for (const form of await workspace.forms.open(userId)) things.push({ thread: form.thread_id, key: `form ${form.thread_id} ${form.id} ${form.v}` })
    for (const row of (await store.db.execute({ sql: "SELECT id, last_run_at FROM schedules WHERE user_id = ? AND kind = 'reminder' AND cron IS NULL AND status = 'done'", args: [userId] })).rows) things.push({ key: `due ${row['id']} ${row['last_run_at']}` })
    for (const row of (await store.db.execute({ sql: "SELECT id, last_run_at FROM schedules WHERE user_id = ? AND kind = 'message' AND status = 'failed'", args: [userId] })).rows) things.push({ key: `unsent ${row['id']} ${row['last_run_at']}` })
    if (access.isHubOwner(userId)) {
      for (const id of await requests.waiting()) things.push({ key: `request ${id}` })
      for (const n of planUsage.logins.current()) things.push({ key: `login ${n.id} ${n.at}` })
    }
    return things
  }

  /** The number of each of his devices that shows it. One whose page has not said a word yet lacks what only a page knows. */
  async of(userId: string): Promise<Map<string, IconNumber>> {
    // As of before the count: one that began later has seen at least as much.
    const order = (this.order = Math.max(Date.now(), this.order + 1))
    const mine = [...this.devices].filter(([, d]) => d.userId === userId)
    if (!mine.length) return new Map()
    const { listed } = await this.hub.access.view(userId)
    const [chats, things] = [(await this.hub.search.unread(userId, await this.hub.store.readState(userId), new Set(listed.keys()))).length, await this.things(userId)]
    return new Map(mine.map(([id, { said }]) => {
      const known = new Set(said?.known), theirs = new Set(said?.threads)
      const threads = new Set(things.filter((t) => t.thread && (theirs.has(t.thread) || !known.has(t.key))).map((t) => t.thread))
      return [id, { badge: chats + (said?.beside ?? 0) + threads.size + things.filter((t) => !t.thread && !known.has(t.key)).length, order }]
    }))
  }

  /** The same for an alert that goes out now. It never waits for its number: counting stands behind all that the search index
   *  still has to write. It then goes without one, and the next BADGE says it. */
  async beside(userId: string): Promise<Map<string, IconNumber>> {
    let timer: NodeJS.Timeout | undefined
    const none = new Map<string, IconNumber>()
    try {
      return await Promise.race([this.of(userId), new Promise<typeof none>((resolve) => { timer = setTimeout(() => resolve(none), this.times.beside) })])
    } catch (error) {
      console.error('[icon number]', error)
      return none
    } finally {
      clearTimeout(timer)
    }
  }

  /** What an alert through Apple says of the number. It says nothing of a 0. */
  words(number: IconNumber | undefined) {
    return number?.badge ? number : {}
  }

  /** An alert of this chat went to the app itself: it can still stand there once the app sleeps. */
  showed(deviceId: string, chat: string) {
    const device = this.devices.get(deviceId)
    if (!chat || !device) return
    // The one alerted longest ago goes first, not the one alerted first: that can be a chat he uses daily.
    const had = device.alerted.delete(chat)
    device.alerted.add(chat)
    if (device.alerted.size > ALERTED_AT_MOST) device.alerted.delete(device.alerted.keys().next().value!)
    if (!had) this.keepAlerts(deviceId, device)
  }

  /** Apple took an alert of this chat, with this number if it had one. */
  took(deviceId: string, chat: string, number: IconNumber | undefined) {
    const device = this.devices.get(deviceId)
    if (!device) return
    this.showed(deviceId, chat)
    if (number?.badge) this.brought(deviceId, device, number, 'alert')
  }

  private brought(deviceId: string, device: Device, number: IconNumber, how: 'alert' | 'quiet') {
    this.note(deviceId, device.userId, how, number)
    if (device.pushed && device.pushed.order > number.order) return
    this.stands(deviceId, device, number)
    device.wrongAt = null
  }

  // How often a number came, and how late, is known only from both sides: his recording keeps it, while it is on.
  private note(deviceId: string, userId: string, s: 'alert' | 'quiet' | 'is' | 'set', more: Record<string, number>) {
    try {
      this.hub.telemetry.hubLine(userId, deviceId, { k: 'number', s, ...more })
    } catch (error) {
      console.error('[icon number]', error)
    }
  }

  changed(userId: string, wait = SOON_MS) {
    const was = this.soon.get(userId), at = performance.now() + wait
    if (was && was.at <= at) return
    clearTimeout(was?.timer)
    const timer = setTimeout(() => {
      this.soon.delete(userId)
      void this.tell(userId).catch((error) => console.error('[icon number]', error))
    }, wait).unref()
    this.soon.set(userId, { timer, at })
  }

  // To each app that is here, also with its page open: it shows the newest once no page counts. Through Apple to one that may
  // be asleep, locked: the number, and the chats he has read elsewhere, whose alerts it takes away.
  private async tell(userId: string) {
    const { notifications, events, store } = this.hub
    const [numbers, devices, subscriptions] = [await this.of(userId), await notifications.owed.devices({ userId }), await store.pushSubscriptions()]
    for (const { id } of devices) {
      const device = this.devices.get(id), number = numbers.get(id)
      if (!device || number === undefined) continue
      if (device.told?.badge !== number.badge && !(device.told && device.told.order > number.order) && events.toApp(id, userId, 'BADGE', { count: number.badge, order: number.order })) device.told = number
      const target = subscriptions.find((t) => t.deviceId === id && notifications.apple.serviceOf(t.endpoint))
      if (!target || rehearsal()) continue
      if (device.is !== number.badge) this.note(id, userId, 'is', number)
      device.is = number.badge
      if (device.pushed?.badge === number.badge) device.wrongAt = null
      if (device.pushed?.badge === number.badge || events.inFront(id)) continue
      const now = performance.now()
      device.wrongAt ??= now
      const wait = Math.max(device.wrongAt + this.times.gather, device.pushedAt + this.times.apart) - now
      if (wait > 0) this.changed(userId, wait)
      else if (store.currentSubscription(target)) {
        device.pushedAt = now
        await this.gone(id, device)
        const result = await notifications.apple.quietly(target, { ...number, ...(device.read.size && { read: Object.fromEntries(device.read) }) })
        if (result === 'sent') this.brought(id, device, number, 'quiet')
        else if (result === 'gone') await store.dropGoneSubscription(target)
        else this.changed(userId, this.times.apart)
      }
    }
  }
}
