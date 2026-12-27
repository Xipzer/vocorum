// A call in a direct message (friends-app-contract.md section 3): what the hub says of it, and starting one. The room
// is a voice channel's (voice.ts, Voice.tsx); here is only what a voice channel has not.

import type { Channel, DmCall, HubState, VoiceState } from '../api.ts'
import { dmName, dmUser, isDm, store } from '../store.ts'
import { join } from '../voice.ts'

export type RoomPerson = VoiceState & { /** Not in it: it rings for that person. */ ringing?: boolean }

/** A voice room's name: the channel's, or the other person's. */
export const roomName = (channel: Channel, me: string) => (isDm(channel) ? dmName(channel, me) : (channel.name ?? ''))

export const callIn = (state: HubState, channelId: string): DmCall | undefined => state.dm_calls?.find((c) => c.channel_id === channelId)

/** Who is in the call of a direct message, and for whom it rings. */
export function callPeople(state: HubState, channel: Channel): RoomPerson[] {
  const call = callIn(state, channel.id)
  const other = dmUser(channel, state.me.id)?.id
  // Until the hub has said that it rings, it is about to.
  const ringing = call ? call.ringing : other ? [other] : []
  return [...(call?.people ?? []), ...ringing.map((user_id) => ({ user_id, ringing: true }))].map((p) => ({ ...p, channel_id: channel.id }))
}

/** A person, on a hub that carries such calls. */
export function canCall(state: HubState, channel: Channel) {
  const other = dmUser(channel, state.me.id)
  return channel.type === 1 && !channel.machine && Boolean(other) && !other!.bot && !other!.pending && other!.id !== state.me.id && !store.data.friends?.some((f) => f.channel_id === channel.id) && state.features?.includes('dm-call-v1') === true
}

/** Starts the call, or answers: in a press, so an iPhone plays its sound. The microphone is on, as in any call to a person. */
export function call(channel: Channel) {
  const me = store.data.state?.me.id
  if (me) void join(channel.id, me, { title: dmName(channel, me), person: true })
}
