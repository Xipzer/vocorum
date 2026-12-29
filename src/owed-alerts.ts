// An alert counts as given when the app has answered for it.
//
// A phone that goes to sleep keeps its connection looking open for up to a minute, and then has
// none: an alert written to it was lost, and nothing knew. So every alert for an app is written down
// here before it is sent, and the app's answer takes it away (ClientEvents.ask). What is left is
// told when the device is back, in the words that fit by then.
//
// Each question and each mention waits by itself: a second one never hides the first. The ordinary
// messages of a chat wait together. Only ids are kept, never a word of an alert. Whether it still
// stands (read on another device, deleted, answered, muted, no longer theirs to see) is looked up
// just before it is told, so nothing that changes one of those has to know about this table.

import { randomUUID } from 'node:crypto'
import { inSentence } from './direction.ts'
import { RING_MS } from './dm-calls.ts'
import type { DeviceConnection } from './events.ts'
import type { Hub } from './hub.ts'
import type { PushKind, PushPayload } from './notifications.ts'

// An alert older than this is not told any more, by a push service or to an app that was away.
const DAY_MS = 24 * 3600_000
export const ALERT_LIFE_MS: Record<PushKind, number> = { message: 3600_000, mention: DAY_MS, needs_you: DAY_MS, reminder: DAY_MS, security: DAY_MS, call: RING_MS }
// Which comes first.
export const RANK: Record<PushKind, number> = { message: 0, mention: 1, needs_you: 2, reminder: 2, security: 3, call: 4 }
// A device not used for this long is owed nothing.
const IN_USE_MS = 14 * DAY_MS
// What is told one by one on return; the rest is named in one line, so a phone that was away all day
// is not a row of buzzes.
const PER_CHAT = 5
const CHATS = 3
// Questions and mentions kept per chat, more than are told: the number in the line is right after
// some were answered elsewhere.
const KEPT_PER_CHAT = 50
// How long after a failed try Apple is asked again; three times as long after each, up to a quarter of an hour.
const AGAIN_MS = 5_000
const SLOWEST_MS = 15 * 60_000

export type AppDevice = { id: string; userId: string }
// about: what the words are made from again: a message (of a chat's ordinary ones the first that is
// owed; '' for a question its bot reported without one), or a reminder's or a device's id.
export type Owed = { id: string; key: string; userId: string; kind: PushKind; channelId: string; about: string; at: number }

const owedOf = (r: Record<string, unknown>): Owed => ({ id: String(r['id']), key: String(r['key']), userId: String(r['user_id']), kind: String(r['kind']) as PushKind, channelId: String(r['channel_id']), about: String(r['about']), at: Number(r['at']) })

export class OwedAlerts {
  private readonly waits = new Set<NodeJS.Timeout>()

  constructor(private readonly hub: Hub) {}

  stop() {
    for (const timer of this.waits) clearTimeout(timer)
    this.waits.clear()
  }

  // Through Apple, if the device is still owed the alert by then: it did not answer, or Apple could
  // not be reached. Apple taking it is no answer: it keeps one alert at most for a phone that is off.
  throughApple(deviceId: string, id: string, wait = AGAIN_MS) {
    const timer = setTimeout(() => {
      this.waits.delete(timer)
      void this.toApple(deviceId, id, wait).catch((error) => console.error('[owed]', error))
    }, wait)
    timer.unref()
    this.waits.add(timer)
  }

  private async toApple(deviceId: string, id: string, wait: number) {
    const [row] = this.db.rowsNow('SELECT * FROM owed_alerts WHERE device_id = ? AND id = ?', [deviceId, id])
    if (!row) return
    const owed = owedOf(row)
    const left = ALERT_LIFE_MS[owed.kind] - (Date.now() - owed.at)
    if (left <= 0 || this.hub.presence.doNotDisturb(owed.userId)) return
    const payload = await this.hub.notifications.again(owed)
    if (payload === null) return
    if (payload && (await this.hub.notifications.toApple(deviceId, { ...payload, alert_id: id }, left)) !== 'later') return
    this.throughApple(deviceId, id, Math.min(wait * 3, SLOWEST_MS))
  }

  private get db() {
    return this.hub.store.db
  }

  // The devices with the app that an alert is meant for, connected or not.
  async devices(only: { userId?: string; deviceId?: string }): Promise<AppDevice[]> {
    const since = Date.now() - IN_USE_MS
    return (await this.hub.store.listDevices())
      .filter((d) => d.kind === 'app' && !d.revokedAt && (d.lastSeenAt ?? d.createdAt) > since && (!only.deviceId || d.id === only.deviceId))
      .map((d) => ({ id: d.id, userId: this.hub.userOf(d) }))
      .filter((d) => !only.userId || d.userId === only.userId)
  }

