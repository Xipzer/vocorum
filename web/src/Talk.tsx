// Talk to a thread aloud: the thread's agent hears what he says (posted as his messages) and says its
// reply as it comes, sentence by sentence; speaking over it stops it. The hub's Talk bot does the
// listening and the speaking in the thread's talk room (src/voice.ts). The way in is a headphones
// button in the thread's header. While he talks, the call floats as a small circle (CallBubble, as an
// assistant's voice room does), over every screen, phone and desktop, where he leaves it: a tap fans out
// mute (held: talk while held), the speaker, the thread and Stop; a second tap opens the call screen, a
// voice room's stage for a thread: the figure, what it heard and what it says, and a large Stop.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, type Channel, type HubState, type Message } from './api.ts'
import { avatarSrc, machinePicture } from './Avatar.tsx'
import { saysAwayItself } from './hub-away.ts'
import { CallBubble, useHoldPress } from './CallBubble.tsx'
import { awayLine, useComputer } from './computer-away.ts'
import type { CallBubbleAction, CallBubbleSpec } from './extensions.tsx'
import { saidAlone } from './failure.ts'
import { Icon } from './icons.tsx'
import { useBackEntry, useModal } from './layers.ts'
import { agentName, authorName, machineOf, store, useAwayMachine, useStore } from './store.ts'
import { moved } from './motion.ts'
import { usePicture } from './picture.ts'
import { leave as leaveLayer } from './text.ts'
import { talkView, type TalkView } from './talk-view.ts'
import { Tail, VoiceFigure } from './VoiceFigure.tsx'
import { HoldSentence } from './HoldSentence.tsx'
import { wordsInto } from './outbox.ts'
import { endedTalk, heldWords, holdTalk, join, leave, retryMicrophone, setDeaf, setMute, useKeeps, useVoice, type VoiceUi } from './voice.ts'
import { focusHome } from './live-rows.ts'
import { FormError } from './ErrorNote.tsx'
import { Dialog } from './Dialog.tsx'
import { SendMark } from './SendMark.tsx'
import { TalkAsk, useTalkSetup } from './TalkSetup.tsx'
import { redNote } from './red-notes.ts'
import { WaitLine } from './WaitRing.tsx'
import { SpeedButton } from './VoiceSpeed.tsx'
import { useGuest } from './guests/frames.ts'
import { refusesMessage } from './takes-message.ts'
import { Tip } from './tips.tsx'
import { ownPicture } from '../../src/own-colour.ts'

const NONE: Message[] = []

const useTalk = (channel: Channel) => {
  const ui = useVoice()
  return ui.talk && ui.channelId === channel.id && ui.status !== 'idle' ? ui : null
}

