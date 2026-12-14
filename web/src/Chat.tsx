// The message pane: header, messages (grouped like Discord, tool lines folded
// into steps) and the footer, which is the whole input area.

import { developerMode } from './developer.ts'
import { isMac } from './columns.ts'
import { createContext, memo, Profiler, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { api, type Channel, type Component, type HubState, type InteractionResult, type Message } from './api.ts'
import { Avatar, DmAvatar } from './Avatar.tsx'
import { wasTitle } from './thread-names.ts'
import { profileSheet } from './Profile.tsx'
import { authorColor } from './scope.ts'
import { EmojiPicker, recentEmoji, rememberEmoji } from './EmojiPicker.tsx'
import { ReactionTip, reactionsSheet, type ReactionSummary } from './Reactions.tsx'
import { Components, unshown, type Interact } from './components.tsx'
import { clickedLabel } from './chosen.ts'
import { canStartThread, CreateThreadDialog, ForwardDialog } from './MessageDialogs.tsx'
import { Attachments, Embeds, Forwarded, onlyEmbedLink, PollCard, stamp, Stickers, WorkspaceCard } from './Media.tsx'
import { JobCard, JobLines } from './JobCard.tsx'
import { live, useJobFor, useJobs, useReadJobs } from './jobs.ts'
import { Composer, SUPPRESS_NOTIFICATIONS } from './Composer.tsx'
import { useWork, type Work } from './working.ts'
import { QueueTag, ROW_PLACE, SendStrip, useDeliveryOffered } from './SendWay.tsx'
import { keepsHead } from './queue.ts'
import { deliveryOf } from './busy-contract.ts'
import { Markdown, toolKind, type MarkdownContext } from './markdown.tsx'
import { recordingOf } from './recording.ts'
import { isModelReceipt, ModelChangeContext, modelReceipt, switchedLine, type ModelChange } from './ModelBadge.tsx'
import { agentName, authorName, byId, dmName, dmUser, isDm, KEEP_AT_BOTTOM, machineOf, mentionsUser, rolesHere, snowflakeGt, store, THREAD_TYPES, useLast, useStore, useTyping, usePresences, type Gap, mentionTotal, sessionCounts } from './store.ts'
import { workspaceWaiting } from './Workspace.tsx'
import { useAsked } from './board-asks.ts'
import { useUnseenAsk } from './workspace-items.ts'
import { ChannelStart } from './ChannelStart.tsx'
import { CountBadge } from './CountBadge.tsx'
import { Icon, type IconName } from './icons.tsx'
import { SendMark } from './SendMark.tsx'
import { channelIcon } from './perms.ts'
import { extensions } from './extensions.tsx'
import { renamer, renameThread } from './RenameThread.tsx'
import { customName, E, Emoji, emojify } from './emoji.tsx'
import { clock, fullStamp, headTime, pageStep, plain, summary, topicText, wallHue, motion } from './text.ts'
import { Following, fromEnd, isEnd } from './follow.ts'
import { frontScroller } from './status-tap.ts'
import { shareOrigin } from './native.ts'
import { remindSheet, remindTime } from './remind.ts'
import { useMessageHistory } from './useMessageHistory.ts'
import { useMessageToolbar } from './useMessageToolbar.ts'
import { PickRow, SelectionDock, useMessageSelection } from './MessageSelection.tsx'
import { parsePermission, PermissionCard } from './Permission.tsx'
import { memberRows, RequestCard } from './Panels.tsx'
import type { HubRequest } from './api.ts'

const NO_REQUESTS: HubRequest[] = []
import { bellSheet, effective, threadActions } from './notify.ts'
import { below, beside, Sheet, sessionActions, usePress, type SheetAction, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { can, isHubOwner, P } from './perms.ts'
import { drawn, handling, listen, mark, ownScroll, rendered, timed } from './perf.ts'
import { keptPage } from './message-cache.ts'
import { isToolOnly, stepEntries, stepText, thoughtStep, type ThoughtStep } from './steps.ts'
import { keepReasoning, keptReasoning, useLiveFact, useLiveRun, useShown } from './live-run.ts'
import { isFailure, isRetryOnly, resumeParts, waitLine } from './resume.ts'
import { ResumeRow, Retries, SettledWait } from './Resume.tsx'
import { dragKeyboardDown, isDesktop, isPhone } from './viewport.ts'
import { focusBox, messageBox, usePane } from './message-box.ts'
import { barCount, barHeight, voiceClock, waveBars, waveformBytes } from './waveform.ts'
import { heldSpans, SecretGuard, type SecretSpan } from './SecretGuard.tsx'
import { unsentActions, type UnsentActions } from './unsent.ts'
import { useFailed, whenHubAnswers } from './hub-away.ts'

// Up arrow in an empty composer edits your last message: each shown message registers here.
const editors = new Map<string, () => void>()

const IS_COMPONENTS_V2 = 1 << 15
const SUPPRESS_EMBEDS = 1 << 2
// A forward is a copy: its buttons and menus show, but answer nothing.
const NO_INTERACT: Interact = async () => false
const IS_VOICE = 1 << 13
const LOADING = 1 << 7
// Discord gives up on a deferred reply when its interaction token expires.
const DEFER_TTL_MS = 15 * 60_000
const NO_IDS: ReadonlySet<string> = new Set()
// The interactions whose reply opens its own picker: a command run by a control standing in for it.
type ReplyPicker = { opens: (interactionId: string) => boolean; opened: (interactionId: string) => void }
const ReplyPickerContext = createContext<ReplyPicker>({ opens: () => false, opened: () => {} })
const SPEEDS = [1, 1.5, 2]

// Discord's voice message, in its pill: a round play button in the accent, bars from the waveform
// for the width there is, filling as it plays (read each frame, not on the media clock's
// quarter-second ticks), a click or drag on them to seek, the time left once started, the speed
// and the volume (a click mutes it).
function VoiceMessage({ url, duration, waveform }: { url: string; duration?: number; waveform?: string }) {
  const audio = useRef<HTMLAudioElement>(null)
  const wave = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  // A note that would not load while the hub was away is offered again once it is back.
  const [failed, setFailed] = useFailed()
  // A note that fails while it starts has had its play event and never gets a pause: it is not playing.
  const fail = () => {
    setPlaying(false)
    setFailed(true)
  }
  const [count, setCount] = useState(0)
  const [at, setAt] = useState(0)
  const [length, setLength] = useState(duration ?? 0)
  const [speed, setSpeed] = useState(0)
  const [muted, setMuted] = useState(false)
  const bytes = useMemo(() => waveformBytes(waveform), [waveform])
  const bars = useMemo(() => waveBars(bytes, count), [bytes, count])
  useLayoutEffect(() => {
    const el = wave.current
    if (!el) return
    const fit = () => setCount(barCount(el.clientWidth))
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(el)
    return () => watch.disconnect()
  }, [failed])
  const total = length || duration || 0
  // Read each frame, drawn only when a bar fills or the time left changes by a second: no render
  // of the message at every frame while it plays.
  const steps = useRef({ bars: 0, total: 0 })
  steps.current = { bars: bars.length, total }
  useEffect(() => {
    if (!playing) return
    let frame = 0
    let shown = ''
    const tick = () => {
      const t = audio.current?.currentTime
      if (t !== undefined) {
        const { bars: n, total: all } = steps.current
        const key = `${Math.floor(t)} ${all ? Math.floor((t / all) * n + 0.5) : 0}`
        if (key !== shown) { shown = key; setAt(t) }
      }
      frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [playing])
  const progress = total ? Math.min(1, at / total) : 0
  const seek = (fraction: number) => {
    const el = audio.current
    if (!el || !total) return
    const to = Math.min(1, Math.max(0, fraction)) * (Number.isFinite(el.duration) && el.duration > 0 ? el.duration : total)
    el.currentTime = to
    setAt(to)
  }
  const seekAt = (clientX: number) => {
    const box = wave.current?.getBoundingClientRect()
    if (box?.width) seek((clientX - box.left) / box.width)
  }
  if (failed) return <span className="voice-transcript" role="status">Recording unavailable</span>
  return (
    <div className="voice-message">
      {/* A note sent a moment ago has no recording here yet (voice-outbox.ts showSending): it plays once it has. */}
      <button className="voice-play" disabled={!url} onClick={() => (playing ? audio.current?.pause() : void audio.current?.play().catch(fail))} aria-label={playing ? 'Pause voice note' : 'Play voice note'}>
        <Icon name={playing ? 'pause' : 'play'} size={16} />
      </button>
      <div
        ref={wave}
        className="voice-wave"
        role="slider"
        tabIndex={0}
        aria-label="Voice note position"
        aria-valuemin={0}
        aria-valuemax={Math.ceil(total)}
        aria-valuenow={Math.floor(at)}
        aria-valuetext={voiceClock(at)}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          seekAt(e.clientX)
        }}
        onPointerMove={handling('pointermove', (e) => e.currentTarget.hasPointerCapture(e.pointerId) && seekAt(e.clientX))}
        onKeyDown={(e) => {
          const step = e.key === 'ArrowRight' ? 5 : e.key === 'ArrowLeft' ? -5 : 0
          if (!step || !total) return
          e.preventDefault()
          seek((at + step) / total)
        }}
      >
        {bars.map((value, index) => (
          <span key={index} className={(index + 0.5) / bars.length <= progress ? 'played' : ''} style={{ height: barHeight(value) }} />
        ))}
      </div>
      <span className="voice-time">{total ? voiceClock(at > 0 ? total - at : total) : ''}</span>
      <button
        className="voice-speed"
        onClick={() => {
          const next = (speed + 1) % SPEEDS.length
          setSpeed(next)
          if (audio.current) audio.current.playbackRate = SPEEDS[next]!
        }}
        aria-label="Playback speed"
      >
        {SPEEDS[speed]}X
      </button>
      <button className="voice-volume" onClick={() => setMuted(!muted)} aria-label={muted ? 'Unmute voice note' : 'Mute voice note'} aria-pressed={muted}>
        <Icon name={muted ? 'speaker-off' : 'speaker'} size={20} />
      </button>
      <audio
        ref={audio}
        src={url || undefined}
        muted={muted}
        onError={fail}
        preload="none"
        onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0 && setLength(e.currentTarget.duration)}
        onPlay={(e) => {
          e.currentTarget.playbackRate = SPEEDS[speed]!
          setPlaying(true)
        }}
        onPause={(e) => {
          setPlaying(false)
          setAt(e.currentTarget.currentTime)
        }}
        onSeeked={(e) => setAt(e.currentTarget.currentTime)}
        onEnded={(e) => {
          setPlaying(false)
          e.currentTarget.currentTime = 0
          setAt(0)
        }}
      />
    </div>
  )
}

// A bot message still waiting on the owner: live buttons or selects, or a mention of them.
function hasOpenComponents(components: Component[] | undefined): boolean {
  return (components ?? []).some((c) => ((c.type === 2 && c['style'] !== 5) || (c.type >= 3 && c.type <= 8 && c.type !== 4)) ? !c['disabled'] : hasOpenComponents(c['components']) || (c['accessory'] ? hasOpenComponents([c['accessory']]) : false))
}

// A turn footer, which may end with a ping of the owner (a notification, not a question).
const FOOTER = /^(-#|>) \*?[^\n]*⋅[^\n]*\d+%[^\n]*?\*?(\s*<@!?\d+>)?\s*$/m

type RenderMessage = (m: Message, compact: boolean) => ReactNode

// Discord's placeholder while older history loads: grey avatars and bars above the oldest
// message, swapped for the real ones in place (useMessageHistory holds the view).
const SKELETON = [
  { name: 96, lines: [62, 38] },
  { name: 120, lines: [44], block: true },
  { name: 80, lines: [70, 56, 30] },
  { name: 104, lines: [48] },
]
// Where a reader who had scrolled up left each chat: the first message at the top of the
// view, and how far below the top it was. A reader at the newest message comes back there.
const places = new Map<string, { id: string; y: number }>()

function HistorySkeleton({ label = 'Loading earlier messages' }: { label?: string }) {
  return (
    <div className="history-skeleton" role="status" aria-label={label}>
      {SKELETON.map((g, i) => (
        <div key={i} className="skeleton-message" aria-hidden="true">
          <i className="skeleton-avatar" />
          <i className="skeleton-bar name" style={{ width: g.name }} />
          {g.lines.map((w, j) => <i key={j} className="skeleton-bar" style={{ width: `${w}%` }} />)}
          {g.block && <i className="skeleton-block" />}
        </div>
      ))}
    </div>
  )
}
// The newest run of steps at the bottom of a chat whose agent is still working keeps its
// latest step outside the fold, so the owner sees what is happening now. It folds in when
// the agent writes text (a checkpoint) or stops working.
// Step lines in order: tool lines as Kimaki wrote them, each thought as its own row with
// a bulb, its time and its headline. `live` is the thread whose agent is working, for the
// reasoning a live thought streams.
type StepEntry = { line: string; id: string }
function StepRows({ lines, ctx, live = '' }: { lines: StepEntry[]; ctx: MarkdownContext; live?: string }) {
  const rows: ReactNode[] = []
  let run: string[] = []
  const flush = () => {
    if (run.length) rows.push(<Markdown key={rows.length} text={run.join('\n')} ctx={ctx} />)
    run = []
  }
  for (const { line, id } of lines) {
    const thought = thoughtStep(line)
    if (!thought) {
      run.push(line)
      continue
    }
    flush()
    rows.push(thought.live && live ? <LiveThought key={rows.length} thought={thought} id={id} threadId={live} /> : <ThoughtRow key={rows.length} thought={thought} id={id} />)
  }
  flush()
  return <>{rows}</>
}

function ThoughtLine({ thought, children }: { thought: ThoughtStep; children?: ReactNode }) {
  const time = thought.seconds === null ? '' : `${thought.seconds}s`
  return (
    <div className={`subtext step-line step-thought${thought.live ? ' live' : ''}`}>
      <span className="step-glyph"><Icon name="bulb" size={14} />{' '}</span>
      {time && <><span className="step-tool">{time}</span>{' '}</>}
      <em>{thought.headline || (thought.live ? 'Thinking' : 'Thought')}</em>
      {children}
    </div>
  )
}

const StepToggle = ({ shown, label, onClick }: { shown: boolean; label: string; onClick: () => void }) => (
  <button type="button" className="step-toggle" aria-expanded={shown} onClick={onClick}>{shown ? 'Hide' : label}</button>
)

// A finished thought: its reasoning, if this page saw it streamed, opens again from its row.
function ThoughtRow({ thought, id }: { thought: ThoughtStep; id: string }) {
  const [shown, setShown] = useState(false)
  const text = thought.live ? null : keptReasoning(id)
  return (
    <>
      <ThoughtLine thought={thought}>{text && <StepToggle shown={shown} label="Show reasoning" onClick={() => setShown(!shown)} />}</ThoughtLine>
      {text && shown && <LiveText text={text} className="step-text step-reasoning" />}
    </>
  )
}

// The thought the agent is having: folded, or its reasoning as it streams, as this device last chose.
function LiveThought({ thought, id, threadId }: { thought: ThoughtStep; id: string; threadId: string }) {
  drawn('live-thought')
  const text = useLiveRun(threadId)?.text ?? ''
  const [shown, show] = useShown('reasoning')
  useEffect(() => keepReasoning(id, text), [id, text])
  return (
    <>
      <ThoughtLine thought={thought}>{text && <StepToggle shown={shown} label="Show reasoning" onClick={() => show(!shown)} />}</ThoughtLine>
      {text && shown && <LiveText text={text} live className="step-text step-reasoning" />}
    </>
  )
}

// Reasoning as providers write it: paragraphs, **bold** and `code`. Nothing else is read, so a
// text that grows many times a second stays cheap to draw.
const prose = (text: string) => text.split(/\n{2,}/).map((para, i) => (
  <p key={i}>{para.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((bit, j) => (bit.length > 4 && bit.startsWith('**') && bit.endsWith('**') ? <b key={j}>{bit.slice(2, -2)}</b> : bit.length > 2 && bit.startsWith('`') && bit.endsWith('`') ? <code key={j}>{bit.slice(1, -1)}</code> : bit))}</p>
))

// Text that grows as it streams: up to a few lines tall, then it scrolls on its own, held at its
// newest line unless the reader scrolled up in it. It never moves the chat past that height.
function LiveText({ text, live, className = 'step-text' }: { text: string; live?: boolean; className?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    // Grow to the text's height (the stylesheet caps it and eases the change), from where it was.
    el.style.height = `${el.offsetHeight}px`
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`
    if (pinned.current) el.scrollTop = el.scrollHeight
  }, [text])
  return (
    <div ref={box} className={`${className}${live ? ' live' : ''}`} tabIndex={0} onScroll={handling('scroll', (e) => {
      const el = e.currentTarget
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4
    })}>{className.includes('step-reasoning') ? prose(text) : text}</div>
  )
}

// The agent's tools as they run, from its live feed: each with its title and, folded unless
// this device chose otherwise, its progress so far. They give way to the step lines when the run ends.
function LiveTools({ threadId }: { threadId: string }) {
  drawn('live-tools')
  const tools = useLiveRun(threadId)?.tools.filter((t) => t.status === 'running') ?? []
  const [shown, show] = useShown('progress')
  if (!tools.length) return null
  return (
    <>
      {tools.map((t) => (
        <div key={t.id} className="live-tool">
          <div className={`subtext step-line tool-${toolKind(t.name)}`}>
            <span className="step-glyph">┣ </span>
            <span className="step-tool">{t.name}</span>{t.title && <> <em>{t.title}</em></>}
            {t.progress && <StepToggle shown={shown} label="Show progress" onClick={() => show(!shown)} />}
          </div>
          {t.progress && shown && <LiveText text={t.progress} live className="step-text step-progress" />}
        </div>
      ))}
    </>
  )
}

// The live part under the newest steps: the latest step line, unless the feed shows the same
// tool running, then the feed's running tools.
function LiveSteps({ entry, ctx, threadId }: { entry: StepEntry; ctx: MarkdownContext; threadId: string }) {
  const text = stepText(entry.line)
  const shadowed = useLiveFact(threadId, (run) => !thoughtStep(entry.line) && Boolean(run?.tools.some((t) => t.status === 'running' && plain(t.title ? `${t.name} ${t.title}` : t.name) === text)))
  return (
    <div className="steps-live">
      {!shadowed && <StepRows lines={[entry]} ctx={ctx} live={threadId} />}
      <LiveTools threadId={threadId} />
    </div>
  )
}

// `head`: the steps start their author's group, so they carry its head, as the first post does on Discord.
// Memoised, and given nothing that changes with the chat around it: a long agent thread holds
// dozens of these, and each was drawn again for every hub event (14,000 times in 20 minutes in
// a window left on one). `render` draws the rows only while messages are being picked.
const Steps = memo(function Steps({ messages, ctx, render, picked, tailOf = '', head: headed, botName, onSheet, channelId }: { messages: Message[]; ctx: MarkdownContext; render: RenderMessage; picked: Set<string> | null; tailOf?: string; head: boolean; botName: string | null; onSheet: (sheet: SheetSpec) => void; channelId: string }) {
  drawn('steps')
  const head = headed ? <MessageHead message={messages[0]!} botName={botName} onSheet={onSheet} channelId={channelId} color={store.data.state ? authorColor(store.data.state, store.channel(channelId), messages[0]!.author.id, messages[0]!.author.bot ? botName : null) : undefined} /> : undefined
  const [open, setOpen] = useState(false)
  const holdsPick = messages.some((m) => picked?.has(m.id))
  const all = stepEntries(messages)
  // Working: the thread's one live state (working.ts).
  const working = useWork(tailOf).busy
  const live = working && !open && !holdsPick
  const lines = live && all.length > 1 ? all.slice(0, -1) : all
  if (live && all.length === 1)
    return (
      <div className={head ? 'message' : 'message compact'}>
        {head}
        <LiveSteps entry={all[0]!} ctx={ctx} threadId={tailOf} />
      </div>
    )
  // The newest step says what the agent is doing: "Add the session.links route…".
  // A thought says it with its headline: "Check the cache first".
  const thought = thoughtStep(lines.at(-1)!.line)
  const latest = stepText(lines.at(-1)!.line)
  const summary = thought ? thought.headline || (thought.live ? 'Thinking' : thought.seconds === null ? 'Thought' : `Thought for ${thought.seconds}s`) : latest.replace(/^(shell|bash|write|edit|read|grep|glob|task|subagent|webfetch|websearch|thinking|todowrite|apply_patch)\s+/i, '') || latest.split(/\s+/).slice(0, 2).join(' ')
  return (
    <div className={head ? 'message' : 'message compact'}>
      {head}
      <button className={`steps${open || holdsPick ? ' open' : ''}`} disabled={holdsPick} onClick={() => setOpen(!open)} aria-expanded={open || holdsPick}>
        <Icon name="chevron" size={14} />
        <b>
          {lines.length} {lines.length === 1 ? 'step' : 'steps'}
        </b>
        <span className="what">{summary}</span>
      </button>
      {(open || holdsPick) && (picked ? messages.map((m) => render(m, true)) : (
        <div className="steps-list">
          <StepRows lines={lines} ctx={ctx} live={working ? tailOf : ''} />
          {working && <LiveTools threadId={tailOf} />}
        </div>
      ))}
      {live && <LiveSteps entry={all.at(-1)!} ctx={ctx} threadId={tailOf} />}
    </div>
  )
})
const NO_ROWS: RenderMessage = () => null

// Discord's welcome lines, picked by the join time the way Discord does.
const WELCOME = [
  (n: ReactNode) => <>{n} joined the party.</>,
  (n: ReactNode) => <>{n} is here.</>,
  (n: ReactNode) => <>Welcome, {n}. We hope you brought pizza.</>,
  (n: ReactNode) => <>A wild {n} appeared.</>,
  (n: ReactNode) => <>{n} just landed.</>,
  (n: ReactNode) => <>{n} just slid into the server.</>,
  (n: ReactNode) => <>{n} just showed up!</>,
  (n: ReactNode) => <>Welcome {n}. Say hi!</>,
  (n: ReactNode) => <>{n} hopped into the server.</>,
  (n: ReactNode) => <>Everyone welcome {n}!</>,
  (n: ReactNode) => <>Glad you're here, {n}.</>,
  (n: ReactNode) => <>Good to see you, {n}.</>,
  (n: ReactNode) => <>Yay you made it, {n}!</>,
]

// Discord's system rows that are a single line with an icon.
// `who` and `otherName`: the two people a row can be about, as the row writes a name (in colour).
function systemLine(message: Message, who: ReactNode, otherName: ReactNode, place: 'thread' | 'group', guildName: string, ctx: MarkdownContext): { icon: IconName; text: ReactNode; tone?: string } | null {
  const other = message.mentions?.[0]
  switch (message.type) {
    case 1:
      return { icon: 'join', tone: 'ok', text: <>{who} added {otherName} to the {place}.</> }
    case 2:
      return other && other.id !== message.author.id ? { icon: 'leave', tone: 'bad', text: <>{who} removed {otherName} from the {place}.</> } : { icon: 'leave', tone: 'bad', text: <>{who} left the {place}.</> }
    case 3: {
      const end = message.call?.ended_timestamp
      const minutes = end ? Math.max(1, Math.round((new Date(end).getTime() - new Date(message.timestamp).getTime()) / 60_000)) : 0
      return { icon: 'phone', tone: end ? undefined : 'ok', text: end ? <>{who} started a call that lasted {minutes} {minutes === 1 ? 'minute' : 'minutes'}.</> : <>{who} started a call.</> }
    }
    case 5:
      return { icon: 'image', text: <>{who} changed the channel icon.</> }
    case 7:
      return { icon: 'join', tone: 'ok', text: WELCOME[new Date(message.timestamp).getTime() % WELCOME.length]!(who) }
    case 8:
    case 9:
    case 10:
    case 11: {
      const times = Number(message.content) > 1 ? <> <strong>{message.content}</strong> times</> : null
      const tier = message.type > 8 ? <> {guildName} has achieved <strong>Level {message.type - 8}!</strong></> : null
      return { icon: 'boost', tone: 'boost', text: <>{who} just boosted the server{times}!{tier}</> }
    }
    case 12:
      return { icon: 'join', text: <>{who} has added <strong>{plain(message.content, ctx.userName, ctx.channelName)}</strong> to this channel. Its most important updates will show up here.</> }
    case 46: {
      const field = (key: string) => message.embeds[0]?.fields?.find((f) => f.name === key)?.value
      const question = field('poll_question_text')
      const victor = field('victor_answer_text')
      return { icon: 'poll', text: <>{who}'s poll <strong>{question ?? ''}</strong> has closed.{victor ? <> <strong>{victor}</strong> won.</> : null}</> }
    }
  }
  return null
}

// Quick reactions, as in Discord: the emoji he used last, made up from these when there are fewer.
// The hover toolbar shows three and the message menu's row four. (The toolbar showed these three
// always, whatever he used.) A reaction given from the toolbar itself is not counted as a use, so
// its buttons never change places under the pointer.
const QUICK = ['👍', '✅', '👀']
const quickEmoji = (count: number) => [...new Set([...recentEmoji().filter((e) => !customName(e)), ...QUICK, '❤️'])].slice(0, count)
const menuQuick = () => quickEmoji(4)
// The reaction a double tap on a message gives on a phone, as on Discord's iPhone app.
const DOUBLE_TAP_KEY = 'emoji:double-tap'
export const doubleTapEmoji = () => localStorage.getItem(DOUBLE_TAP_KEY) ?? QUICK[0]!
const setDoubleTap = (emoji: string) => localStorage.setItem(DOUBLE_TAP_KEY, emoji)

// A row of his own that the hub does not have, as Discord's: it stays in the chat. Waiting: the hub
// was not reached and it goes again by itself; a clock and "Waiting to send", calm. Failed: the hub
// refused it; one red mark says so. What can be done with it is its sender's to say (unsent.ts: Retry,
// Delete, and for a voice note Save audio): in the sheet the mark opens, which a tap on the row on a
// phone, a long press and a right click open too. A phone shows a failed row's mark alone, beside
// the message (the reason is in the sheet): a line of words with Retry and Delete wrapped and
// squeezed at that width. A computer also says why on one line that never wraps (the reason is
// cut short, the actions are whole). A refusal that stands however often it is tried has no Retry
// (its sender gives none), and says so. One for every kind of message and every width.
const unsentWords = (message: Message, actions: UnsentActions) => ({
  title: message.local_failed === undefined ? 'Waiting to send' : actions.retry ? 'Message failed to send' : 'This message cannot be sent',
  why: message.local_failed && message.local_failed !== 'Message failed to send' ? message.local_failed : undefined,
})
/** What an unsent row offers, as a sheet: Retry where it can work, what its sender adds (Save audio), Copy Text, and Delete. */
function unsentSheet(message: Message, actions: UnsentActions, at?: SheetAt): SheetSpec {
  const { title, why } = unsentWords(message, actions)
  return { at, title, subtitle: why, groups: [[
    ...(actions.retry ? [{ label: 'Retry', icon: 'repeat' as const, run: actions.retry }] : []),
    ...(actions.more ?? []),
    ...(message.content ? [{ label: 'Copy Text', icon: 'copy' as const, run: () => void navigator.clipboard?.writeText(message.content) }] : []),
  ], [{ label: 'Delete', icon: 'trash' as const, red: true, run: actions.discard }]] }
}
// A committed message may still be waiting for the agent. Only an explicit
// refusal ends that wait without a receipt; resending could duplicate work.
function InboxState({ inbox }: { inbox: NonNullable<Message['inbox']> }) {
  const enabled = useStore(d => d.state?.features?.includes('delivery-state'))
  if (!enabled) return null
  const machine = inbox.machine || 'the agent'
  if (inbox.state === 'failed') return (
    <div className="interaction-failed" role="alert">
      <i className="failed-mark" aria-hidden="true">!</i>
      <span>Not received by {machine}{inbox.reason ? `: ${inbox.reason}` : ''}</span>
    </div>
  )
  const received = inbox.state === 'accepted'
  return (
    <div className="send-waiting" role="status">
      <SendMark done={received} />
      <span>{received ? 'Received by' : 'Waiting for'} {machine}</span>
    </div>
  )
}

function SendState({ message, onSheet }: { message: Message; onSheet: (spec: SheetSpec) => void }) {
  const actions = unsentActions(message)
  if (!actions) return null
  const acts = (act: string) => (
    <>
      {actions.retry && <button className={`link-button ${act}`} onClick={actions.retry}>Retry</button>}
      {actions.more?.map((a) => <button key={a.label} className={`link-button ${act}`} onClick={a.run}>{a.label}</button>)}
      <button className={`link-button ${act}`} onClick={actions.discard}>Delete</button>
    </>
  )
  if (message.local_failed === undefined) {
    return (
      <div className="send-waiting" role="status">
        <Icon name="clock" size={14} />
        <span className="send-waiting-text">Waiting to send</span>
        {acts('send-waiting-act')}
      </div>
    )
  }
  const { title, why } = unsentWords(message, actions)
  return (
    <div className="interaction-failed send-failed" role="alert">
      <button className="failed-mark send-failed-mark" aria-label={`${title}${why ? `: ${why}` : ''}. Options`} aria-haspopup="menu" onClick={(e) => onSheet(unsentSheet(message, actions, below(e.currentTarget, 'start')))}>!</button>
      <span className="send-failed-text">{title}{why ? <span className="send-failed-why"> · {why}</span> : null}</span>
      {acts('send-failed-act')}
    </div>
  )
}

// A group's first line: picture, name, BOT tag and time. The name or picture opens the
// author's profile beside it, as in Discord.
function MessageHead({ message, botName, onSheet, channelId, edited, color }: { message: Message; botName: string | null; onSheet: (spec: SheetSpec) => void; channelId: string; edited?: string; /** The name's colour: the author's highest coloured role here, else their own. */ color?: string }) {
  const users = useStore((d) => d.state!.users)
  const bots = useStore((d) => d.state!.machine_bots)
  const profile = users.find((u) => u.id === message.author.id)
  const name = authorName(bots, message.author, message.author.bot ? botName : null)
  const silent = Boolean((message.flags ?? 0) & SUPPRESS_NOTIFICATIONS)
  const author = profile && { user: profile, machine: message.author.bot ? botName : null }
  const openProfile = (e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>) => {
    if (!author || ('altKey' in e && e.altKey) || ('key' in e && e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    e.stopPropagation()
    onSheet(profileSheet(author, beside(e.currentTarget.firstElementChild?.matches('.avatar') ? e.currentTarget.firstElementChild : e.currentTarget, 'right'), channelId))
  }
  return (
    <div className="message-head">
      <span className="author-avatar" onClick={author ? openProfile : undefined}>
        <Avatar id={message.author.id} name={name} size="inline" version={profile?.avatar} machine={message.author.bot ? botName : null} />
      </span>
      <span className="author" {...(author ? { role: 'button', tabIndex: 0, onClick: openProfile, onKeyDown: openProfile } : {})} style={color ? { color } : undefined} title={message.author.bot && botName ? (message.author.global_name ?? message.author.username) : undefined}>
        <E>{name}</E>
      </span>
      {message.author.bot && <span className="bot-tag">BOT</span>}
      <span className="message-time" title={edited ?? fullStamp(message.timestamp)}>{headTime(message.timestamp)}</span>
      {silent && <SilentMark />}
      {deliveryOf(message) && <QueueTag message={message} />}
    </div>
  )
}

// One message row. Memoised, and it reads only the hub data it shows: the workspace
// state object is replaced by every message anywhere, and redrawing every row for that
// was the main cost of a new message in a long chat.
// What every message row shows of the workspace, read once by the chat and handed to its rows:
// each row asked the store for each of these on every hub event, six questions a row.
type RowFacts = { me: string; users: HubState['users']; icons: HubState['machine_icons']; bots: HubState['machine_bots']; guildName: string; bookmarks: boolean; /** The reader's roles where this chat is: a mention of one is a mention of them. */ myRoles: string[]; /** A name's colour here (scope.ts), worked out once per person. */ nameColor: (userId: string, machine?: string | null) => string | undefined }
function useRowFacts(channelId: string): RowFacts {
  const me = useStore((d) => d.state!.me.id)
  const users = useStore((d) => d.state!.users)
  const icons = useStore((d) => d.state!.machine_icons)
  const bots = useStore((d) => d.state!.machine_bots)
  const guildName = useStore((d) => d.state!.guild.name)
  const bookmarks = useStore((d) => d.bookmarks !== null)
  const myRoles = useStore((d) => rolesHere(d.state, channelId))
  const roles = useStore((d) => d.state!.roles)
  const members = useStore((d) => d.state!.members)
  // Kept per person until a role, a member or a profile changes: a row asks for its author's only.
  const nameColors = useMemo(() => {
    const known = new Map<string, string | undefined>()
    // A bot's message takes its machine's colour (the Discord bot that machine is).
    return (userId: string, machine?: string | null) => {
      const key = machine ? `${userId}:${machine}` : userId
      if (!known.has(key)) known.set(key, authorColor(store.data.state!, store.channel(channelId), userId, machine))
      return known.get(key)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read live; these say when a colour may have changed
  }, [roles, members, users, channelId])
  return useMemo(() => ({ me, users, icons, bots, guildName, bookmarks, myRoles, nameColor: nameColors }), [me, users, icons, bots, guildName, bookmarks, myRoles, nameColors])
}

const MessageItem = memo(function MessageItem({
  message,
  compact,
  ctx,
  channelId,
  reference,
  onReply,
  onJump,
  onResult,
  onError,
  botName,
  onSheet,
  onSelect,
  current,
  feed = false,
  switched,
  replying = false,
  facts,
}: {
  facts: RowFacts
  feed?: boolean
  /** The owner is replying to this message: it stays highlighted while the reply bar is up. */
  replying?: boolean
  /** Kimaki's "Switched model to" line, folded into this /model receipt. */
  switched?: Message
  current: boolean
  botName: string | null
  onSheet: (spec: SheetSpec) => void
  onSelect?: (messageId: string) => void
  message: Message
  compact: boolean
  ctx: MarkdownContext
  channelId: string
  /** The message this one replies to, when it is loaded. */
  reference?: Message
  onReply: (m: Message, ping?: boolean) => void
  onJump: (id: string) => void
  onResult: (result: InteractionResult, messageId: string) => void
  onError: (text: string) => void
}) {
  drawn('message')
  const { me, users, icons, bots, guildName, bookmarks, myRoles } = facts
  // By the id index: every row asks on every hub event, and a search of the threads made each
  // event cost a search of hundreds of threads for each row in the open chat.
  const inThread = useStore((d) => Boolean(d.state && byId(d.state.threads, message.channel_id)))
  const [editing, setEditing] = useState<string | null>(null)
  // An edit the hub held back as a secret: where, for the bar over the edit box.
  const [editHeld, setEditHeld] = useState<SecretSpan[] | null>(null)
  const saveEdit = (content: string, secretOk = false) =>
    api.edit(channelId, message.id, content, secretOk).then(
      () => (setEditing(null), setEditHeld(null)),
      (err: Error) => {
        const spans = heldSpans(err)
        if (spans && !secretOk) setEditHeld(spans)
        else onError(err.message)
      },
    )
  const answeredFrom = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const button = answeredFrom.current
    if (!button) return
    answeredFrom.current = null
    if (button.isConnected || document.activeElement !== document.body) return
    const row = document.getElementById(`m-${message.id}`)
    ;(row?.querySelector<HTMLElement>('.select-trigger:not(:disabled)') ?? row)?.focus({ preventScroll: true })
  }, [message.components, message.id])
  const [picker, setPicker] = useState<DOMRect | null>(null)
  // A press of its buttons the bot did not answer in time (Discord's red line under them).
  const [unanswered, setUnanswered] = useState(false)
  // The emoji picker opened from the phone sheet's Edit: it chooses the double tap's reaction.
  const [tapPicker, setTapPicker] = useState<DOMRect | null>(null)
  const dmsOn = useStore((d) => Boolean(d.state?.private_channels))
  const [dialog, setDialog] = useState<'thread' | 'forward' | null>(null)
  useEffect(() => {
    editors.set(message.id, () => {
      setEditing(message.content)
      document.getElementById(`m-${message.id}`)?.scrollIntoView({ block: 'nearest' })
    })
    return () => void editors.delete(message.id)
  }, [message.id, message.content])
  const { hot, warm } = useMessageToolbar()
  // Reactions toggle like Discord's: yours lights up; clicking it again (on the message or
  // the toolbar) takes it off.
  const mineOn = (emoji: string) => Boolean(message.reactions_summary?.find((r) => r.emoji === emoji)?.me)
  const toggle = (emoji: string) => void api.react(channelId, message.id, emoji, !mineOn(emoji)).catch((e: Error) => onError(e.message))
  const canManage = can(P.MANAGE_MESSAGES, channelId)
  const mine = message.author.id === me
  const pinOk = can(P.PIN_MESSAGES, channelId) || can(P.MANAGE_MESSAGES, channelId)
  const bookmarked = useStore(() => store.isBookmarked(message.id))
  const toggleBookmark = () => void store.toggleBookmark(channelId, message.id).catch((e: Error) => onError(e.message))
  const name = authorName(bots, message.author, message.author.bot ? botName : null)
  const v2 = ((message.flags ?? 0) & IS_COMPONENTS_V2) !== 0
  // type 1 references are forwards; the original rides along as a snapshot.
  const forward = message.message_reference?.type === 1 ? message.message_snapshots?.[0]?.message : undefined
  const forwardChannel = forward && message.message_reference?.channel_id ? ctx.channelName(message.message_reference.channel_id) : null
  const forwardSource = forwardChannel ? `#${forwardChannel}` : null
  const replyId = replyTarget(message)
  // Link previews turned off (SUPPRESS_EMBEDS): none show, as on Discord.
  const embeds = (message.flags ?? 0) & SUPPRESS_EMBEDS ? [] : message.embeds.filter((embed) => !feed || !embed.type || embed.type === 'rich')
  const used = message.interaction_metadata ?? message.interaction
  const usedName = message.interaction_metadata?.name ?? message.interaction?.name
  // A person's name in a line of the chat (who a reply is to, who used a command, who a system row
  // is about): in their name's colour here, as the message head's. A bot's is its machine's.
  const named = (id: string, text: ReactNode, machine?: string | null) => {
    const color = facts.nameColor(id, machine)
    return <strong style={color ? { color } : undefined}>{text}</strong>
  }
  const who = named(message.author.id, name, message.author.bot ? botName : null)
  // The reply to a command a control ran for him: its picker opens by itself, once.
  const replyPicker = useContext(ReplyPickerContext)
  const usedId = used?.id
  const opensPicker = Boolean(usedId && replyPicker.opens(usedId))
  const pickerOpened = useMemo(() => (opensPicker ? () => replyPicker.opened(usedId!) : undefined), [opensPicker, usedId, replyPicker.opened])
  const receipt = message.author.bot && usedName === 'model' && !message.components?.length ? modelReceipt(message.content, switched && switchedLine(switched.content)) : null
  // Kimaki's permission prompt shows as an approval card.
  const ask = message.author.bot ? parsePermission(message.content) : null
  // A link to one of the hub's requests (an agent filed it) carries the request's card,
  // so the owner approves it in the conversation.
  const requestIds = message.author.bot ? [...new Set([...message.content.matchAll(/#\/requests\/([0-9a-f]{12})\b/g)].map((m) => m[1]!))] : []
  const allRequests = useStore((d) => (requestIds.length ? d.requests : NO_REQUESTS))
  const linked = requestIds.length ? allRequests.filter((r) => requestIds.includes(r.id)) : NO_REQUESTS
  const privateReply = message.private_reply
  // A file is shown once: where a component places it, or else in the attachments. A
  // Components V2 message shows files only through its components, as on Discord.
  // Kimaki's Resume controls on a failed run make the line one failure row; other components stay below.
  const resume = message.author.bot && !ask && !v2 ? resumeParts(message.components) : null
  const components = message.components?.length && !ask ? (resume ? (resume.rest.length ? resume.rest : null) : message.components) : null
  // A buttons message answered: as on Discord, the bot's own edit shows, one grey line
  // `clicked "<label>"` (edited) in place of the buttons.
  const clicked = clickedLabel(message)
  const attachments = components ? (v2 ? [] : unshown(message.attachments, components)) : message.attachments
  const spoken = Boolean((message.flags ?? 0) & IS_VOICE)
  // A long job's live card, in the place of the bot's text bar for it (jobs.ts).
  const job = useJobFor(channelId, message.id)
  const silent = Boolean((message.flags ?? 0) & SUPPRESS_NOTIFICATIONS)
  const thinking = message.author.bot && Boolean((message.flags ?? 0) & LOADING)
  const recording = spoken ? recordingOf(message) : undefined
  const needs = !ask && !used && !privateReply && current && message.author.bot && (hasOpenComponents(message.components) || (message.content.includes(`<@${me}>`) && !FOOTER.test(message.content)))
  // Discord's highlight on a message that mentions the reader: their name, a role of theirs or
  // everyone, as the hub counts it. Not an agent's footer, which names them only to notify.
  const mentioned = !privateReply && !message.local && mentionsUser(message, me, myRoles) && !FOOTER.test(message.content)
  // For the image viewer: who posted this and when, as the row names them, and the message's own Forward.
  const posted = useMemo(
    () => (privateReply || message.local ? undefined : {
      name: authorName(bots, message.author, message.author.bot ? botName : null),
      avatar: <Avatar id={message.author.id} name={authorName(bots, message.author, message.author.bot ? botName : null)} size="inline" version={users.find((u) => u.id === message.author.id)?.avatar} machine={message.author.bot ? botName : null} />,
      at: message.timestamp,
      forward: () => setDialog('forward'),
    }),
    [privateReply, message.local, message.author, message.timestamp, bots, botName, users, icons],
  )
  // Kimaki's errors start with a cross: they read red, and an actionable one gets a red band.
  // A waiting line whose controls are gone says when the retry was set for.
  const settled = message.author.bot && !resume ? waitLine(message.content.split('\n')[0] ?? '') : null
  const settledRest = settled ? message.content.split('\n').slice(1).join('\n').trim() : ''
  const failed = Boolean(resume) || (message.author.bot && /^\s*[×✗✕❌]\s/.test(message.content))
  const interact: Interact = async (body) => {
    if (body.type === 'select' && document.activeElement instanceof HTMLElement && document.activeElement.matches('.select-trigger')) answeredFrom.current = document.activeElement
    setUnanswered(false)
    try {
      const result = await api.interaction({ ...body, channelId, messageId: message.id })
      // Not answered in time: said under its buttons, as Discord does, not in a toast.
      if (!result.acknowledged) return setUnanswered(true), false
      onResult(result, message.id)
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
      return false
    }
  }
  const addReaction = (at: SheetAt) => setPicker('rect' in at ? at.rect : new DOMRect(at.x, at.y, 0, 0))
  const mention = () => {
    const box = messageBox()
    if (!box) return
    focusBox(box)
    const text = `<@${message.author.id}> `
    if (!document.execCommand('insertText', false, text)) {
      box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }
  const remind = (at: SheetAt) => onSheet(remindSheet(at, { channelId, messageId: message.id }, onError, (r) => store.notice(`Reminder set for ${remindTime(r.at)}.`)))
  // Discord's iPhone sheet (from its capture): no title, the message is in view; the row of quick
  // reactions ending in Add reaction (our four, kept); the double tap line; then cards in Discord's
  // order: reply and forward; copy, unread, pin, bookmark, reminder, message and mention the author,
  // link; delete in red. What Vocorum has and that sheet lacks comes after Discord's own in its card.
  const phoneMenu = (at: SheetAt): SheetSpec => {
    const person = !message.author.bot && !mine && dmsOn
    return {
      at,
      title: name,
      headless: true,
      // Discord's stands with its top 40% down the screen (measured on its iPhone app: 382 of 956pt).
      half: { shown: 0.6 },
      lead: (finish) => [
        ...menuQuick().map((emoji) => (
          <button key={emoji} className={`sheet-quick${mineOn(emoji) ? ' on' : ''}`} onClick={() => finish(() => (rememberEmoji(emoji), toggle(emoji)))} aria-pressed={mineOn(emoji)} aria-label={`React ${emoji}`}>
            <Emoji emoji={emoji} />
          </button>
        )),
        <button key="add" className="sheet-quick add" onClick={() => finish(() => addReaction(at))} aria-label="Add reaction">
          <Icon name="smile" size={24} />
        </button>,
        <p key="tap" className="sheet-double-tap">
          Double tap a message to <Emoji emoji={doubleTapEmoji()} />{' '}
          <button className="sheet-double-tap-edit" onClick={() => finish(() => setTapPicker('rect' in at ? at.rect : new DOMRect(at.x, at.y, 0, 0)))}>Edit</button>
        </p>,
      ],
      groups: [
        [
          ...(mine && message.content ? [{ label: 'Edit Message', icon: 'pencil' as const, run: () => setEditing(message.content) }] : []),
          { label: 'Reply', icon: 'reply', run: () => onReply(message) },
          ...(message.local ? [] : [{ label: 'Forward', icon: 'forward' as const, run: () => setDialog('forward') }]),
          ...(!message.local && canStartThread(message, store.channel(channelId)) ? [{ label: 'Create Thread', icon: 'thread' as const, run: () => setDialog('thread') }] : []),
        ],
        [
          ...(message.content ? [{ label: 'Copy Text', icon: 'copy' as const, run: () => void navigator.clipboard?.writeText(message.content) }] : []),
          { label: 'Mark Unread', icon: 'eye', run: () => store.markUnread(channelId, message.id) },
          ...(pinOk ? [{ label: message.pinned ? 'Unpin Message' : 'Pin Message', icon: 'pin' as const, run: () => void whenHubAnswers(() => api.pin(channelId, message.id, !message.pinned), message.pinned ? 'The message was not unpinned.' : 'The message was not pinned.').catch((e: Error) => onError(e.message)) }] : []),
          ...(bookmarks && !message.local ? [{ label: bookmarked ? 'Remove Bookmark' : 'Bookmark Message', icon: bookmarked ? ('bookmarked' as const) : ('bookmark' as const), run: toggleBookmark }] : []),
          ...(store.data.reminders ? [{ label: 'Create Reminder', icon: 'clock' as const, chevron: true, run: () => remind(at) }] : []),
          ...(person ? [{ label: 'Message', icon: 'chat' as const, run: () => void store.openDm({ recipient_id: message.author.id }).then((c) => (location.hash = `#/c/${c.id}`)).catch(() => {}) }] : []),
          ...(message.local ? [] : [{ label: 'Mention', icon: 'at' as const, run: mention }]),
          { label: 'Copy Message Link', icon: 'link', run: () => void navigator.clipboard?.writeText(`${shareOrigin()}/#/c/${channelId}/${message.id}`) },
          ...(developerMode() ? [{ label: 'Copy Message ID', icon: 'hash' as const, run: () => void navigator.clipboard?.writeText(message.id) }] : []),
          ...(onSelect ? [{ label: 'Select Messages', icon: 'check' as const, run: () => onSelect(message.id) }] : []),
        ],
        mine || canManage ? [{ label: 'Delete Message', icon: 'trash', red: true, run: () => confirmDelete(at) }] : [],
      ],
    }
  }
  const openMenu = (at: SheetAt) =>
    // A touch tablet's long press opens the phone's sheet, centred there (Sheet.tsx), with the phone's rows.
    !isDesktop() ? onSheet(phoneMenu(at)) : onSheet({
      at,
      title: name,
      lead: (finish) => menuQuick().map((emoji) => (
        <button key={emoji} className={`sheet-quick${mineOn(emoji) ? ' on' : ''}`} onClick={() => finish(() => (rememberEmoji(emoji), toggle(emoji)))} aria-pressed={mineOn(emoji)} aria-label={`React ${emoji}`} title={mineOn(emoji) ? `Remove ${emoji}` : `React ${emoji}`}>
          <Emoji emoji={emoji} />
        </button>
      )),
      subtitle: plain(message.content, ctx.userName, ctx.channelName).slice(0, 80) || undefined,
      groups: [
        [
          { label: 'Add Reaction', icon: 'smile', more: true, run: () => setPicker('rect' in at ? at.rect : new DOMRect(at.x, at.y, 0, 0)) },
        ],
        [
          ...(mine && message.content ? [{ label: 'Edit Message', icon: 'pencil' as const, run: () => setEditing(message.content) }] : []),
          { label: 'Reply', icon: 'reply', run: () => onReply(message) },
          ...(message.local ? [] : [{ label: 'Forward', icon: 'forward' as const, run: () => setDialog('forward') }]),
          ...(!message.local && canStartThread(message, store.channel(channelId)) ? [{ label: 'Create Thread', icon: 'thread' as const, run: () => setDialog('thread') }] : []),
        ],
        [
          ...(message.content ? [{ label: 'Copy Text', icon: 'copy' as const, run: () => void navigator.clipboard?.writeText(message.content) }] : []),
          ...(pinOk ? [{ label: message.pinned ? 'Unpin Message' : 'Pin Message', icon: 'pin' as const, run: () => void whenHubAnswers(() => api.pin(channelId, message.id, !message.pinned), message.pinned ? 'The message was not unpinned.' : 'The message was not pinned.').catch((e: Error) => onError(e.message)) }] : []),
          ...(bookmarks && !message.local ? [{ label: bookmarked ? 'Remove Bookmark' : 'Bookmark Message', icon: bookmarked ? ('bookmarked' as const) : ('bookmark' as const), run: toggleBookmark }] : []),
          ...(store.data.reminders ? [{ label: 'Create Reminder', icon: 'clock' as const, run: () => onSheet(remindSheet(at, { channelId, messageId: message.id }, onError, (r) => store.notice(`Reminder set for ${remindTime(r.at)}.`))), more: () => remindSheet(at, { channelId, messageId: message.id }, onError, (r) => store.notice(`Reminder set for ${remindTime(r.at)}.`)) }] : []),
          { label: 'Mark Unread', icon: 'eye', run: () => store.markUnread(channelId, message.id) },
          { label: 'Copy Message Link', icon: 'link', run: () => void navigator.clipboard?.writeText(`${shareOrigin()}/#/c/${channelId}/${message.id}`) },
          // Vocorum's own, after Discord's.
          ...(message.reactions_summary?.length ? [{ label: 'Reactions', icon: 'smile' as const, run: () => showReactions(message.reactions_summary![0]!.emoji) }] : []),
          ...(onSelect ? [{ label: 'Select Messages', icon: 'check' as const, run: () => onSelect(message.id) }] : []),
        ],
        mine || canManage ? [{ label: 'Delete Message', icon: 'trash', red: true, run: () => confirmDelete(at) }] : [],
        // Discord's desktop shows the ID last, in Developer Mode only.
        developerMode() ? [{ label: 'Copy Message ID', icon: 'hash', run: () => void navigator.clipboard?.writeText(message.id) }] : [],
      ],
    })
  // As in Discord, deleting asks first: there is no undo.
  const confirmDelete = (at: SheetAt) =>
    onSheet({
      at,
      title: 'Delete message?',
      confirm: true,
      subtitle: plain(message.content, ctx.userName, ctx.channelName).slice(0, 80) || undefined,
      groups: [[{ label: 'Delete', icon: 'trash', red: true, run: () => void api.remove(channelId, message.id).catch((e: Error) => onError(e.message)) }]],
    })
  const showReactions = (emoji: string) => message.reactions_summary?.length && onSheet(reactionsSheet(channelId, message.id, emoji))
  // A row the hub does not have is not a message yet: its menu is what can be done with the send.
  const held = usePress((at) => {
    const unsent = message.local && (message.local_failed !== undefined || message.local_waiting) ? unsentActions(message) : null
    return unsent ? onSheet(unsentSheet(message, unsent, at)) : openMenu(at)
  })
  // A picture's own menu (image-menu.tsx), and anything drawn outside the row (the viewer), are not the row's.
  const press = { ...held, onContextMenu: (e: React.MouseEvent<HTMLElement>) => (!e.currentTarget.contains(e.target as Node) || (e.target as Element).closest?.('[data-media-menu]') ? undefined : held.onContextMenu(e)) }
  // A phone's double tap on the message reacts with the chosen emoji (Discord's iPhone app); a tap
  // on a link, a button or a picture stays theirs. Already given, it stays.
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null)
  const tapTwice = (e: React.MouseEvent) => {
    // A row of his own the hub does not have (waiting, or refused), on a phone: a tap on it offers
    // what its sender can do with it (Retry, Copy Text or Save audio, Delete), as Discord's.
    const unsent = isPhone() && message.local && (message.local_failed !== undefined || message.local_waiting) && !(e.target as Element).closest('button, a') ? unsentActions(message) : null
    if (unsent) return onSheet(unsentSheet(message, unsent))
    if (!isPhone() || message.local || (e.target as Element).closest('button, a, input, textarea, video, audio, img, pre, [role=button], .sheet-layer')) return
    const now = performance.now(), last = lastTap.current
    lastTap.current = last && now - last.t < 350 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30 ? null : { t: now, x: e.clientX, y: e.clientY }
    if (lastTap.current) return
    const emoji = doubleTapEmoji()
    if (!mineOn(emoji)) toggle(emoji)
  }
  // Both watch the pointer move on the row: the hold, which a finger that moves gives up (a swipe, a
  // slow drag), and the hover bar. Spread one after the other, the bar's took the hold's place, and a
  // finger held down while it moved opened the message's menu half a second into a swipe.
  const moved = (e: React.PointerEvent<HTMLElement>) => {
    if (!privateReply) held.onPointerMove(e)
    warm.onPointerMove(e)
  }
  // A focused message takes Discord's keys: arrows move, R reply, E edit, P pin,
  // + react, Delete delete, Esc back to the message box.
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return
    const el = e.currentTarget
    const go = (to: Element | undefined) => to instanceof HTMLElement && (to.focus(), to.scrollIntoView({ block: 'nearest' }))
    const all = () => [...(el.closest('.messages')?.querySelectorAll('.message[tabindex]') ?? [])]
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
    if (key === 'ArrowUp' || key === 'ArrowDown') go(all()[all().indexOf(el) + (key === 'ArrowUp' ? -1 : 1)])
    else if (key === 'r') onReply(message)
    else if (key === 'e' && mine && message.content) setEditing(message.content)
    else if (key === 'p' && pinOk) void api.pin(channelId, message.id, !message.pinned).catch((err: Error) => onError(err.message))
    else if (key === '+' || key === '=') setPicker(el.getBoundingClientRect())
    else if ((key === 'Delete' || key === 'Backspace') && (mine || canManage)) confirmDelete(below(el))
    else if (key === 'Escape') el.closest('.chat')?.querySelector<HTMLElement>('.composer textarea')?.focus()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  // Alt+click marks unread from here, as in Discord.
  const markOnAlt = (e: React.MouseEvent) => {
    if (!e.altKey || (e.target as HTMLElement).closest('a, button')) return
    e.preventDefault()
    store.markUnread(channelId, message.id)
  }
  if (message.type === 6) {
    const target = message.message_reference?.message_id
    return (
      <div className="message system">
        <Icon name="pin" size={14} />
        <span className="clip">
          {who} pinned{' '}
          {target ? (
            <button className="link-button" onClick={() => onJump(target)}>
              a message
            </button>
          ) : (
            'a message'
          )}
        </span>
        <span className="message-time">{clock(message.timestamp)}</span>
      </div>
    )
  }
  if (message.type === 18) return <ThreadCreated message={message} who={who} ctx={ctx} />
  const other = message.mentions?.[0]
  const system = systemLine(message, who, other ? named(other.id, other.global_name ?? other.username) : <strong>someone</strong>, inThread ? 'thread' : 'group', guildName, ctx)
  if (system)
    return (
      <div id={`m-${message.id}`} className={`message system ${system.tone ?? ''}`}>
        <Icon name={system.icon} size={16} />
        <span className="clip">{system.text}</span>
        <span className="message-time">{clock(message.timestamp)}</span>
      </div>
    )
  if (message.type === 4) {
    return (
      <div className="message system">
        <Icon name="pencil" size={14} />
        <span className="clip">
          {who} renamed the {inThread ? 'session' : 'channel'} to <strong>{plain(message.content, ctx.userName, ctx.channelName)}</strong>
        </span>
        <span className="message-time">{clock(message.timestamp)}</span>
      </div>
    )
  }
  // Beside the row, not in it: the row's press and key handlers must not hear the dialog.
  return (
    <>
    {dialog === 'thread' && <CreateThreadDialog message={message} name={name} ctx={ctx} onClose={() => setDialog(null)} />}
    {dialog === 'forward' && <ForwardDialog message={message} name={name} ctx={ctx} onClose={() => setDialog(null)} />}
    <div id={`m-${message.id}`} className={`message${compact ? ' compact' : ''}${mine ? ' you' : ''}${needs ? ' needs' : ''}${mentioned ? ' mentioned' : ''}${failed ? ' failed' : ''}${privateReply ? ' private-reply' : ''}${message.local ? (message.local_failed !== undefined ? ' unsent' : message.local_waiting ? ' waiting' : ' sending') : ''}${replying ? ' replying' : ''}`} {...(privateReply ? {} : press)} {...warm} onPointerMove={handling('pointermove', moved)} tabIndex={-1} role="article" onKeyDown={privateReply ? undefined : onKey} onClick={privateReply ? undefined : (e) => (markOnAlt(e), tapTwice(e))}>
      {replyId &&
        (reference ? (
          <div className="reply-preview" onClick={() => onJump(reference.id)}>
            <span className="reply-spine" />
            {/* One run of text: a desktop lays its parts out in a row, a phone wraps them to two lines. */}
            <span className="reply-line">
              <span className="reply-avatar">
                <Avatar id={reference.author.id} name={authorName(bots, reference.author, reference.author.bot ? botName : null)} size="inline" version={users.find((u) => u.id === reference.author.id)?.avatar} machine={reference.author.bot ? botName : null} />
              </span>
              {named(reference.author.id, <>{message.mentions?.some((u) => u.id === reference.author.id) && reference.author.id !== message.author.id && '@'}{authorName(bots, reference.author, reference.author.bot ? botName : null)}</>, reference.author.bot ? botName : null)}
              <span className="reply-text">{summary(reference, ctx.userName, ctx.channelName)}</span>
              {!reference.content && (reference.attachments.length > 0 || reference.embeds.length > 0) && <Icon name="image" size={16} className="reply-media" />}
            </span>
          </div>
        ) : (
          <div className="reply-preview missing" onClick={() => onJump(replyId)}>
            <span className="reply-spine" />
            <span className="reply-text">Click to see the original message</span>
          </div>
        ))}
      {!reference && used && (
        <div className="reply-preview interaction">
          <span className="reply-spine" />
          <span className="reply-avatar">
            <Avatar id={used.user.id} name={used.user.global_name ?? used.user.username} size="inline" version={users.find((u) => u.id === used.user.id)?.avatar} />
          </span>
          {named(used.user.id, used.user.global_name ?? used.user.username)}
          <span className="reply-text">
            {/* Discord's: the command glyph and the name without its slash; the slash is in the tooltip. */}
            used {usedName ? <span className="mention used-command" title={`/${usedName}`}><Icon name="apps" size={10} />{usedName}</span> : 'a command'}
          </span>
        </div>
      )}
      {compact && <span className="row-time" title={fullStamp(message.timestamp)}>{clock(message.timestamp)}{silent && <SilentMark />}</span>}
      <div className="message-body">
        {!compact && <MessageHead message={message} botName={botName} onSheet={onSheet} channelId={channelId} color={facts.nameColor(message.author.id, message.author.bot ? botName : null)} edited={receipt && message.edited_timestamp ? `Edited ${stamp(message.edited_timestamp)}` : undefined} />}
        {spoken && <div className="voice-note-label"><Icon name="mic" size={16} />Voice note</div>}
        {thinking ? <Thinking name={name} since={message.timestamp} /> : editing !== null ? (
          <div className="edit-box">
            {editHeld && <SecretGuard key={editing} text={editing} spans={editHeld} channelId={channelId} editing onSend={(content, ok) => saveEdit(content, ok)} onCancel={() => setEditHeld(null)} />}
            <textarea
              autoFocus
              value={editing}
              onChange={(e) => setEditing(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') (setEditing(null), setEditHeld(null))
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void saveEdit(editing)
                }
              }}
            />
            {/* Discord's words, the two verbs doing what the keys do. */}
            <div className="subtext">
              escape to <button type="button" className="link-button" onClick={() => (setEditing(null), setEditHeld(null))}>cancel</button> • enter to <button type="button" className="link-button" onClick={() => void saveEdit(editing)}>save</button>
            </div>
          </div>
        ) : (
          job ? <JobCard job={job} /> : message.workspace ? <WorkspaceCard threadId={channelId} {...message.workspace} /> : spoken ? (message.content && <div className="voice-transcript">{message.content}</div>) : ask ? <PermissionCard ask={ask} components={message.components} interact={interact} /> : resume ? <ResumeRow content={message.content} controls={resume.controls} ctx={ctx} interact={interact} /> : clicked !== null ? (
            <ClickedMarker label={clicked} style={message.clicked_style} at={message.edited_timestamp ?? null} />
          ) : !v2 && !onlyEmbedLink(message.content, embeds) && (receipt || (settled ? <><SettledWait wait={settled} ctx={ctx} />{settledRest && <Markdown text={settledRest} ctx={ctx} runFooter />}</> : <Markdown text={message.content} ctx={ctx} runFooter={message.author.bot} />))
        )}
        {editing === null && !receipt && message.edited_timestamp && clicked === null && (!message.author.bot || used) && (
          <span className="edited-tail" title={`Edited ${stamp(message.edited_timestamp)}`}>
            (edited)
          </span>
        )}
        {forward && <Forwarded snapshot={forward} ctx={ctx} source={forwardSource} onSource={message.message_reference?.channel_id && ctx.openChannel ? () => ctx.openChannel!(message.message_reference!.channel_id!) : undefined} attachments={forward.components?.length ? ((forward.flags ?? 0) & IS_COMPONENTS_V2 ? [] : unshown(forward.attachments ?? [], forward.components)) : forward.attachments ?? []} components={forward.components?.length ? <Components components={forward.components} ctx={ctx} interact={NO_INTERACT} disabled channelId={message.channel_id} files={forward.attachments ?? []} /> : null} />}
        <Embeds embeds={embeds} ctx={ctx} />
        {recording && <VoiceMessage key={recording.url} url={recording.url} duration={recording.duration_secs ?? message.voice_note?.duration_secs} waveform={recording.waveform} />}
        {!recording && message.local_voice && <VoiceMessage key={message.local_voice.url} url={message.local_voice.url} duration={message.local_voice.duration_secs} waveform={message.local_voice.waveform} />}
        <Attachments attachments={spoken ? attachments.filter(a => a.id !== message.voice_note?.attachment_id && !/^(audio\/|application\/ogg)/i.test(a.content_type ?? '') && !/\.(ogg|opus|mp3|m4a|wav|webm)$/i.test(a.filename)) : attachments} ctx={ctx} posted={posted} />
        {message.sticker_items?.length ? <Stickers items={message.sticker_items} /> : null}
        {message.poll && <PollCard poll={message.poll} />}
        {linked.length > 0 && (
          <div className="inline-requests">
            {linked.map((r) => (
              <RequestCard key={r.id} request={r} />
            ))}
          </div>
        )}
        {components && <Components components={components} ctx={ctx} interact={interact} channelId={message.channel_id} files={message.attachments} onFirstOpened={pickerOpened} />}
        {message.local && (message.local_failed !== undefined || message.local_waiting) && <SendState message={message} onSheet={onSheet} />}
        {mine && !message.local && message.inbox && <InboxState inbox={message.inbox} />}
        {components && unanswered && <div className="interaction-failed" role="alert"><i className="failed-mark" aria-hidden="true">!</i>{name} didn't respond in time</div>}
        {privateReply && <div className="ephemeral"><Icon name="eye" size={14} /><span>Only you can see this</span><span aria-hidden="true">·</span><button onClick={() => void api.dismissReply(channelId, message.id).then(() => store.dismissPrivateReply(channelId, message.id), (e: Error) => onError(e.message))}>Dismiss message</button></div>}
        {message.reactions_summary?.length ? (
          <div className="reactions">
            {message.reactions_summary.map((r) => (
              <ReactionPill key={r.emoji} reaction={r} channelId={channelId} messageId={message.id} onToggle={() => toggle(r.emoji)} onList={() => showReactions(r.emoji)} />
            ))}
            <button className="reaction add" onClick={(e) => setPicker(e.currentTarget.getBoundingClientRect())} aria-label="Add reaction" title="Add reaction">
              <Icon name="smile" size={20} />
            </button>
          </div>
        ) : null}
        {picker && <EmojiPicker anchor={picker} guildId={store.guildOf(channelId)} onPick={(e) => !mineOn(e) && toggle(e)} onClose={() => setPicker(null)} />}
        {tapPicker && <EmojiPicker anchor={tapPicker} guildId={store.guildOf(channelId)} onPick={setDoubleTap} onClose={() => setTapPicker(null)} />}
        {!feed && (message as Message & { thread?: { id: string } }).thread?.id !== channelId && message.id !== channelId && <StarterThread messageId={message.id} threadId={(message as Message & { thread?: { id: string } }).thread?.id} ctx={ctx} />}
      </div>
      {/* What a long press opens, for VoiceOver (and the iPhone's other ways in): not shown, out of the Tab order. */}
      {!privateReply && <button className="visually-hidden" tabIndex={-1} aria-label="More actions" onClick={(e) => openMenu(below(e.currentTarget))} />}
      {hot && !privateReply && <div className="message-actions" role="toolbar" aria-label="Message actions">
        {quickEmoji(3).map((emoji) => (
          <button key={emoji} className={`quick${mineOn(emoji) ? ' on' : ''}`} onClick={() => toggle(emoji)} aria-pressed={mineOn(emoji)} aria-label={`React ${emoji}`} title={mineOn(emoji) ? `Remove ${emoji}` : `React ${emoji}`}>
            <Emoji emoji={emoji} />
          </button>
        ))}
        <i className="actions-rule" />
        <button onClick={(e) => setPicker(e.currentTarget.getBoundingClientRect())} aria-label="Add reaction" title="Add reaction">
          <Icon name="smile" size={20} />
        </button>
        {/* As Discord's: Reply on another person's message, Edit on your own, then Forward; Pin is under More. */}
        {mine && message.content ? (
          <button onClick={() => setEditing(message.content)} aria-label="Edit" title="Edit">
            <Icon name="pencil" size={20} />
          </button>
        ) : (
          <button onClick={(e) => onReply(message, !e.shiftKey)} aria-label="Reply" title="Reply">
            <Icon name="reply" size={20} />
          </button>
        )}
        {!message.local && (
          <button onClick={() => setDialog('forward')} aria-label="Forward" title="Forward">
            <Icon name="forward" size={20} />
          </button>
        )}
        {bookmarked && (
          <button onClick={toggleBookmark} aria-label="Remove bookmark" title="Remove bookmark">
            <Icon name="bookmarked" size={20} />
          </button>
        )}
        <button onClick={(e) => openMenu(below(e.currentTarget))} aria-label="More" title="More">
          <Icon name="more" size={20} />
        </button>
      </div>}
    </div>
    </>
  )
})

// A reaction: click to add or remove yours; hover or keyboard focus names who reacted, a long press lists them.
function ReactionPill({ reaction: r, channelId, messageId, onToggle, onList }: { reaction: ReactionSummary; channelId: string; messageId: string; onToggle: () => void; onList: () => void }) {
  const [tip, setTip] = useState<DOMRect | null>(null)
  const timer = useRef(0)
  const touch = useRef(false)
  const press = usePress(onList)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const hide = () => (window.clearTimeout(timer.current), setTip(null))
  return (
    <button
      className={`reaction${r.me ? ' me' : ''}`}
      onClick={onToggle}
      aria-pressed={r.me}
      aria-label={`${customName(r.emoji) ? `:${customName(r.emoji)}:` : r.emoji}, ${r.count} reaction${r.count === 1 ? '' : 's'}${r.me ? ', including yours' : ''}`}
      {...press}
      onPointerDown={(e) => ((touch.current = e.pointerType !== 'mouse'), hide(), press.onPointerDown(e))}
      // Right click is the message's menu; only a touch's long press lists the reactions.
      onContextMenu={(e) => touch.current && (e.stopPropagation(), press.onContextMenu(e))}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return
        const el = e.currentTarget
        timer.current = window.setTimeout(() => setTip(el.getBoundingClientRect()), 150)
      }}
      onPointerLeave={hide}
      onFocus={(e) => e.currentTarget.matches(':focus-visible') && setTip(e.currentTarget.getBoundingClientRect())}
      onBlur={hide}
    >
      <span className="reaction-emoji">{emojify(r.emoji)}</span>
      <span className="num">{r.count}</span>
      {tip && <ReactionTip channelId={channelId} messageId={messageId} reaction={r} anchor={tip} />}
    </button>
  )
}

// The message a reply points at. Forwards (reference type 1) carry a snapshot instead.
// Sent with @silent (SUPPRESS_NOTIFICATIONS): Discord's sleeping bell by the time.
const SilentMark = () => (
  <span className="silent-mark" role="img" aria-label="Silent message" title="Silent message">
    <Icon name="silent" size={16} />
  </span>
)

function replyTarget(message: Message) {
  return message.message_reference?.type === 1 ? undefined : message.message_reference?.message_id
}

// "X started a thread": the thread as a card you can open, like Discord's.
function ThreadCreated({ message, who, ctx }: { message: Message; who: ReactNode; ctx: MarkdownContext }) {
  const id = message.message_reference?.channel_id
  const thread = useStore((d) => (id && d.state ? byId(d.state.threads, id) : undefined))
  const threadName = plain(thread?.name ?? message.content, ctx.userName, ctx.channelName)
  return (
    <div id={`m-${message.id}`} className="message system thread-created">
      {/* The thread glyph a thread's header carries, as Discord's row has, not a message bubble. */}
      <Icon name="threadCrumb" size={14} />
      <div className="clip">
        <span>
          {who} started a thread: <strong>{threadName}</strong>
        </span>
        <span className="message-time">{clock(message.timestamp)}</span>
        {id && <ThreadCard id={id} name={threadName} thread={thread} />}
      </div>
    </div>
  )
}

// A message that seeded a thread (the thread has the message's id) carries its card, as in Discord.
function StarterThread({ messageId, threadId, ctx }: { messageId: string; threadId?: string; ctx: MarkdownContext }) {
  // Asked by every message row on every event.
  const thread = useStore((d) => d.state && byId(d.state.threads, threadId ?? messageId))
  if (!thread) return null
  return <ThreadCard id={thread.id} name={plain(thread.name ?? '', ctx.userName, ctx.channelName)} thread={thread} />
}

function ThreadCard({ id, name, thread }: { id: string; name: string; thread?: Channel }) {
  const session = useStore((d) => d.sessions[id])
  const last = useLast(thread?.id)
  const count = thread?.message_count
  return (
    <>
    {/* Discord's spine: from under the avatar (or the "started a thread" glyph) round into the card. */}
    <span className="thread-spine" aria-hidden="true" />
    <a
      className="thread-card"
      href={`#/c/${id}`}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || !sessionActions.openThread) return
        e.preventDefault()
        sessionActions.openThread(id)
      }}
    >
      <span className="thread-card-name">
        <i className={`st ${session?.state ?? 'idle'}`} />
        <span>{name}</span>
        {/* Discord's "37 Messages ›"; its iPhone app shows the number alone, and says the word to a reader. */}
        <span className="thread-card-count num" aria-label={count ? `${count} ${count === 1 ? 'Message' : 'Messages'}` : undefined}>
          <span>{count ? <>{count}<span className="thread-card-word"> {count === 1 ? 'Message' : 'Messages'}</span></> : 'Open'}</span>
          <Icon name="chevron" size={12} />
        </span>
      </span>
      <span className="thread-card-meta">
        {session?.lastStep && <span className="thread-card-last">{session.lastStep}</span>}
        {last && <span className="muted num">{ago(snowflakeDate(last))}</span>}
        {!session?.lastStep && !last && <span className="thread-card-last quiet">There are no recent messages in this thread.</span>}
      </span>
    </a>
    </>
  )
}
const snowflakeDate = (id: string) => new Date(Number((BigInt(id) >> 22n) + 1420070400000n)).toISOString()

// Desktop search: a field-shaped button in the header, like Discord's, that opens the search panel.
// It names the server it searches, as Discord's does; the shortcut is in its tooltip.
export function SearchField({ onSearch, guildId }: { onSearch: () => void; guildId?: string | null }) {
  const guild = useStore((d) => (guildId ? (store.guilds().find((g) => g.id === guildId)?.name ?? (d.state?.guild.id === guildId ? d.state.guild.name : null)) : null))
  return (
    // The search panel puts its field over this one while it is open (SearchPage.tsx).
    <div className="header-search desk-only">
      <button className="search-field" onClick={onSearch} aria-label="Search messages" title={`Search (${isMac ? '⌘F' : 'Ctrl F'})`}>
        <span className="search-label">{guild ? `Search ${guild}` : 'Search'}</span>
        <Icon name="search" size={16} />
      </button>
    </div>
  )
}

const dayLabel = (iso: string) => {
  const d = new Date(iso).toDateString()
  if (new Date().toDateString() === d) return 'Today'
  if (new Date(Date.now() - 86_400_000).toDateString() === d) return 'Yesterday'
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
}

// The callback and the first visible reply are two different events. A late
// reply can be fetched without sending the command (and its side effects) twice.
// Its words are also said through `say`: a live region that was there before them (one that
// arrives together with its text is often skipped by screen readers).
function CommandReceipt({ name, id, channelId, dismiss, say }: { name: string; id: string; channelId: string; dismiss: () => void; say: (text: string) => void }) {
  const [late, setLate] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setLate(true), 10_000)
    return () => window.clearTimeout(timer)
  }, [])
  const refresh = async () => {
    setChecking(true); setError(false)
    try { await store.loadMessages(channelId, { refresh: true }) } catch { setError(true) } finally { setChecking(false) }
  }
  const text = error ? 'Could not check the thread.' : late ? `The bot accepted /${name}. No reply yet.` : `Waiting for /${name}…`
  useEffect(() => {
    say(text)
    return () => say('')
  }, [text, say])
  return <div className="footer-line command-receipt">
    <span>{text}</span>
    {late && <><small>Ref {id}</small><button className="link-button" disabled={checking} onClick={() => void refresh()}>{checking ? 'Checking…' : 'Check for reply'}</button></>}
    <button className="icon-button" aria-label="Dismiss command status" onClick={dismiss}><Icon name="close" size={14} /></button>
  </div>
}