  // From now on these devices are owed the alert. It is in the database when this returns.
  owe(alert: Pick<PushPayload, 'kind' | 'tag' | 'channel_id'>, about: string, devices: AppDevice[]): string | null {
    if (!devices.length) return null
    const id = randomUUID()
    const at = Date.now()
    const single = alert.kind === 'mention' || alert.kind === 'needs_you' || alert.kind === 'call'
    const key = about && single ? `message:${about}` : single ? `asks:${alert.tag}` : alert.tag
    void this.db.batch([
      { sql: "DELETE FROM owed_alerts WHERE at < CASE kind WHEN 'message' THEN ? ELSE ? END", args: [at - ALERT_LIFE_MS.message, at - DAY_MS] },
      // A message that is both a mention and a question is one alert, and a question. A chat's
      // ordinary messages count from the first that is owed.
      ...devices.map((d) => ({
        sql: `INSERT INTO owed_alerts (device_id, key, user_id, kind, channel_id, about, id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(device_id, key) DO UPDATE SET id = excluded.id, at = excluded.at, kind = CASE owed_alerts.kind WHEN 'needs_you' THEN 'needs_you' ELSE excluded.kind END,
                about = CASE excluded.kind WHEN 'message' THEN owed_alerts.about ELSE excluded.about END`,
        args: [d.id, key, d.userId, alert.kind, alert.channel_id, about, id, at],
      })),
      ...(single ? devices.map((d) => ({
        sql: `DELETE FROM owed_alerts WHERE device_id = ? AND channel_id = ? AND kind IN ('mention', 'needs_you') AND key NOT IN
              (SELECT key FROM owed_alerts WHERE device_id = ? AND channel_id = ? AND kind IN ('mention', 'needs_you') ORDER BY at DESC, rowid DESC LIMIT ${KEPT_PER_CHAT})`,
        args: [d.id, alert.channel_id, d.id, alert.channel_id],
      })) : []),
    ], 'write').catch((error) => console.error('[owed]', error))
    return id
  }

  async given(deviceId: string, ids: string[]) {
    if (ids.length) await this.db.execute({ sql: 'DELETE FROM owed_alerts WHERE device_id = ? AND id IN (SELECT value FROM json_each(?))', args: [deviceId, JSON.stringify(ids)] })
  }

  // The device is here again and has said what it shows. tell() sends an alert, or with null only
  // asks whether the app is awake, and calls given() with the ids once the app has answered.
  // Questions and mentions come first, the newest first, then what is only news.
  async back(c: DeviceConnection, tell: (payload: PushPayload | null, ids: string[]) => void) {
    // They wait until a return without it, and still grow old.
    if (this.hub.presence.doNotDisturb(c.userId)) return
    const owed = (await this.db.execute({ sql: 'SELECT * FROM owed_alerts WHERE device_id = ? ORDER BY at DESC, rowid DESC', args: [c.deviceId] })).rows
      .map(owedOf)
      .sort((a, b) => RANK[b.kind] - RANK[a.kind])
    const over: string[] = []
    const chats = new Map<string, { told: number; rest: string[] }>()
    const news = { told: 0, rest: [] as string[] }
    const line = (title: string, body: string, channelId: string, ids: string[]) => tell({ kind: 'message', title, body, tag: `more-${channelId || 'chats'}`, url: channelId ? `/?channel=${channelId}` : '/', channel_id: channelId, guild_id: null, message_id: null }, ids)
    const urgent = (o: Owed) => o.kind !== 'message'
    for (const part of [owed.filter(urgent), owed.filter((o) => !urgent(o))]) {
      for (const o of part) {
        const stands = o.userId === c.userId && Date.now() - o.at < ALERT_LIFE_MS[o.kind]
        const payload = stands ? await this.hub.notifications.again(o) : null
        // The database answers within the hub's own thread: a long list lets others in between.
        await new Promise((resolve) => setImmediate(resolve))
        if (payload === undefined) continue
        // Meanwhile answered for, or it was sent again by itself.
        if (this.db.rowsNow('SELECT 1 FROM owed_alerts WHERE device_id = ? AND id = ?', [c.deviceId, o.id]).length === 0) continue
        if (!payload) {
          over.push(o.id)
          continue
        }
        const inChat = o.kind !== 'reminder' && o.kind !== 'security'
        if (inChat && c.visible && c.front && c.channelId === o.channelId) {
          tell(null, [o.id])
          continue
        }
        const group = o.kind === 'message' ? news : chats.get(o.channelId) ?? { told: 0, rest: [] }
        if (inChat && group !== news) chats.set(o.channelId, group)
        if (!inChat || group.told++ < (group === news ? CHATS : PER_CHAT)) tell({ ...payload, alert_id: o.id }, [o.id])
        else group.rest.push(o.id)
      }
      for (const [channelId, { rest }] of chats) if (rest.length) {
        // A direct chat has no name of its own: it is who writes there.
        const direct = this.hub.dms.get(channelId), place = direct ? `from ${await this.hub.notifications.other(channelId, c.userId)}` : `in ${inSentence((await this.hub.notifications.chain(channelId))?.name ?? 'one chat')}`
        line(rest.length + PER_CHAT < KEPT_PER_CHAT ? `And ${rest.length} more ${place}` : `${KEPT_PER_CHAT} or more ${place}`, direct ? 'Direct messages.' : 'Questions and mentions.', channelId, rest)
      }
      chats.clear()
    }
    if (news.rest.length) line(`And ${news.rest.length} more ${news.rest.length === 1 ? 'chat' : 'chats'}`, 'They are in your Inbox, under Unreads.', '', news.rest)
    await this.given(c.deviceId, over)
  }
}