/** In a thread's header when the hub has a Talk bot: Talk on and off. */
export function TalkButton({ channel }: { channel: Channel }) {
  const offered = useStore((d) => Boolean(d.state?.talk)), guest = useGuest()
  const on = useTalk(channel)
  // What he says is posted as his messages.
  const refused = useStore(() => refusesMessage(channel)?.words)
  // It was on its way while he was here: that it is there is said once.
  useEffect(() => {
    if (!offered || !coming) return
    coming = false
    store.notice('Talk is ready')
  }, [offered])
  if (guest) return null
  if (!offered) return <TalkOffer />
  const name = channel.name ?? 'this thread'
  return (
    <button
      className={`icon-button talk-button${on ? ' on' : ''}`}
      aria-pressed={Boolean(on)}
      aria-label={`Talk to ${name}`}
      disabled={Boolean(refused) && !on}
      title={on ? 'Stop talking' : refused ?? 'Talk: say it, hear the reply'}
      onPointerDown={(e) => { if (!on && e.button === 0) void api.talkSoon(channel.id).catch(() => {}) }}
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

let coming = false
/** Where he misses it: the hub's owner turns it on here, and sees how far it is, until it is the button above. */
function TalkOffer() {
  const owner = useStore((d) => d.state?.hub_owner === true && d.state.features?.includes('extras') === true)
  return owner ? <TalkOfferIts /> : null
}
function TalkOfferIts() {
  const setup = useTalkSetup(), [asked, setAsked] = useState(false)
  // On, and this page has not heard that the hub has it.
  const on = setup?.now.state === 'on'
  useEffect(() => { if (on) void store.loadState().catch(() => {}) }, [on])
  const comes = setup?.now.state === 'loading', none = setup?.now.state === 'none'
  useEffect(() => { if (comes || none) coming = comes }, [comes, none])
  // The first time on this device: its place, so that the title does not move when the hub has said it.
  if (!setup) return <span className="icon-button talk-button" aria-hidden="true" style={{ visibility: 'hidden' }} />
  if (!setup.possible || setup.now.by_hand || setup.now.unwanted) return null
  const { state, waits } = setup.now, part = setup.percent
  return (
    <>
      <button className="icon-button talk-button" aria-label="Talk" aria-busy={part !== null || undefined} title={part !== null || waits ? setup.line : 'Talk: turn it on'} onClick={() => setAsked(true)}>
        <Icon name="headphones" />
        {part !== null && <SendMark done={false} progress={part / 100} size={32} />}
      </button>
      {asked && ((state === 'none' || state === 'failed') && !waits ? <TalkAsk setup={setup} onClose={() => setAsked(false)} />
        : <Dialog title="Talk" sub={setup.line} onClose={() => setAsked(false)}><i className="connect-progress" aria-hidden="true"><i style={{ width: `${setup.now.percent ?? (state === 'on' ? 100 : 0)}%` }} /></i></Dialog>)}
    </>
  )
}

// Hold to talk while muted (voice.ts holdTalk): on while the mic is held, off again when let go.
const holdToTalk = { down: () => { store.countTip('talk', true); holdTalk(true) }, up: () => holdTalk(false) }

// The thread's newest message as a talk began: captions are this talk's turns only.
let began: { id: string; after: string | null } | null = null
function useTalkCall(state: HubState) {
  const voice = useVoice()
  const id = voice.talk && voice.status !== 'idle' ? voice.channelId : null
  const messages = useStore((d) => (id ? d.messages[id]?.list : undefined) ?? NONE)
  const thread = id ? (state.threads.find((c) => c.id === id) ?? state.channels.find((c) => c.id === id)) : undefined
  // Whom he called: a machine's agent by the machine's name and picture, as its messages show it.
  const machine = useStore((d) => machineOf(d.state, thread))
  const gone = useAwayMachine(id ?? ''), keeps = useKeeps()
  useComputer(gone)
  if (id && began?.id !== id) began = { id, after: messages.at(-1)?.id ?? null }
  if (!id) {
    began = null
    return null
  }
  const name = thread?.name ?? 'Thread'
  const botId = state.talk ?? null
  const view = talkView({
    messages,
    meId: state.me.id,
    botId,
    connecting: voice.status === 'connecting',
    again: voice.since !== null,
    keeps,
    meSpeaking: Boolean(voice.speaking[state.me.id]),
    botSpeaking: Boolean(botId && voice.speaking[botId]),
    open: voice.open,
    hears: voice.hears,
    mute: voice.mute,
    deaf: voice.deaf,
    listenOnly: voice.listenOnly,
    after: began?.after,
    away: gone && awayLine(gone),
  })
  const agent = view.agentId ? state.users.find((u) => u.id === view.agentId) : undefined
  // A bot no longer listed goes by the name its messages carry.
  const caller = agent ? authorName(state.machine_bots, agent, machine) : machine ? agentName(state.machine_bots, machine) : (view.agentName ?? 'Agent')
  const picture = machinePicture(state, machine) ?? (agent?.avatar ? avatarSrc(agent.id, agent.avatar) : null)
  return { id, name, voice, view, botId, agentName: caller, who: machine ?? agent?.id ?? caller, picture }
}

type Call = NonNullable<ReturnType<typeof useTalkCall>> & { face: string; faceFailed: () => void }

function micAction(voice: VoiceUi): CallBubbleAction {
  if (voice.listenOnly) return { label: 'Retry microphone', icon: 'mic-off', tone: 'off', run: () => void retryMicrophone() }
  const off = voice.mute
  return { label: off ? 'Unmute (hold to talk)' : 'Mute', icon: off ? 'mic-off' : 'mic', tone: off ? 'off' : undefined, run: () => setMute(!voice.mute), hold: holdToTalk }
}
function speakerAction(voice: VoiceUi): CallBubbleAction {
  return { label: voice.deaf ? 'Turn the speaker on' : 'Turn the speaker off', icon: voice.deaf ? 'headphones-off' : 'speaker', tone: voice.deaf ? 'off' : undefined, run: () => setDeaf(!voice.deaf) }
}

/**
 * The talk while it is on: the circle, and the call screen when he opens it. Over every screen, on a
 * phone and a desktop; `onOpen` opens the thread.
 */
export function TalkCall({ state, onOpen }: { state: HubState; onOpen: (id: string) => void }) {
  const now = useTalkCall(state)
  const [picture, faceFailed] = usePicture(now?.picture)
  const call: Call | null = now && { ...now, face: picture ?? ownPicture(now.who), faceFailed }
  const [full, setFull] = useState(false)
  const id = call?.id ?? null
  // A new talk starts as the circle. One that ends takes its screen away with it: drawn as it last was until it is gone.
  useEffect(() => { if (id) setFull(false) }, [id])
  const last = useRef(call)
  if (call) last.current = call
  const { open, talkEnded } = useVoice(), held = open?.held ?? false
  useEffect(() => {
    if (!held) void heldWords().then((left) => { if (left) wordsInto(left.channelId, left.text) }).catch(() => {})
  }, [held, talkEnded])
  // Where the circle stood: the screen comes out of it and goes back into it.
  const circle = useRef<DOMRect | null>(null)
  // Minimised, focus goes back to the circle's face, which opened the screen.
  const back = useRef(false)
  useLayoutEffect(() => {
    if (full || !back.current) return
    back.current = false
    const active = document.activeElement
    if (!active || active === document.body) document.querySelector<HTMLElement>('.call-bubble-face')?.focus({ preventScroll: true })
  }, [full])
  const shown = call ?? last.current
  const screen = full && shown && (
    <TalkScreen key={shown.id} call={shown} ended={!call} circle={circle.current} onClose={() => { back.current = Boolean(call); setFull(false) }} onThread={() => { setFull(false); onOpen(shown.id) }} />
  )
  if (!call) return <>{screen}<TalkEnded /></>
  if (screen) return screen
  const spec: CallBubbleSpec = {
    image: call.face,
    onImageError: call.faceFailed,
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
      { label: `Open ${call.name}`, icon: 'thread', run: () => onOpen(call.id) },
      { label: 'Stop talking', icon: 'hangup', tone: 'leave', run: leave },
    ],
  }
  return (
    <>
      <CallBubble key={call.id} spec={spec} onOpen={() => {
        circle.current = atRest(document.querySelector<HTMLElement>('.call-bubble-face img'))
        setFull(true)
      }} />
      {/* The screen says it in its own words. */}
      <TalkError voice={call.voice} lost={call.voice.hears === 'not'} />
    </>
  )
}

// The circle grows under a press (call-bubble.css), about its middle: the face flies from and to the one that is not pressed.
function atRest(face: HTMLElement | null) {
  if (!face) return null
  const { x, y, width, height } = face.getBoundingClientRect(), w = face.offsetWidth, h = face.offsetHeight
  return new DOMRect(x + (width - w) / 2, y + (height - h) / 2, w, h)
}

// What is wrong in a talk that goes on, most often that no microphone opened, with its Retry. Beside the circle too: that shows only a mark.
function TalkError({ voice, lost }: { voice: VoiceUi; lost?: boolean }) {
  const [trying, setTrying] = useState(false)
  const retry = () => {
    setTrying(true)
    void retryMicrophone().finally(() => setTrying(false))
  }
  return <FormError busy={trying} {...(voice.listenOnly && { retry })}>{voice.error ?? (lost ? 'Talk did not start, so it does not hear you' : null)}</FormError>
}

// Why the talk ended, when the hub or the network ended it: until he dismisses it or calls again.
function TalkEnded() {
  const why = useVoice().talkEnded
  useEffect(() => { if (why) redNote(why) }, [why])
  if (!why) return null
  return createPortal(
    <div className="snackbar bad over-layer talk-ended" data-row-action="" role="alert" {...focusHome}>
      <Icon name="error" size={16} />
      <span>{saidAlone(why)}</span>
      <button className="offline-act round" onClick={dismissEnded} aria-label="Dismiss">
        <Icon name="close" size={14} />
      </button>
    </div>,
    document.body,
  )
}
const dismissEnded = () => endedTalk(null)

// The call screen: a voice room's stage, for a thread. A modal layer like any other: Escape and Back
// minimise it, focus comes in (Minimise) and goes back to the circle, and the app behind takes no
// focus, touch or reading while it is open. It comes out of the circle: the face flies from there to its
// place, the ground covers the app and only then the words come, and it flies back when he minimises it (talk.css; still with reduced motion).
function TalkScreen({ call, ended, circle, onClose: closed, onThread }: { call: Call; ended: boolean; circle: DOMRect | null; onClose: () => void; onThread: () => void }) {
  const { view, voice } = call
  const root = useRef<HTMLDivElement>(null)
  const first = useRef<HTMLButtonElement>(null)
  // On its way out: what he held on it is let go at once, not when it is gone.
  const [going, setGoing] = useState(false)
  // The figure moved and sized so that its face lies on the circle's; false where there is no way there to draw.
  const [window0] = useState(() => `${innerWidth} ${innerHeight}`)
  const fromCircle = () => {
    const figure = root.current?.querySelector<HTMLElement>('.voice-figure'), stage = figure?.parentElement
    if (!circle?.width || !figure || !stage || stage.scrollTop || window0 !== `${innerWidth} ${innerHeight}`) return false
    // Closed while it still flies in: back the way it came.
    if (root.current!.dataset['flying'] !== undefined) return true
    const at = figure.getBoundingClientRect(), face = figure.querySelector('.voice-figure-face')!.getBoundingClientRect()
    if (!face.width) return false
    const x = circle.left + circle.width / 2 - at.left - at.width / 2, y = circle.top + circle.height / 2 - at.top - at.height / 2
    figure.style.setProperty('--circle', `translate(${x}px, ${y}px) scale(${circle.width / face.width})`)
    root.current!.dataset['circle'] = root.current!.dataset['flying'] = ''
    return true
  }
  useLayoutEffect(() => {
    const el = root.current!
    if (fromCircle()) void moved(el).then(() => { if (el.dataset['leaving'] === undefined) delete el.dataset['flying'] })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it opens
  }, [])
  const go = (home: boolean, then = closed) => {
    const el = root.current
    if (!el || el.dataset['leaving'] !== undefined) return
    setGoing(true)
    if (!home || !fromCircle()) delete el.dataset['flying']
    leaveLayer(el, then, 200, true)
  }
  const onClose = () => go(true)
  // Stop, or the hub: there is no circle to go back to.
  useLayoutEffect(() => { if (ended) go(false) }, [ended])
  useModal(root, onClose, { hold: true })
  useBackEntry(true, onClose)
  useLayoutEffect(() => first.current?.focus({ preventScroll: true }), [])
  // It says so in its own words, and the notice of it would lie over its buttons.
  const again = voice.status === 'connecting' && voice.since !== null
  useLayoutEffect(() => (again ? saysAwayItself() : undefined), [again])
  const mic = micAction(voice)
  const speaker = speakerAction(voice)
  return createPortal(
    <div ref={root} className="talk-screen" role="dialog" aria-modal="true" aria-label={`Talking to ${call.name}`} data-swipe="off">
      <div className="talk-screen-top">
        <button ref={first} className="icon-button" onClick={onClose} aria-label="Minimise" title="Minimise">
          <Icon name="down" />
        </button>
        <span className="talk-screen-title" dir="auto">{call.name}</span>
        <button className="icon-button" onClick={() => go(true, onThread)} aria-label={`Open ${call.name}`} title="Open the thread">
          <Icon name="thread" />
        </button>
      </div>
      <div className="talk-stage figure-tone" data-phase={view.phase}>
        <VoiceFigure phase={view.phase} voiceOf={call.botId} steps={view.steps} face={<img className="voice-figure-face" src={call.face} alt="" onError={call.faceFailed} />} />
        <div className="talk-stage-state">
          <b>{view.label}</b>
          {view.teaches ? <Tip id="talk" on className="in-line">{view.sub}</Tip> : view.sub && <span>{view.sub}</span>}
        </div>
        <TalkError voice={voice} />
        <Words view={view} agent={call.agentName} />
        <Spoken view={view} agent={call.agentName} />
      </div>
      <HoldSentence open={voice.open} />
      <div className="talk-screen-controls">
        <HoldButton key={going ? 'gone' : 'mic'} action={mic} />
        <HoldButton action={speaker} />
        <SpeedButton className="talk-screen-control" />
        <button className="talk-screen-control talk-screen-stop" onClick={leave} aria-label="Stop talking" title="Stop talking">
          <Icon name="hangup" size={28} />
        </button>
      </div>
    </div>,
    document.body,
  )
}

// For a screen reader: the call's lasting states once each (not its every breath: Listening and
// Hearing you come and go with each pause), and each turn once it is whole: what it heard, then the
// reply when it has ended. The captions themselves are read in place, not spoken again as they grow.
const STEADY = new Set(['On hold', 'Muted', 'Speaker off', 'No microphone'])
function Spoken({ view, agent }: { view: TalkView; agent: string }) {
  const turn = view.said && view.ended ? `${agent}: ${view.said}` : view.heard ? `You: ${view.heard}` : ''
  return (
    <>
      <p className="visually-hidden" aria-live="polite">{view.phase === 'offline' || STEADY.has(view.label) ? `${view.label}${view.sub ? `. ${view.sub}` : ''}` : ''}</p>
      <p className="visually-hidden" aria-live="polite">{turn}</p>
    </>
  )
}

function Words({ view, agent }: { view: TalkView; agent: string }) {
  if (!view.heard && !view.said) return <div className="talk-stage-words" />
  // Nobody is at work on it while the line or the agent's computer is away.
  const unanswered = view.open || (!view.said && view.phase === 'offline')
  return (
    <div className="talk-stage-words">
      <div className={`figure-words${view.open ? ' open' : ''}`}>
        <b>You</b>
        <Tail>{view.heard ?? ''}</Tail>
        {/* Its name, unseen, keeps his words where they stand once they are answered. */}
        <b style={unanswered ? { visibility: 'hidden' } : undefined}>{agent}</b>
        {!unanswered && <Tail>{view.said ? <p className="talk-said" dir="auto">{view.said}</p> : <small><WaitLine>{view.phase === 'working' ? 'Working' : 'Preparing a reply'}</WaitLine></small>}</Tail>}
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