const when = (iso: string) => {
  const label = dayLabel(iso)
  return label === 'Today' || label === 'Yesterday' ? label.toLowerCase() : `on ${label}`
}

type Item = { kind: 'message'; message: Message; compact: boolean; switched?: Message } | { kind: 'steps'; id: string; messages: Message[]; head: boolean } | { kind: 'retries'; id: string; messages: Message[]; head: boolean } | { kind: 'day'; id: string; label: string; count?: number }

// Whether `message` joins the group `prev` is in, so it shows no head of its own.
const follows = (prev: Message | undefined, message: Message) => Boolean(prev && !prev.private_reply && !message.private_reply && !keepsHead(message) && prev.author.id === message.author.id && !message.message_reference && !message.interaction_metadata && !message.interaction && (prev.type === 0 || prev.type === 19 || prev.type === 20) && new Date(message.timestamp).getTime() - new Date(prev.timestamp).getTime() < 7 * 60_000)

// `gaps`: no group runs across one. A gap lies between the rows on either side of the message
// it was recorded after, whether or not that message is a row here.
function items(list: Message[], gaps?: Gap[]): Item[] {
  const out: Item[] = []
  let prev: Message | undefined
  let before: Message | undefined
  let skip = 0
  for (const [at, message] of list.entries()) {
    if (at < skip) continue
    if (!prev || new Date(prev.timestamp).toDateString() !== new Date(message.timestamp).toDateString()) {
      out.push({ kind: 'day', id: `day-${message.id}`, label: dayLabel(message.timestamp) })
      prev = undefined
    }
    const cut = Boolean(before && gaps?.some((g) => !snowflakeGt(before!.id, g.after) && snowflakeGt(message.id, g.after)))
    before = message
    if (cut) prev = undefined
    const last = cut ? undefined : out.at(-1)
    if (!message.private_reply && !message.interaction_metadata && isToolOnly(message)) {
      if (last?.kind === 'steps' && last.messages[0]!.author.id === message.author.id) last.messages.push(message)
      else out.push({ kind: 'steps', id: message.id, messages: [message], head: !follows(prev, message) })
      prev = message
      continue
    }
    // Two or more retry lines right before the failure they led to fold into one line.
    if (isRetryOnly(message)) {
      let end = at
      while (end < list.length && isRetryOnly(list[end]!) && list[end]!.author.id === message.author.id) end++
      const next = list[end]
      if (end - at >= 2 && next && next.author.id === message.author.id && isFailure(next)) {
        out.push({ kind: 'retries', id: message.id, messages: list.slice(at, end), head: !follows(prev, message) })
        prev = before = list[end - 1]
        skip = end
        continue
      }
    }
    // Kimaki's "Switched model to …" line right after a /model receipt says the same thing again.
    if (last?.kind === 'message' && !last.switched && message.author.bot && message.author.id === last.message.author.id && (last.message.interaction_metadata ?? last.message.interaction)?.name === 'model' && !last.message.components?.length && isModelReceipt(last.message.content) && switchedLine(message.content)) {
      last.switched = message
      prev = message
      continue
    }
    // A message sent to wait, or to a fork, keeps its own head while it has something to say after
    // its time; one delivered with nothing to say groups as any other.
    out.push({ kind: 'message', message, compact: follows(prev, message) })
    prev = message
  }
  return out
}

