// A call with a friend in another Vocorum (docs/connect.md, "A call"). Each side has its own room, the ordinary one of a direct
// message (voice.ts, dm-calls.ts), and in it a guest who stands for the other. So it rings, alerts and leaves its line in the chat
// as any call does, and each hub writes its own line.
//
//   Sam ─▶ Sam's room ─▶ his guest "Robin" ─sealed, over the road─▶ Robin's hub ─▶ her guest "Sam" ─▶ Robin's room ─▶ Robin
//
// The two hubs tell each other one thing, `call`: whether their own person is in the room, muted, deafened. It is said at every
// change and every few seconds of a call, so one that vanished is out of the room soon, and nothing needs to be undone.
import type { Friend, Friends } from './connect.ts'
import type { Hub } from './hub.ts'
import type { Answer } from './road.ts'
import type { Guest } from './voice.ts'

const MINUTE = 60_000
// Tests shorten them. `rings`: how often a friend's hub may begin a call here in ten minutes; one that does more is not heard.
export const CALLS = { again: 5_000, gone: 20_000, rings: 10 }
/** What a hub says it can, in `hello`. */
export const CAN = ['call']

type Presence = { on: boolean; mute: boolean; deaf: boolean }
type Kept = {
  /** The friend, in the room here. */
  guest: Guest | null; late: NodeJS.Timeout | null
  /** The number of what he said last, so an old word changes nothing. */
  heard: number
  /** What is to be told of this side's person, and its number. */
  now: string; n: number; ring: boolean; no: boolean
  busy: boolean; again: boolean; next: NodeJS.Timeout | null
  can: boolean; began: number[]
}

export class FriendCalls {
  private kept = new Map<string, Kept>()

  constructor(private readonly hub: Hub, private readonly friends: Friends) {}

  /** `yes`; `away`: his computer can't be reached now; `old`: his Vocorum knows no calls. */
  state(f: Friend): 'yes' | 'away' | 'old' {
    return !this.friends.reached(f) ? 'away' : this.of(f).can ? 'yes' : 'old'
  }
  /** Why he can't be called in this chat now, or null. */
  note(channelId: string): string | null {
    const f = this.friends.inChat(channelId), s = f && this.state(f)
    return !s || s === 'yes' || this.of(f).guest ? null : s === 'away' ? `${f.name} can’t be reached right now.` : `${f.name}’s Vocorum can’t take calls yet.`
  }

  knows(f: Friend, can: unknown) {
    const k = this.of(f), now = Array.isArray(can) && can.includes('call')
    if (k.can === now) return
    k.can = now
    this.hub.events.send('FRIENDS_CHANGED', {}, { userId: f.owner })
  }

  // --- this side's person

  /** Somebody came into this chat's room, left it or muted himself. */
  changed(channelId: string) {
    const f = this.friends.inChat(channelId)
    if (!f) return
    const k = this.of(f), mine = this.mine(f), now = JSON.stringify(mine)
    if (now === k.now) return
    if (mine.on && !(JSON.parse(k.now) as Presence).on) k.ring = true
    k.now = now
    k.n = Math.max(Date.now(), k.n + 1)
    this.friends.calling(f, mine.on || k.guest !== null)
    void this.tell(f)
  }
  rang(channelId: string, by: string) { this.also(channelId, by, 'ring') }
  declined(channelId: string, by: string) { this.also(channelId, by, 'no') }
  private also(channelId: string, by: string, what: 'ring' | 'no') {
    const f = this.friends.inChat(channelId)
    if (!f || by !== f.owner) return
    this.of(f)[what] = true
    void this.tell(f)
  }

  private mine(f: Friend): Presence {
    const p = this.hub.voice.peopleIn(f.channel).find((x) => x.user_id === f.owner)
    return { on: p !== undefined, mute: p?.self_mute ?? false, deaf: p?.self_deaf ?? false }
  }

