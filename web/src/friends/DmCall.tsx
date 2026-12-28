// A call in a direct message, as Discord's: a phone in its header, the call above the messages (on a phone the whole
// screen, Voice.tsx), and a card with Decline and Answer wherever he is when somebody calls.

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { api, type Channel, type DmCall, type HubState } from '../api.ts'
import { Avatar } from '../Avatar.tsx'
import { E } from '../emoji.tsx'
import { FormError } from '../ErrorNote.tsx'
import { Icon } from '../icons.tsx'
import { dmName, dmUser, store, useStore } from '../store.ts'
import { useFades } from '../LineParts.tsx'
import { Controls, RoomTiles, useCallGlide } from '../Voice.tsx'
import { useVoice } from '../voice.ts'
import { call, callIn, canCall, noCall } from './dm-calls.ts'
import { ring } from './ring.ts'
import { RingAgain } from './RingAgain.tsx'

const useHere = (channelId: string) => {
  const voice = useVoice()
  return voice.channelId === channelId && voice.status !== 'idle'
}

/** In a direct message's header. */
export function CallButton({ channel, state }: { channel: Channel; state: HubState }) {
  const here = useHere(channel.id), why = useStore(() => noCall(channel.id))
  if (here || !canCall(state, channel)) return null
  // Someone in it already: the same press answers or joins.
  const label = callIn(state, channel.id) ? 'Join Call' : 'Start Voice Call'
  return <button className="icon-button call-button" aria-disabled={Boolean(why) || undefined} onClick={() => (why ? store.fail(why) : call(channel))} aria-label={label} title={why ?? label}><Icon name="phone" /></button>
}

/** The call above the messages: his own, or one he can still join. While it rings for him the card says so. */
export function CallStage({ channel, state }: { channel: Channel; state: HubState }) {
  const here = useHere(channel.id), voice = useVoice()
  const now = callIn(state, channel.id)
  const on = here || Boolean(now && !now.ringing.includes(state.me.id))
  const box = useRef<HTMLElement>(null), shown = useRef<ReactNode>(null)
  // Over, it goes with who was in it.
  const drawn = useFades(on, box)
  if (!drawn) return null
  if (on) shown.current = <>
      <div className="voice-stage"><RoomTiles channel={channel} state={state} here={here} />{here && <RingAgain channel={channel} state={state} />}</div>
      {here && <FormError>{voice.error}</FormError>}
      <Controls state={state} channel={channel} here={here} />
  </>
  return <Stage box={box} gone={!on}>{shown.current}</Stage>
}

function Stage({ box, gone, children }: { box: RefObject<HTMLElement | null>; gone: boolean; children: ReactNode }) {
  useCallGlide(box)
  return <section ref={box} className="dm-call" aria-label="Call" data-gone={gone || undefined} inert={gone}>{children}</section>
}

// One ring: rung again it is a new one.
const ringOf = (c: DmCall) => c.channel_id + (c.until ?? '')
// The hub ends a ring; this is for a line that broke while it rang.
const RING_MS = 60_000

/** Calls that ring for him, over whatever he has open. It takes no focus: a key he is typing must not answer. */
export function IncomingCalls({ state, onOpen }: { state: HubState; onOpen: (id: string) => void }) {
  const voice = useVoice()
  const me = state.me.id
  // Declined, or past its time: neither seen nor heard, whatever the hub still says.
  const [over, setOver] = useState<readonly string[]>([])
  const end = useCallback((ring: string) => setOver((all) => [...all.filter((r) => r !== ring), ring].slice(-20)), [])
  const mine = (state.dm_calls ?? []).filter((c) => c.ringing.includes(me) && !over.includes(ringOf(c)) && state.channels.some((ch) => ch.id === c.channel_id) && !(voice.channelId === c.channel_id && voice.status !== 'idle'))
  const own = voice.person && voice.channelId ? callIn(state, voice.channelId) : undefined
  const calling = own?.ringing.some((id) => id !== me) ? ringOf(own) : undefined
  useEffect(() => {
    if (!calling) return
    const timer = window.setTimeout(() => end(calling), RING_MS)
    return () => window.clearTimeout(timer)
  }, [calling, end])
  // His own call rings for the other person; in a call already, another one is shown and not heard over it.
  const sound = mine.length && voice.status === 'idle' ? 'in' : calling && !over.includes(calling) ? 'out' : null
  useEffect(() => (sound ? ring(sound === 'out') : undefined), [sound])
  return createPortal(
    <div className="incoming-calls" role="alert">
      {mine.map((c) => <Incoming key={ringOf(c)} now={c} state={state} onOpen={onOpen} onEnd={end} />)}
    </div>,
    document.body,
  )
}

function Incoming({ now, state, onOpen, onEnd }: { now: DmCall; state: HubState; onOpen: (id: string) => void; onEnd: (ring: string) => void }) {
  const ring = ringOf(now)
  useEffect(() => {
    const timer = window.setTimeout(() => onEnd(ring), RING_MS)
    return () => window.clearTimeout(timer)
  }, [ring, onEnd])
  const channel = state.channels.find((c) => c.id === now.channel_id)
  if (!channel) return null
  const user = dmUser(channel, state.me.id), name = dmName(channel, state.me.id)
  const decline = () => {
    onEnd(ring)
    void api.declineCall(channel.id).catch(() => {})
  }
  return (
    <div className="incoming-call" role="group" aria-label={`Incoming call from ${name}`} data-swipe="off">
      <Avatar id={user?.id ?? channel.id} name={name} size="panel" version={user?.avatar} />
      <span className="incoming-who"><b dir="auto"><E>{name}</E></b><span>Incoming call</span></span>
      <span className="incoming-answers">
        <button type="button" className="voice-button leave" onClick={decline} aria-label="Decline" title="Decline"><Icon name="hangup" size={26} /></button>
        <button type="button" className="voice-button answer" onClick={() => { call(channel); onOpen(channel.id) }} aria-label="Answer" title="Answer"><Icon name="phone" size={24} /></button>
      </span>
    </div>
  )
}