type FeedItem = Item | { kind: 'run'; id: string; messages: Message[] }

// The headline shape of a post, numbers and hashes blanked: "Deployed build #".
function signature(m: Message): string {
  if (m.private_reply || m.interaction_metadata || m.interaction) return ''
  const head = (m.content || m.embeds[0]?.title || m.embeds[0]?.description || '').split('\n').find((l) => l.trim()) ?? ''
  return plain(head).toLowerCase().replace(/0x[0-9a-f]+|[\d.,:%$£€+-]+/g, '#').replace(/\s+/g, ' ').slice(0, 40)
}

const RUN_MIN = 3
// An output feed: day dividers with counts, and runs of look-alike posts folded behind the newest one.
function feedItems(list: Message[]): FeedItem[] {
  const out: FeedItem[] = []
  const day = (m: Message) => new Date(m.timestamp).toDateString()
  for (let i = 0; i < list.length; ) {
    const d = day(list[i]!)
    let end = i
    while (end < list.length && day(list[end]!) === d) end++
    out.push({ kind: 'day', id: `day-${list[i]!.id}`, label: dayLabel(list[i]!.timestamp), count: end - i })
    for (let j = i; j < end; ) {
      const sig = signature(list[j]!)
      let k = j + 1
      while (k < end && sig && signature(list[k]!) === sig) k++
      if (k - j >= RUN_MIN) out.push({ kind: 'run', id: `run-${list[j]!.id}`, messages: list.slice(j, k) })
      else for (const m of list.slice(j, k)) out.push({ kind: 'message', message: m, compact: false })
      j = k
    }
    i = end
  }
  return out
}

