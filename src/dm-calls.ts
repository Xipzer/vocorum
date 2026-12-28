// A call in a direct message. The room is a voice channel's (voice.ts): the same frames, mute,
// deafen and speaking. Here is what a voice channel has not: it rings the other person, it leaves
// one line in the chat, and it alerts him when he has no window in front. Nobody but the two people
// learns of it: no VOICE_STATE_UPDATE, no bot, no line in the hub's log.
//
// Who is in it is asked of the room each time (sync), so a call can never outlive its people. The
// calls themselves are in memory only: one that a stopped hub left open is ended at the next start.

import { MessageType } from 'discord-api-types/v10'
import { HttpError } from './auth.ts'
import type { Hub } from './hub.ts'

// In /client/state features.
export const DM_CALL_FEATURE = 'dm-call-v1'
// How long it rings before it stops by itself.
export const RING_MS = 45_000
const RING_AGAIN_MS = 10_000

export type DmCall = {
  channel_id: string
  by: string
  since: number
  ringing: string[]
  until: number | null
  people: Array<{ user_id: string; self_mute: boolean; self_deaf: boolean }>
}
// A message's `call`, as Discord has it.
export type CallLine = { participants: string[]; ended_timestamp: string | null }

type Call = {
  channelId: string
  by: string
  since: number
  ringing: Set<string>
  // Of those, whoever does not want to be disturbed. Only he is told that it does not ring for him.
  quiet: Set<string>
  until: number | null
  timer: NodeJS.Timeout | null
  // The last ring, on the monotonic clock.
  rang: number
  declined: boolean
  // Everyone who has been in it.
  joined: Set<string>
  // The message's id once it is written; each change of it waits for the one before.
  line: Promise<string | null>
}

export class DmCalls {
  private calls = new Map<string, Call>()
  private leftOpen: string[] = []
  // Tests shorten them.
  ringMs = RING_MS
  ringAgainMs = RING_AGAIN_MS

  constructor(private readonly hub: Hub) {}

  // Read before the port opens, so that no call of this hub is among them.
  async start() {
    this.leftOpen = (await this.hub.twin.prisma.message.findMany({
      where: { channelId: { in: this.hub.dms.ids() }, type: MessageType.Call, extra: { contains: '"ended_timestamp":null' } }, select: { id: true },
    })).map((m) => m.id)
  }

  // Calls the last hub was killed in: over by now. When exactly nobody knows.
  async endLeftOpen() {
    for (const id of this.leftOpen.splice(0)) {
      const row = await this.hub.twin.prisma.message.findUnique({ where: { id }, select: { extra: true } })
      if (row) await this.change(id, { ...callOf(row.extra)!, ended_timestamp: new Date().toISOString() })
    }
  }

  async stop() {
    const calls = [...this.calls.values()]
    this.calls.clear()
    for (const call of calls) this.silence(call)
    await Promise.all(calls.map((call) => this.write(call, true)))
  }

  for(userId: string): DmCall[] {
    return [...this.calls.values()].filter((call) => this.hub.dms.isMember(userId, call.channelId)).map((call) => this.shown(call, userId))
  }

  rings(channelId: string, userId: string) {
    const call = this.calls.get(channelId)
    return Boolean(call?.ringing.has(userId) && !call.quiet.has(userId))
  }

  /** When it stops ringing by itself. */
  until(channelId: string) {
    return this.calls.get(channelId)?.until ?? null
  }

  // Someone came, left, or muted himself: voice.ts says so after the room has changed.
  // `rings`: false where a friend's Vocorum says that he is in it, and not that he calls now (connect-calls.ts).
  sync(channelId: string, rings = true) {
    const people = this.hub.voice.peopleIn(channelId).map((p) => p.user_id)
    let call = this.calls.get(channelId)
    if (!people.length) return call && this.over(call)
    const starts = !call
    if (!call) {
      call = { channelId, by: people[0]!, since: Date.now(), ringing: new Set(), quiet: new Set(), until: null, timer: null, rang: -Infinity, declined: false, joined: new Set(), line: Promise.resolve(null) }
      this.calls.set(channelId, call)
    }
    const came = people.filter((id) => !call.joined.has(id))
    for (const id of came) call.joined.add(id)
    if (people.some((id) => call.ringing.has(id))) this.silence(call)
    if (came.length) void this.write(call, false)
    if (starts && rings) this.startRinging(call)
    this.tell(call)
  }

