// Talk to a thread aloud: the thread's agent hears what he says (posted as his messages) and says its
// reply as it comes, sentence by sentence; speaking over it stops it. The hub's Talk bot does the
// listening and the speaking in the thread's talk room (src/voice.ts). The way in is a headphones
// button in the thread's header. While he talks, the call floats as a small circle (CallBubble, as an
// assistant's voice room does), over every screen, phone and desktop, where he leaves it: a tap fans out
// mute (held: talk while held), the speaker, the thread and Stop; a second tap opens the call screen, a
// voice room's stage for a thread: the figure, what it heard and what it says, and a large Stop.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Channel, HubState, Message } from './api.ts'
import { avatarSrc } from './Avatar.tsx'
import { CallBubble, useHoldPress } from './CallBubble.tsx'
import type { CallBubbleAction, CallBubbleSpec } from './extensions.tsx'
import { Icon } from './icons.tsx'
import { useBackEntry, useModal } from './layers.ts'
import { store, useStore } from './store.ts'
import { talkView, type TalkView } from './talk-view.ts'
import { Tail, VoiceFigure } from './VoiceFigure.tsx'
import { endedTalk, holdTalk, join, leave, setDeaf, setMute, useVoice, type VoiceUi } from './voice.ts'
import { focusHome } from './live-rows.ts'
import { FormError } from './ErrorNote.tsx'
import { WaitLine } from './WaitRing.tsx'

const NONE: Message[] = []

const useTalk = (channel: Channel) => {
  const ui = useVoice()
  return ui.talk && ui.channelId === channel.id && ui.status !== 'idle' ? ui : null
}

/** In a thread's header when the hub has a Talk bot: Talk on and off. */
export function TalkButton({ channel }: { channel: Channel }) {
  const offered = useStore((d) => Boolean(d.state?.talk))
  const on = useTalk(channel)
  if (!offered) return null
  const name = channel.name ?? 'this thread'
  return (
    <button
      className={`icon-button talk-button${on ? ' on' : ''}`}
      aria-pressed={Boolean(on)}
      aria-label={`Talk to ${name}`}
      title={on ? 'Stop talking' : 'Talk: say it, hear the reply'}
      onClick={() => {
        if (on) return leave()
        const me = store.data.state?.me.id
        if (me) void join(channel.id, me, { title: name })
      }}
    >
      <Icon name="headphones" />
    </button>
  )
}

