// The red number of an app whose window is closed: the same as that of an open one. The app cannot count it, as it is told
// only of what makes a sound, and of nothing he settles elsewhere. So the hub counts and says the whole number:
// - what red-number.ts counts of his chats, always from the hub itself;
// - what the page counts beside that (agents that wait for him, requests, reminders, failed runs). Some of it he let go on
//   that device alone, and an edition has its own, so the page says what it counts, and from then on the hub adds what has
//   come since and leaves out the agents that no longer wait.
// Only apps that can show and clear it are told (`badge: 1` in alerts.hello).

import type { DeviceConnection } from './events.ts'
import type { Hub } from './hub.ts'
import { rehearsal } from './rehearsal.ts'
import { mentionsUser, type Counted } from './red-number.ts'

// What comes together is counted once.
const SOON_MS = 500
// A number without an alert is sent through Apple no more often than this to one device.
const APPLE_MS = 10_000
const THREADS_AT_MOST = 500
// How long an alert waits for its number at most.
const BESIDE_MS = 300

/** `id`: another with each word of a page; the app repeats the last one when it connects again. `beside`: all but his chats
 *  and the threads. `threads`: those with an agent or a form that waits for him. `known`: what waited when the page said it. */
type Said = { id: string; beside: number; threads: string[]; known: string[] }
type Device = { userId: string; said: Said | null; /** The number told last on the line it has now. */ told: number | null; /** The one Apple brought last; null once its page has shown its own. */ pushed: number | null; /** On the monotonic clock. */ pushedAt: number }
// One thing that waits. Those of one thread count once.
type Thing = { key: string; thread?: string }

const DIRECT = new Set(['MESSAGE_ACK', 'MENTIONS_DISMISSED', 'MENTIONS_RESTORED', 'NOTIFICATION_SETTINGS_UPDATE', 'REMINDER_DUE', 'REMINDER_UPDATE', 'REMINDER_DELETE'])
const OWNERS = new Set(['REQUEST_CREATE', 'REQUEST_UPDATE', 'LOGIN_NEWS'])

export class IconNumbers {
  private readonly devices = new Map<string, Device>()
  private readonly soon = new Map<string, { timer: NodeJS.Timeout; at: number }>()
  // Sessions that wait or failed, as last heard.
  private readonly needs = new Set<string>()
  private unobserve: (() => void) | null = null

  constructor(private readonly hub: Hub) {}

  async start() {
    const { db } = this.hub.store
    await db.execute('CREATE TABLE IF NOT EXISTS icon_numbers (device_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, said TEXT)')
    await db.execute('DELETE FROM icon_numbers WHERE device_id NOT IN (SELECT id FROM devices WHERE revoked_at IS NULL)')
    for (const row of (await db.execute('SELECT device_id, user_id, said FROM icon_numbers')).rows)
      this.devices.set(String(row['device_id']), { userId: String(row['user_id']), said: row['said'] == null ? null : JSON.parse(String(row['said'])) as Said, told: null, pushed: null, pushedAt: -Infinity })
    this.unobserve = this.hub.twin.observeDispatches((event, data) => {
      if (!this.devices.size || !event.startsWith('MESSAGE_')) return
      const gone = event === 'MESSAGE_DELETE' || event === 'MESSAGE_DELETE_BULK'
      if (!gone && event !== 'MESSAGE_CREATE' && event !== 'MESSAGE_UPDATE') return
      const message = data as Counted & { channel_id: string }
      for (const userId of this.people())
        if (gone || message.mention_roles?.length || mentionsUser(message, userId) || this.hub.dms.isMember(userId, message.channel_id)) this.changed(userId)
    })
  }

  stop() {
    this.unobserve?.()
    for (const { timer } of this.soon.values()) clearTimeout(timer)
    this.soon.clear()
  }

  private people() {
    return new Set([...this.devices.values()].map((d) => d.userId))
  }

  /** An event of the hub: whose number it can move. */
  heard(event: string, data: unknown, userId?: string) {
    if (!this.devices.size) return
    if (DIRECT.has(event)) return userId ? this.changed(userId) : undefined
    if (OWNERS.has(event)) return this.changed(this.hub.options.config.ownerUserId)
    if (event === 'SESSION_STATE') {
      const s = data as { id: string; state?: string; removed?: boolean }
      const needs = !s.removed && (s.state === 'waiting' || s.state === 'failed')
      if (needs) this.needs.add(s.id)
      else if (!this.needs.delete(s.id)) return
    } else if (event !== 'WORKSPACE_FORM') return
    for (const person of this.people()) this.changed(person)
  }

  /** An app is here again, and whether it shows the number it is told. It adds one for each alert itself until it hears a
   *  number on this line, so one comes at once, also when it is 0. */
  async here(c: DeviceConnection, shows: boolean) {
    const device = this.devices.get(c.deviceId)
    if (!shows || this.hub.guests.is(c.userId)) {
      if (this.devices.delete(c.deviceId)) await this.hub.store.db.execute({ sql: 'DELETE FROM icon_numbers WHERE device_id = ?', args: [c.deviceId] })
      return
    }
    if (device?.userId === c.userId) device.told = null
    else {
      this.devices.set(c.deviceId, { userId: c.userId, said: null, told: null, pushed: null, pushedAt: -Infinity })
      await this.keep(c.deviceId)
    }
    this.changed(c.userId, 0)
  }