const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text)
// Discord's iPhone app names a thread in quotes; a long name loses its end and the closing quote.
const threadQuote = (title: string) => `"${title.length > 22 ? clip(title, 22) : `${title}"`}`

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

// The output panel: the newest pinned bot message, kept on top and updated in place.
function usePanel(channelId: string, output: boolean) {
  const [pins, setPins] = useState<Message[]>([])
  const list = useStore((d) => d.messages[channelId]?.list)
  const pinnedKey = (list ?? []).filter((m) => m.pinned).map((m) => m.id).join(',')
  useEffect(() => {
    if (!output) return
    let live = true
    api.pins(channelId).then((r) => live && setPins(r.messages), () => {})
    return () => {
      live = false
    }
  }, [channelId, output, pinnedKey])
  const pin = pins.find((m) => m.author.bot)
  // Prefer the loaded copy: it carries live edits.
  return [pin ? (list?.find((m) => m.id === pin.id) ?? pin) : null, (ids: readonly string[]) => setPins((prev) => prev.filter((m) => !ids.includes(m.id)))] as const
}

// In place of a message's buttons once one was pressed and the bot answered (Discord shows a grey
// "clicked" line): a tick in the pressed button's colour, "Chose", the label, and when.
const CLICKED_TONE: Record<number, string> = { 1: 'primary', 3: 'success', 4: 'danger' }
function ClickedMarker({ label, style, at }: { label: string; style?: number; at: string | null }) {
  const tone = (style !== undefined && CLICKED_TONE[style]) || 'neutral'
  return (
    <div className={`clicked-marker ${tone}`}>
      <Icon name="check" size={14} />
      <span>Chose</span>
      <span className="clicked-label">{label}</span>
      {at && <time className="clicked-at" dateTime={at} title={stamp(at)}>{clock(at)}</time>}
    </div>
  )
}