  // One at a time, and always what is so now.
  private async tell(f: Friend) {
    const k = this.of(f)
    if (k.busy) return void (k.again = true)
    k.busy = true
    if (k.next) clearTimeout(k.next)
    k.next = null
    try {
      do {
        k.again = false
        // It rings over there for as long as it does here.
        const ring = k.ring && this.hub.dmCalls.rings(f.channel, f.id), no = k.no && k.guest !== null
        k.ring = k.no = false
        const a = await this.friends.ask(f, { op: 'call', ...this.said(k), ...(ring && { ring }), ...(no && { no }) }).catch((error) => { if (ring) k.ring = true; if (no) k.no = true; throw error })
        if (a.ok) this.hear(f, a, false)
      } while (k.again)
    } catch { /* away: said again below, and over there he is out of the room soon */ } finally { k.busy = false }
    if (this.kept.get(f.id) !== k || f.state !== 'on') return
    if (k.again || k.no || this.mine(f).on) k.next = setTimeout(() => void this.tell(f), k.again ? 0 : CALLS.again).unref()
  }
  private said = (k: Kept) => ({ ...(JSON.parse(k.now) as Presence), n: k.n })

  // --- the friend

  /** `call`, as his hub says it. The answer is what is so here. */
  heard(f: Friend, q: Record<string, unknown>): Answer {
    // He asks, so he can.
    this.knows(f, CAN)
    if (!this.hear(f, q, q['ring'] === true)) return { ok: false, why: 'busy' }
    if (q['no'] === true) this.hub.dmCalls.decline(f.channel, f.id)
    return { ok: true, ...this.said(this.of(f)) }
  }

  private hear(f: Friend, a: Record<string, unknown>, ring: boolean): boolean {
    const k = this.of(f), n = a['n']
    if (!Number.isSafeInteger(n) || (n as number) < k.heard) return true
    k.heard = n as number
    if (a['on'] !== true) { this.out(f, k); return true }
    // It rings anew: a No that never got over there was to the ring before.
    if (ring) k.no = false
    const mute = a['mute'] === true, deaf = a['deaf'] === true
    if (k.guest) {
      k.guest.state(mute, deaf)
      if (ring && this.often(f, k)) try { this.hub.dmCalls.ring(f.channel, f.id) } catch { /* it rang a moment ago */ }
    } else {
      if (!this.often(f, k)) return false
      this.friends.calling(f, true)
      k.guest = this.hub.voice.guest(f.id, f.channel, { mute, deaf, ring }, (opus) => this.friends.sound(f, opus))
    }
    if (k.late) clearTimeout(k.late)
    k.late = setTimeout(() => this.out(f, k), CALLS.gone).unref()
    return true
  }

  /** Whether he may ring once more. An answer is no call. */
  private often(f: Friend, k: Kept) {
    if (this.mine(f).on) return true
    const now = Date.now()
    k.began = k.began.filter((t) => t > now - 10 * MINUTE)
    return k.began.length < CALLS.rings && k.began.push(now) > 0
  }

  /** What he says. It goes to the one person in the room here, if he is in it. */
  sound(f: Friend, opus: Buffer) {
    this.kept.get(f.id)?.guest?.say(opus)
  }

  private out(f: Friend, k: Kept) {
    if (k.late) clearTimeout(k.late)
    k.late = null
    const guest = k.guest
    if (!guest) return
    k.guest = null
    guest.leave()
    this.friends.calling(f, this.mine(f).on)
  }

  // --- the line, and the end

  /** A line stands again: his hub hears at once how it is here. */
  line(f: Friend) {
    const k = this.of(f), on = this.mine(f).on
    // Nothing old comes on a new line, and the clock over there may have been put back while it was away.
    k.heard = 0
    this.friends.calling(f, on || k.guest !== null)
    if (on) void this.tell(f)
  }
  clear(f: Friend) {
    const k = this.kept.get(f.id)
    if (!k) return
    this.out(f, k)
    if (k.next) clearTimeout(k.next)
    this.kept.delete(f.id)
    // The person here may still sit in the room. Nobody asks for this friend again, and a call that counts keeps every file slow.
    this.friends.calling(f, false)
  }
  stop() { for (const f of this.friends.all()) this.clear(f) }

  private of(f: Friend): Kept {
    let k = this.kept.get(f.id)
    if (!k) this.kept.set(f.id, (k = { guest: null, late: null, heard: 0, now: '{"on":false,"mute":false,"deaf":false}', n: Date.now(), ring: false, no: false, busy: false, again: false, next: null, can: false, began: [] }))
    return k
  }
}
