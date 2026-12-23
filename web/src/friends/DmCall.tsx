// A call in a direct message, as Discord's: a phone in its header, the call above the messages (on a phone the whole
// screen, Voice.tsx), and a card with Decline and Answer wherever he is when somebody calls.

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, type Channel, type DmCall, type HubState } from '../api.ts'
import { Avatar } from '../Avatar.tsx'
import { E } from '../emoji.tsx'
import { FormError } from '../ErrorNote.tsx'
import { Icon } from '../icons.tsx'
import { dmName, dmUser } from '../store.ts'
import { Controls, RoomTiles } from '../Voice.tsx'
import { useVoice } from '../voice.ts'
import { call, callIn, canCall } from './dm-calls.ts'
import { ring } from './ring.ts'
import { RingAgain } from './RingAgain.tsx'

const useHere = (channelId: string) => {
  const voice = useVoice()
  return voice.channelId === channelId && voice.status !== 'idle'
}

/** In a direct message's header. */
export function CallButton({ channel, state }: { channel: Channel; state: HubState }) {
  const here = useHere(channel.id)
  if (here || !canCall(state, channel)) return null
  // Someone in it already: the same press answers or joins.
  const label = callIn(state, channel.id) ? 'Join call' : 'Start voice call'
  return <button className="icon-button call-button" onClick={() => call(channel)} aria-label={label} title={label}><Icon name="phone" /></button>
}

/** The call above the messages: his own, or one he can still join. While it rings for him the card says so. */
export function CallStage({ channel, state }: { channel: Channel; state: HubState }) {
  const here = useHere(channel.id), voice = useVoice()
  const now = callIn(state, channel.id)
  if (!here && (!now || now.ringing.includes(state.me.id))) return null
  return (
    <section className="dm-call" aria-label="Call">
      <div className="voice-stage"><RoomTiles channel={channel} state={state} here={here} />{here && <RingAgain channel={channel} state={state} />}</div>
      {here && <FormError className="voice-error">{voice.error}</FormError>}
      <Controls state={state} channel={channel} here={here} />
    </section>
  )
}

/** Calls that ring for him, over whatever he has open. It takes no focus: a key he is typing must not answer. */
export function IncomingCalls({ state, onOpen }: { state: HubState; onOpen: (id: string) => void }) {
  const voice = useVoice()
  const me = state.me.id
  const mine = (state.dm_calls ?? []).filter((c) => c.ringing.includes(me) && !(voice.channelId === c.channel_id && voice.status !== 'idle'))
  const own = voice.person && voice.channelId ? callIn(state, voice.channelId) : undefined
  // His own call rings for the other person; in a call already, another one is shown and not heard over it.
  const sound = mine.length && voice.status === 'idle' ? 'in' : own?.ringing.some((id) => id !== me) ? 'out' : null
  useEffect(() => (sound ? ring(sound === 'out') : undefined), [sound])
  return createPortal(
    <div className="incoming-calls" role="alert">
      {mine.map((c) => <Incoming key={c.channel_id + (c.until ?? '')} now={c} state={state} onOpen={onOpen} />)}
    </div>,
    document.body,
  )
}

function Incoming({ now, state, onOpen }: { now: DmCall; state: HubState; onOpen: (id: string) => void }) {
  const [gone, setGone] = useState(false)
  // The hub ends it; this is for a line that broke while it rang.
  useEffect(() => {
    const timer = window.setTimeout(() => setGone(true), 60_000)
    return () => window.clearTimeout(timer)
  }, [])
  const channel = state.channels.find((c) => c.id === now.channel_id)
  if (gone || !channel) return null
  const user = dmUser(channel, state.me.id), name = dmName(channel, state.me.id)
  const decline = () => {
    setGone(true)
    void api.declineCall(channel.id).catch(() => {})
  }
  return (
    <div className="incoming-call" role="group" aria-label={`Incoming call from ${name}`} data-swipe="off">
      <Avatar id={user?.id ?? channel.id} name={name} size="panel" version={user?.avatar} />
      <span className="incoming-who"><b><E>{name}</E></b><span>Incoming call</span></span>
      <span className="incoming-answers">
        <button type="button" className="voice-button leave" onClick={decline} aria-label="Decline" title="Decline"><Icon name="hangup" size={26} /></button>
        <button type="button" className="voice-button answer" onClick={() => { call(channel); onOpen(channel.id) }} aria-label="Answer" title="Answer"><Icon name="phone" size={24} /></button>
      </span>
    </div>
  )
}