// Look-alike posts folded behind the newest: "83 more like this".
function Run({ messages, render, picked }: { messages: Message[]; render: RenderMessage; picked: Set<string> | null }) {
  const [open, setOpen] = useState(false)
  const latest = messages.at(-1)!
  const earlier = messages.slice(0, -1)
  const holdsPick = earlier.some((m) => picked?.has(m.id))
  return (
    <div className="run">
      <button className="run-fold" disabled={holdsPick} onClick={() => setOpen(!open)} aria-expanded={open || holdsPick}>
        <Icon name="chevron" size={14} />
        <span className="num">
          {open || holdsPick ? 'Hide' : `${earlier.length} more like this`} · since {clock(earlier[0]!.timestamp)}
        </span>
      </button>
      {(open || holdsPick) && earlier.map((m) => render(m, true))}
      {render(latest, false)}
    </div>
  )
}

// Who is typing or working in a chat, kept current as each entry expires. The two
// indicators below are their own components: typing arrives every few seconds for as long
// as an agent works, and it must redraw a line of text, never the message list.
// Discord's typing dots, in the busy colour.
const WorkingDots = () => <span className="working-dots" aria-hidden="true"><i /><i /><i /></span>

// A deferred reply before the bot follows up, and Discord's message once it never does.
function Thinking({ name, since }: { name: string; since: string }) {
  const deadline = new Date(since).getTime() + DEFER_TTL_MS
  const [late, setLate] = useState(() => Date.now() >= deadline)
  useEffect(() => {
    if (late) return
    const timer = window.setTimeout(() => setLate(true), Math.min(deadline - Date.now(), 2 ** 31 - 1))
    return () => window.clearTimeout(timer)
  }, [late, deadline])
  return late
    ? <div className="thinking failed"><Icon name="warn" size={16} />The application did not respond</div>
    : <div className="thinking" role="status"><WorkingDots /><em>{name} is thinking…</em></div>
}

