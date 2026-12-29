// "Open on Another Device": a person sends one of their own devices a place in the app, and that device
// shows a notice to press. Nothing opens by itself, nothing is kept, and no device of another person can
// be named. The place comes as the app's own address, is read into its parts, each part is looked up with
// the sender's rights, and the address sent on is built from those parts, never the text that came.
//
//   #/c/<chat>   #/c/<chat>/<message>   #/c/<chat>?w=<item>[@<version>]   #/c/<chat>?w=a:<attachment>
//
// What a device cannot confirm (it has no passkey and no key behind a user check) is sent on in the same
// way, to every device of the person that can (toConfirm): there he presses the notice and confirms. One
// that is asleep has it when he opens the app, for as long as it still waits.
//
//   #/requests/<request>   #/x/terminal   #/settings/secrets   #/settings/backup   #/settings/health
import { P } from './access.ts'
import { HttpError } from './auth.ts'
import { inSentence } from './direction.ts'
import type { Hub } from './hub.ts'
import { spoilerFile } from './spoiler-files.ts'
import { SPOILER_WORD } from './spoiler-text.ts'

export const OPEN_ELSEWHERE_FEATURE = 'open-elsewhere'
/** What a window says it takes (its focus message), so one too old to show the notice is not counted as reached. */
export const OPEN_HERE_FORM = 'open-here'

/** The same for what waits for a confirm. */
export const CONFIRM_HERE_FORM = 'confirm-here'

export type Place = { chat: string; message?: string; item?: string; v?: number; file?: string }
type From = { name: string; platform: string | null }
export type OpenHere = { from: From; url: string; chat_id: string; kind: 'chat' | 'message' | 'item' | 'file'; title: string | null }
export type ConfirmHere = { from: From; url: string; kind: 'request' | 'page'; title: string }
// shown: in a window he has in front. alerted: a notification went out. waits: until he opens the app there.
export type AskedOn = { id: string; name: string; how: 'shown' | 'alerted' | 'waits' }

const ID = '\\d{1,20}'
const CHAT = new RegExp(`^#/c/(${ID})$`)
const MESSAGE = new RegExp(`^#/c/(${ID})/(${ID})$`)
const FILE = new RegExp(`^#/c/(${ID})\\?w=a:(${ID})$`)
const ITEM = new RegExp(`^#/c/(${ID})\\?w=([a-z0-9-]{1,64})(?:@(\\d{1,9}))?$`)

export function readPlace(url: unknown): Place | null {
  if (typeof url !== 'string' || url.length > 200) return null
  let m: RegExpExecArray | null
  if ((m = CHAT.exec(url))) return { chat: m[1]! }
  if ((m = MESSAGE.exec(url))) return { chat: m[1]!, message: m[2]! }
  if ((m = FILE.exec(url))) return { chat: m[1]!, file: m[2]! }
  if ((m = ITEM.exec(url))) return { chat: m[1]!, item: m[2]!, ...(m[3] && { v: Number(m[3]) }) }
  return null
}

export function placeUrl(p: Place): string {
  if (p.message) return `#/c/${p.chat}/${p.message}`
  if (p.file) return `#/c/${p.chat}?w=a:${p.file}`
  if (p.item) return `#/c/${p.chat}?w=${p.item}${p.v ? `@${p.v}` : ''}`
  return `#/c/${p.chat}`
}

const REQUEST = /^#\/requests\/([0-9a-f]{12})$/
const PAGES: Record<string, string> = { '#/x/terminal': 'Terminal', '#/settings/secrets': 'Secrets', '#/settings/backup': 'Backup', '#/settings/health': 'Setup and health' }
const WAITS_MS = 10 * 60_000

const MOST = 10
const PER_MS = 60_000

export class OpenElsewhere {
  private asked = new Map<string, number[]>()
  // What each device is still to show him, the last one only.
  private waiting = new Map<string, { userId: string; data: ConfirmHere; until: number }>()
  constructor(private readonly hub: Hub) {}

  async send(from: { userId: string; device: { id: string; name: string; local?: boolean } }, to: string, url: unknown): Promise<{ reached: boolean }> {
    if (to === from.device.id) throw new HttpError(400, 'Choose another device')
    const place = readPlace(url)
    if (!place) throw new HttpError(400, 'url must be a place in the app')
    this.count(from.userId)
    const what = await this.look(from.userId, place)
    const platform = (await this.hub.store.deviceApps()).get(from.device.id)?.platform ?? null
    // Asked last, after every wait: what he may read can have changed meanwhile.
    if (!(await this.hub.access.can(from.userId, place.chat, place.message || place.item || place.file ? P.READ_MESSAGE_HISTORY : 0n))) throw new HttpError(404, 'Unknown channel')
    const data: OpenHere = { from: { name: this.hub.nameElsewhere(from.device), platform }, url: placeUrl(place), chat_id: place.chat, ...what }
    return { reached: this.hub.events.toWindow(to, from.userId, OPEN_HERE_FORM, 'OPEN_HERE', data) }
  }

