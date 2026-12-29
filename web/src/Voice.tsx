// Voice channels, as Discord's: a sidebar row with who is in it, a call screen with one tile
// per person (a ring while they speak), and a control bar to talk, deafen, set audio and
// leave. While connected, a strip above the user panel says where, with the same controls.
// The channel's own chat sits beside the call (Discord's "Show chat"): a pane on desktop, a
// full-height panel on phones, where a pill under the header keeps the call in reach elsewhere
// (or, for a room an extension floats, a face that can be moved anywhere).

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { noChat } from './chat-open.ts'
import { Avatar } from './Avatar.tsx'
import { CallBubble } from './CallBubble.tsx'
import { HoldSentence } from './HoldSentence.tsx'
import type { Channel, HubState, VoiceState } from './api.ts'
import { E } from './emoji.tsx'
import { Icon } from './icons.tsx'
import { SheetDismiss } from './SheetDismiss.tsx'
import { extensions } from './extensions.tsx'
import { can, canInvite, P } from './perms.ts'
import { Sheet, below, sessionActions, type SheetAction, type SheetSpec } from './Sheet.tsx'
import { inputRetries, inputs, join, leave, outputs, setDeaf, setInput, setMute, setNoise, setOutput, toggleDeaf, toggleMute, useVoice, type VoiceUi } from './voice.ts'
import { isPhone, PHONE, useMediaQuery } from './viewport.ts'
import { eachSecond } from './seconds.ts'
import { useFades } from './LineParts.tsx'
import { usePlacesGlide } from './places-glide.ts'
import { UnderHeader } from './panes.tsx'
import { isDm, usePresence, useStore } from './store.ts'
import { call, callIn, callPeople, roomName, type RoomPerson } from './friends/dm-calls.ts'
import { RingAgain } from './friends/RingAgain.tsx'
import { SpeedButton } from './VoiceSpeed.tsx'
import { FormError } from './ErrorNote.tsx'
import { WaitLine } from './WaitRing.tsx'
import { sideBySide } from './direction.ts'
import { plain } from './text.ts'

export const inVoice = (state: HubState, channelId: string) => (state.voice_states ?? []).filter((v) => v.channel_id === channelId)
const connectionLabel = (v: VoiceUi) => v.status === 'connecting' ? 'Connecting' : v.listenOnly ? 'Voice Connected · Listen-only' : 'Voice Connected'
const leaves = (channel: Channel | undefined) => (isDm(channel) ? 'Leave call' : 'Leave voice')
// A friend with a Vocorum of their own is none of this hub's people: the chat they are called in names them.
const personIn = (state: HubState, id: string) => state.users.find((u) => u.id === id) ?? state.channels.find((c) => c.recipients?.some((u) => u.id === id))?.recipients!.find((u) => u.id === id)
const nameOf = (state: HubState, id: string) => {
  const u = personIn(state, id)
  return u ? (u.global_name ?? u.username) : 'Someone'
}