// How long the run has gone, from its own start (working.ts), never from its last message or
// typing. It sits on the line above the message box, which keeps its place: nothing joins or
// leaves the end of the chat while the agent runs.
function WorkingFor({ work }: { work: Work }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [])
  const s = Math.floor(work.elapsed() / 1000)
  return <span className="working-for"> · {s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`}</span>
}

// "● 3 Online" under a channel's name (a phone's header): counted as its member list counts.
function OnlineHere({ channel }: { channel: Channel }) {
  const presence = usePresences()
  const state = useStore((d) => d.state)
  if (!state) return null
  const { rows, isOn } = memberRows(state, channel, presence)
  const n = rows.filter(isOn).length
  return <span className="chat-sub sub-online"><i className="presence online" aria-hidden />{n} Online</span>
}

// The header's second line: who is working, else what the caller shows there.
function WorkingTitle({ channelId, children }: { channelId: string; children: ReactNode }) {
  const work = useWork(channelId)
  return work.busy ? <span className="chat-sub">{work.names[0]} is working</span> : <>{children}</>
}

// Above the message box: who is working or typing, else what is scheduled here. The line lies
// over room the chat keeps for it at its end (.status-room), so it never changes the chat's height.
// In a thread whose agent takes it, the same line also says what waits in its queue and when it
// sleeps (SendWay.tsx). On a desktop as on a phone the line is above the message box, never inside
// its panel.
function FooterStatus({ channelId, scheduled, onJump }: { channelId: string; scheduled: number; onJump?: (messageId: string) => void }) {
  const work = useWork(channelId)
  const offered = useDeliveryOffered(channelId)
  // A long job running here keeps its progress in view as the chat moves on (jobs.ts); a click goes to its card.
  const jobs = useJobs(channelId)
  const said = work.names.length > 0 && (
    <>
      {work.busy ? <WorkingDots /> : <span className="busy-dot" />}
      <span className="num">
        <strong>{work.names.join(', ')}</strong> {work.busy ? <>is working<WorkingFor work={work} /></> : 'is typing'}
      </span>
    </>
  )
  const running = jobs.some(live)
  const line = said || running ? (
    <div className="footer-line">
      {said}
      <JobLines jobs={jobs} onJump={onJump} beside={Boolean(said)} />
    </div>
  ) : scheduled > 0 ? (
    <div className="footer-line">
      <button className="link-button scheduled-link num" onClick={() => sessionActions.scheduled?.(channelId)}>
        <Icon name="clock" size={14} />
        {scheduled} scheduled {scheduled === 1 ? 'message' : 'messages'}
      </button>
    </div>
  ) : null
  return offered ? <SendStrip channelId={channelId} left={said || undefined} otherwise={line} jobs={jobs} onJump={onJump} /> : line
}

// The fade's height above the line over the message box (08-composer.css, --fade-above).
const UNDER_PX = 54

export function Chat({
  channel,
  state,
  ctx,
  onMenu,
  onModal,
  jumpTo,
  onJumpStarted,
  onSearch,
  onPins,
  onLinks,
  onThreads,
  onMembers,
  onWorkspace,
  split,
  open,
}: {
  channel: Channel
  state: HubState
  ctx: MarkdownContext
  onMenu: () => void
  onModal: (modal: { channelId: string; messageId?: string; data: any }) => void
  jumpTo: { messageId: string; nonce: number } | null
  onJumpStarted?: (request: NonNullable<typeof jumpTo>) => void
  onSearch: () => void
  onPins: () => void
  onLinks: () => void
  onThreads: () => void
  onMembers: () => void
  onWorkspace?: () => void
  /** Shown beside its channel (Discord's split view): a compact header with open-full and close.
   *  headless: inside a host that has the header already (a voice channel's call screen). */
  split?: { onClose: () => void; headless?: boolean }
  /** The side panel open for this chat, so its toolbar button shows as on. */
  open?: string | null
}) {
  // Not in memory yet: what this device kept of the chat (message-cache.ts) draws it from the first
  // frame, and the store takes the same page over as the chat loads.
  const keptEntry = useMemo(() => { const list = keptPage(channel.id); return list?.length ? { list, hasMore: true, loading: true, kept: true as const } : undefined }, [channel.id])
  const entry = useStore((d) => d.messages[channel.id]) ?? keptEntry
  useReadJobs(channel.id)
  // The Workspace button's dot: something there waits on him, or the agent asked to show its board.
  // Asked on this page just now, or by a card in the chat whose version he has not opened since.
  const askedNow = useAsked(channel.id)
  const askedBefore = useUnseenAsk(channel.id, entry?.list)
  const asked = askedNow || askedBefore
  const waiting = workspaceWaiting(entry?.list, state.me.id) || asked
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  // Shift-clicking Reply starts the reply without pinging the author, as on Discord.
  const [replyPing, setReplyPing] = useState(true)
  const startReply = useCallback((m: Message, ping = true) => { setReplyTo(m); setReplyPing(ping) }, [])
  const [receipts, setReceipts] = useState<Array<{ id: string; name: string; channelId: string }>>([])
  const [said, setSaid] = useState('')
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const notice = useStore((d) => d.notice)
  const noticeAction = useStore((d) => d.noticeAction)
  const scheduledHere = useStore((d) => d.scheduled.filter((s) => s.channel_id === channel.id && s.status === 'pending').length)
  const schedulesOn = useStore((d) => d.reminders !== null)
  // Scrolled a screen or more above the newest, and the "New messages" line out of sight above.
  const [away, setAway] = useState(false)
  const [newAbove, setNewAbove] = useState(false)
  const [caughtUp, setCaughtUp] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  // Who places the list: the reader, the list keeping them at the newest message, or a glide.
  const [follow] = useState(() => new Following())
  const lastSent = useRef(entry?.sent)
  // The interactions started from this window (his commands, his clicks on components), and each
  // of their replies as last shown: a reply that arrives or changes while the bot may still answer
  // brings him to the end, as his own send does, whichever of the reply and the hub's answer to
  // the POST came first.
  const started = useRef(new Set<string>())
  const [startedCount, setStartedCount] = useState(0)
  const answered = useRef(new Map<string, string>())
  const jumping = useRef(0)
  useEffect(() => () => {
    follow.stop(null)
    jumping.current++
  }, [])
  // The place the reader left this chat at, until it is restored or given up.
  const place = useRef(jumpTo ? undefined : places.get(channel.id))
  const history = useMessageHistory(channel.id, entry, scroller, follow)
  useEffect(() => ownScroll(scroller.current, 'list-scroll'), [])
  const isThread = THREAD_TYPES.has(channel.type)
  // The hub's owner, before any machine has connected: the start of a channel shows what to do first.
  const firstRun = useStore((d) => d.state?.hub_owner === true && d.state.machines.length === 0)
  const manageThread = isThread && (can(P.MANAGE_THREADS, channel) || channel.owner_id === state.me.id)
  const sendOk = can(isThread ? P.SEND_MESSAGES_IN_THREADS : P.SEND_MESSAGES, channel)
  const linkCount = useStore((d) => d.links[channel.id] ?? 0)
  const favourite = useStore((d) => d.favourites.includes(channel.id))
  const muted = useStore((d) => (d.state ? effective(d.state, channel).mutedUntil !== null : false))
  const header = useRef<HTMLElement>(null)
  // What the stylesheet has taken off the toolbar (`.fold` in a narrow header, everything on a
  // phone) is listed in More. The stylesheet alone decides when: this only reads the result.
  const folded = () => !header.current?.querySelector('.fold')?.getClientRects().length
  // Title tap: everything the header holds, as one sheet (the only way in on phones).
  // The More menu (desktop "…", phone title tap): everything that isn't on the toolbar.
  const threadSheet = (at: SheetAt) => {
    const [alerts = [], membership = []] = isThread && !dm ? threadActions(state, channel, at, setSheet, setToast) : []
    setSheet({
      at,
      plain: true,
      title,
      subtitle: [parent ? `#${parent.name}` : null, topic].filter(Boolean).join(' · ') || undefined,
      groups: [
        !selection.picked && (list.some(selectable) || (panel && selectable(panel))) ? [{ label: 'Select messages', icon: 'check' as const, run: () => selection.start() }] : [],
        // Everywhere the header holds only the title and Search: a phone and a touch tablet.
        (!isDesktop()
          ? [
              { label: 'Threads', icon: 'threads', run: onThreads },
              { label: 'Notifications', icon: 'bell', run: () => setSheet(bellSheet(state, channel, at, setToast, setSheet)), more: () => bellSheet(state, channel, at, setToast, setSheet) },
              { label: 'Pinned messages', icon: 'pin', run: onPins },
              { label: 'Members', icon: 'members', run: onMembers },
              { label: 'Search', icon: 'search', run: onSearch },
            ]
          : []) as SheetAction[],
        schedulesOn ? [{ label: `Scheduled${scheduledHere ? ` (${scheduledHere})` : ''}`, icon: 'clock' as const, run: () => sessionActions.scheduled?.(channel.id) }] : [],
        [
          // In a narrow header these leave the toolbar for this menu, so the title keeps room.
          ...(!dm && folded() ? [...(onWorkspace ? [{ label: waiting ? 'Workspace · needs you' : 'Workspace', icon: 'sidebar' as const, run: onWorkspace }] : []), { label: `Linked sessions${linkCount ? ` (${linkCount})` : ''}`, icon: 'link' as const, run: onLinks }] : []),
        ],
        [
          ...(manageThread ? [{ label: 'Rename', icon: 'pencil' as const, run: () => (renamer() ? renameThread(channel.id, title) : setRenaming(title)) }] : []),
          { label: favourite ? 'Remove from Favorites' : 'Add to Favorites', icon: 'star', run: () => void store.toggleFavourite(channel.id).catch(store.say) },
          store.isOutput(channel) ? { label: 'Show as conversation', icon: 'chat', run: () => void store.setOutput(channel, false) } : { label: 'Show as output feed', icon: 'feed', run: () => void store.setOutput(channel, true) },
        ],
        alerts,
        manageThread ? [{ label: channel.thread_metadata?.archived ? 'Unarchive' : 'Archive', icon: channel.thread_metadata?.archived ? 'unarchive' : 'archive', run: () => void whenHubAnswers(() => api.patchThread(channel.id, { archived: !channel.thread_metadata?.archived }), channel.thread_metadata?.archived ? 'The thread was not unarchived.' : 'The thread was not archived.').catch((e: Error) => setToast(e.message)) }] : [],
        [
          { label: isThread ? 'Edit thread' : 'Edit channel', icon: 'gear', run: () => sessionActions.channelSettings?.(channel.id) },
          { label: 'Copy link', icon: 'link', run: () => void navigator.clipboard?.writeText(`${shareOrigin()}/#/c/${channel.id}`) },
        ],
        membership,
      ].filter((g): g is SheetAction[] => g.length > 0) as SheetAction[][],
    })
  }
  // Mentions waiting in other channels, on the back button like Discord's.
  // With the channel list folded (or behind the back button on a phone) the bell is out of sight
  // too, so the count is what the bell counts outside this chat: mentions, sessions waiting on
  // him or failed, requests and due reminders.
  const mentionsElsewhere = useStore((d) => mentionTotal(d.mentions) - (d.mentions[channel.id] ?? 0))
  const sessionsElsewhere = useStore((d) => { const c = sessionCounts(d.sessions); return c.needs.size - (c.needs.has(channel.id) ? 1 : 0) })
  const needsElsewhere = sessionsElsewhere + useStore((d) => d.requests.filter((r) => r.status === 'pending' && r.expires_at > Date.now()).length + (d.reminders ?? []).filter((r) => r.due).length)
  const elsewhere = mentionsElsewhere + needsElsewhere + extensions.reduce((sum, e) => sum + (e.useInboxCount?.() ?? 0), 0)
  const output = useStore((d) => d.output[channel.id] ?? Boolean(channel.thread_metadata?.locked))
  const [panel, removePins] = usePanel(channel.id, output)
  const selection = useMessageSelection(channel.id, (ids) => { store.removeMessages(channel.id, ids); removePins(ids) })
  // A thread opened beside its channel is the pane last used, as Discord focuses the thread it opens.
  usePane(selection.pane, Boolean(split && !split.headless))
  const manageMessages = can(P.MANAGE_MESSAGES, channel)
  const selectable = (m: Message) => m.channel_id === channel.id && !m.private_reply && (m.author.id === state.me.id || manageMessages)
  // Read up to here when the thread was opened: the "New messages" line goes after it.
  // Marking a message unread moves the line to it.
  const heldAt = useStore((d) => d.held[channel.id])
  const seen = useStore((d) => d.seen[channel.id])
  const last = useLast(channel.id)
  // A chat remounts on navigation. Keep the initial backlog bounded to what was
  // there on entry; later arrivals follow the live read cursor.
  const [onEntry] = useState(() => ({ after: seen, through: last }))
  // For the stall log: how long a chat that had to be fetched took to show its messages. Most of
  // that is the wait for the hub's answer; the script is this render of the messages, to its commit.
  const fetching = useRef(entry?.list.length ? 0 : performance.now())
  const renderedAt = performance.now()
  // A chat drawn from what the device kept: from its first render to the frame that shows it.
  const fromDevice = useRef(entry?.kept ? performance.now() : 0)
  useLayoutEffect(() => {
    if (fromDevice.current && entry?.list.length) {
      timed('chat-open-kept', performance.now() - fromDevice.current)
      fromDevice.current = 0
    }
    if (!fetching.current || !entry || entry.loading) return
    const now = performance.now()
    timed('chat-open', now - fetching.current, now - renderedAt)
    fetching.current = 0
  }, [entry])
  useEffect(() => () => store.release(channel.id), [channel.id])
  useEffect(() => store.show(channel.id), [channel.id])
  const parent = isThread ? state.channels.find((c) => c.id === channel.parent_id) : undefined
  const project = parent ?? channel
  const topic = topicText(project.topic)
  const privateReplies = useStore((d) => d.privateReplies[channel.id])
  // The message carrying the thread's board is shown in the Workspace, not in the chat.
  const list = useMemo(() => {
    const all = privateReplies?.length ? [...entry?.list ?? [], ...privateReplies].sort((a, b) => snowflakeGt(a.id, b.id) ? 1 : -1) : entry?.list ?? []
    return all.some((m) => m.board_carrier) ? all.filter((m) => !m.board_carrier) : all
  }, [entry?.list, privateReplies])
  useEffect(() => {
    if (!receipts.length) return
    const keep = receipts.filter((r) => !list.some((m) => (m.interaction_metadata ?? m.interaction)?.id === r.id))
    if (keep.length !== receipts.length) setReceipts(keep)
  }, [list, receipts])
  const category = state.channels.find((c) => c.id === project.parent_id)
  const botName = useStore((d) => machineOf(d.state, channel))

  // The channel page's More opens this chat's options, from its title.
  const options = useRef<() => void>(() => {})
  options.current = () => {
    const title = header.current?.querySelector('.chat-title')
    if (title) threadSheet(below(title, 'start'))
  }
  useEffect(() => {
    if (split) return
    sessionActions.options = () => options.current()
    return () => { sessionActions.options = undefined }
  }, [split])

  // The sheet's Rename lands here: an inline field in the header, like message edit.
  useEffect(() => {
    if (split) return
    sessionActions.rename = (id) => {
      if (id === channel.id) setRenaming(plain(channel.name ?? ''))
      else {
        sessionActions.pendingRename = id
        location.hash = `#/c/${id}`
      }
    }
    if (sessionActions.pendingRename === channel.id) {
      sessionActions.pendingRename = undefined
      setRenaming(plain(channel.name ?? ''))
    }
    return () => {
      sessionActions.rename = undefined
    }
  }, [channel.id, channel.name])

  // An arrival moves the channel's last message id even when the reader is pages
  // back or in another app. Acknowledge only a committed, visible tail.
  const renderedTail = useRef<Message | undefined>(undefined)
  // Back from a sleep, until the newest page is in: messages may be missing above the newest
  // one shown (the person's own send), so reaching it reads nothing yet.
  const stale = useCallback(() => Boolean(store.data.messages[channel.id]?.staleFrom), [channel.id])
  const atEnd = useCallback(() => {
    const el = scroller.current
    return Boolean(el?.clientHeight && follow.state === 'end' && !stale() && document.visibilityState === 'visible' && document.hasFocus() && isEnd(el))
  }, [stale])
  const readVisibleEnd = useCallback(() => {
    const last = renderedTail.current
    if (last?.channel_id === channel.id && atEnd()) store.markSeen(channel.id, last.id)
  }, [channel.id, atEnd])
  useEffect(() => store.follow(channel.id, atEnd), [channel.id, atEnd])
  useEffect(() => {
    window.addEventListener('focus', readVisibleEnd)
    document.addEventListener('visibilitychange', readVisibleEnd)
    return () => {
      window.removeEventListener('focus', readVisibleEnd)
      document.removeEventListener('visibilitychange', readVisibleEnd)
    }
  }, [readVisibleEnd])
  // History that arrived without live events (an import, a state refetch) loads when the
  // channel's last message moves past what is shown. Opening loads fresh; while open, what
  // the reader has stays and anything out of reach becomes a gap.
  const opened = useRef<string | null>(null)
  useEffect(() => {
    const inPlace = opened.current === channel.id
    opened.current = channel.id
    void store.loadMessages(channel.id, { inPlace }).catch((e: Error) => { if (!inPlace) setToast(e.message) })
  }, [channel.id, last])
  // A gap opened under the reader (back from sleep): like Discord, they stay where they were,
  // even if that was the bottom, and the jump bar takes them to the newest.
  const gapKey = entry?.gaps?.map((g) => g.after).join() ?? ''
  const seenGaps = useRef(gapKey)
  if (seenGaps.current !== gapKey) {
    if (gapKey.split(',').some((after) => after && !seenGaps.current.split(',').includes(after))) follow.release()
    seenGaps.current = gapKey
  }

  useLayoutEffect(() => {
    renderedTail.current = entry?.list.findLast((m) => !m.local && !m.board_carrier)
    const el = scroller.current
    if (!el) return
    let answer = false
    if (started.current.size) for (const m of list) {
      const id = (m.interaction_metadata ?? m.interaction)?.id
      if (!id || !started.current.has(id) || Date.now() - new Date(snowflakeDate(id)).getTime() > DEFER_TTL_MS) continue
      const shown = JSON.stringify([m.content, m.flags, m.edited_timestamp, m.embeds.length, m.components, m.attachments.length])
      if (answered.current.get(m.id) !== shown) { answered.current.set(m.id, shown); answer = true }
    }
    // As Discord, new messages land on one frame. Sending from this window, and a reply to
    // a command or click from it, also bring a reader who scrolled up straight to the bottom.
    if ((entry?.sent && entry.sent !== lastSent.current) || answer) {
      place.current = undefined
      follow.stop(el)
      follow.settle(el, 'end')
      setCaughtUp(true)
    }
    lastSent.current = entry?.sent
    follow.keep(el)
    measure(el)
    readVisibleEnd()
  }, [list, entry?.list, entry?.sent, startedCount, readVisibleEnd])
  // Back where the reader left it, while that message is still loaded (far back history is let go
  // on leaving): held there while the list catches up, until it is settled or the reader moves the view.
  useLayoutEffect(() => {
    const at = place.current, el = scroller.current
    if (!at || !el || !entry) return
    const row = document.getElementById(`m-${at.id}`)
    const settled = !entry.loading && !history.filling
    if (row && el.contains(row)) {
      follow.scroll(el, el.scrollTop + row.getBoundingClientRect().top - el.getBoundingClientRect().top - at.y)
      follow.settle(el)
      measure(el)
    }
    if (settled) place.current = undefined
  }, [entry, history.filling])
  useLayoutEffect(() => () => {
    const el = scroller.current
    places.delete(channel.id)
    if (!el || follow.state === 'end' || glidingToEnd() || isEnd(el)) return
    const view = el.getBoundingClientRect().top
    const row = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].find((n) => n.getBoundingClientRect().top >= view)
    if (row) places.set(channel.id, { id: row.id.slice(2), y: row.getBoundingClientRect().top - view })
  }, [])

  const glidingToEnd = () => typeof follow.state === 'object' && follow.state.glide === 'end'
  const measure = (el: HTMLDivElement) => {
    // On the way to the end by a glide the reader has already asked for the present: no bar offers it again.
    setAway(!glidingToEnd() && fromEnd(el) > Math.max(el.clientHeight, 400))
    const divider = el.querySelector('.new-divider')
    setNewAbove(Boolean(divider && divider.getBoundingClientRect().bottom < el.getBoundingClientRect().top))
  }
  const toPresent = () => {
    const el = scroller.current
    if (!el) return
    place.current = undefined
    setCaughtUp(true)
    setAway(false)
    follow.glide(el, 'end')
  }
  // Input stops a glide. One that was going to the end leaves the reader short of it: the bar is back.
  const stopGlide = () => {
    place.current = undefined
    const el = scroller.current, toEnd = glidingToEnd()
    follow.stop(el)
    if (toEnd && el) measure(el)
  }
  // His hand on the list (follow.ts): from a finger or a mouse button going down on it until the
  // last finger or the button lifts. A finger's pointer is cancelled once the browser pans the list,
  // so a finger is followed by its touches. Only a finger that went down on the list itself can drag
  // the keyboard away; one in a sheet drawn from inside it (a portal) is not on the list.
  const lift = useRef(() => {})
  const hold = (by: 'finger' | 'mouse', finger?: { clientX: number; clientY: number }) => {
    lift.current()
    follow.hold(true, by === 'finger' ? finger : undefined)
    const up = (e: Event) => {
      if (!(by === 'finger' && (e as TouchEvent).touches.length)) lift.current()
    }
    const offs = by === 'finger'
      ? [listen(window, 'touchend', up, true), listen(window, 'touchcancel', up, true)]
      : ['pointerup', 'pointercancel'].map((type) => (window.addEventListener(type, up, true), () => window.removeEventListener(type, up, true)))
    lift.current = () => {
      for (const off of offs) off()
      lift.current = () => {}
      follow.hold(false)
    }
  }
  useEffect(() => () => lift.current(), [])
  // A tap on the iPhone's status bar (status-tap.ts) sends the list in front to its top. When that
  // list is this chat, the move is his, as a wheel's or a finger's is: a row that grows in the same
  // moment (a live job's card, an image) must not make the list take it for the page's layout and
  // keep him at the newest message.
  useEffect(() => {
    const tapped = () => {
      if (!scroller.current || frontScroller() !== scroller.current) return
      follow.nudge()
      stopGlide()
    }
    window.addEventListener('vocorum:status-tap', tapped)
    return () => window.removeEventListener('vocorum:status-tap', tapped)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // His finger's drag of the list has scrolled it, or gone past the slop where it cannot scroll:
  // the keyboard goes, timed from that drag's first move.
  const dragged = (el: HTMLElement, drag: { timeStamp: number } | undefined) => {
    if (drag && dragKeyboardDown(el)) mark('kb-dismiss-scroll', { at: drag })
  }
  const page = (el: HTMLDivElement, key: string) => {
    place.current = undefined
    const max = el.scrollHeight - el.clientHeight
    const to = Math.min(max, Math.max(0, follow.heading(el) + (key === 'PageUp' ? -1 : 1) * pageStep(el)))
    // A step that reaches the end lands on the end as it is then, and is kept there. One that
    // leaves it is on a glide from the key on: the list must not pull it back down when
    // history lands above, nor the hold for that history skip it.
    const end = key === 'End' || (key === 'PageDown' && to >= max - 1)
    if (end) setAway(false)
    follow.glide(el, key === 'Home' ? 0 : end ? 'end' : to)
  }

  // Late images, expanding steps and the keyboard change heights: keep a reader at the bottom.
  useEffect(() => {
    const el = scroller.current
    const inner = content.current
    if (!el || !inner) return
    heldView.current = { height: el.clientHeight, fromEnd: fromEnd(el) }
    underLine(el)
    const observer = new ResizeObserver(() => {
      if (!resized(el)) follow.keep(el)
      heldView.current = { height: el.clientHeight, fromEnd: fromEnd(el) }
      underLine(el)
    })
    observer.observe(inner)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // The pane's height changed (the keyboard or the + sheet came or went, the box grew): what he was
  // reading stays in view, as on Discord. At the end it stays at the end; scrolled up, the same
  // message stays as far above the message box as it was. WebKit has no scroll anchoring, and
  // can report the change as a scroll up before the pane's new size is observed: that is not him
  // leaving the end. A computer's window keeps its top, as before; only a touch screen keeps the bottom.
  const heldView = useRef({ height: 0, fromEnd: 0 })
  // How much of the chat runs on under the line above the message box, for the fade there
  // (08-composer.css): none at the end, so the newest message is never dimmed; full once a
  // message's height of it is under the fade.
  // A new footer (another chat, the box back after an archive) takes the value at once.
  // Otherwise on the next frame, not in the render's own commit: read on every render of the
  // chat, the list's height had the page laid out before a panel or sheet that a tap opened could
  // draw its first frame (on his iPhone 12 to 26 ms of script in a side panel's first gap).
  const underFrame = useRef(0)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (!el.parentElement?.querySelector<HTMLElement>(':scope > .chat-foot > .footer > .status-line')?.style.getPropertyValue('--under')) return underLine(el)
    if (underFrame.current) return
    underFrame.current = requestAnimationFrame(() => {
      underFrame.current = 0
      if (scroller.current) underLine(scroller.current)
    })
  })
  useEffect(() => () => cancelAnimationFrame(underFrame.current), [])
  const underLine = (el: HTMLDivElement) => {
    const line = el.parentElement?.querySelector<HTMLElement>(':scope > .chat-foot > .footer > .status-line')
    const value = String(Math.round(Math.min(1, Math.max(0, fromEnd(el) / UNDER_PX)) * 100) / 100)
    if (line && line.style.getPropertyValue('--under') !== value) line.style.setProperty('--under', value)
  }
  const resized = (el: HTMLDivElement) => {
    const was = heldView.current
    if (!was.height || el.clientHeight === was.height || typeof follow.state === 'object') return false
    if (follow.state === 'end' || was.fromEnd <= 3) {
      follow.scroll(el, el.scrollHeight)
      follow.settle(el, 'end')
    } else if (window.matchMedia('(pointer: coarse)').matches) follow.scroll(el, el.scrollHeight - el.clientHeight - was.fromEnd)
    else return false
    heldView.current = { height: el.clientHeight, fromEnd: fromEnd(el) }
    return true
  }

  useEffect(() => {
    if (!toast) return
    const id = window.setTimeout(() => setToast(null), 8000)
    return () => window.clearTimeout(id)
  }, [toast])

  const onResult = (result: InteractionResult, messageId?: string) => {
    if (result.acknowledged && !started.current.has(result.interactionId)) {
      started.current.add(result.interactionId)
      setStartedCount((n) => n + 1)
    }
    if (result.type === 9 && result.data) onModal({ channelId: channel.id, messageId, data: result.data })
    else if (!result.acknowledged) setToast("The bot didn't answer. Try again, or type your reply.")
  }

  // A slash command's answer, typed in the box or run by a control that stands in for it.
  const commandResult = (result: InteractionResult, name: string) => {
    if (result.acknowledged && (result.type === 4 || result.type === 5)) setReceipts((rows) => [...rows.slice(-4), { id: result.interactionId, name, channelId: channel.id }])
    onResult(result)
  }

  // A control that stands in for a bot command (the model chip for /model) runs it here, as if
  // typed. The reply names the interaction; its first usable menu opens by itself (ReplyPicker).
  const [opensReply, setOpensReply] = useState<ReadonlySet<string>>(NO_IDS)
  const runCommand = async (name: string) => {
    try {
      const result = await api.command(channel.id, name, [])
      if (!result.acknowledged) return setToast(`The bot did not acknowledge /${name} within 3 seconds. Check the thread before trying again. Ref ${result.interactionId}.`)
      setOpensReply((ids) => new Set(ids).add(result.interactionId))
      commandResult(result, name)
    } catch (e) {
      setToast(e instanceof Error ? e.message : String(e))
    }
  }
  const pickerOpened = useCallback((id: string) => setOpensReply((ids) => { const next = new Set(ids); next.delete(id); return next }), [])
  const replyPicker = useMemo<ReplyPicker>(() => ({
    opens: (id) => opensReply.has(id) && Date.now() - new Date(snowflakeDate(id)).getTime() <= DEFER_TTL_MS,
    opened: pickerOpened,
  }), [opensReply, pickerOpened])

  // Scroll to a message, loading older pages until it is there (search, pins, replies).
  // One jump at a time: it ends when another starts or the chat closes.
  const jump = async (id: string) => {
    const mine = ++jumping.current
    stopGlide()
    for (let pages = 0, i = 0; jumping.current === mine && pages < 40 && i < 400 && !document.getElementById(`m-${id}`); i++) {
      const loaded = store.data.messages[channel.id]
      if (!loaded || loaded.loading) {
        await new Promise((r) => setTimeout(r, 50))
        continue
      }
      if (loaded.list.some((m) => m.id === id)) {
        await new Promise((r) => requestAnimationFrame(r))
        continue
      }
      const gap = loaded.gaps?.find((g) => snowflakeGt(id, g.after) && snowflakeGt(g.before, id))
      if (gap) {
        follow.release()
        pages++
        await store.fillGap(channel.id, gap.after).catch(() => {})
        continue
      }
      if (!loaded.hasMore) break
      follow.release()
      pages++
      await store.loadMessages(channel.id, { older: true }).catch(() => {})
    }
    if (jumping.current !== mine) return
    const el = document.getElementById(`m-${id}`)
    if (!el) return setToast('That message is no longer here')
    const pane = scroller.current
    if (!pane?.contains(el)) return
    // From the end, centring a row in the lower half of the view cannot move the list, and
    // no scroll event will come to say the reader is still there: they stay followed.
    const row = el.getBoundingClientRect(), view = pane.getBoundingClientRect()
    const stays = isEnd(pane) && row.top + row.height / 2 >= view.top + view.height / 2
    follow.settle(pane, stays ? 'end' : 'free')
    if (!stays) el.scrollIntoView({ block: 'center', behavior: motion() })
    el.classList.add('highlight')
    window.setTimeout(() => el.classList.remove('highlight'), 2000)
  }
  useEffect(() => {
    if (!jumpTo) return
    const t = window.setTimeout(() => {
      onJumpStarted?.(jumpTo)
      void jump(jumpTo.messageId)
    }, 50)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTo?.nonce])

  const byId = useMemo(() => new Map(list.map((m) => [m.id, m])), [list])
  // Grouped again only when the messages change (or the day, for "Today"): the chat is drawn
  // again for many events that change none of them, and grouping reads every message.
  const today = new Date().toDateString()
  const rows: FeedItem[] = useMemo(
    () => (output ? feedItems(list.filter((m) => m.id !== panel?.id && m.type !== 6)) : items(list, entry?.gaps)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [output, list, panel?.id, entry?.gaps, today],
  )
  // A gap's place is under the last row at or before the gap. The message the gap was recorded
  // after may have no row of its own: a board's carrier, a line folded into the row above, a
  // message since deleted.
  const gapBars = new Map<number, Gap[]>()
  for (const g of entry?.gaps ?? []) {
    const at = rows.findLastIndex((item) => item.kind !== 'day' && !snowflakeGt(item.kind === 'message' ? item.message.id : item.messages[0]?.id, g.after))
    gapBars.set(at, [...(gapBars.get(at) ?? []), g])
  }
  // What a gap shows until its messages are in: their outlines, as older history shows while it
  // loads (it loads by itself: useMessageHistory). A page that failed: one quiet line to try again.
  const gapBar = (gap: Gap) => (
    <div key={`gap-${gap.after}`} className="history-gap" data-gap={gap.after}>
      {history.failed === gap.after
        ? <div className="history-edge"><button onClick={history.retry}><span>Could not load messages. Try again</span></button></div>
        : <HistorySkeleton label="Loading messages" />}
    </div>
  )
  // Only the current turn can still be waiting: an answer from the owner settles everything above it.
  const following = follow.state === 'end' && document.visibilityState === 'visible' && document.hasFocus()
  const unread = entry?.list.filter((m) => {
    if (m.channel_id !== channel.id || m.private_reply || m.board_carrier) return false
    if (heldAt) return !snowflakeGt(heldAt, m.id)
    if (m.author.id === state.me.id) return false
    const onReturn = !caughtUp && onEntry.after && onEntry.through && snowflakeGt(m.id, onEntry.after) && !snowflakeGt(m.id, onEntry.through)
    return Boolean(onReturn || (!following && seen && snowflakeGt(m.id, seen)))
  })
  const firstNew = unread?.[0]?.id
  const newCount = unread?.length ?? 0
  // The oldest loaded message is already new and older history is not loaded, or new messages
  // run into a gap that is not loaded: there are more.
  const moreNew = Boolean(unread?.length && ((entry?.hasMore && unread[0]!.id === entry.list.find((m) => m.channel_id === channel.id && !m.private_reply)?.id) || entry?.gaps?.some((g) => !snowflakeGt(firstNew, g.before))))
  const markRead = () => {
    setCaughtUp(true)
    store.release(channel.id)
    store.markSeen(channel.id)
  }
  const firstNewAt = firstNew ? byId.get(firstNew)?.timestamp : undefined
  const lastOwnerId = list.findLast((m) => m.author.id === state.me.id && !m.local && (m.type === 0 || m.type === 19))?.id
  const lastEditable = list.findLast((m) => m.author.id === state.me.id && !m.local && (m.type === 0 || m.type === 19) && m.content && !((m.flags ?? 0) & IS_VOICE))?.id
  useEffect(() => {
    const onEditLast = (e: Event) => {
      if ((e as CustomEvent<string>).detail === channel.id && lastEditable) editors.get(lastEditable)?.()
    }
    window.addEventListener('vocorum:edit-last', onEditLast)
    return () => window.removeEventListener('vocorum:edit-last', onEditLast)
  }, [channel.id, lastEditable])
  // The private Admin server: marked apart so it is never taken for an ordinary server.
  const adminHere = Boolean(state.admin_guild_id) && (channel.guild_id ?? state.guild.id) === state.admin_guild_id
  // A direct message is named after the other person, as in Discord.
  const dm = isDm(channel)
  const dmWith = dm ? dmUser(channel, state.me.id) : undefined
  const title = dm ? dmName(channel, state.me.id) : plain(channel.name ?? '', ctx.userName, ctx.channelName)
  // Why this channel takes no messages, with the machine named as everywhere else.
  const note = channel.note ? (channel.machine ? channel.note.replace(channel.machine, agentName(state.machine_bots, channel.machine)) : channel.note) : null
  // The message box is shown: the chat keeps room at its end for the line above it.
  const composing = !(output || note) && sendOk && !channel.thread_metadata?.archived

  // Row callbacks that never change identity, so a memoised row skips redrawing when
  // nothing it shows has changed. They call the latest versions of these functions.
  const latest = useRef({ jump, onResult, start: selection.start, runCommand })
  latest.current = { jump, onResult, start: selection.start, runCommand }
  const commandNames = useStore(() => store.commandsFor(channel.id).map((c) => c.name).join(' ')).split(' ')
  const hasModel = commandNames.includes('model'), hasVariant = commandNames.includes('model-variant')
  const modelChange = useMemo<ModelChange>(() => ({
    model: hasModel ? () => latest.current.runCommand('model') : undefined,
    effort: hasVariant ? () => latest.current.runCommand('model-variant') : undefined,
  }), [hasModel, hasVariant])
  const facts = useRowFacts(channel.id)
  const rowJump = useCallback((id: string) => void latest.current.jump(id), [])
  const rowResult = useCallback((result: InteractionResult, messageId: string) => latest.current.onResult(result, messageId), [])
  const rowSelect = useCallback((id: string) => latest.current.start(id), [])
  const message = (m: Message, compact: boolean, inPanel = false, switched?: Message) => {
    const allowed = selectable(m)
    const row = <MessageItem key={m.id} facts={facts} feed={output} current={!inPanel && (!lastOwnerId || snowflakeGt(m.id, lastOwnerId))} botName={botName} onSheet={setSheet} onSelect={allowed ? rowSelect : undefined} message={m} compact={compact} ctx={ctx} channelId={channel.id} reference={byId.get(replyTarget(m) ?? '')} onReply={startReply} replying={replyTo?.id === m.id} onJump={rowJump} onResult={rowResult} onError={setToast} switched={switched} />
    return selection.picked ? <PickRow key={m.id} message={m} allowed={allowed} selection={selection}>{row}</PickRow> : row
  }

  return (
    <ModelChangeContext.Provider value={modelChange}>
    <ReplyPickerContext.Provider value={replyPicker}>
    <section ref={selection.pane} role={split ? undefined : 'main'} className={`chat${split ? ' split' : ''}${adminHere ? ' admin' : ''}${selection.picked ? ' picking' : ''}`} style={{ '--wall': adminHere ? '245 166 35' : wallHue(project.name ?? '') } as CSSProperties} onKeyDownCapture={(e) => {
      // An open menu or dialog is the top layer and had Escape before this (layers.ts).
      if (e.key === 'Escape' && selection.picked) {
        e.preventDefault(); e.stopPropagation(); selection.cancel()
      }
      // As Discord: Page Up and Page Down in the message box page the messages, the browser's own step and glide.
      const el = scroller.current
      if ((e.key === 'PageUp' || e.key === 'PageDown') && el && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.target as Element).closest('.composer textarea')) {
        e.preventDefault()
        history.key(e.key, false)
        page(el, e.key)
      }
    }}>
      {!split?.headless && <header className="chat-header" ref={header}>
        {!split && <button className="icon-button menu" onClick={onMenu} aria-label="Channels">
          <Icon name="back" size={22} className="phone-only" />
          <Icon name="sidebar" size={20} className="desk-only-icon" />
          <CountBadge count={elsewhere} className="back-badge" label={`${elsewhere} waiting for you elsewhere`} />
        </button>}
        <div className="chat-titles">
          {renaming !== null ? (
            <input
              className="rename"
              autoFocus
              maxLength={100}
              value={renaming}
              aria-label="Session name"
              onChange={(e) => setRenaming(e.target.value)}
              onBlur={() => setRenaming(null)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setRenaming(null)
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  const name = renaming.trim()
                  setRenaming(null)
                  if (name && name !== title) void api.patchThread(channel.id, { name }).catch((err: Error) => setToast(err.message))
                }
              }}
            />
          ) : (
            <div className="crumbs" role="heading" aria-level={1}>
              {parent && !split && (
                <>
                  <a className="crumb-parent desk-only wide-only" href={`#/c/${parent.id}`} title={`Go to #${parent.name}`}>
                    <Icon name="hash" size={18} />
                    <span className="crumb-parent-label">{parent.name}</span>
                  </a>
                  <Icon name="chevron" size={14} className="crumb-sep desk-only wide-only" />
                </>
              )}
              <button className={`chat-title${waiting && onWorkspace && !dm ? ' folded-dot' : ''}`} onClick={(e) => {
                if (isDesktop()) return
                // A direct message: the person's profile, as Discord's (NAV0168); the rest is under its More.
                if (dm && dmWith && !channel.machine) return setSheet(profileSheet({ user: dmWith }, below(e.currentTarget, 'start'), channel.id))
                // A channel or a thread: its own page, as Discord's (Panels.tsx ChannelPage); the
                // rest of its options are under More there. Beside its channel (split), its menu.
                if (!split && !dm && sessionActions.channelPage) return sessionActions.channelPage(channel.id)
                threadSheet(below(e.currentTarget, 'start'))
              }} aria-label={dm && dmWith && !channel.machine ? `${title}: profile` : `${title}: options`} title={isThread && wasTitle(channel) ? `was: ${wasTitle(channel)}` : undefined}>
                {dm ? (
                  <span className="title-avatar">
                    <DmAvatar channel={channel} size="inline" />
                  </span>
                ) : (
                  <Icon name={isThread ? 'threadCrumb' : channelIcon(channel)} size={isThread ? 20 : 18} className="title-icon" />
                )}
                <span className="title-text"><E>{title}</E></span>
                {/* A phone's header, as Discord's: "# motion-test ›", a tap opens the options. */}
                <Icon name="chevron" size={16} className="title-more" />
              </button>
            </div>
          )}
          <WorkingTitle channelId={channel.id}>
            {/* A channel with no topic says who is online in it, on a phone, as Discord's ("● 3 Online"). */}
            {!topic && !isThread && !dm && <OnlineHere channel={channel} />}
            {((topic && !isThread) || (isThread && (parent || channel.role_line))) && (
              <span className="chat-sub">
                {isThread && parent && <span className="sub-parent">#{parent.name}</span>}
                {topic && !isThread && <span className="sub-topic">{topic}</span>}
                {/* A thread's role line stands where a channel's topic does. */}
                {isThread && channel.role_line && <span className="sub-topic sub-role">{channel.role_line}</span>}
              </span>
            )}
          </WorkingTitle>
        </div>
        {split ? (
          <span className="chat-actions">
            <button className={`icon-button${muted ? ' muted-bell' : ''}`} onClick={(e) => setSheet(bellSheet(state, channel, below(e.currentTarget), setToast, setSheet))} aria-label="Notification settings" title="Notification settings">
              <Icon name="bell" />
            </button>
            <button className="icon-button" onClick={(e) => threadSheet(below(e.currentTarget))} aria-label="More" title="More">
              <Icon name="more" />
            </button>
            <a className="icon-button" href={`#/c/${channel.id}`} onClick={split.onClose} aria-label="Open in full view" title="Open in full view">
              <Icon name="external" />
            </a>
            <button className="icon-button" onClick={split.onClose} aria-label="Close thread" title="Close">
              <Icon name="close" size={18} />
            </button>
          </span>
        ) : (
        <span className="chat-actions">
            <button className="icon-button phone-only-button" onClick={onSearch} aria-label="Search messages">
              <Icon name="search" />
            </button>
            {/* Discord's own, in Discord's order (Threads, Notification settings, Pinned messages, Members); then ours. */}
            {!dm && (
              <button className="icon-button desk-only" onClick={onThreads} aria-pressed={open === 'threads'} aria-label="Threads" title="Threads">
                <Icon name="threads" />
              </button>
            )}
            <button className={`icon-button desk-only${muted ? ' muted-bell' : ''}`} onClick={(e) => setSheet(bellSheet(state, channel, below(e.currentTarget), setToast, setSheet))} aria-label="Notification settings" title="Notification settings">
              <Icon name="bell" />
            </button>
            <button className="icon-button desk-only" onClick={onPins} aria-pressed={open === 'pins'} aria-label="Pinned messages" title="Pinned messages">
              <Icon name="pin" />
            </button>
            {!dm && (
              <button className="icon-button desk-only" onClick={onMembers} aria-pressed={open === 'members'} aria-label="Members" title="Members">
                <Icon name="members" />
              </button>
            )}
            {onWorkspace && !dm && (
              <button className={`icon-button desk-only fold${waiting ? ' with-dot' : ''}`} onClick={onWorkspace} aria-pressed={open === 'workspace'} aria-label={asked ? 'Workspace: the agent asks you to look' : 'Workspace'} title={asked ? 'Workspace: the agent asks you to look at its board' : 'Workspace: what this thread made and what it waits on'}>
                <Icon name="sidebar" />
              </button>
            )}
            {!dm && (
              <button className={`icon-button desk-only fold${linkCount ? ' with-count' : ''}`} onClick={onLinks} aria-pressed={open === 'links'} aria-label={`Linked sessions: ${linkCount}`} title="Linked sessions: agents this one works with">
                <Icon name="link" />
                {linkCount > 0 && <span className="num">{linkCount}</span>}
              </button>
            )}
            <button className={`icon-button desk-only${waiting && onWorkspace && !dm ? ' folded-dot' : ''}`} onClick={(e) => threadSheet(below(e.currentTarget))} aria-label="More" title="More">
              <Icon name="more" />
            </button>
            <SearchField onSearch={onSearch} guildId={dm ? null : (channel.guild_id ?? state.guild.id)} />
          </span>
        )}
      </header>}
      {output && panel && (
        <div className="output-panel">
          {message(panel, false, true)}
          <div className="panel-fresh num">Updated {ago(panel.edited_timestamp ?? panel.timestamp)}</div>
        </div>
      )}
      <div className="jump-dock top">
        {firstNew && newAbove && (
          <div className="new-bar" role="status">
            <button className="new-bar-jump" onClick={() => {
              if (scroller.current?.querySelector(`#m-${firstNew}`)) return void jump(firstNew)
              // A folded run has a visible divider but no individual message row.
              follow.release()
              scroller.current?.querySelector('.new-divider')?.scrollIntoView({ block: 'center', behavior: motion() })
            }}>
              {newCount}{moreNew ? '+' : ''} new {newCount === 1 && !moreNew ? 'message' : 'messages'} since {firstNewAt ? `${clock(firstNewAt)}${dayLabel(firstNewAt) === 'Today' ? '' : ` ${when(firstNewAt)}`}` : 'you were last here'}
            </button>
            <button className="new-bar-read" onClick={markRead}>
              Mark as read
              <Icon name="check" size={16} />
            </button>
            <button className="new-bar-close" onClick={markRead} aria-label="Mark as read">
              <Icon name="close" size={24} />
            </button>
          </div>
        )}
      </div>
      <div
        className={`messages chat-history${output ? ' feed' : ''}`}
        ref={scroller}
        tabIndex={0}
        aria-label="Messages"
        onWheelCapture={handling('wheel', () => { follow.nudge(); stopGlide() })}
        onTouchStartCapture={handling('touchstart', (e) => { hold('finger', e.currentTarget.contains(e.target as Node) ? e.touches[0] : undefined); stopGlide() })}
        onTouchMoveCapture={handling('touchmove', (e) => dragged(e.currentTarget, follow.moved(e.currentTarget, e.nativeEvent)))}
        onPointerDownCapture={(e) => { if (e.pointerType === 'mouse') hold('mouse'); stopGlide() }}
        onWheel={handling('wheel', history.onWheel)}
        onTouchStart={handling('touchstart', history.onTouchStart)}
        onTouchMove={handling('touchmove', history.onTouchMove)}
        onPointerDown={history.onPointerDown}
        onKeyDownCapture={(e) => {
          if (e.altKey || e.ctrlKey || e.metaKey || (e.target as Element).closest('textarea,input,[role=dialog]')) return
          follow.nudge()
          history.key(e.key, e.shiftKey)
          if (['PageUp', 'PageDown', 'Home', 'End'].includes(e.key) && !e.shiftKey) {
            e.preventDefault()
            page(e.currentTarget, e.key)
          } else stopGlide()
        }}
        onKeyDown={(e) => {
          // Arrows on the list itself pick the newest message on screen; from there they move.
          if (e.target !== e.currentTarget || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.altKey || e.metaKey || e.ctrlKey) return
          const box = e.currentTarget.getBoundingClientRect()
          const shown = [...e.currentTarget.querySelectorAll<HTMLElement>('.message[tabindex]')].filter((m) => m.getBoundingClientRect().bottom <= box.bottom + 1)
          const pick = shown.at(-1)
          if (!pick) return
          e.preventDefault()
          pick.focus()
        }}
        onScroll={handling('scroll', (e) => {
          const el = e.currentTarget
          resized(el)
          const was = follow.state
          dragged(el, follow.scrolled(el))
          heldView.current = { height: el.clientHeight, fromEnd: fromEnd(el) }
          underLine(el)
          const end = follow.state === 'end'
          if (end && was !== 'end' && document.hasFocus()) setCaughtUp(true)
          if (end) readVisibleEnd()
          // Back at the newest after reading far back: let the old pages go.
          if (end && !selection.picked && list.length > 2 * KEEP_AT_BOTTOM) store.trimMessages(channel.id, KEEP_AT_BOTTOM)
          measure(el)
          history.scrolled(el)
        })}
      >
        <div ref={content}>
          {/* A chat opened for the first time shows its messages' outlines until they come, as
              Discord's (MES0011). */}
          {(!entry || (entry.loading && entry.list.length === 0)) && <HistorySkeleton />}
          {/* While earlier pages load by themselves as he scrolls up, the button is not shown (still
              there for a keyboard, and its room kept); only a page that failed shows it (MES0004). */}
          {entry?.hasMore && entry.list.length > 0 && (history.filling || (history.state === 'loading' && entry.loading) ? <HistorySkeleton /> : <div className={`history-edge${history.state === 'error' ? '' : ' quiet'}`} aria-live="polite"><button aria-label="Load earlier messages" onClick={() => void history.older()}>
            <Icon name="back" size={14} /><span>{history.state === 'error' ? 'Could not load history. Try again' : 'Load earlier messages'}</span>
          </button></div>)}
          {entry && !entry.hasMore && dm && (
            <div className="channel-start dm-start">
              <DmAvatar channel={channel} size="panel" />
              <h2>{title}</h2>
              <span className="dm-start-user">{channel.machine ? 'Agent' : dmWith?.username}</span>
              <p>
                {channel.machine ? (
                  <>
                    Direct messages from the agent on <b>{title}</b> show here.
                  </>
                ) : (
                  <>
                    This is the beginning of your direct message history with <b>{title}</b>.
                  </>
                )}
              </p>
            </div>
          )}
          {entry && !entry.hasMore && !dm && !split?.headless && <ChannelStart channel={channel} title={title} topic={topic} started={list[0] ? when(list[0].timestamp) : undefined} parentName={parent?.name} firstRun={firstRun} />}
          {gapBars.get(-1)?.map(gapBar)}
          {rows.map((item, at) => {
            const render = () => {
              const head = item.kind === 'retries' && item.head ? <MessageHead message={item.messages[0]!} botName={botName} onSheet={setSheet} channelId={channel.id} color={facts.nameColor(item.messages[0]!.author.id, item.messages[0]!.author.bot ? botName : null)} /> : undefined
              if (item.kind === 'retries') return <Retries key={item.id} messages={item.messages} ctx={ctx} render={message} picked={selection.picked} head={head} />
              if (item.kind === 'steps') return <Steps key={item.id} messages={item.messages} ctx={ctx} render={selection.picked ? message : NO_ROWS} picked={selection.picked} tailOf={item.messages.at(-1) === list.at(-1) ? channel.id : ''} head={Boolean(item.head)} botName={botName} onSheet={setSheet} channelId={channel.id} />
              if (item.kind === 'day')
                return (
                  <div key={item.id} className="day-divider">
                    <span>
                      {item.label}
                      {item.count !== undefined && <span className="num"> · {item.count} {item.count === 1 ? 'post' : 'posts'}</span>}
                    </span>
                  </div>
                )
              if (item.kind === 'run') return <Run key={item.id} messages={item.messages} render={message} picked={selection.picked} />
              return message(item.message, item.compact && item.message.id !== firstNew, false, item.kind === 'message' ? item.switched : undefined)
            }
            const holds = firstNew && (item.kind === 'message' ? item.message.id === firstNew : item.kind !== 'day' && item.messages.some((m) => m.id === firstNew))
            const bars = gapBars.get(at)?.map(gapBar)
            if (!holds) return bars ? [render(), ...bars] : render()
            return [
              <div key={`new-${firstNew}`} className="new-divider" role="separator" aria-label="New messages">
                <span aria-hidden="true">New<i> messages</i></span>
              </div>,
              render(),
              ...(bars ?? []),
            ]
          })}
        </div>
        {composing && <div className="status-room" aria-hidden="true" />}
      </div>
      {/* The chat's foot (.chat-foot): the jump button's dock, and under it the bar the chat ends in, whichever it
          is: the message box, the bar of a chat he cannot write in, an archived thread's, an output's. The bar is
          the last thing in it; while he picks messages their dock stands above the bar, which is then hidden.
          What stands at the chat's foot is told by that name: a keyboard lying over the page lifts it, and the
          list ends at it (keyboard.ts, composer.css). It is one box, so what it holds is painted in one order
          wherever it is lifted: the jump button over the line above the box, and under the lists and the drawer
          that open from the box. (Lifted each by itself in the iPhone and iPad app, the dock and the bar were two
          layers, the bar's the lower: the jump button lay over the commands and the + drawer, and an iPad's
          channel list cut the drawer off.) */}
      <div className="chat-foot">
        <div className="jump-dock bottom">
          {away && (
            <div className="present-bar">
              <span>You're viewing older messages</span>
              <button onClick={toPresent}>
                Jump to present
                <Icon name="down" size={16} />
              </button>
            </div>
          )}
          {away && (
            <button className="present-button" onClick={toPresent} aria-label="Jump to present">
              <Icon name="arrowDown" />
            </button>
          )}
        </div>
        {selection.picked && <SelectionDock selection={selection} />}
        {output || note ? (
          <div className="output-bar">
            {toast ? (
              <div className="snackbar" role="alert">
                <Icon name="error" size={18} />
                <span>{toast}</span>
                <button className="icon-button" onClick={() => setToast(null)} aria-label="Dismiss">
                  <Icon name="close" size={16} />
                </button>
              </div>
            ) : (
              notice && (
                <div className="snackbar ok" role="status">
                  <Icon name="check" size={18} />
                  <span>{notice}</span>
                  {noticeAction && <button className="link-button snackbar-action" onClick={() => { noticeAction.run(); store.notice('') }}>{noticeAction.label}</button>}
                </div>
              )
            )}
            <span>{note ?? 'Output only. Agents post here; there is nothing to reply to.'}</span>
            {!note && (
              <button className="link-button" onClick={() => void store.setOutput(channel, false)}>
                Allow replies
              </button>
            )}
          </div>
        ) : !sendOk ? (
          <div className="archived-bar" role="status">
            <Icon name="info" size={18} />
            You don’t have permission to send messages here.
          </div>
        ) : channel.thread_metadata?.archived ? (
          <div className="archived-bar">
            {toast && (
              <div className="snackbar" role="alert">
                <Icon name="error" size={18} />
                <span>{toast}</span>
                <button className="icon-button" onClick={() => setToast(null)} aria-label="Dismiss">
                  <Icon name="close" size={16} />
                </button>
              </div>
            )}
            This session is archived.
            {/* The hub's rule: the thread's starter, or Manage Threads. */}
            {manageThread && (
              <button className="button" onClick={() => void whenHubAnswers(() => api.patchThread(channel.id, { archived: false }), 'The thread was not unarchived.').then(() => setToast(null), (e: Error) => setToast(e.message))}>
                Unarchive
              </button>
            )}
          </div>
        ) : (
          <div className="footer" onChange={(event) => {
            if (event.target instanceof HTMLTextAreaElement && !heldAt && follow.state === 'end' && document.hasFocus()) setCaughtUp(true)
          }}>
            {toast ? (
              <div className="snackbar" role="alert">
                <Icon name="error" size={18} />
                <span>{toast}</span>
                <button className="icon-button" onClick={() => setToast(null)} aria-label="Dismiss">
                  <Icon name="close" size={16} />
                </button>
              </div>
            ) : (
              notice && (
                <div className="snackbar ok" role="status">
                  <Icon name="check" size={18} />
                  <span>{notice}</span>
                  {noticeAction && <button className="link-button snackbar-action" onClick={() => { noticeAction.run(); store.notice('') }}>{noticeAction.label}</button>}
                </div>
              )
            )}
            <div className="status-line" data-place={ROW_PLACE}><FooterStatus channelId={channel.id} scheduled={scheduledHere} onJump={rowJump} /></div>
            <span className="visually-hidden" role="status">{said}</span>
            {receipts.filter((r) => r.channelId === channel.id).map((r) => <CommandReceipt key={r.id} {...r} say={setSaid} dismiss={() => setReceipts((rows) => rows.filter((x) => x.id !== r.id))} />)}
            <Profiler id="composer" onRender={rendered}>
              <Composer
                channelId={channel.id}
                placeholder={adminHere && !isThread ? 'Ask your admin agent' : `Message ${dm ? `@${title}` : isThread ? (isPhone() ? threadQuote(title) : `"${title}"`) : `#${channel.name ?? ''}`}`}
                commands={store.commandsFor(channel.id)}
                channels={state.channels.filter((c) => c.type === 0 && (c.guild_id ?? state.guild.id) === (channel.guild_id ?? state.guild.id) && can(P.VIEW_CHANNEL, c)).map((c) => ({ id: c.id, name: c.name ?? '' }))}
                replyTo={replyTo}
                replyPing={replyPing}
                onReplyPing={setReplyPing}
                onCancelReply={() => setReplyTo(null)}
                onResult={commandResult}
                onError={setToast}
              />
            </Profiler>
          </div>
        )}
      </div>
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </section>
    </ReplyPickerContext.Provider>
    </ModelChangeContext.Provider>
  )
}