  /** Asks for a confirm on every other device of the person that can give one. */
  async toConfirm(from: { userId: string; device: { id: string; name: string; local?: boolean } }, url: unknown): Promise<{ devices: AskedOn[] }> {
    const what = await this.confirmable(from.userId, url)
    if (!what) throw new HttpError(404, 'That no longer waits for an answer')
    this.count(from.userId)
    const others = (await this.confirmers(from.userId)).filter((d) => d.id !== from.device.id)
    if (!others.length) throw new HttpError(409, 'No other device of yours can confirm this')
    const platform = (await this.hub.store.deviceApps()).get(from.device.id)?.platform ?? null
    const data: ConfirmHere = { from: { name: this.hub.nameElsewhere(from.device), platform }, url: url as string, ...what }
    const devices: AskedOn[] = []
    for (const { id, name } of others) {
      this.waiting.set(id, { userId: from.userId, data, until: performance.now() + WAITS_MS })
      if (await this.showWaiting(id)) {
        devices.push({ id, name, how: 'shown' })
        continue
      }
      const { sent } = await this.hub.notifications.pushAll({ kind: 'needs_you', title: 'Confirm on this device', body: what.kind === 'request' ? what.title : `Open ${inSentence(what.title)}`, tag: `confirm-${data.url}`, url: `/${data.url}`, channel_id: '', guild_id: null, message_id: null }, { deviceId: id })
      devices.push({ id, name, how: sent ? 'alerted' : 'waits' })
    }
    return { devices }
  }

  /** A window of this device came to the front: it gets what waits there for him, if that still waits. */
  async showWaiting(device: string): Promise<boolean> {
    const mine = this.waiting.get(device)
    if (!mine) return false
    const over = mine.until < performance.now() || !(await this.hub.store.canConfirm(device)) || !(await this.confirmable(mine.userId, mine.data.url).catch(() => null))
    if (this.waiting.get(device) !== mine) return false
    if (over) {
      this.waiting.delete(device)
      return false
    }
    if (!this.hub.events.inFront(device) || !this.hub.events.toWindow(device, mine.userId, CONFIRM_HERE_FORM, 'CONFIRM_HERE', mine.data)) return false
    this.waiting.delete(device)
    return true
  }

  /** He is there: this device has nothing more to show for it, and a page he opened on one that
   *  can confirm needs no other (the one that asked stands on that page itself). A request still waits on the rest:
   *  opening it decides nothing. */
  async opened(from: { userId: string; device: { id: string } }, url: unknown) {
    if (typeof url !== 'string' || !(REQUEST.test(url) || Object.hasOwn(PAGES, url))) throw new HttpError(400, 'url must be a place in the app')
    const page = Object.hasOwn(PAGES, url) && (await this.hub.store.canConfirm(from.device.id))
    let had = false
    for (const [device, w] of this.waiting) if (w.userId === from.userId && w.data.url === url && (page || device === from.device.id)) had = this.waiting.delete(device)
    if (page) this.hub.events.send('CONFIRM_OVER', { url }, { userId: from.userId })
    return { waited: had }
  }

  /** The signed-in devices of this person with something to confirm with, the one used last first. */
  async confirmers(userId: string): Promise<Array<{ id: string; name: string }>> {
    const devices = (await this.hub.store.listDevices()).filter((d) => !d.revokedAt && this.hub.userOf(d) === userId)
    const can = await this.hub.store.confirmers(devices.map((d) => d.id))
    return devices.filter((d) => can.has(d.id)).sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0)).map((d) => ({ id: d.id, name: this.hub.nameElsewhere(d) }))
  }

  devicesChanged() {
    this.hub.events.send('CONFIRM_ON', null, { shape: async (userId) => ({ devices: await this.confirmers(userId) }) })
  }

  private async confirmable(userId: string, url: unknown): Promise<Pick<ConfirmHere, 'kind' | 'title'> | null> {
    if (typeof url !== 'string') throw new HttpError(400, 'url must be a place in the app')
    const page = Object.hasOwn(PAGES, url) ? PAGES[url] : undefined
    if (page) return { kind: 'page', title: page }
    const id = REQUEST.exec(url)?.[1]
    if (!id) throw new HttpError(400, 'url must be a place in the app')
    if (!this.hub.access.isHubOwner(userId)) throw new HttpError(403, 'Only the hub owner decides requests')
    const request = (await this.hub.requests.list('pending')).find((r) => r.id === id)
    return request ? { kind: 'request', title: request.summary } : null
  }

  // What the place is, and its name as the hub knows it. A direct message has none: the app names it.
  private async look(userId: string, p: Place): Promise<Pick<OpenHere, 'kind' | 'title'>> {
    const chat = await this.hub.access.viewable(userId, p.chat)
    if (!p.message && !p.item && !p.file) return { kind: 'chat', title: chat.name }
    if (!(await this.hub.access.can(userId, p.chat, P.READ_MESSAGE_HISTORY))) throw new HttpError(404, 'Unknown channel')
    if (p.message) {
      if (!(await this.hub.twin.prisma.message.findFirst({ where: { id: p.message, channelId: p.chat }, select: { id: true } }))) throw new HttpError(404, 'Unknown message')
      return { kind: 'message', title: chat.name }
    }
    if (p.item) {
      const item = await this.hub.workspace.named(p.chat, p.item)
      if (!item || (p.v ?? 1) > item.v || p.v === 0) throw new HttpError(404, 'Unknown item')
      return { kind: 'item', title: item.title }
    }
    const file = await this.hub.fileIn(p.chat, p.file!)
    if (!file) throw new HttpError(404, 'Unknown file')
    return { kind: 'file', title: spoilerFile(file) ? SPOILER_WORD : file.filename }
  }

  private count(userId: string) {
    const now = performance.now()
    const recent = (this.asked.get(userId) ?? []).filter((at) => now - at < PER_MS)
    if (recent.length >= MOST) throw new HttpError(429, 'Too many at once. Try again in a minute.')
    this.asked.set(userId, [...recent, now])
  }
}