// How long this device has been in the call.
function Elapsed({ start }: { start: number }) {
  const [, tick] = useState(0)
  useEffect(() => {
    return eachSecond(() => performance.now() - start, () => tick((n) => n + 1))
  }, [start])
  const s = Math.max(0, Math.floor((performance.now() - start) / 1000))
  const two = (n: number) => String(n).padStart(2, '0')
  return (
    <span className="num" role="timer" aria-label="Call time">
      {s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}` : Math.floor(s / 60)}:{two(s % 60)}
    </span>
  )
}

// Under a voice channel in the sidebar: who is in it.
export function VoicePeople({ state, channel }: { state: HubState; channel: Channel }) {
  const voice = useVoice()
  const people = inVoice(state, channel.id)
  if (!people.length) return null
  return (
    <div className="voice-people">
      {people.map((v) => (
        <span key={v.user_id} className={`voice-person${voice.speaking[v.user_id] ? ' speaking' : ''}`}>
          <Avatar id={v.user_id} size="inline" version={personIn(state, v.user_id)?.avatar} />
          <span className="voice-person-name">
            <span className="voice-person-label" dir="auto">
              <E>{nameOf(state, v.user_id)}</E>
            </span>
            <Activity state={state} id={v.user_id} speaking={Boolean(voice.speaking[v.user_id])} />
          </span>
          <StateIcons v={v} />
        </span>
      ))}
    </div>
  )
}

// What a bot in voice is doing while it is quiet: thinking, or the step it is on. Speaking
// takes over (the ring says it); a person never shows one.
function Activity({ state, id, speaking, tile }: { state: HubState; id: string; speaking: boolean; tile?: boolean }) {
  const text = usePresence(id)?.activity
  const pending = useStore(d => !d.quiet && d.presencePending)
  if (!text || speaking || pending || !state.users.some(u => u.id === id && u.bot)) return null
  return (
    <span className={tile ? 'voice-activity tile' : 'voice-activity'} role="status">
      <i className="voice-activity-dots" aria-hidden="true">
        <b />
        <b />
        <b />
      </i>
      <span className="clip" dir="auto">{text}</span>
    </span>
  )
}

// On a tile an open mic shows too (phones only), so its pill always says the mic's state.
function StateIcons({ v, tile }: { v: VoiceState; tile?: boolean }) {
  return (
    <>
      {v.self_deaf || v.self_mute ? (
        <span className="voice-flag" role="img" aria-label={v.self_deaf ? 'Deafened' : 'Muted'}>
          <Icon name={v.self_deaf ? 'headphones-off' : 'mic-off'} size={14} />
        </span>
      ) : tile ? <Icon name="mic" size={14} className="voice-mic" /> : null}
    </>
  )
}

// The audio settings menu: deafen, noise suppression, which microphone, where sound plays; or the half of
// it (`part`) that one of the bar's two buttons is about. Phones read as Discord's: a heading over each
// group, a switch on Deafen, the choices by their own names.
async function settingsSheet(at: SheetSpec['at'], voice: VoiceUi, part?: 'input' | 'output'): Promise<SheetSpec> {
  const phone = isPhone(), hears = part !== 'output', plays = part !== 'input'
  // A phone chooses its microphone itself, with the headset it plays to.
  const [speakers, retries, mics] = await Promise.all([plays ? outputs() : [], hears ? inputRetries() : [], hears && !phone ? inputs() : []])
  const groups: SheetAction[][] = [], headings: string[] = []
  const add = (heading: string, group: SheetAction[]) => { headings.push(heading); groups.push(group) }
  // One that is gone is not in the list: the system's is then in use.
  const devices = (heading: string, list: Array<{ id: string; label: string }>, saved: string, pick: (id: string) => void) => {
    const chosen = list.some(({ id }) => id === saved) ? saved : 'default'
    // With both lists in one menu and no headings, each says which it is.
    add(heading, list.map(({ id, label }) => ({ label: phone || part ? label : `${heading}: ${label}`, radio: true, checked: chosen === id, run: () => pick(id) })))
  }
  if (plays) add('Voice & Video Settings', [{ label: 'Deafen', sub: 'Turns off all sound', icon: 'headphones-off', toggle: true, checked: voice.deaf, run: () => setDeaf(!voice.deaf) }])
  if (hears) add('Noise Suppression', [
    { label: phone ? 'Standard' : 'Noise Suppression: Standard', radio: true, checked: voice.noise === 'standard', run: () => void setNoise('standard') },
    { label: phone ? 'None' : 'Noise Suppression: None', radio: true, checked: voice.noise === 'none', run: () => void setNoise('none') },
  ])
  if (retries.length) add('Microphone', retries.map(({ label, retry }) => ({ label, duringTap: true, run: () => void retry() })))
  else if (mics.length > 1) devices('Microphone', mics, voice.input, (id) => void setInput(id))
  if (speakers.length > 1) devices(phone ? 'Audio Output' : 'Speaker', speakers, voice.output, (id) => void setOutput(id))
  return { title: 'Voice Settings', at, groups, headings }
}

// The desktop bar also works before a call: the same mute and deafen state, device
// choices and noise controls the call uses. Opening a menu never starts capture.
export function UserAudioControls() {
  const voice = useVoice()
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const control = (input: boolean) => {
    const off = input ? voice.mute || voice.listenOnly : voice.deaf
    const label = input ? off ? 'Unmute' : 'Mute' : off ? 'Undeafen' : 'Deafen'
    const menu = input ? 'Microphone options' : 'Audio output options'
    // The tooltips say what Discord's say; the names a screen reader hears stay the fuller ones.
    const tip = input ? 'Input Options' : 'Output Options'
    return <span className={`split-button user-audio-pair${off ? ' off' : ''}`}>
      <button type="button" aria-label={label} title={label} aria-pressed={off} disabled={input && voice.listenOnly} onClick={input ? toggleMute : toggleDeaf}>
        <Icon name={input ? off ? 'mic-off' : 'mic' : off ? 'headphones-off' : 'headphones'} />
      </button>
      <button type="button" aria-label={menu} title={tip} aria-haspopup="menu" onClick={e => void settingsSheet(below(e.currentTarget), voice, input ? 'input' : 'output').then(setSheet)}>
        <Icon name="down" size={16} />
      </button>
    </span>
  }
  return <>
    <div className="user-audio">
      {control(true)}{control(false)}
      <button type="button" className="you-settings" aria-label="Open settings" title="User Settings" onClick={() => sessionActions.settings?.()}><Icon name="gear" size={22} /></button>
    </div>
    {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
  </>
}

// The controls: mute, deafen, settings, leave; or mute, Join and the chat before joining. On phones the
// chat is in the dock before joining and in the header's chips during the call.
function Controls({ state, channel, here, chat }: { state: HubState; channel: Channel; here: boolean; chat?: { open: boolean; toggle: () => void } }) {
  const voice = useVoice()
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const dm = isDm(channel)
  const canSpeak = dm || can(P.SPEAK, channel)
  const mayJoin = dm || can(P.CONNECT, channel)
  const micOff = voice.mute || voice.listenOnly || !canSpeak
  // Phones only: on desktop the header's button shows the chat.
  const chatButton = chat && (
    <button className="voice-button phone-chat" onClick={chat.toggle} aria-label={chat.open ? 'Hide chat' : 'Show chat'}>
      <Icon name="chat" size={24} />
    </button>
  )
  return (
    <div className="voice-controls" role="toolbar" aria-label="Voice controls">
      {/* A call to a person opens with it on, whatever it says now. */}
      {(here || !dm) && <button className={`voice-button mic${micOff ? ' off' : ''}`} onClick={() => setMute(!voice.mute)} aria-pressed={micOff} aria-label={micOff ? 'Unmute' : 'Mute'} title={micOff ? 'Unmute' : 'Mute'} disabled={voice.listenOnly && here}>
        <Icon name={micOff ? 'mic-off' : 'mic'} size={24} />
      </button>}
      {here ? (
        <Fragment key="in">
          <button className={`voice-button${voice.deaf ? ' off' : ''}`} onClick={() => setDeaf(!voice.deaf)} aria-pressed={voice.deaf} aria-label={voice.deaf ? 'Undeafen' : 'Deafen'} title={voice.deaf ? 'Undeafen' : 'Deafen'}>
            <Icon name={voice.deaf ? 'headphones-off' : 'headphones'} size={24} />
          </button>
          <SpeedButton className="voice-button" />
          <button className="voice-button" onClick={(e) => void settingsSheet(below(e.currentTarget), voice).then(setSheet)} aria-label="Voice Settings" title="Voice Settings">
            <Icon name="gear" size={24} />
          </button>
          <button className="voice-button leave" onClick={leave} aria-label={leaves(channel)} title={leaves(channel)}>
            <Icon name="hangup" size={26} />
          </button>
        </Fragment>
      ) : (
        <Fragment key="out">
          <button className="button success wide voice-join" onClick={() => dm ? call(channel) : void join(channel.id, state.me.id)} disabled={!mayJoin || voice.status === 'connecting'}>
          {!mayJoin ? 'You can’t join here' : voice.channelId && voice.channelId !== channel.id ? 'Move here' : dm ? 'Join Call' : 'Join Voice'}
          </button>
          {chatButton}
        </Fragment>
      )}
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </div>
  )
}

// A room an extension knows as its own: its stage, its chat and its bubble. Every extension's
// hook runs on every render (the list never changes); the first room offered wins.
function useOwnRoom(channel: Channel, state: HubState, here: boolean) {
  return (
    extensions
      .map((e) => {
        const room = e.useVoiceRoom?.({ channel, state, here }) ?? null
        return !e.ownerOnly || state.hub_owner === true ? room : null
      })
      .find((room) => room !== null) ?? null
  )
}

/** Who comes, goes or is muted in the call in `box`, and what its bar has for him, moves the rest where he can follow it. */
export const useCallGlide = (box: RefObject<HTMLElement | null>) =>
  usePlacesGlide(box, '.voice-tiles, .voice-empty, .voice-tile, .voice-tile > .avatar, .voice-activity, .voice-tile-name > *, .voice-tile-name, .voice-button, .voice-join', '.voice-tile')

// The people in the room, one tile each.
export function RoomTiles({ channel, state, here }: { channel: Channel; state: HubState; here: boolean }) {
  const voice = useVoice()
  const me = state.me.id
  // Answered: it no longer rings for him.
  const people = (isDm(channel) ? callPeople(state, channel) : inVoice(state, channel.id) as RoomPerson[]).filter((v) => !(here && v.ringing && v.user_id === me))
  // Before the hub confirms the join, this device shows itself at once.
  const tiles = here && !people.some((v) => v.user_id === me)
    ? [...people.filter((v) => !v.ringing), { user_id: me, channel_id: channel.id, self_mute: voice.mute || voice.listenOnly, self_deaf: voice.deaf } as RoomPerson, ...people.filter((v) => v.ringing)] : people
  // His call is on its way until the hub has it: it rings for nobody yet.
  const rings = !isDm(channel) || Boolean(callIn(state, channel.id))
  return tiles.length === 0 ? (
    <div className="voice-empty">
      <b>No one’s here yet</b>
      <span>When you’re ready to talk, just hop in.</span>
    </div>
  ) : (
    <div className={`voice-tiles n${Math.min(tiles.length, 4)}`}>
      {tiles.map((v) => (
        <div key={v.user_id} className={`voice-tile${v.ringing && rings ? ' ringing' : voice.speaking[v.user_id] ? ' speaking' : ''}`}>
          <Avatar id={v.user_id} size="panel" version={personIn(state, v.user_id)?.avatar} />
          <Activity state={state} id={v.user_id} speaking={Boolean(voice.speaking[v.user_id])} tile />
          <span className="voice-tile-name">
            {!v.ringing && <StateIcons v={v} tile />}
            <span className="clip" dir="auto"><E>{nameOf(state, v.user_id)}</E></span>
            {v.ringing && rings && <span className="voice-tile-rings">Ringing</span>}
          </span>
        </div>
      ))}
    </div>
  )
}

// The call screen for a voice channel.
const CHAT_KEY = 'voice:chat'
export function VoiceView({ channel, state, onMenu, chat }: { channel: Channel; state: HubState; onMenu: () => void; chat?: (onClose: () => void) => ReactNode }) {
  const voice = useVoice()
  useLayoutEffect(() => noChat(channel.id))
  // Where side panels lie over the page (phones, narrow windows) the call keeps the screen:
  // the chat opens over it when asked, and closes again.
  const over = useMediaQuery('(max-width: 1100px)')
  const [sheet, setSheet] = useState(false)
  const [audio, setAudio] = useState<SheetSpec | null>(null)
  const here = voice.channelId === channel.id && voice.status !== 'idle'
  const own = useOwnRoom(channel, state, here)
  const pane = own?.chat ? () => own.chat : chat
  // Beside the call, the choice is remembered on this device (apart for an extension's chat);
  // until one is made, the chat stays shut and its button opens it.
  const chatKey = own?.chat ? `${CHAT_KEY}:own` : CHAT_KEY
  const [, chose] = useState(0)
  const docked = localStorage.getItem(chatKey) === '1'
  const chatOpen = Boolean(pane) && (over ? sheet : docked)
  const head = useRef<HTMLElement>(null), room = useRef<HTMLDivElement>(null), beside = useRef<HTMLElement>(null)
  useCallGlide(room)
  // Audio and chat come beside Invite as he joins.
  usePlacesGlide(head, '.voice-chips > *', '.voice-tile')
  // Beside the call it goes as it came: the call takes its room back in step.
  const chatDrawn = useFades(chatOpen, beside)
  const showChat = (open: boolean) => {
    if (over) return setSheet(open)
    localStorage.setItem(chatKey, open ? '1' : '0')
    chose((n) => n + 1)
  }
  const people = inVoice(state, channel.id)
  const name = roomName(channel, state.me.id)
  return (
    <section className="chat voice-view" role="main" aria-label={plain(name)}>
      <header className="chat-header" ref={head}>
        <button className="icon-button menu" onClick={onMenu} aria-label="Channels">
          <Icon name="down" className="phone-only" />
          <Icon name="sidebar" className="desk-only-icon" />
        </button>
        <div className="chat-titles">
          <div className="crumbs">
            <span className="chat-title">
              <Icon name="speaker" size={18} className="title-icon" />
              <span className="title-text" dir="auto">
                <E>{name}</E>
              </span>
            </span>
          </div>
          <span className="chat-sub">{here ? voice.status === 'connecting' ? <WaitLine>{connectionLabel(voice)}</WaitLine> : connectionLabel(voice) : people.length ? `${people.length} in voice` : 'Voice Channel'}</span>
        </div>
        {/* Phones: Discord's call header, a row of chips over the call. */}
        {!isDm(channel) && can(P.MANAGE_CHANNELS, channel) ? (
          <button className="voice-chip voice-name-chip phone-only-button" onClick={() => sessionActions.channelSettings?.(channel.id)} aria-label={`${channel.name} settings`}>
            <span className="title-text" dir="auto"><E>{channel.name}</E></span>
            <Icon name="chevron" size={16} />
          </button>
        ) : (
          <span className="voice-chip voice-name-chip phone-only-button">
            <span className="title-text" dir="auto"><E>{name}</E></span>
          </span>
        )}
        <span className="voice-chips phone-only-button">
          {here && (
            <button className="icon-button voice-chip" onClick={(e) => void settingsSheet(below(e.currentTarget), voice).then(setAudio)} aria-label="Audio Output" title="Audio Output">
              <Icon name="speaker" />
            </button>
          )}
          {!isDm(channel) && canInvite(channel.guild_id) && (
            <button className="icon-button voice-chip" onClick={() => sessionActions.settings?.('invite')} aria-label="Invite people" title="Invite people">
              <Icon name="invite" />
            </button>
          )}
          {pane && here && (
            <button className="icon-button voice-chip" onClick={() => showChat(!chatOpen)} aria-pressed={chatOpen} aria-label={chatOpen ? 'Hide chat' : 'Show chat'} title={chatOpen ? 'Hide chat' : 'Show chat'}>
              <Icon name="chat" />
            </button>
          )}
        </span>
        {/* In the window, not in the header: a layer in there lies under what floats over the call. */}
        {audio && createPortal(<Sheet spec={audio} onClose={() => setAudio(null)} />, document.body)}
        {pane && (
          <span className="chat-actions">
            <button className="icon-button desk-only" onClick={() => showChat(!chatOpen)} aria-pressed={chatOpen} aria-label={chatOpen ? 'Hide chat' : 'Show chat'} title={chatOpen ? 'Hide chat' : 'Show chat'}>
              <Icon name="chat" />
            </button>
          </span>
        )}
      </header>
      <div className="voice-room" ref={room}>
      <div className="voice-main">
      {own?.stage ?? (
        <div className="voice-stage">
          <RoomTiles channel={channel} state={state} here={here} />
          {here && <RingAgain channel={channel} state={state} />}
        </div>
      )}
      {(voice.channelId === channel.id || !voice.channelId) && <FormError>{voice.error}</FormError>}
      <div className="voice-dock-bar">
        {/* A room an extension knows keeps the row's place always; any other has it from the first word a bot there tells until the last bot leaves. */}
        {(own || (here && voice.opens)) && <HoldSentence open={here ? voice.open : null} box={own?.box} />}
        <Controls state={state} channel={channel} here={here} chat={pane && { open: chatOpen, toggle: () => showChat(!chatOpen) }} />
      </div>
      </div>
      {pane && chatDrawn && (
        <aside ref={beside} data-gone={!chatOpen || undefined} inert={!chatOpen} className="side-panel voice-chat" role="complementary" aria-label="Chat">
          <header className="panel-head">
            <SheetDismiss mode="pushed" className="panel-back" onClick={() => showChat(false)} label="Close panel" />
            <Icon name="speaker" size={20} className="panel-icon" />
            <div className="panel-title" dir="auto" role="heading" aria-level={2}>
              <E>{name}</E>
            </div>
            <button className="icon-button panel-close" onClick={() => showChat(false)} aria-label="Close">
              <Icon name="close" />
            </button>
          </header>
          {pane(() => showChat(false))}
        </aside>
      )}
      </div>
    </section>
  )
}

// Above the user panel while connected: where, and quick controls. On a phone a room that floats
// its call as a face has the face over the list too (CallPill), and no strip.
export function VoiceStrip({ state, onOpen }: { state: HubState; onOpen: (id: string) => void }) {
  const voice = useVoice()
  // A thread's talk floats as its circle (Talk.tsx), on a desktop too.
  const connected = Boolean(voice.channelId) && voice.status !== 'idle' && !voice.talk
  const channel = state.channels.find((c) => c.id === voice.channelId)
  return connected && channel ? <RoomStrip state={state} channel={channel} onOpen={onOpen} /> : <Strip state={state} channel={channel} on={connected} onOpen={onOpen} />
}

function RoomStrip({ state, channel, onOpen }: { state: HubState; channel: Channel; onOpen: (id: string) => void }) {
  const phone = useMediaQuery(PHONE)
  const floats = Boolean(useOwnRoom(channel, state, true)?.bubble) && phone
  return <Strip state={state} channel={channel} on={!floats} onOpen={onOpen} />
}

function Strip({ state, channel, on, onOpen }: { state: HubState; channel: Channel | undefined; on: boolean; onOpen: (id: string) => void }) {
  const voice = useVoice()
  // The channel list makes room for the strip.
  useEffect(() => {
    document.documentElement.dataset['voice'] = on ? 'on' : 'off'
  }, [on])
  if (!on) return null
  const guild = state.guilds?.find((g) => g.id === channel?.guild_id)?.name ?? state.guild.name
  const micOff = voice.mute || voice.listenOnly
  return (
    <div className="voice-strip">
      <button className="voice-strip-where" data-opens={channel?.id} onClick={() => channel && onOpen(channel.id)}>
        <span className={`voice-strip-status${voice.status === 'connecting' ? ' connecting' : ''}`}><WaitLine done={voice.status !== 'connecting'}>{connectionLabel(voice)}</WaitLine></span>
        <span className="voice-strip-channel">
          <span className="voice-strip-place" dir="auto">
            <E>{sideBySide([channel ? roomName(channel, state.me.id) : 'Voice', !isDm(channel) && guild], ' / ')}</E>
          </span>
          {voice.since && <span className="voice-strip-time">· <Elapsed start={voice.elapsedSince} /></span>}
        </span>
      </button>
      <button className={`icon-button${micOff ? ' off' : ''}`} onClick={() => setMute(!voice.mute)} disabled={voice.listenOnly} aria-label={micOff ? 'Unmute' : 'Mute'} title={micOff ? 'Unmute' : 'Mute'}>
        <Icon name={micOff ? 'mic-off' : 'mic'} />
      </button>
      <button className={`icon-button${voice.deaf ? ' off' : ''}`} onClick={() => setDeaf(!voice.deaf)} aria-label={voice.deaf ? 'Undeafen' : 'Deafen'} title={voice.deaf ? 'Undeafen' : 'Deafen'}>
        <Icon name={voice.deaf ? 'headphones-off' : 'headphones'} />
      </button>
      <button className="icon-button leave" onClick={leave} aria-label={leaves(channel)} title={leaves(channel)}>
        <Icon name="hangup" />
      </button>
    </div>
  )
}

// Phones, while connected and looking at anything but the room: the call under the header.
// The room's name returns to it; mute and leave are in reach. `listed`: the channel list is over
// the page; a pill is under it (the list has the strip), a face floats over it, the room's own
// screen included, as the list covers that too.
export function CallPill({ state, current, listed, onOpen }: { state: HubState; current: string | null; listed: boolean; onOpen: (id: string) => void }) {
  const voice = useVoice()
  const phone = useMediaQuery(PHONE)
  // A thread's talk floats as its circle (Talk.tsx).
  const id = voice.status === 'idle' || voice.talk ? null : voice.channelId
  if (!phone || !id) return null
  const channel = state.channels.find((c) => c.id === id)
  if (channel) return <CallDock state={state} channel={channel} away={id !== current} listed={listed} onOpen={onOpen} />
  return id === current ? null : <UnderHeader><Pill id={id} name="voice" onOpen={onOpen} /></UnderHeader>
}

// A room an extension floats as a face gets its bubble; any other its pill.
function CallDock({ state, channel, away, listed, onOpen }: { state: HubState; channel: Channel; away: boolean; listed: boolean; onOpen: (id: string) => void }) {
  const bubble = useOwnRoom(channel, state, true)?.bubble
  if (bubble) return away || listed ? <CallBubble spec={bubble} onOpen={() => onOpen(channel.id)} /> : null
  return away ? <UnderHeader><Pill id={channel.id} name={roomName(channel, state.me.id)} dm={isDm(channel)} onOpen={onOpen} /></UnderHeader> : null
}

function Pill({ id, name, dm, onOpen }: { id: string; name: string; dm?: boolean; onOpen: (id: string) => void }) {
  const voice = useVoice()
  const micOff = voice.mute || voice.listenOnly
  return (
    <div className="voice-strip call-pill" role="group" aria-label="Voice call" data-swipe="off">
      <button className="voice-strip-where" data-opens={id} onClick={() => onOpen(id)} aria-label={`Return to ${name}`}>
        <span className={`voice-strip-status${voice.status === 'connecting' ? ' connecting' : ''}`} dir="auto">
          <E>{name}</E>
        </span>
        {voice.since && (
          <span className="voice-strip-channel">
            <Elapsed start={voice.elapsedSince} />
          </span>
        )}
      </button>
      <button className={`icon-button${micOff ? ' off' : ''}`} onClick={() => setMute(!voice.mute)} disabled={voice.listenOnly} aria-label={micOff ? 'Unmute' : 'Mute'}>
        <Icon name={micOff ? 'mic-off' : 'mic'} />
      </button>
      <button className="icon-button leave" onClick={leave} aria-label={dm ? 'Leave call' : 'Leave voice'}>
        <Icon name="hangup" />
      </button>
    </div>
  )
}

export { Controls }