// A face for a thread's agent with no picture of its own: its initial on the call's grey.
const initial = (name: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="#2e2e35"/><text x="24" y="31" text-anchor="middle" font-family="sans-serif" font-size="20" font-weight="600" fill="#dbdee1">${(name.trim()[0] ?? '?').toUpperCase().replace(/[<&>]/g, '')}</text></svg>`)}`

// Hold to talk while muted (voice.ts holdTalk): on while the mic is held, off again when let go.
const holdToTalk = { down: () => holdTalk(true), up: () => holdTalk(false) }

// The thread's newest message as a talk began: captions are this talk's turns only.
let began: { id: string; after: string | null } | null = null
function useTalkCall(state: HubState) {
  const voice = useVoice()
  const id = voice.talk && voice.status !== 'idle' ? voice.channelId : null
  const messages = useStore((d) => (id ? d.messages[id]?.list : undefined) ?? NONE)
  if (id && began?.id !== id) began = { id, after: messages.at(-1)?.id ?? null }
  if (!id) {
    began = null
    return null
  }
  const thread = state.threads.find((c) => c.id === id) ?? state.channels.find((c) => c.id === id)
  const name = thread?.name ?? 'Thread'
  const botId = state.talk ?? null
  const view = talkView({
    messages,
    meId: state.me.id,
    botId,
    connecting: voice.status === 'connecting',
    meSpeaking: Boolean(voice.speaking[state.me.id]),
    botSpeaking: Boolean(botId && voice.speaking[botId]),
    mute: voice.mute,
    deaf: voice.deaf,
    listenOnly: voice.listenOnly,
    after: began?.after,
  })
  const agent = view.agentId ? state.users.find((u) => u.id === view.agentId) : undefined
  // As its messages name it.
  const agentName = view.agentName ?? (agent ? (agent.global_name ?? agent.username) : 'Agent')
  const face = agent?.avatar ? avatarSrc(agent.id, agent.avatar) : initial(agentName)
  return { id, name, voice, view, botId, agentName, face }
}

type Call = NonNullable<ReturnType<typeof useTalkCall>>

function micAction(voice: VoiceUi): CallBubbleAction {
  const off = voice.mute || voice.listenOnly
  return { label: off ? 'Unmute (hold to talk)' : 'Mute', icon: off ? 'mic-off' : 'mic', tone: off ? 'off' : undefined, disabled: voice.listenOnly, run: () => setMute(!voice.mute), hold: holdToTalk }
}
function speakerAction(voice: VoiceUi): CallBubbleAction {
  return { label: voice.deaf ? 'Turn the speaker on' : 'Turn the speaker off', icon: voice.deaf ? 'headphones-off' : 'speaker', tone: voice.deaf ? 'off' : undefined, run: () => setDeaf(!voice.deaf) }
}

/**
 * The talk while it is on: the circle, and the call screen when he opens it. Over every screen, on a
 * phone and a desktop; `onOpen` opens the thread.
 */
export function TalkCall({ state, onOpen }: { state: HubState; onOpen: (id: string) => void }) {
  const call = useTalkCall(state)
  const [full, setFull] = useState(false)
  const id = call?.id ?? null
  // A new talk starts as the circle.
  useEffect(() => setFull(false), [id])
  // Minimised, focus goes back to the circle's face, which opened the screen.
  const back = useRef(false)
  useLayoutEffect(() => {
    if (full || !back.current) return
    back.current = false
    const active = document.activeElement
    if (!active || active === document.body) document.querySelector<HTMLElement>('.call-bubble-face')?.focus({ preventScroll: true })
  }, [full])
  if (!call) return <TalkEnded />
  if (full) return <TalkScreen call={call} onClose={() => { back.current = true; setFull(false) }} onThread={() => { setFull(false); onOpen(call.id) }} />
  const spec: CallBubbleSpec = {
    image: call.face,
    label: call.name,
    openLabel: `Open the talk with ${call.name}`,
    around: (
      <span className="voice-bubble-figure figure-tone" data-phase={call.view.phase}>
        <VoiceFigure small phase={call.view.phase} voiceOf={call.botId} steps={call.view.steps} />
      </span>
    ),
    actions: [
      micAction(call.voice),
      speakerAction(call.voice),
      { label: `Open ${call.name}`, icon: 'threads', run: () => onOpen(call.id) },
      { label: 'Stop talking', icon: 'stop', tone: 'leave', run: leave },
    ],
  }
  return <CallBubble key={call.id} spec={spec} onOpen={() => setFull(true)} />
}

// Why the talk ended, when the hub or the network ended it: until he dismisses it or calls again.
function TalkEnded() {
  const why = useVoice().talkEnded
  if (!why) return null
  return createPortal(
    <div className="talk-ended" {...focusHome}>
      <div className="snackbar" data-row-action="" role="alert">
        <Icon name="error" size={18} />
        <span>{why}</span>
        <button className="icon-button" onClick={dismissEnded} aria-label="Dismiss">
          <Icon name="close" size={16} />
        </button>
      </div>
    </div>,
    document.body,
  )
}
const dismissEnded = () => endedTalk(null)

// The call screen: a voice room's stage, for a thread. A modal layer like any other: Escape and Back
// minimise it, focus comes in (Minimise) and goes back to the circle, and the app behind takes no
// focus, touch or reading while it is open.
function TalkScreen({ call, onClose, onThread }: { call: Call; onClose: () => void; onThread: () => void }) {
  const { view, voice } = call
  const root = useRef<HTMLDivElement>(null)
  const first = useRef<HTMLButtonElement>(null)
  useModal(root, onClose, { hold: true })
  useBackEntry(true, onClose)
  useLayoutEffect(() => first.current?.focus({ preventScroll: true }), [])
  const mic = micAction(voice)
  const speaker = speakerAction(voice)
  return createPortal(
    <div ref={root} className="talk-screen" role="dialog" aria-modal="true" aria-label={`Talking to ${call.name}`} data-swipe="off">
      <div className="talk-screen-top">
        <button ref={first} className="icon-button" onClick={onClose} aria-label="Minimise" title="Minimise">
          <Icon name="down" />
        </button>
        <span className="talk-screen-title">{call.name}</span>
        <button className="icon-button" onClick={onThread} aria-label={`Open ${call.name}`} title="Open the thread">
          <Icon name="threads" />
        </button>
      </div>
      <div className="talk-stage figure-tone" data-phase={view.phase}>
        <VoiceFigure phase={view.phase} voiceOf={call.botId} steps={view.steps} face={<img className="voice-figure-face" src={call.face} alt="" />} />
        <div className="talk-stage-state">
          <b>{view.label}</b>
          {view.sub && <span>{view.sub}</span>}
        </div>
        <FormError className="talk-error">{voice.error}</FormError>
        <Words view={view} agent={call.agentName} />
        <Spoken view={view} agent={call.agentName} />
      </div>
      <div className="talk-screen-controls">
        <HoldButton action={mic} />
        <HoldButton action={speaker} />
        <button className="talk-screen-stop" onClick={leave}>
          <Icon name="stop" size={22} />
          Stop
        </button>
      </div>
    </div>,
    document.body,
  )
}

// For a screen reader: the call's lasting states once each (not its every breath: Listening and
// Hearing you come and go with each pause), and each turn once it is whole: what it heard, then the
// reply when it has ended. The captions themselves are read in place, not spoken again as they grow.
const STEADY = new Set(['Connecting', 'Muted', 'Speaker off', 'No microphone'])
function Spoken({ view, agent }: { view: TalkView; agent: string }) {
  const turn = view.said && view.ended ? `${agent}: ${view.said}` : view.heard ? `You: ${view.heard}` : ''
  return (
    <>
      <p className="visually-hidden" aria-live="polite">{STEADY.has(view.label) ? `${view.label}${view.sub ? `. ${view.sub}` : ''}` : ''}</p>
      <p className="visually-hidden" aria-live="polite">{turn}</p>
    </>
  )
}

function Words({ view, agent }: { view: TalkView; agent: string }) {
  if (!view.heard && !view.said) return <div className="talk-stage-words" />
  return (
    <div className="talk-stage-words">
      <div className="figure-words">
        <b>You</b>
        <Tail>{view.heard ?? ''}</Tail>
        <b>{agent}</b>
        <Tail>{view.said ? <p className="talk-said">{view.said}</p> : <small><WaitLine>{view.phase === 'working' ? 'Working' : 'Preparing a reply'}</WaitLine></small>}</Tail>
      </div>
    </div>
  )
}

// A round control on the call screen; with `hold`, a press held is a hold (talk while held).
function HoldButton({ action }: { action: CallBubbleAction }) {
  const press = useHoldPress(action.hold)
  return (
    <button
      className={`talk-screen-control${action.tone ? ` ${action.tone}` : ''}${press.holding ? ' holding' : ''}`}
      disabled={action.disabled}
      aria-label={action.label}
      title={action.label}
      onPointerDown={press.onPointerDown}
      onClick={(e) => {
        if (press.pressed(e)) return
        action.run()
      }}
    >
      <Icon name={action.icon} size={24} />
    </button>
  )
}