  ring(channelId: string, userId: string) {
    const call = this.of(channelId)
    if (!call || !this.hub.voice.peopleIn(channelId).some((p) => p.user_id === userId)) throw new HttpError(403, 'You are not in this call')
    if (performance.now() - call.rang < this.ringAgainMs) throw new HttpError(429, 'It rang a moment ago. Try again in a few seconds.')
    if (call.ringing.size) return
    this.startRinging(call)
    this.tell(call)
    this.hub.friends.calls.rang(channelId, userId)
  }

  decline(channelId: string, userId: string) {
    const call = this.of(channelId)
    if (!call?.ringing.has(userId)) return
    call.declined = true
    this.silence(call)
    this.tell(call)
    this.hub.friends.calls.declined(channelId, userId)
  }

  // He chose Do Not Disturb while it rang: over for him, and for the caller it rings on.
  hush(userId: string) {
    for (const call of this.calls.values()) {
      if (!this.rings(call.channelId, userId)) continue
      call.quiet.add(userId)
      this.tell(call, [userId])
    }
  }

  private of(channelId: string) {
    if (!this.hub.dms.get(channelId)) throw new HttpError(404, 'Unknown direct message')
    return this.calls.get(channelId)
  }

  // The other person, unless he is in it. On Do Not Disturb he hears nothing of it, and the caller
  // sees what he always sees when nobody answers.
  private startRinging(call: Call) {
    const here = new Set(this.hub.voice.peopleIn(call.channelId).map((p) => p.user_id))
    const rang = (call.rang = performance.now())
    call.declined = false
    const others = this.hub.dms.people(call.channelId).filter((id) => !here.has(id))
    if (!others.length) return
    call.ringing = new Set(others)
    call.quiet = new Set(others.filter((id) => this.hub.presence.doNotDisturb(id)))
    call.until = Date.now() + this.ringMs
    call.timer = setTimeout(() => {
      this.silence(call)
      this.tell(call)
    }, this.ringMs)
    call.timer.unref()
    for (const id of others) if (!call.quiet.has(id)) this.hub.notifications.calling(id, call.channelId, call.line, () => call.rang === rang && this.calls.get(call.channelId) === call && this.rings(call.channelId, id))
  }

  private silence(call: Call) {
    if (call.timer) clearTimeout(call.timer)
    call.timer = null
    call.until = null
    call.ringing.clear()
    call.quiet.clear()
  }

  private over(call: Call) {
    this.calls.delete(call.channelId)
    this.silence(call)
    this.tell(call)
    const written = this.write(call, true)
    // Whoever declined knows of it. Where nothing rang nobody called: a friend sits in his room yet, after a restart here (connect-calls.ts).
    if (call.joined.size === 1 && !call.declined && call.rang > -Infinity) void written.then((id) => (id ? this.hub.notifications.missedCall(id) : undefined)).catch((error) => console.error('[calls]', error))
  }

  private shown(call: Call, viewer: string): DmCall {
    const quiet = call.quiet.has(viewer)
    return { channel_id: call.channelId, by: call.by, since: call.since, ringing: quiet ? [] : [...call.ringing], until: quiet ? null : call.until, people: this.hub.voice.peopleIn(call.channelId) }
  }

  // Each his own view of it, as it is now and not as it is when his window's turn comes.
  private tell(call: Call, to = this.hub.dms.people(call.channelId)) {
    const views = new Map(to.map((id) => [id, this.shown(call, id)]))
    this.hub.events.send('DM_CALL', { channel_id: call.channelId }, { channelId: call.channelId, users: new Set(to), shape: (id) => views.get(id) ?? null })
  }

  // The one line of the call, written when it starts and changed as people join and when it ends.
  private write(call: Call, ended: boolean) {
    const line: CallLine = { participants: [...call.joined], ended_timestamp: ended ? new Date().toISOString() : null }
    return (call.line = call.line.then(async (id) => {
      try {
        if (id) await this.change(id, line)
        else id = (await this.hub.twin.simulateUserMessage({ channelId: call.channelId, userId: call.by, content: '', type: MessageType.Call, extra: { call: line } })).id
      } catch (error) {
        console.error('[calls]', error)
      }
      return id
    }))
  }

  // No edit of its words, so no edited mark. A line deleted meanwhile stays deleted.
  private async change(id: string, call: CallLine) {
    const { count } = await this.hub.twin.prisma.message.updateMany({ where: { id }, data: { extra: JSON.stringify({ call }) } })
    if (count) await this.hub.events.messageChanged(id)
  }
}

export const callOf = (extra: string | null) => (JSON.parse(extra ?? '{}') as { call?: CallLine }).call