  /** What its page says of itself with its focus. */
  async page(c: DeviceConnection, waits: unknown) {
    const device = this.devices.get(c.deviceId)
    if (!device || device.userId !== c.userId) return
    // The page shows its own number now, whatever Apple brought before.
    if (c.visible) device.pushed = null
    const { id, beside, threads } = (waits ?? {}) as { id?: unknown; beside?: unknown; threads?: unknown }
    if (typeof id !== 'string' || !id || id.length > 64 || id === device.said?.id || !Number.isSafeInteger(beside) || (beside as number) < 0 || !Array.isArray(threads)) return
    // Of this moment: the page has heard of all that waits by now, or says it again when it has.
    device.said = { id, beside: beside as number, threads: threads.filter((t): t is string => typeof t === 'string' && /^\d{1,20}$/.test(t)).slice(0, THREADS_AT_MOST), known: [] }
    const said = device.said
    said.known = (await this.things(c.userId)).map((thing) => thing.key)
    if (device.said === said) await this.keep(c.deviceId)
    this.changed(c.userId)
  }

  private keep(deviceId: string) {
    const { userId, said } = this.devices.get(deviceId)!
    return this.hub.store.db.execute({ sql: 'INSERT INTO icon_numbers (device_id, user_id, said) VALUES (?, ?, ?) ON CONFLICT(device_id) DO UPDATE SET user_id = excluded.user_id, said = excluded.said', args: [deviceId, userId, said && JSON.stringify(said)] })
  }

  // What waits for him beside his chats, as the page counts it (App.tsx useInboxCount).
  private async things(userId: string): Promise<Thing[]> {
    const { sessions, access, workspace, store, requests, planUsage } = this.hub
    const { listed } = await access.view(userId)
    const things: Thing[] = []
    for (const s of sessions.list()) if (listed.has(s.id)) {
      if (s.state === 'waiting') things.push({ thread: s.id, key: `asks ${s.id} ${s.ask?.messageId ?? s.since}` })
      if (s.state === 'failed') things.push({ key: `failed ${s.id} ${s.since}` })
    }
    for (const form of await workspace.forms.open(userId)) things.push({ thread: form.thread_id, key: `form ${form.thread_id} ${form.id} ${form.v}` })
    for (const row of (await store.db.execute({ sql: "SELECT id, last_run_at FROM schedules WHERE user_id = ? AND kind = 'reminder' AND cron IS NULL AND status = 'done'", args: [userId] })).rows) things.push({ key: `due ${row['id']} ${row['last_run_at']}` })
    if (access.isHubOwner(userId)) {
      for (const id of await requests.waiting()) things.push({ key: `request ${id}` })
      for (const n of planUsage.logins.current()) things.push({ key: `login ${n.id} ${n.at}` })
    }
    return things
  }

  /** The number of each of his devices that shows it. One whose page has not said a word yet lacks what only a page knows. */
  async of(userId: string): Promise<Map<string, number>> {
    const mine = [...this.devices].filter(([, d]) => d.userId === userId)
    if (!mine.length) return new Map()
    const { listed } = await this.hub.access.view(userId)
    const [chats, things] = [(await this.hub.search.unread(userId, await this.hub.store.readState(userId), new Set(listed.keys()))).length, await this.things(userId)]
    return new Map(mine.map(([id, { said }]) => {
      const known = new Set(said?.known), theirs = new Set(said?.threads)
      const threads = new Set(things.filter((t) => t.thread && (theirs.has(t.thread) || !known.has(t.key))).map((t) => t.thread))
      return [id, chats + (said?.beside ?? 0) + threads.size + things.filter((t) => !t.thread && !known.has(t.key)).length]
    }))
  }

  /** The same for an alert that goes out now. It never waits for its number: counting stands behind all that the search index
   *  still has to write. It then goes without one, and the next BADGE says it. */
  async beside(userId: string): Promise<Map<string, number>> {
    let timer: NodeJS.Timeout | undefined
    const none = new Map<string, number>()
    try {
      return await Promise.race([this.of(userId), new Promise<typeof none>((resolve) => { timer = setTimeout(() => resolve(none), BESIDE_MS) })])
    } catch (error) {
      console.error('[icon number]', error)
      return none
    } finally {
      clearTimeout(timer)
    }
  }

  /** An alert took this number along. */
  took(deviceId: string, number: number | undefined) {
    const device = this.devices.get(deviceId)
    if (device && number !== undefined) device.pushed = number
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
  // be asleep, where the owner allows that (config openNumber): the number is the one thing Apple could read.
  private async tell(userId: string) {
    const { notifications, events, store, options } = this.hub
    const [numbers, devices, subscriptions] = [await this.of(userId), await notifications.owed.devices({ userId }), await store.pushSubscriptions()]
    for (const { id } of devices) {
      const device = this.devices.get(id), number = numbers.get(id)
      if (!device || number === undefined) continue
      if (device.told !== number && events.toApp(id, userId, 'BADGE', { count: number })) device.told = number
      const target = options.config.openNumber && subscriptions.find((t) => t.deviceId === id && notifications.apple.serviceOf(t.endpoint))
      if (!target || device.pushed === number || events.inFront(id) || rehearsal()) continue
      const since = performance.now() - device.pushedAt
      if (since < APPLE_MS) this.changed(userId, APPLE_MS - since)
      else if (store.currentSubscription(target)) {
        device.pushedAt = performance.now()
        if ((await notifications.apple.number(target, number)) === 'sent') device.pushed = number
      }
    }
  }
}
