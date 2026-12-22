// "Open on Another Device": a person sends one of their own devices a place in the app, and that device
// shows a notice to press. Nothing opens by itself, nothing is kept, and no device of another person can
// be named. The place comes as the app's own address, is read into its parts, each part is looked up with
// the sender's rights, and the address sent on is built from those parts, never the text that came.
//
//   #/c/<chat>   #/c/<chat>/<message>   #/c/<chat>?w=<item>[@<version>]   #/c/<chat>?w=a:<attachment>
import { P } from './access.ts'
import { HttpError } from './auth.ts'
import type { Hub } from './hub.ts'
import { spoilerFile } from './spoiler-files.ts'
import { SPOILER_WORD } from './spoiler-text.ts'

export const OPEN_ELSEWHERE_FEATURE = 'open-elsewhere'
/** What a window says it takes (its focus message), so one too old to show the notice is not counted as reached. */
export const OPEN_HERE_FORM = 'open-here'

export type Place = { chat: string; message?: string; item?: string; v?: number; file?: string }
export type OpenHere = { from: { name: string; platform: string | null }; url: string; chat_id: string; kind: 'chat' | 'message' | 'item' | 'file'; title: string | null }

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

const MOST = 10
const PER_MS = 60_000

export class OpenElsewhere {
  private asked = new Map<string, number[]>()
  constructor(private readonly hub: Hub) {}

  async send(from: { userId: string; device: { id: string; name: string } }, to: string, url: unknown): Promise<{ reached: boolean }> {
    if (to === from.device.id) throw new HttpError(400, 'Choose another device')
    const place = readPlace(url)
    if (!place) throw new HttpError(400, 'url must be a place in the app')
    this.count(from.userId)
    const what = await this.look(from.userId, place)
    const platform = (await this.hub.store.deviceApps()).get(from.device.id)?.platform ?? null
    // Asked last, after every wait: what he may read can have changed meanwhile.
    if (!(await this.hub.access.can(from.userId, place.chat, place.message || place.item || place.file ? P.READ_MESSAGE_HISTORY : 0n))) throw new HttpError(404, 'Unknown channel')
    const data: OpenHere = { from: { name: from.device.name, platform }, url: placeUrl(place), chat_id: place.chat, ...what }
    return { reached: this.hub.events.toWindow(to, from.userId, OPEN_HERE_FORM, 'OPEN_HERE', data) }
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
