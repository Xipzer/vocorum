// The message pane: header, messages (grouped like Discord, tool lines folded
// into steps) and the footer, which is the whole input area.

import { Aloud, chosenWords, say, spokenMessage, useRunAloud } from './aloud.ts'
import { developerMode, idItems } from './developer.ts'
import { begin, goesOn, motionAt, reducedMotion, type Pace } from './motion.ts'
import { chatStack } from './chat-stack.ts'
import { copyText } from './clipboard.tsx'
import { copyItem, copyMessage, drawnWords, quoteOf, selectionMenu, TextRow } from './copy-menu.tsx'
import { createContext, Fragment, memo, Profiler, useContext, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { attended, idling, LONG_AWAY_MS, onAttended } from './attended.ts'
import { api, ApiError, type Channel, type Component, type HubState, type InteractionResult, type Message } from './api.ts'
import { hasAsked } from './dashboard-tabs.ts'
import { Avatar, DmAvatar, DmPresence } from './Avatar.tsx'
import { BotTag } from './BotTag.tsx'
import { wasTitle } from './thread-names.ts'
import { profileSheet, userMenu } from './Profile.tsx'
import { authorColor } from './scope.ts'
import { recentEmoji, rememberEmoji } from './emoji-own.ts'
import { EmojiPicker } from './parts.ts'
import { relayed, withoutLabel, type Part, type Relayed } from './relayed.ts'
import { AgentName } from './AgentName.tsx'
import { atWork, friendAgent, FriendJobTold, forgetCards, FriendWriter, Standing, staysCard } from './friends/FriendLine.tsx'
import { ReactionTip, reactionsSheet, type ReactionSummary } from './Reactions.tsx'
import { AnswerScope, Components, NoAnswerScope, unshown, type Interact } from './components.tsx'
import { clickedLabel } from './chosen.ts'
import { canStartThread, CreateThreadDialog, ForwardDialog } from './MessageDialogs.tsx'
import { NotShared } from './guests/NotShared.tsx'
import { ReelOf, type ChatReel } from './Reel.tsx'
import { Attachments, Embeds, Forwarded, onlyEmbedLink, PollCard, stamp, Stickers, WorkspaceCard, type ToDraw } from './Media.tsx'
import { jobMessage } from './JobCard.tsx'
import { live, useJobFor, useJobs, useReadJobs } from './jobs.ts'
import { Composer, SUPPRESS_NOTIFICATIONS } from './Composer.tsx'
import { RunLine } from './run-line.ts'
import { sampledEnds } from './run-clock.ts'
import { toldSession } from './kept-fleet.ts'
import { isOffer } from '../../src/offer.ts'
import type { Ends } from '../../src/ends.ts'
import { isMark, runEnd, type Says } from './line-state.ts'
import { eachSecond } from './seconds.ts'
import { useTimes } from './day-turn.ts'
import { whileChatShows } from './pane-rest.ts'
import { duration } from '../../src/duration.ts'
import { shownState, useInBackground } from './background.ts'
import { LinePart, useFades, useLineMotion, useLineState } from './LineParts.tsx'
import { cardFiles } from './card-files.ts'
import { cameUp, goingUp, sentPicture, upSince } from './sent-files.ts'
import { shownFileName } from './spoiler-file.ts'
import { cancelSend, retryFile, useGoingUp, useSendingFiles } from './uploads.ts'
import { Said, StateDot } from './Unheard.tsx'
import { unheardWords } from './unheard.ts'
import { useAgentBusy, useWork, type Work } from './working.ts'
import { tryWords } from '../../src/run-words.ts'
import { RUN_FOOTER } from '../../src/thread-model.ts'
import { AddedState, AsleepPart, BackgroundWords, QueueTag, ROW_PLACE, SendStrip, useSendAgain, useSentAgain, useSleep } from './SendWay.tsx'
import { keepsHead, queueEditKey, queueEditLive, startsQueued, useThreadQueue } from './queue.ts'
import { useBare } from './bare.ts'
import { deliveryOf, threadTakesDelivery } from './busy-contract.ts'
import { isWords, SpokenWords, standsIn, withWords } from './spoken-words.tsx'
import { AgentWords, ChatCommands, CommandName, Markdown, PlainWords, StepTitle, isRunFooter, toolKind, useLinkPress, type MarkdownContext } from './markdown.tsx'
import { useThreadAge } from './message-age.ts'
import { snowflakeTime } from './thread-list.ts'
import { Told, While } from './told.tsx'
import { isVoiceNote, recordingOf, recoverLevels } from './recording.ts'
import { AnswersAway } from './AnswersAway.tsx'
import { awayAround, awayLine, useComputer } from './computer-away.ts'
import { isModelReceipt, ModelChangeContext, modelReceipt, switchedLine, type ModelChange } from './ModelBadge.tsx'
import { parentName, useGuest } from './guests/frames.ts'
import { StillMessage } from './StillMessage.tsx'
import { agentName, authorName, byId, dmName, dmUser, firstPageIn, givenBack as historyGiven, grantGuard, isDm, KEEP_AT_BOTTOM, machineName, machineOf, mentionsUser, nameOfUser, pageKnown, rolesHere, sameWriter, snowflakeGt, stillToCome, store, THREAD_TYPES, writerMachine, writerThread, ScopeChannel, useAccessScope, useAwayMachine, useConfirmed, useLast, useDmPreview, useLastWriter, useMachineName, useMessageCount, useSession, useStore, useTyping, usePresences, reaches, userById, type ChannelMessages, type Gap, mentionTotal, useOwnNames } from './store.ts'
import { ChannelsButton } from './ChannelsButton.tsx'
import { ChannelStart } from './ChannelStart.tsx'
import { ChannelTopic } from './ChannelTopic.tsx'
import { usePinNews, usePins } from './pin-news.ts'
import { LockedBanner } from './LockedBanner.tsx'
import { CountBadge } from './CountBadge.tsx'
import { Icon, type IconName } from './icons.tsx'
import { SendMark } from './SendMark.tsx'
import { voiceJustSent } from './voice-outbox.ts'
import { TalkButton } from './Talk.tsx'
import { CallButton, CallStage } from './friends/DmCall.tsx'
import { lasted, missed } from './friends/call-words.ts'
import { editDraft, editIds, notReacted, reactionDrafts, sameEdit, waitsBehind, type EditProposal, type ReactionChange } from './outbox.ts'
import { currentInput, writer } from './input-owner.ts'
import { speaksTo } from '../../src/own-words.ts'
import { displayText } from '../../src/hidden-words.ts'
import { hideSpoilers } from '../../src/spoiler-text.ts'
import { channelIcon } from './perms.ts'
import { useInboxAlerts } from './inbox-alerts.ts'
import { dropUnsavedName, editUnsavedName, nameHeader, nameOffered, offeredName, renamer, renameThread, saveName, unsavedName } from './RenameThread.tsx'
import { customName, customTag, E, Emoji, emojify, serverEmoji } from './emoji.tsx'
import { carried, clock, dayLine, displayName, fullStamp, headDay, headTime, lineOf, lineText, messageWords, nearDay, numberText, pageStep, plain, relative, summary, together, topicText, wallHue, motion, writtenOn } from './text.ts'
import { paneOf, roomIn } from './scroller.ts'
import { footGrows } from './foot-grows.ts'
import { moveStep } from './first-picture.ts'
import { ReadWatch } from './read-moved.ts'
import { RowsGo } from './rows-go.ts'
import { useSlides } from './slides.ts'
import { bringIntoView, Following, fromEnd, isEnd, NEAR, wheelOn } from './follow.ts'
import { useLateRows } from './late-rows.ts'
import { useHeldRows } from './held-rows.ts'
import { CollapseHere } from './CollapseHere.tsx'
import { followTouch, SLOP } from './gesture.ts'
import { replyIn, setReply, useReply } from './reply.ts'
import { Reveal } from './reveal.ts'
import { TO_TOP } from './status-tap.ts'
import { shareOrigin } from './native.ts'
import { remindSaid, remindSheet, remindTime } from './remind.ts'
import { levelSheet, modelSheet } from './ModelMenus.tsx'
import { switchesDirect } from './models.ts'
import { JustBefore, oldestNeeded, useMessageHistory } from './useMessageHistory.ts'
import { useMessageToolbar, useShiftHeld } from './useMessageToolbar.ts'
import { useWhenDrawn } from './useWhenDrawn.ts'
import { deleteAfterUndo, showInlineUndo, undoDelete, useDeleteState } from './deferred-delete.ts'
import { deleteWords, LineRow, MessageRow, Picking, SelectionDock, useMessageSelection } from './MessageSelection.tsx'
import { PermissionCard } from './Permission.tsx'
import { parsePermission } from '../../src/permission-ask.ts'
import { memberRows, RequestCard } from './Panels.tsx'
import type { HubRequest } from './api.ts'
import { haptic } from './haptics.ts'
import { Led } from './Led.tsx'
import { cutTo } from '../../src/signs.ts'

const NO_REQUESTS: HubRequest[] = []
import { NoticeSlot } from './notices.tsx'
import { ReadersMark } from './guests/ReadersMark.tsx'
import { shareAction } from './guests/share-action.ts'
import { bellSheet, effective, threadActions } from './notify.ts'
import { giveAction } from './give-to-agent.tsx'
import { passAction, PassRows } from './passes.tsx'
import { HoldsLayers, below, belowInChat, beside, nameMenu, Sheet, sessionActions, usePress, type SheetAction, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { can, canEdit, canSend, isHubOwner, P, permissionsIn } from './perms.ts'
import { noMessageBox } from './takes-message.ts'
import { friendIn } from './friends/connect.ts'
import { ConnectAgain, NotDelivered } from './friends/Connect.tsx'
import { FriendJobCard } from './friends/FriendAgents.tsx'
import { typedCommands } from './SlashCommand.tsx'
import { agentActions } from './agent-actions.tsx'
import { stopAction } from './run-actions.tsx'
import { hasAgent } from './AgentCards.tsx'
import { awaitsAnswer, nobodyHere } from './nobody-here.ts'
import { useHasDraft } from './draft.ts'
import { swipeToReply } from './swipe-reply.ts'
import { drawn, handling, landed, listen, mark, ownScroll, rendered, timed } from './perf.ts'
import { chatDrawn, chatGone } from './chat-open.ts'
import { keptPage, keptWhole } from './message-cache.ts'
import { sentAt, writtenAt } from './per-message.ts'
import { isToolOnly, stepEntries, stepText, thoughtStep, wholeSteps, type StepEntry, type ThoughtStep } from './steps.ts'
import { useToldSteps } from './told-steps.ts'
import { keepReasoning, keptReasoning, useLiveFact, useLiveRun, useShown } from './live-run.ts'
import { errorText, isFailure, isRetryOnly, planCause, resumeParts, rowMore, triesOver, tryingSince, unheard, waitLine, waitOver, wentOn } from './resume.ts'
import { VoiceNoteRow } from './VoiceNotesHere.tsx'
import { LoginContext, useAskedLogin } from './login.tsx'
import { PlanRow, ResumeRow, Retries, SettledWait } from './Resume.tsx'
import { dragKeyboardDown, isDesktop, isPhone, isTablet, PHONE, useMediaQuery } from './viewport.ts'
import { agentless, noAgentYet, NobodyAnswers, nobodyAnswers, useComing } from './ConnectComputer.tsx'
import { focusBox, typeIntoBox, usePane } from './message-box.ts'
import { useNoAgent } from './NoAgentHere.tsx'
import { goTo, layerOpen, useLayer, useLayerOpen } from './layers.ts'
import { travellingList } from './scroll-anchor.ts'
import { barCount, barHeight, BAR, phoneBarCount, phoneBarHeight, phoneBars, PITCH, SPEEDS, voiceClock, waveBars, waveformBytes } from './waveform.ts'
import { letGo } from './let-go.ts'
import { closeNote, noteIsIn, pausedNote, playingNote, VoiceMini } from './VoiceMini.tsx'
import { rowKey } from './row-key.ts'
import { EditBox } from './EditBox.tsx'
import type { Drawn } from './ImageEditor.tsx'
import { SecretAskCard } from './SecretAsk.tsx'
import { heldSpans, SecretGuard, type SecretSpan } from './SecretGuard.tsx'
import { unsentActions, useHeldCount, type UnsentActions } from './unsent.ts'
import { useWorkspaceWaiting } from './workspace-items.ts'
import { waitsTurn } from './turns.ts'
import { notHere } from './NotHere.tsx'
import { onBack, useAwaySaid, useFailed, orNotDone, useHubRestarting, useHubGone } from './hub-away.ts'
import { because, failureText } from './failure.ts'
import { pressControl } from './press.ts'
import { PressesWaiting } from './Waits.tsx'
import { hubAway, isCalledOff } from './writes.ts'
import { outputActions, pinItem } from './favourite-rows.tsx'
import { W } from './menu-words.ts'
import { focusHome, liveRows } from './live-rows.ts'
import { raises, ringed } from './last-input.ts'
import { Found, FOLDED, useFold } from './found.ts'
import { beforeMove } from './fresh.ts'
import { isMoment, momentOf, nearestTo } from './moment.ts'
import { ReadingPlace } from './reading-place.ts'
import { byWords, foldsIn, foldTheirs, unfold, unfolded, unfolding } from './unfold.ts'
import { comesFromQueue, listOpened, useNeedsLight, useStepArrives } from './arrivals.ts'
import { elsewhereRow } from './elsewhere.tsx'
import { reasonFor } from './ErrorNote.tsx'
import { ErrorRow } from './ErrorRow.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { Fetching, LoadingRows, Unread, useWait, type OutlineRow } from './LoadingRows.tsx'
import { Failsafe } from './Failsafe.tsx'
import { WaitLine, WaitsLink } from './WaitRing.tsx'
import { pressable } from './pressable.ts'
import { MessagePlace } from './video-copy.ts'
import { useOwnSound, useSoundWaits } from './sound-waits.ts'
import { isMac, keyOf, modOf } from './shortcut-keys.ts'
import { fits } from './window-fits.ts'
import { directionOf, inSentence, sideBySide } from './direction.ts'
import { hubNow } from './hub-clock.ts'
import { useElsewhere } from './inbox-count.ts'

// Up arrow in an empty composer edits your last message: each shown message registers here.
const editors = new Map<string, () => void>()
/** Opens the editor of a message that is drawn. */
export const editMessage = (id: string) => editors.get(id)?.()
/** Takes the message out of the box that is edited there (a phone): one at a time. What was typed is kept, and offered again. */
let leaveBox: (() => void) | null = null
/** Its words can be changed; files that came without any can be given some, as on Discord. A voice note's sound cannot. */
const editsWords = (m: Message) => Boolean(m.content || (m.attachments?.length && !isVoiceNote(m)))

const IS_COMPONENTS_V2 = 1 << 15
const SUPPRESS_EMBEDS = 1 << 2
// A forward is a copy: its buttons and menus show, but answer nothing.
const NO_INTERACT: Interact = async () => false
const LOADING = 1 << 7
// A message that turned into another as a whole (the answer in place of its "thinking", a menu, buttons that were answered), not
// one whose words are being written on.
const turned = (was: Message, now: Message) => Boolean((was.flags ?? 0) & LOADING && !((now.flags ?? 0) & LOADING)) || (was.components !== now.components && JSON.stringify(was.components ?? []) !== JSON.stringify(now.components ?? []))
/** What his own press or command brought, within the minute: no news to him. */
const calledBy = (m: Message, me: string) => {
  const by = m.interaction_metadata ?? m.interaction
  return by?.user?.id === me && new Date(snowflakeDate(m.id)).getTime() - new Date(snowflakeDate(by.id)).getTime() < 60_000
}
// Discord gives up on a deferred reply when its interaction token expires.
const DEFER_TTL_MS = 15 * 60_000
const NO_IDS: ReadonlySet<string> = new Set()
// The interactions whose reply opens its own picker: a command run by a control standing in for it.
type ReplyPicker = { opens: (interactionId: string) => boolean; opened: (interactionId: string) => void }
const ReplyPickerContext = createContext<ReplyPicker>({ opens: () => false, opened: () => {} })
// The pill's full width, as .voice-message's (07-buttons-containers.css).
const PILL_WIDTH = 421

// Discord's voice message, in its pill: a round play button in the accent, bars from the waveform
// for the width there is, filling as it plays (read each frame, not on the media clock's
// quarter-second ticks), a click or drag on them to seek, the time left once started, the speed
// and the volume (a click mutes it).
function VoiceMark({ message }: { message: Message }) {
  const [sent, setSent] = useState(() => voiceJustSent(message.id))
  useEffect(() => {
    if (!sent) return
    const timer = window.setTimeout(() => setSent(false), 650)
    return () => clearTimeout(timer)
  }, [sent])
  const waits = useWaits(message)
  const sending = message.local && !waits && message.local_failed === undefined
  return sending || sent ? <SendMark size={16} done={sent} /> : <Icon name="mic" size={16} />
}

function VoiceMessage({ url, duration, waveform, originalSize, channelId, messageId, sender }: { url: string; duration?: number; waveform?: string; originalSize?: number; channelId: string; messageId: string; sender: string }) {
  const audio = useRef<HTMLAudioElement>(null)
  const wave = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  // A note that would not load while the hub was away is offered again once it is back.
  const [failed, setFailed] = useFailed()
  const waits = useSoundWaits(audio, playing), own = useOwnSound(url, audio), gone = useHubGone()
  // Pressed with no hub in reach: it is there to be pressed again, and says why it does not play.
  const [notHereYet, setNotHereYet] = useFailed()
  useEffect(() => { if (own.kept) setNotHereYet(false) }, [own.kept])
  useEffect(() => (notHereYet ? () => audio.current?.load() : undefined), [notHereYet])
  // A note that fails while it starts has had its play event and never gets a pause: it is not playing.
  const fail = () => {
    if (own.lose()) return
    setPlaying(false)
    if (gone) {
      if (audio.current) closeNote(audio.current)
      setNotHereYet(true)
    } else setFailed(true)
  }
  const toggle = () => {
    const el = audio.current
    if (!el) return
    if (!el.paused) return el.pause()
    void el.play().catch(error => {
      // Switching notes or closing the dock can interrupt a pending play().
      // The recording is still available for a later tap.
      // A browser may require a fresh gesture. Keep Play available, just as
      // in the mini player; a refused gesture says nothing about the file.
      if (audio.current === el && error?.name !== 'AbortError' && error?.name !== 'NotAllowedError') fail()
    })
  }
  const [count, setCount] = useState(0)
  const pill = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(0)
  useLayoutEffect(() => {
    const el = audio.current
    if (!el) return
    // Development runs this twice on one player.
    if (url && !el.hasAttribute('src')) el.src = url
    return () => { closeNote(el); letGo(el) }
  }, [failed])
  useLayoutEffect(() => { if (audio.current) noteIsIn(audio.current, messageId) }, [messageId])
  // The file's length once the browser knows it: a row's stated length can be an estimate that is
  // wrong. But a file that agrees with the stated length to within the clock's second keeps the
  // stated one (duration_secs, as Discord and the one-line preview show it): a converted file
  // measures a little longer or shorter than its recording, and the clock rounds up, so reading the
  // file there made a note's length change as the hub's copy took its row's place (0:02, 0:03).
  const [measured, setMeasured] = useState(0)
  const length = measured && !(duration && Math.abs(measured - duration) < 1) ? measured : duration || measured || 0
  const readLength = (e: React.SyntheticEvent<HTMLAudioElement>) => {
    const seconds = e.currentTarget.duration
    setMeasured(Number.isFinite(seconds) && seconds > 0 ? seconds : 0)
  }
  const [speed, setSpeed] = useState(0)
  const [muted, setMuted] = useState(false)
  const supplied = useMemo(() => waveformBytes(waveform), [waveform])
  const [listened, setListened] = useState(false)
  const [recovered, setRecovered] = useState<number[]>([])
  const bytes = supplied.length ? supplied : recovered
  // On a phone, Discord's compact pill: a few bars a second of the note, the pill as long as they are.
  const phone = useMediaQuery(PHONE)
  const shown = phone ? phoneBarCount(length, count) : count
  // Fewer bars than fit: the pill shrinks to them. A long note fills the row's width as before.
  const compact = phone && shown < count
  const bars = useMemo(() => bytes.length ? (phone ? phoneBars : waveBars)(bytes, shown) : [], [bytes, shown, phone])
  useEffect(() => {
    if (!originalSize || !listened || failed || bytes.length) return
    const controller = new AbortController()
    void recoverLevels(url, originalSize, length, controller.signal).then(levels => {
      if (levels && !controller.signal.aborted) setRecovered(levels)
    }).catch(() => { /* A seek rail still works when level analysis is unavailable. */ })
    return () => controller.abort()
  }, [url, originalSize, listened, failed, bytes.length, length])
  useLayoutEffect(() => {
    const el = wave.current
    const box = pill.current
    if (!el || !box) return
    // What fits: the bars' own width, or on a phone, where the pill is only as long as its bars,
    // the room the row gives a full pill less the rest of the pill.
    const room = (row: HTMLElement) => {
      const s = getComputedStyle(row)
      return row.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
    }
    const fit = () => setCount(barCount(phone && box.parentElement
      ? Math.min(PILL_WIDTH, room(box.parentElement)) - (box.getBoundingClientRect().width - el.getBoundingClientRect().width)
      : el.clientWidth))
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(el)
    watch.observe(box)
    if (phone && box.parentElement) watch.observe(box.parentElement)
    return () => watch.disconnect()
  }, [failed, phone])
  const total = length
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
  if (failed) return <span className="voice-unavailable" role="status">Recording unavailable</span>
  return (<>
    <div ref={pill} className={`voice-message${compact ? ' compact' : ''}`}>
      {/* A note sent a moment ago has no recording here yet (voice-outbox.ts showSending): it plays once it has. */}
      <button className="voice-play" disabled={!url} onClick={toggle} aria-label={playing ? 'Pause voice note' : 'Play voice note'} aria-busy={waits || undefined}>
        {waits ? <SendMark size={18} done={false} /> : <Icon name={playing ? 'pause' : 'play'} size={16} />}
      </button>
      <div
        ref={wave}
        className="voice-wave"
        style={compact ? { width: shown * PITCH - (PITCH - BAR) } : undefined}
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
        {!bars.length && <i className="voice-track" aria-hidden="true"><i style={{ width: `${progress * 100}%` }} /></i>}
        {bars.map((value, index) => (
          <span key={index} className={(index + 0.5) / bars.length <= progress ? 'played' : ''} style={{ height: phone ? phoneBarHeight(value) : barHeight(value) }} />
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
        src={own.src || undefined}
        muted={muted}
        // WebKit forgets a mute pressed before the first play as it loads the sound.
        onVolumeChange={(e) => { if (e.currentTarget.muted !== muted) e.currentTarget.muted = muted }}
        onError={fail}
        preload="none"
        onPlaying={() => { setListened(true); own.heard() }}
        onLoadedMetadata={readLength}
        onDurationChange={readLength}
        onPlay={(e) => {
          if (e.currentTarget.paused) return
          playingNote(e.currentTarget, channelId, messageId, sender)
          e.currentTarget.playbackRate = SPEEDS[speed]!
          setPlaying(true)
        }}
        onPause={(e) => {
          if (!e.currentTarget.paused) return
          pausedNote(e.currentTarget)
          setPlaying(false)
          setAt(e.currentTarget.currentTime)
        }}
        onSeeked={(e) => setAt(e.currentTarget.currentTime)}
        onEnded={(e) => {
          // A queued end event may arrive after the next play or seek.
          if (!e.currentTarget.ended) return
          closeNote(e.currentTarget)
          setPlaying(false)
          e.currentTarget.currentTime = 0
          setAt(0)
        }}
      />
    </div>
    {notHereYet && <span className="voice-unavailable" role="status">{notHere('This voice note is')}</span>}
  </>)
}
/** The player of a row's note, while he has access to its chat (ScopeChannel). The captured waveform and its audio retire
 *  together, even if the next row reuses the file (`of`). Few rows have one, so the row itself does not ask. */
function NotePlayer({ of, ...note }: { of: string } & React.ComponentProps<typeof VoiceMessage>) {
  const playback = useAccessScope()
  return playback !== null && <VoiceMessage key={JSON.stringify([playback, of])} {...note} />
}

// A bot message still waiting on the owner: live buttons or selects, or a mention of them.
function hasOpenComponents(components: Component[] | undefined): boolean {
  return (components ?? []).filter((c) => !isOffer(c)).some((c) => ((c.type === 2 && c['style'] !== 5) || (c.type >= 3 && c.type <= 8 && c.type !== 4)) ? !c['disabled'] : hasOpenComponents(c['components']) || (c['accessory'] ? hasOpenComponents([c['accessory']]) : false))
}

type RenderMessage = (m: Message, compact: boolean) => ReactNode

// What stands above the oldest message while older history loads, swapped for the real ones in place
// (useMessageHistory holds the view).
const EARLIER: OutlineRow[] = [
  { name: 96, lines: [208, 150] },
  { name: 80, lines: [159, 'block', 193, 214, 135] },
  { name: 112, lines: [180] },
  { name: 72, lines: [210, 160, 135] },
]
// Where a reader who had scrolled up left each chat: the first message at the top of the
// view, and how far below the top it was. A reader at the newest message comes back there.
type ReadingRow = { id: string; y: number }
// readAll: he had read all there was up to `last`, and stood by it. That is no place of his: he goes on from what he
// read last, unless Back brings him to the chat as he left it.
// from: the message he left it by, with a press on a link in it or the like: Back brings him to that one, also with something
// new under it. open: the lines of other agents' messages he had open.
type LeftPlace = { rows: ReadingRow[]; readAll: boolean; last: string | undefined; from?: ReadingRow; open: string[] }
const places = new Map<string, LeftPlace>()
// They outlive the page where it ends for a newer build (fresh.ts): read once, by the first chat of the next one.
const PLACES = 'chat-places'
const keepPlaces = () => sessionStorage.setItem(PLACES, JSON.stringify({ of: writer(), at: [...places] }))
let looked = false
function keptPlaces() {
  looked = true
  try {
    const kept = JSON.parse(sessionStorage.getItem(PLACES) ?? 'null') as { of: string; at: Array<[string, LeftPlace]> } | null
    sessionStorage.removeItem(PLACES)
    if (kept && kept.of === writer()) for (const [id, at] of kept.at) places.set(id, at)
  } catch { /* the chats open at their newest */ }
}
const placeIn = (id: string) => {
  if (!looked) keptPlaces()
  const left = places.get(id)
  return left && (!left.readAll || (chatStack.returned() === id && (left.from || left.last === store.last(id)))) ? left : undefined
}
const BOUND_MS = 4000
/** Whether the message may be one the chat has not loaded: older than what is here, or in one of its holes. */
const beyond = (page: ChannelMessages, id: string) => Boolean(page.hasMore && page.list.length && snowflakeGt(page.list[0]!.id, id)) ||
  Boolean(page.gaps?.some((g) => snowflakeGt(id, g.after) && snowflakeGt(g.before, id)))
store.onViewerChange(() => places.clear())

// Where a page of the chat could not be read.
const PageFailed = ({ what, retry }: { what: string; retry: () => void }) => <div className="history-edge"><NotLoaded line retry={retry}>{what}</NotLoaded></div>
const HistorySkeleton = ({ label = 'Loading earlier messages', what = 'Earlier messages are' }: { label?: string; what?: string }) => <LoadingRows className="history-skeleton" rows={EARLIER} label={label} what={what} />
// The outlines of a chat of which nothing has come.
function FirstOutlines() {
  useBare()
  return <HistorySkeleton label="Loading messages" what="This chat is" />
}
// The same, of messages between or above those he reads.
const HistoryRoom = ({ page, label }: { page: string; label?: string }) => <div ref={useWait<HTMLDivElement>(page)}><HistorySkeleton label={label} /></div>
// The newest run of steps at the bottom of a chat whose agent is still working keeps its
// latest step outside the fold, so the owner sees what is happening now. It folds in when
// the agent writes text (a checkpoint) or stops working.
// Step lines in order: tool lines as Kimaki wrote them, each thought as its own row with
// a bulb, its time and its headline. `live` is the thread whose agent is working, for the
// reasoning a live thought streams.
function StepRows({ lines, ctx, live = '' }: { lines: StepEntry[]; ctx: MarkdownContext; live?: string }) {
  const rows: ReactNode[] = []
  let run: string[] = []
  const flush = () => {
    if (run.length) rows.push(<Markdown key={rows.length} text={run.join('\n')} ctx={ctx} />)
    run = []
  }
  for (const { line, id, text } of lines) {
    const thought = thoughtStep(line)
    if (!thought) {
      run.push(line)
      continue
    }
    flush()
    rows.push(thought.live && live ? <LiveThought key={rows.length} thought={thought} id={id} threadId={live} /> : <ThoughtRow key={rows.length} thought={thought} id={id} told={text} />)
  }
  flush()
  return <>{rows}</>
}

function ThoughtLine({ thought, children }: { thought: ThoughtStep; children?: ReactNode }) {
  const time = thought.seconds === null ? '' : duration(thought.seconds * 1000)
  return (
    <div className={`subtext step-line step-thought${thought.live ? ' live' : ''}`} onClick={byWords}>
      <span className="step-glyph"><Icon name="bulb" size={14} />{' '}</span>
      {time && <><span className="step-tool">{time}</span>{' '}</>}
      <em dir={directionOf(thought.headline)}>{thought.headline || (thought.live ? 'Thinking' : 'Thought')}</em>
      {children}
    </div>
  )
}

// A voice note's words, folded under it while they are long.
const HEARD_WHOLE = 600
function VoiceWords({ words, files = 0 }: { words: string; files?: number }) {
  const found = useContext(Found)
  const details = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => { if (found !== undefined) details.current!.open = true }, [found])
  return (
    <details ref={details} className="voice-words">
      <summary className="steps" onClick={foldTheirs}><Icon name="chevron" size={14} />Transcript</summary>
      <div className="unfolds"><div className="voice-transcript" dir={directionOf(words)}><SpokenWords text={words} files={files} /></div></div>
    </details>
  )
}

const StepToggle = ({ shown, label, onClick }: { shown: boolean; label: string; onClick: () => void }) => (
  <button type="button" className="step-toggle" aria-expanded={shown} onClick={(e) => unfold(e.currentTarget.closest<HTMLElement>('.step-line')!, onClick)}>{shown ? 'Hide' : label}</button>
)

// A finished thought: its reasoning, if its machine told it or this page saw it streamed, opens again from its row.
function ThoughtRow({ thought, id, told }: { thought: ThoughtStep; id: string; told?: string }) {
  const [shown, setShown] = useState(false)
  const text = thought.live ? null : (told ?? keptReasoning(id))
  return (
    <>
      <ThoughtLine thought={thought}>{text && <StepToggle shown={shown} label="Show reasoning" onClick={() => setShown(!shown)} />}</ThoughtLine>
      {text && shown && <div className="unfolds"><LiveText text={text} className="step-text step-reasoning" /></div>}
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
      {text && shown && <div className="unfolds"><LiveText text={text} live className="step-text step-reasoning" /></div>}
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
  const box = useRef<HTMLDivElement>(null), lines = useRef<HTMLDivElement>(null)
  const [follow] = useState(() => new Following())
  const [reveal] = useState(() => new Reveal())
  const goes = useRef<{ run: Animation; from: number } | null>(null)
  useEffect(() => () => reveal.end(), [reveal])
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    if (live) reveal.grew(el)
    // While it grows it is as tall as its text at once, and the chat goes there as for anything that comes in it.
    const was = el.scrollTop
    follow.keep(el)
    // At its full height the lines go up by the new one, and with it by what is left of the last one's way.
    // (One move, not one added to another by `composite`: such a one only the page can draw, and it stands while that is busy.)
    const up = el.scrollTop - was, all = lines.current!
    if (!live || up <= 0) return
    const { ms, ease } = motionAt(el, '--move', '--ease-out')
    if (!ms) return
    const { current } = goes, { way, duration, easing, began } = (current && goesOn(current.run, current.from, up, ms)) ?? { way: up, duration: ms, easing: ease, began: null }
    current?.run.cancel()
    const run = all.animate([{ transform: `translateY(${way}px)` }, { transform: 'none' }], { duration, easing })
    begin([run], began)
    goes.current = { run, from: way }
  }, [text, follow, live, reveal])
  return (
    <div ref={box} className={`${className}${live ? ' live' : ''}`} tabIndex={0}
      onWheel={handling('wheel', e => { if (!e.ctrlKey && e.deltaY) follow.nudge(e.deltaY < 0 || 'down') })}
      onScroll={handling('scroll', e => { follow.scrolled(e.currentTarget) })}
    ><div className="step-lines"><div ref={lines}>{className.includes('step-reasoning') ? prose(text) : text}</div></div></div>
  )
}

// The agent's tools as they run, from its live feed: each with its title and, folded unless
// this device chose otherwise, its progress so far. They give way to the step lines when the run ends.
function LiveTools({ threadId, ctx, listed }: { threadId: string; ctx: MarkdownContext; listed?: boolean }) {
  drawn('live-tools')
  const tools = useLiveRun(threadId)?.tools.filter((t) => t.status === 'running') ?? []
  const [shown, show] = useShown('progress')
  const box = useRef<HTMLDivElement>(null), newest = tools.at(-1)
  useStepArrives(box, newest && toolStep(newest), listed)
  if (!tools.length) return null
  return (
    <div ref={box}>
      {tools.map((t) => (
        <div key={t.id} className="live-tool markdown">
          <div className={`subtext step-line tool-${toolKind(t.name)}`} onClick={byWords}>
            <span className="step-glyph">┣ </span>
            <span className="step-tool">{t.name}</span>{t.title && <StepTitle tool={t.name} text={t.title} ctx={ctx} live />}
            {t.progress && <StepToggle shown={shown} label="Show progress" onClick={() => show(!shown)} />}
          </div>
          {t.progress && shown && <div className="unfolds"><LiveText text={t.progress} live className="step-text step-progress" /></div>}
        </div>
      ))}
    </div>
  )
}

// A running tool as its step line will name it.
const toolStep = (t: { name: string; title?: string | null }) => plain(t.title ? `${t.name} ${t.title}` : t.name)

// The live part under the newest steps: the latest step line, unless the feed shows the same
// tool running, then the feed's running tools. `listed`: the steps before it stand open above it, and the chat goes up by each.
function LiveSteps({ entry, ctx, threadId, listed }: { entry: StepEntry; ctx: MarkdownContext; threadId: string; listed?: boolean }) {
  const text = stepText(entry.line)
  const shadowed = useLiveFact(threadId, (run) => !thoughtStep(entry.line) && Boolean(run?.tools.some((t) => t.status === 'running' && toolStep(t) === text)))
  const box = useRef<HTMLDivElement>(null)
  // A thought's line changes as it is had; it is still the same step.
  useStepArrives(box, thoughtStep(entry.line) ? entry.id : text, listed)
  return (
    <TextRow says={drawnWords} ref={box} className="steps-live" data-card="">
      {!shadowed && <StepRows lines={[entry]} ctx={ctx} live={threadId} />}
      <LiveTools threadId={threadId} ctx={ctx} listed={listed} />
    </TextRow>
  )
}

// `head`: the steps start their author's group, so they carry its head, as the first post does on Discord.
// Memoised, and given nothing that changes with the chat around it: a long agent thread holds
// dozens of these, and each was drawn again for every hub event (14,000 times in 20 minutes in
// a window left on one). `render` draws the rows only while messages are being picked.
const Steps = memo(function Steps({ messages, after, before, ctx: given, render, picked, tailOf = '', head: headed, botName, onSheet, channelId }: { messages: Message[]; after?: string; before?: string; ctx: MarkdownContext; render: RenderMessage; picked: Set<string> | null; tailOf?: string; head: boolean; botName: string | null; onSheet: (sheet: SheetSpec) => void; channelId: string }) {
  drawn('steps')
  const ctx = useOwnNames(given)
  const head = headed ? <MessageHead message={messages[0]!} botName={botName} onSheet={onSheet} channelId={channelId} color={store.data.state ? authorColor(store.data.state, store.channel(channelId), messages[0]!.author.id, writerMachine(messages[0]!.author, botName)) : undefined} /> : undefined
  const [open, setOpen] = useState(false)
  const holdsPick = messages.some((m) => picked?.has(m.id))
  // Working: the thread's one live state (working.ts).
  const working = useWork(tailOf).busy
  const told = useToldSteps(channelId, after, before, open && !working)
  const all = told ? wholeSteps(stepEntries(messages), told) : stepEntries(messages)
  // The newest stands under them, open or folded: they come out between their line and it.
  const live = working && !holdsPick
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
  const summary = thought ? thought.headline || (thought.live ? 'Thinking' : thought.seconds === null ? 'Thought' : `Thought for ${duration(thought.seconds * 1000)}`) : latest.replace(/^(shell|bash|write|edit|read|grep|glob|task|subagent|webfetch|websearch|thinking|todowrite|apply_patch)\s+/i, '') || latest.split(/\s+/).slice(0, 2).join(' ')
  return (
    <div className={head ? 'message' : 'message compact'}>
      {head}
      <button className={`steps${open || holdsPick ? ' open' : ''}`} disabled={holdsPick} onClick={(e) => unfold(e.currentTarget, () => setOpen(!open))} aria-expanded={open || holdsPick}>
        <Icon name="chevron" size={14} />
        <b>
          {lines.length} {lines.length === 1 ? 'step' : 'steps'}
        </b>
        <span className="what" dir="auto">{summary}</span>
      </button>
      {(open || holdsPick) && (picked ? messages.map((m) => render(m, true)) : (
        <div className="unfolds">
          <TextRow says={drawnWords} className={live ? 'steps-list goes-on' : 'steps-list'} data-card="">
            <StepRows lines={lines} ctx={ctx} live={working ? tailOf : ''} />
          </TextRow>
        </div>
      ))}
      {live && <LiveSteps entry={all.at(-1)!} ctx={ctx} threadId={tailOf} listed={open} />}
    </div>
  )
}, (a, b) => {
  // Grouping creates fresh arrays on every streamed edit. Compare the messages in
  // order, so editing the answer doesn't redraw every earlier tool group.
  return a.ctx === b.ctx && a.render === b.render && a.picked === b.picked && a.tailOf === b.tailOf &&
    a.head === b.head && a.botName === b.botName && a.onSheet === b.onSheet && a.channelId === b.channelId &&
    a.after === b.after && a.before === b.before &&
    a.messages.length === b.messages.length && a.messages.every((m, i) => m === b.messages[i])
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
      if (missed(message.call, store.data.state?.me.id)) return { icon: 'phone', text: <>You missed a call from {who}.</> }
      return { icon: 'phone', tone: end ? undefined : 'ok', text: end ? <>{who} started a call that lasted {lasted(message.timestamp, end)}.</> : <>{who} started a call.</> }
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
      const tier = message.type > 8 ? <> {inSentence(guildName)} has achieved <strong>Level {message.type - 8}!</strong></> : null
      return { icon: 'boost', tone: 'boost', text: <>{who} just boosted the server{times}!{tier}</> }
    }
    case 12:
      return { icon: 'join', text: <>{who} has added <strong dir="auto">{plain(message.content, ctx.userName, ctx.channelName)}</strong> to this channel. Its most important updates will show up here.</> }
    case 46: {
      const field = (key: string) => message.embeds[0]?.fields?.find((f) => f.name === key)?.value
      const question = field('poll_question_text')
      const victor = field('victor_answer_text')
      return { icon: 'poll', text: <>{who}'s poll <strong dir="auto">{question ?? ''}</strong> has closed.{victor ? <> <strong dir="auto">{victor}</strong> won.</> : null}</> }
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
// Resolve custom recents only while the menu is open, and only against this server's emoji.
function PhoneReactions({ channelId, draw }: { channelId: string; draw: (emoji: string) => ReactNode }) {
  const [recent] = useState(recentEmoji)
  const [allowed, setAllowed] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (!recent.some(e => customName(e))) return
    let active = true
    void serverEmoji(store.guildOf(channelId)).then(list => {
      if (active) setAllowed(new Set(list.map(customTag)))
    })
    return () => { active = false }
  }, [channelId, recent])
  const used = recent.filter(e => !customName(e) || allowed.has(e))
  return <>{[...new Set([...used, ...QUICK, '❤️', '🎉', '😂', '🔥'])].slice(0, isTablet() ? 7 : 6).map(draw)}</>
}
// The reaction a double tap on a message gives on a phone, as on Discord's iPhone app.
const DOUBLE_TAP_KEY = 'emoji:double-tap'
export const doubleTapEmoji = () => localStorage.getItem(DOUBLE_TAP_KEY) ?? QUICK[0]!
const setDoubleTap = (emoji: string) => localStorage.setItem(DOUBLE_TAP_KEY, emoji)

/** Whether this row of his waits for the hub: its sender says so, or the hub is away and the note at the top says so.
 *  Files on their way up say it on their own line (UploadState). */
const useWaits = (message: Message) => useAwaySaid(Boolean(message.local) && !goingUp(message)) || message.local_waiting === true

// A row of his own that the hub does not have, as Discord's: it stays in the chat. Waiting: the hub
// was not reached and it goes again by itself; a clock and "Waiting to send", calm. Failed: the hub
// refused it; one red mark says so. What can be done with it is its sender's to say (unsent.ts: Retry,
// Delete, and for a voice note Save audio): in the sheet the mark opens, which a tap on the row on a
// phone, a long press and a right click open too. A phone shows a failed row's mark alone, beside
// the message (the reason is in the sheet): a line of words with Retry and Delete wrapped and
// squeezed at that width. A computer also says why on one line that never wraps (the reason is
// cut short, the actions are whole). A refusal that stands however often it is tried has no Retry
// (its sender gives none), and says so. One for every kind of message and every width.
function unsentWords(message: Message, actions: UnsentActions) {
  const raw = message.local_failed && message.local_failed !== 'Message failed to send' ? message.local_failed : undefined
  const known = raw && /check the chat/i.test(raw) ? 'Not confirmed. Check the chat first.' : reasonFor(raw)
  return {
    title: message.local_failed === undefined ? 'Waiting to send' : actions.retry ? 'Message failed to send' : 'This message cannot be sent',
    known, raw,
    // One that can go again needs no more than a cause we know; one that never can says all there is to say.
    why: known ?? (actions.retry ? undefined : raw),
  }
}
// The hub does not have this row and it is not on its way: what can be done with it, or null.
const unsentOf = (message: Message, waits: boolean) => message.local && (message.local_failed !== undefined || waits) ? unsentActions(message) : null
/** What an unsent row offers, as a sheet: Retry where it can work, what its sender adds (Save audio), Copy Text, and Delete. */
function unsentSheet(message: Message, actions: UnsentActions, at?: SheetAt): SheetSpec {
  const { title, why } = unsentWords(message, actions)
  return { at, title, subtitle: why, groups: [[
    ...(actions.retry ? [{ label: 'Retry', icon: 'repeat' as const, run: actions.retry }] : []),
    ...(actions.more ?? []),
    ...copyItem(message),
  ], [{ label: 'Delete', icon: 'trash' as const, red: true, run: actions.discard }]] }
}
// As a rule an agent has it in a moment, and that it works says so.
const LATE_MS = 3000
// A committed message may still be waiting for the agent. Only an explicit
// refusal ends that wait without a receipt; resending could duplicate work.
function InboxState({ message }: { message: Message }) {
  const enabled = useStore(d => d.state?.features?.includes('delivery-state'))
  // One on its way says it from its first frame where the hub will: the line came with the hub's answer, a
  // tenth of a second later, and moved the chat a second time.
  const expected = useStore((d) => {
    if (!message.local) return undefined
    const session = toldSession(d, message.channel_id)
    return (session && threadTakesDelivery(d.state, session) ? session.machine : d.messages[message.channel_id]?.list.findLast((m) => m.inbox)?.inbox?.machine) || undefined
  })
  const behind = useBehind(message), machineName = useMachineName(), again = useSentAgain(message, message.inbox?.state === 'failed'), sendAgain = useSendAgain(message)
  const inbox = message.inbox ?? (expected && !behind ? { state: 'committed', machine: expected, reason: undefined } as const : undefined)
  // An agent that has answered it has received it: a voice note without a plan that listens is told of in that answer.
  const answered = useStore((d) => inbox?.state === 'failed' && Boolean(d.messages[message.channel_id]?.list.some((m) => m.author.bot && m.message_reference?.message_id === message.id)))
  if (!enabled || !inbox) return null
  const machine = inbox.machine ? machineName(inbox.machine) : 'the agent'
  if (inbox.state === 'failed' && !answered) return again ? <div className="send-waiting"><span>Sent again</span></div> : (
    <ErrorRow className="not-received" actions={sendAgain ? [{ label: 'Send again', run: sendAgain }] : []}>Not received by {machine}{inbox.reason ? `: ${inbox.reason}` : ''}</ErrorRow>
  )
  const received = inbox.state === 'accepted' || answered
  return (
    <div className="send-waiting">
      {!received && <Aloud after={LATE_MS}>{`Waiting for ${machine}`}</Aloud>}
      <SendMark done={received} />
      <span>{received ? 'Received by' : 'Waiting for'} {machine}{received && deliveryOf(message) === 'add' && <AddedState message={message} />}</span>
    </div>
  )
}

// Its bytes are said only for what takes a while.
const BIG_UPLOAD = 5 * 1_048_576
const sizes = (sent: number, all: number) => `${(sent / 1_048_576).toFixed(1)} of ${(all / 1_048_576).toFixed(1)} MB`

// A message whose files are still going up (uploads.ts), as Discord's: each file has its own ring, and under them
// one line exactly as wide as they are: how far, a bar, and Cancel, which puts it all back in the box. Under a narrow
// picture the bar goes below the words. Files that failed are the shared error: Retry sends them alone.
function useFilesWidth(failed: boolean) {
  const line = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = line.current, files = el?.parentElement?.querySelector(':scope .attachments')
    if (!el || !files) return
    const fit = () => el.style.setProperty('--files-w', `${Math.max(0, ...[...files.children].map((c) => (c as HTMLElement).offsetWidth))}px`)
    fit()
    const seen = new ResizeObserver(fit)
    for (const child of files.children) seen.observe(child)
    return () => seen.disconnect()
  }, [failed])
  return line
}
// The line of files that have just come up stays, its bar full, until the hub has the message; then it fades and the
// agent's receipt comes in where it was, or its space closes. Nothing of it snaps in or out. It is one line from the
// first to the last: another in its place has no height for a moment in WebKit, and a list near its end moved by that.
const LINE_OUT_MS = 200
/** By then a device that slept has noticed that its line to the hub is gone (api.ts, MOMENT_MS and LOOK_MS). */
const LINE_LOST_MS = 30_000
function UploadState({ message, goes, followed }: { message: Message; /** They still go up. */ goes: boolean; followed: boolean }) {
  const up = useSendingFiles(message), failed = Boolean(goes && up?.failed.length)
  const line = useFilesWidth(failed)
  const restarting = useHubRestarting()
  const receipts = useStore((d) => d.state?.features?.includes('delivery-state'))
  const total = message.attachments.length, files = total === 1 ? 'file' : 'files'
  // One time for a message, however often its row is drawn anew.
  const id = `line:${message.attachments[0]?.id}`
  if (!goes && !message.local) cameUp([id])
  const since = goes ? undefined : upSince(id), [over, setOver] = useState(false)
  const [delay] = useState(() => (since === undefined ? 0 : since - performance.now()))
  useEffect(() => {
    if (since === undefined) return
    // By its own word, not the clock's once more: a timer may come a moment early, and the line would stay for good.
    const timer = window.setTimeout(() => setOver(true), Math.max(0, since + LINE_OUT_MS - performance.now()))
    return () => window.clearTimeout(timer)
  }, [since])
  const behind = useBehind(message)
  if (!goes) {
    // Its files are up, and it waits for the message above it: BehindState says so in this line's place.
    if (behind || over || (since !== undefined && performance.now() >= since + LINE_OUT_MS)) return null
    return (
      <div ref={line} className={`send-waiting upload-state fitted${since === undefined ? '' : ` leaving${followed && receipts ? ' over' : ''}`}`} aria-hidden="true" style={{ '--since': `${Math.min(0, Math.round(delay))}ms` } as CSSProperties}>
        {null}
        <span className="upload-lines">
          <span className="upload-line-text num">Uploading {total > 1 ? `${total} of ${total} files` : '100%'}</span>
          <span className="upload-bar"><span style={{ width: '100%' }} /></span>
        </span>
      </div>
    )
  }
  // Another window sends them.
  if (!up) return <div className="send-waiting upload-state" role="status"><span className="upload-line-text">Uploading {total} {files}</span></div>
  const cancel = () => cancelSend(message.nonce!)
  if (up.failed.length) {
    const again = up.failed.filter((u) => !u.final), first = up.failed[0]!
    return (
      <ErrorRow className="upload-failed-note" retry={again.length ? () => again.forEach(retryFile) : undefined} actions={[{ label: 'Cancel', run: cancel }]} detail={up.failed.map((u) => (u.spoiler ? u.error : `${u.name}: ${u.error}`)).join('\n')}>
        {up.failed.length === 1 ? `${shownFileName({ filename: first.name, spoiler: first.spoiler })} was not uploaded. ${(first.final ? first.error : reasonFor(first.error)) ?? ''}`.trim() : `${up.failed.length} files were not uploaded.`}
      </ErrorRow>
    )
  }
  return (
    <div ref={line} className={`send-waiting upload-state${up.waiting ? '' : ' fitted'}`} role="status">
      {up.waiting && <Icon name="clock" size={14} />}
      <span className="upload-lines">
        <span className="upload-line-text num">{up.waiting ? (restarting ? 'The hub is restarting' : 'Waiting for connection') : `Uploading ${total > 1 ? `${up.done} of ${up.total} files` : `${Math.round(up.part * 100)}%`}`}{!up.waiting && up.size >= BIG_UPLOAD && <span className="upload-sizes"> · {sizes(up.sent, up.size)}</span>}{up.unsaved && '. Keep this window open.'}</span>
        {!up.waiting && <span className="upload-bar" role="progressbar" aria-label="Upload" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(up.part * 100)}><span style={{ width: `${up.part * 100}%` }} /></span>}
      </span>
      {up.waiting && <button className="link-button upload-line-act" onClick={() => up.files.forEach(retryFile)}>Retry</button>}
      <button className="link-button upload-line-act" onClick={cancel}>Cancel</button>
    </div>
  )
}
const justUp = (message: Message) => !goingUp(message) && !reducedMotion() && message.attachments.some((a) => (upSince(a.id) ?? -Infinity) > performance.now() - (message.local ? Infinity : 10_000))

// Sent while the message above, with files or a voice note, was still on its way: it goes after that one.
function useBehind(message: Message) {
  const nonce = message.local ? message.nonce : undefined
  const file = useStore(() => Boolean(nonce && waitsBehind(nonce)))
  // A note is through in a moment as a rule: said only when it is not.
  const turn = useStore(() => Boolean(nonce && waitsTurn(message.local_voice ? 'note' : 'typed', message.channel_id, nonce)))
  const [long, setLong] = useState(false)
  useEffect(() => {
    if (!turn) return setLong(false)
    const t = window.setTimeout(() => setLong(true), 1_500)
    return () => window.clearTimeout(t)
  }, [turn])
  return file || (turn && long)
}
function BehindState({ message }: { message: Message }) {
  return useBehind(message) ? <div className="send-waiting" role="status"><Icon name="clock" size={14} /><span className="send-waiting-text">Sends after the message above</span></div> : null
}

function SendState({ message }: { message: Message }) {
  useHeldCount() // Send all comes and goes with the others that wait.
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
      <div className="send-waiting">
        <Aloud>Waiting to send</Aloud>
        <Icon name="clock" size={14} />
        <span className="send-waiting-text">Waiting to send</span>
        {acts('send-waiting-act')}
      </div>
    )
  }
  // It says what failed and, when the reason is about him (no access here), why; the machinery's own words are its title only (reasonFor).
  const { known, raw } = unsentWords(message, actions)
  return (
    <ErrorRow className="send-failed" retry={actions.retry} detail={raw}
      actions={[...(actions.more ?? []).map((a) => ({ label: a.label, run: a.run })), { label: 'Delete', run: actions.discard, danger: true }]}>
      {known?.startsWith('Not confirmed') ? known : known ? `${actions.retry ? 'Not sent' : 'Can’t be sent'}: ${known}` : actions.retry ? 'Message not sent.' : 'Message can’t be sent.'}
    </ErrorRow>
  )
}

// A group's first line: picture, name, BOT tag and time. The name or picture opens the
// author's profile beside it, as in Discord.
// The thread another agent wrote from, and the way to where it stood at that moment (moment.ts): a mention of that thread, beside
// the name in a message's head and on what it wrote. There (`ctx`) it is held and right-clicked as one too.
function WriterThread({ id, at, ctx }: { id: string; at: string; ctx?: MarkdownContext }) {
  const name = useStore((d) => writerThread(d.state, { thread: id })), press = useLinkPress(ctx, { url: `${location.origin}/#/c/${id}/${at}`, channelId: id })
  if (!name) return null
  return <a className="mention writer-thread" data-tag={`<#${id}>`} href={`#/c/${id}/${at}`} title={`From ${plain(name)}, at that time`} dir="auto" {...press}><Icon name="linked" size={12} /><span dir="auto">{emojify(plain(name))}</span></a>
}

// One that calls him is for him: it stands whole, as any message.
const folds = (message: Message) => Boolean(relayed(message)) && !staysCard(message.friend_job?.id) && !mentionsUser(message, store.data.state!.me.id)
/** The line of what another agent wrote, and what a press opens under it. */
const Folded = ({ said, ...line }: Omit<Parameters<typeof RelayedLine>[0], 'said'> & { said: Relayed | null }) => said ? <RelayedLine said={said} {...line} /> : line.children
function RelayedLine({ message, said, ctx, open, onOpen, children }: { message: Message; said: Relayed; ctx: MarkdownContext; open: boolean; onOpen: (open: boolean) => void; children: ReactNode }) {
  const { writer } = message.author, job = message.friend_job, from = job?.thread ?? writer?.thread ?? said.thread
  // Another person's agent: theirs in the chat with them, and in the thread of his own that asked it.
  const friend = job ? job.side !== 'asks' && message.author.global_name : writer?.friend?.name
  const thread = useStore((d) => writerThread(d.state, { thread: from })), machine = useStore((d) => writer?.machine ? authorName(d.state?.machine_bots, message.author, writer.machine) : null)
  const several = said.count ? `${said.count} messages` : undefined, who = (friend && friendAgent(friend)) || (thread ?? several ?? said.from) || (machine ?? 'Another agent'), id = useId()
  const name = plain(who, ctx.userName, ctx.channelName)
  const words = withoutLabel(plain(said.first, ctx.userName, ctx.channelName), name) || carried(message)
  // A link cannot stand in a button: the button lies over the whole line, and the name of its thread over the button.
  return <>
    <div className={`steps${open ? ' open' : ''}`} id={id} title={fullStamp(message.timestamp)}>
      <Icon name="chevron" size={14} />
      <button type="button" aria-expanded={open} aria-labelledby={id} onClick={(e) => unfold(e.currentTarget.parentElement!, () => onOpen(!open))} />
      {writer?.friend ? <FriendWriter friend={writer.friend} ctx={ctx} /> : friend ? <AgentName friend><E>{name}</E></AgentName> : thread ? <WriterThread id={from!} at={said.at ?? momentOf(message.id)} ctx={ctx} /> : <AgentName><E>{name}</E></AgentName>}
      {thread && several && <b>{several}</b>}
      {!open && <span className="what" dir="auto">{lineOf(words)}</span>}
      {job && atWork(job) && <Standing channelId={message.channel_id} job={job} />}
    </div>
    {open && <div className="unfolds"><div className="relayed">{children}</div></div>}
  </>
}
/** All that it wrote. Each of several begins with who it is from: its thread, where that is known. */
const RelayedWords = ({ said: { words, parts }, ctx }: { said: Relayed; ctx: MarkdownContext }) => <>
  {words && <Markdown text={words} ctx={ctx} />}
  {parts?.map((part, i) => <RelayedPart key={i} part={part} ctx={ctx} />)}
</>
function RelayedPart({ part: { who, words, thread, at }, ctx }: { part: Part; ctx: MarkdownContext }) {
  const known = useStore((d) => Boolean(writerThread(d.state, { thread }))), person = !known && who
  return <div className="relayed-part">{known ? <WriterThread id={thread!} at={at} ctx={ctx} /> : !person && <AgentName>Another agent</AgentName>}{!person && ' '}<Markdown text={person ? `**${who}** ${words}` : words} ctx={ctx} /></div>
}

function MessageHead({ message, botName, onSheet, channelId, edited, color }: { message: Message; botName: string | null; onSheet: (spec: SheetSpec) => void; channelId: string; edited?: string; /** The name's colour: the author's highest coloured role here, else their own. */ color?: string }) {
  const users = useStore((d) => d.state!.users)
  const bots = useStore((d) => d.state!.machine_bots)
  // A friend with a Vocorum of their own is none of this hub's people, and has a card all the same.
  const friend = useStore(() => friendIn(channelId)?.user_id === message.author.id)
  const profile = users.find((u) => u.id === message.author.id) ?? (friend ? message.author : undefined)
  const said = authorName(bots, message.author, writerMachine(message.author, botName)), name = message.friend_job ? `${said}’s agent` : said
  const silent = Boolean((message.flags ?? 0) & SUPPRESS_NOTIFICATIONS)
  const author = profile && { user: profile, machine: writerMachine(message.author, botName) }
  const openProfile = (e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>) => {
    if (!author || ('altKey' in e && e.altKey) || ('key' in e && e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    e.stopPropagation()
    onSheet(profileSheet(author, beside(e.currentTarget.firstElementChild?.matches('.avatar') ? e.currentTarget.firstElementChild : e.currentTarget, 'right'), channelId))
  }
  const openMenu = nameMenu(author && ((at, el) => onSheet(userMenu(author, at, beside(el, 'right'), channelId, onSheet))))
  return (
    <div className="message-head">
      <span className="author-avatar" onClick={author ? openProfile : undefined} onContextMenu={openMenu}>
        <Avatar id={message.author.id} size="inline" version={profile?.avatar} machine={writerMachine(message.author, botName)} />
      </span>
      <span className="author" dir="auto" onContextMenu={openMenu} {...(author ? { role: 'button', tabIndex: 0, onClick: openProfile, onKeyDown: openProfile } : {})} style={color ? { color } : undefined} title={writerMachine(message.author, botName) ? (message.author.global_name ?? message.author.username) : undefined}>
        <E>{name}</E>
      </span>
      {message.author.bot && <BotTag />}
      {message.author.writer?.thread && <WriterThread id={message.author.writer.thread} at={momentOf(message.id)} />}
      <span className="message-time" title={edited ?? fullStamp(writtenAt(message))}><span className="head-day">{headDay(writtenAt(message))}</span>{clock(writtenAt(message))}</span>
      {silent && <SilentMark />}
      {message.talk && <TalkMark />}
      {deliveryOf(message) && <QueueTag message={message} />}
    </div>
  )
}

// One message row. Memoised, and it reads only the hub data it shows: the workspace
// state object is replaced by every message anywhere, and redrawing every row for that
// was the main cost of a new message in a long chat.
// What every message row shows of the workspace, read once by the chat and handed to its rows:
// each row asked the store for each of these on every hub event, six questions a row.
type RowFacts = { me: string; users: HubState['users']; icons: HubState['machine_icons']; bots: HubState['machine_bots']; guildName: string; bookmarks: boolean; viewer: number | undefined; inThread: boolean; dmsOn: boolean; /** What he may do here: a row asks `can` as it is drawn, so it is drawn anew when this changes. */ rights: bigint | null; /** A guest reads: nothing here answers, reacts, forwards or keeps (guests/frames.ts). */ reads: boolean; /** The reader's roles where this chat is: a mention of one is a mention of them. */ myRoles: string[]; /** A name's colour here (scope.ts), worked out once per person. */ nameColor: (userId: string, machine?: string | null) => string | undefined }
function useRowFacts(channelId: string): RowFacts {
  const me = useStore((d) => d.state!.me.id)
  const users = useStore((d) => d.state!.users)
  const icons = useStore((d) => d.state!.machine_icons)
  const bots = useStore((d) => d.state!.machine_bots)
  const guildName = useStore((d) => d.state!.guild.name)
  const bookmarks = useStore((d) => d.bookmarks !== null)
  const viewer = useStore((d) => d.viewerVersion)
  const inThread = useStore((d) => Boolean(d.state && byId(d.state.threads, channelId)))
  const dmsOn = useStore((d) => Boolean(d.state?.private_channels))
  const reads = useGuest()
  const myRoles = useStore((d) => rolesHere(d.state, channelId))
  const rights = useStore(() => permissionsIn(channelId))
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
  }, [roles, members, users, bots, channelId])
  return useMemo(() => ({ me, users, icons, bots, guildName, bookmarks, viewer, inThread, dmsOn, reads, myRoles, rights, nameColor: nameColors }), [me, users, icons, bots, guildName, bookmarks, viewer, inThread, dmsOn, reads, myRoles, rights, nameColors])
}

function InlineUndo({ id }: { id: string }) {
  useLayoutEffect(() => showInlineUndo(id), [id])
  return <button className="link-button" onClick={() => undoDelete(id)}>Undo</button>
}

// "(edited)" stands at the end of the text's last line (media.css), and under a message that ends in anything
// else: a code block, a table. Read from what was drawn. Asked in the stylesheet, with a :has(), every page
// of history had WebKit look at every message again.
function EditedMark({ at }: { at: string }) {
  const mark = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const text = mark.current!.previousElementSibling
    mark.current!.toggleAttribute('data-inline', Boolean(text?.matches('.markdown') && text.lastElementChild?.matches('.paragraph')))
  })
  return <span ref={mark} className="edited-tail" title={`Edited ${stamp(at)}`}>(edited)</span>
}

/** The picker of a reaction goes with the words it was opened for. One who writes on in the message leaves them there. */
function ReactionPicker({ words, ...picker }: { words: string } & Omit<Parameters<typeof EmojiPicker>[0], 'multiple'>) {
  const [seen] = useState(words), gone = words !== seen && !writtenOn(seen, words), { onClose } = picker
  useLayoutEffect(() => { if (gone) onClose() }, [gone])
  return gone ? null : <EmojiPicker multiple {...picker} />
}
/** The same from the viewer, where the message need not be on the page (Reel.tsx). */
function ReelReaction({ message, at, channelId, onClose }: { message: Message; at: DOMRect; channelId: string; onClose: () => void }) {
  const send = async (emoji: string) => {
    const drafts = reactionDrafts(channelId, message.id)
    haptic('light')
    try {
      if (await drafts.send(emoji, true)) store.reacted(channelId, message.id, emoji, true)
    } catch (e) {
      const kept = drafts.read().find((r) => r.emoji === emoji)
      if (kept) void drafts.forget(kept.nonce).catch(() => {})
      notReacted(channelId, { emoji, on: true }, e, () => void send(emoji))
    }
  }
  return <ReactionPicker words={message.content} anchor={at} guildId={store.guildOf(channelId)} onPick={(emoji) => { if (!mineIn(message.reactions_summary, emoji)) void send(emoji) }} onClose={onClose} />
}

/** For the picture viewer: who posted this and when, as the row names them. */
const postedBy = (m: Message, { bots, users }: Pick<RowFacts, 'bots' | 'users'>, botName: string | null) => ({
  name: authorName(bots, m.author, writerMachine(m.author, botName)),
  avatar: <Avatar id={m.author.id} size="inline" version={users.find((u) => u.id === m.author.id)?.avatar} machine={writerMachine(m.author, botName)} />,
  at: m.timestamp,
})

const MessageItem = memo(function MessageItem({
  message,
  compact,
  ctx: given,
  channelId,
  reference,
  closed,
  onReply,
  onDraw,
  onJump,
  onPins,
  onResult,
  onError,
  botName,
  onSheet: openSheet,
  onSelect,
  current,
  feed = false,
  switched,
  replying = false,
  lit = false,
  lastRead = false,
  facts,
}: {
  facts: RowFacts
  feed?: boolean
  /** A jump has just landed on this message: it is lit for a moment (class highlight). */
  lit?: boolean
  /** The last message he had read, just above the New messages line (last-read.css). */
  lastRead?: boolean
  /** The owner is replying to this message: it stays highlighted while the reply bar is up. */
  replying?: boolean
  /** Kimaki's "Switched model to" line, folded into this /model receipt. */
  switched?: Message
  current: boolean
  botName: string | null
  onSheet: (spec: SheetSpec & { signal?: AbortSignal }) => void
  onSelect?: (messageId: string) => void
  message: Message
  compact: boolean
  ctx: MarkdownContext
  channelId: string
  /** The message this one replies to, when it is loaded. */
  reference?: Message
  /** Why nothing can be written here (takes-message.ts): Reply and Mention say it instead. */
  closed?: string
  onReply: (m: Message, ping?: boolean) => void
  /** Draw on a picture of a message and answer with it; none where nothing can be sent. */
  onDraw?: (m: Message, picture: ToDraw) => void
  onJump: (id: string, fromReply?: string) => void
  onPins: () => void
  onResult: (result: InteractionResult, messageId: string) => void
  onError: (why: unknown) => void
}) {
  const waits = useWaits(message)
  const goesUp = useGoingUp(message)
  drawn('message')
  const ctx = useOwnNames(given)
  const { me, users, icons, bots, guildName, bookmarks, viewer, dmsOn, reads, myRoles } = facts
  // The message a thread was started from stands in it too, and is of the channel.
  const inThread = facts.inThread && message.channel_id === channelId
  const [editing, setEditing] = useState<string | null>(null)
  // A phone edits in the message box's place, as Discord's app does; the row stays as it is. This is that box.
  const [editIn, setEditIn] = useState<HTMLElement | null>(null)
  const inBox = editing !== null && editIn?.isConnected ? editIn : null
  const gone = useRef(false)
  useLayoutEffect(() => { gone.current = false; return () => { gone.current = true } }, [])
  useLayoutEffect(() => {
    if (!inBox) return
    const leave = leaveBox = () => setEditing(null)
    inBox.dataset['editing'] = ''
    return () => {
      if (leaveBox === leave) leaveBox = null
      delete inBox.dataset['editing']
    }
  }, [inBox])
  // The keyboard stays for the draft that comes back, unless the chat itself goes.
  const leavesBox = () => {
    if (!inBox || gone.current || !document.activeElement?.closest('[data-edit]')) return
    delete inBox.dataset['editing']
    inBox.querySelector<HTMLTextAreaElement>(':scope > .composer:not([data-edit]) textarea')?.focus({ preventScroll: true })
  }
  const draft = useMemo(() => message.author.id === me && !message.local ? editDraft(channelId, message.id) : null, [channelId, message.id, message.author.id, me, message.local])
  const [savedEdit, setSavedEdit] = useState(() => {
    try { return draft?.read() ?? null } catch { return null }
  })
  const [unfinished, setUnfinished] = useState(() => {
    try { return draft?.unfinished() ?? null } catch { return null }
  })
  const [editBase, setEditBase] = useState<string | null>(null)
  const [queueItem, setQueueItem] = useState<string>()
  const editQueue = useThreadQueue(channelId, editing !== null && !!queueItem)
  const replaced = queueItem && !queueEditLive(channelId, message.id, queueItem, editQueue)
  // Reopening an older scratch edit does not constitute a review of another
  // window's saved work, even when both started at the same message version.
  const unseen = unfinished && savedEdit && !sameEdit(unfinished, savedEdit) && (!unfinished.basedOn || unfinished.basedOn !== savedEdit.attempt)
  const revision = message.edited_timestamp ?? null
  const changedEdit = editing !== null && editBase !== revision
  const writable = useStore(d => {
    if (editing === null || !draft || d.pendingAccess || replaced || unseen) return false
    const channel = store.channel(channelId)
    return Boolean(channel && canSend(channel) && can(P.READ_MESSAGE_HISTORY, channel))
  })
  const keepTyping = (text: string | null) => {
    const next = text === null ? null : { text, stamp: editBase, queueItem, basedOn: unfinished ? unfinished.basedOn : savedEdit?.attempt }
    setUnfinished(next)
    try { draft?.typing(next) } catch { onError('Could not keep the edit. Keep this window open.') }
  }
  const [saving, setSaving] = useState(false)
  // This very edit, heard of before the hub has answered it, is no change by somebody else.
  const otherEdit = changedEdit && !(saving && message.content === savedEdit?.text)
  // A late response, echo or history row has to describe this author's
  // exact target and advance the version the author actually reviewed.
  const confirms = (edit: EditProposal, row: Message) =>
    row?.id === message.id && row.channel_id === message.channel_id && row.author?.id === me && !row.local && !row.pending &&
    row.content === edit.text && !!row.edited_timestamp && Date.parse(row.edited_timestamp) > (edit.stamp === null ? 0 : Date.parse(edit.stamp))
  const retire = async (edit: EditProposal) => {
    if (!draft) return
    await draft.change(edit, null, true)
    setSavedEdit(current => sameEdit(current, edit) ? null : current)
    // A scratch copy from before attempt IDs may still be present on reload.
    if (sameEdit(unfinished, edit) && sameEdit(draft.unfinished(), edit)) keepTyping(null)
    if (editBase === edit.stamp) setEditing(current => current === edit.text ? null : current)
  }
  useEffect(() => {
    if (!draft || saving || !savedEdit || !confirms(savedEdit, message)) return
    void retire(savedEdit).catch(() => { /* Another window may already have replaced the draft. */ })
  }, [draft, saving, savedEdit, message.content, revision, message.pending])
  // A vault reply can outlive the bar, even across a change back to the same words.
  const editVersion = useRef(0)
  const [editHeld, setEditHeld] = useState<{ version: number; text: string; spans: SecretSpan[] } | null>(null)
  const invalidateApproval = () => {
    setEditHeld(null)
    return ++editVersion.current
  }
  const cancelEdit = async () => {
    if (saving) return
    const box = editIn
    const version = invalidateApproval()
    try {
      // An independent tab draft is offered first. Cancelling it reveals
      // the shared proposal instead of discarding a second unseen revision.
      if (savedEdit && (!unfinished || sameEdit(unfinished, savedEdit))) await draft?.change(savedEdit, null)
      setSavedEdit(draft?.read() ?? null)
      if (editVersion.current !== version) return // New typing while waiting for the draft lock.
      keepTyping(null)
      setEditing(null)
      if (editing === null || editing === message.content) return
      const valid = store.viewerGuard(), typed = { text: editing, stamp: editBase, queueItem, basedOn: draft?.read()?.attempt }
      store.notice('Edit cancelled', { label: 'Undo', run: () => {
        if (!valid()) return
        try { draft?.typing(typed) } catch { return onError('Could not keep the edit. Keep this window open.') }
        setUnfinished(typed)
        setEditBase(typed.stamp)
        setQueueItem(typed.queueItem)
        setEditIn(box)
        setEditing(typed.text)
      } }, { chat: channelId, here: true })
    } catch { onError('Could not remove the saved edit. Check the other window.') }
  }
  const saveEdit = async (content: string, secretOk = false) => {
    if (saving || !writable || changedEdit || !draft) return
    if (secretOk && editHeld?.version !== editVersion.current) return
    const version = invalidateApproval()
    const valid = store.viewerGuard()
    const current = () => store.data.messages[channelId]?.list.find(m => m.id === message.id && m.author.id === me)
    const canSubmit = () => {
      const row = current(), channel = store.channel(channelId)
      return valid() && !store.data.pendingAccess && channel && canSend(channel) && row && (row.edited_timestamp ?? null) === editBase &&
        (!queueItem || queueEditLive(channelId, message.id, queueItem))
    }
    // A stale approval must not even replace the saved proposal with vault names.
    if (secretOk && (!currentInput() || !canSubmit())) return
    // As Discord's: with no words left it is the message that goes, and he is asked.
    const row = document.getElementById(`m-${message.id}`)
    if (row && !content.trim() && !message.attachments?.length) return confirmDelete(below(row))
    setSaving(true)
    try {
      // As Discord's too: with nothing changed the box only closes. Sent, it would say "(edited)" and be news to the bot.
      // Not after an edit that got no answer: that one may still arrive, unless these words are there first.
      if (content === message.content && !savedEdit) {
        keepTyping(null)
        setEditing(null)
        return
      }
      const proposal = { text: content, stamp: editBase, queueItem, attempt: crypto.randomUUID() }
      try { await draft.change(savedEdit, proposal) }
      catch (err) {
        onError(err instanceof DOMException ? 'Could not keep this edit on this device. Keep this window open.' : err)
        return
      }
      setSavedEdit(proposal)
      // Once staged, do not let a redundant per-tab copy hide the next
      // revision saved in another window. Leave independent typing alone.
      if (unfinished?.text === content && sameEdit(draft.unfinished(), unfinished)) keepTyping(null)
      // Another window may have held the draft lock across a replacement.
      if (!canSubmit() || (secretOk && editVersion.current !== version)) return
      let receipt: Message
      try { receipt = await api.edit(channelId, message.id, content, editBase, secretOk) }
      catch (err) {
        if (!valid() || editVersion.current !== version) return
        const spans = heldSpans(err)
        if (spans && !secretOk) setEditHeld({ version, text: content, spans })
        else onError(err)
        return
      }
      // A delayed response cannot retire a correction against a removed or
      // superseded original. New history can still confirm the exact words.
      const now = current()
      if (!valid() || !now || !confirms(proposal, receipt)) return
      if ((now.edited_timestamp ?? null) !== editBase && (now.content !== content || now.edited_timestamp !== receipt.edited_timestamp)) return
      try { await retire(proposal) }
      catch { onError('Edited. A saved edit remains on this device.'); return }
      setEditing(current => current === editing ? null : current)
    } finally { setSaving(false) }
  }
  // The list he chose from, gone with his answer: the focus goes on to the next one there, or to the message.
  const choseFrom = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const list = choseFrom.current
    choseFrom.current = null
    if (!list || list.isConnected || document.activeElement !== document.body) return
    const row = document.getElementById(`m-${message.id}`)
    ;(row?.querySelector<HTMLElement>('.select-trigger:not(:disabled)') ?? row)?.focus({ preventScroll: true })
  }, [message.components, message.id])
  const [picker, setPicker] = useState<DOMRect | null>(null)
  // A press of its buttons the bot did not answer in time (Discord's red line under them).
  // The emoji picker opened from the phone sheet's Edit: it chooses the double tap's reaction.
  const [tapPicker, setTapPicker] = useState<DOMRect | null>(null)
  // A confirmation belongs to the version the reader saw.
  // Unrelated arrivals and ordinary reaction updates leave it alone, and so does an answer that is still being written.
  const seen = useRef({ content: message.content, stamp: message.edited_timestamp, version: 0 })
  if (seen.current.content !== message.content || seen.current.stamp !== message.edited_timestamp) seen.current = {
    content: message.content, stamp: message.edited_timestamp,
    version: seen.current.version + (writtenOn(seen.current.content, message.content) ? 0 : 1),
  }
  const { version } = seen.current
  const revised = useRef<AbortController | null>(null)
  const actionSignal = useCallback(() => (revised.current ??= new AbortController()).signal, [])
  // A hold and the menu it opens belong to the message: an agent goes on writing in the one he holds.
  const lifetime = useRef<AbortController | null>(null)
  const menuSignal = useCallback(() => (lifetime.current ??= new AbortController()).signal, [])
  const menu = useRef<{ at: SheetAt; put: (to: SheetSpec) => void } | null>(null)
  const onSheet = useCallback((spec: SheetSpec) => {
    openSheet({ ...spec, signal: actionSignal() })
  }, [openSheet, actionSignal])
  useLayoutEffect(() => {
    setEditHeld(null)
    return () => { editVersion.current++ }
  }, [viewer, draft, message.content, revision, writable])
  useLayoutEffect(() => {
    setPicker(null)
    setTapPicker(null)
    return () => { menu.current = null; lifetime.current?.abort(); lifetime.current = null }
  }, [viewer, channelId, message.id, message.author.id])
  useLayoutEffect(() => {
    // The menu's rows act on the message as it is now.
    menu.current?.put(messageMenu(menu.current.at))
  }, [message.content, message.edited_timestamp])
  useLayoutEffect(() => () => { revised.current?.abort(); revised.current = null }, [viewer, channelId, message.id, message.author.id, version])
  const [dialog, setDialog] = useState<'thread' | 'forward' | null>(null)
  // Forward and Create Thread confirm the message he saw, as the delete confirmation does. A
  // started forward keeps its own saved plan (MessageDialogs.tsx) and is offered again on reopening.
  useLayoutEffect(() => setDialog(null), [viewer, channelId, message.id, message.author.id, version])
  // Menu actions can outlive the row version they were built from. Resolve
  // the editor on activation and never replace an open edit, even an empty one.
  const mine = message.author.id === me
  const editable = mine && editsWords(message) && canEdit(channelId)
  const beginEdit = () => editors.get(message.id)?.()
  useLayoutEffect(() => {
    if (!mine || (!editable && !unfinished && !savedEdit)) return
    editors.set(message.id, () => {
      const row = document.getElementById(`m-${message.id}`)
      if (editing === null) {
        const box = isPhone() ? row?.closest('.chat')?.querySelector<HTMLElement>('.footer > .composer-box') ?? null : null
        if (box) leaveBox?.()
        setEditIn(box)
        const review = unfinished ?? savedEdit
        setEditBase(review ? review.stamp : revision)
        setQueueItem(review ? review.queueItem : queueEditKey(channelId, message.id))
      }
      setEditing(current => current ?? unfinished?.text ?? savedEdit?.text ?? message.content)
      if (inBox) return inBox.querySelector<HTMLTextAreaElement>('[data-edit] textarea')?.focus({ preventScroll: true })
      if (isPhone()) return
      row?.querySelector<HTMLTextAreaElement>('.edit-box textarea')?.focus({ preventScroll: true })
      if (row) bringIntoView(row)
    })
    return () => void editors.delete(message.id)
  }, [channelId, message.id, message.content, revision, draft, editing, inBox, savedEdit, unfinished, mine, editable])
  const { hot, warm } = useMessageToolbar()
  const shiftBar = useShiftHeld(hot && isDesktop())
  const deleting = useDeleteState(message.id)
  // Reactions toggle like Discord's: yours raises up; clicking it again (on the message or
  // the toolbar) takes it off.
  // What he pressed is shown at once, as Discord's, until the hub has said the same; the next press is about what he sees.
  const [pressed, setPressed] = useState(NOT_PRESSED), presses = useRef(0)
  const reactionsShown = useMemo(() => withPressed(message.reactions_summary, pressed), [message.reactions_summary, pressed])
  const [pills] = useSlides<HTMLDivElement>(reactionsShown)
  const mineOn = (emoji: string) => mineIn(reactionsShown, emoji)
  useEffect(() => {
    if (pressed === NOT_PRESSED) return
    const left = Object.entries(pressed).filter(([emoji, p]) => !p.answered || mineIn(message.reactions_summary, emoji) !== p.on)
    if (left.length < Object.keys(pressed).length) setPressed(left.length ? Object.fromEntries(left) : NOT_PRESSED)
  }, [message.reactions_summary, pressed])
  const reactions = useMemo(() => reactionDrafts(channelId, message.id), [channelId, message.id, me])
  // What the hub did not take pops up over the box with its Retry.
  const notTaken = ({ nonce, emoji, on }: ReactionChange, failed: unknown) => {
    void reactions.forget(nonce).catch(() => {})
    if (mineIn(asIs.current.reactions_summary, emoji) !== on) notReacted(channelId, { emoji, on }, failed, () => void react(emoji, on))
  }
  // The answer: whether the hub refused it.
  const changeReaction = async (action: Promise<unknown>, emoji: string): Promise<boolean> => {
    let failed: unknown = null
    try { await action } catch (e) { failed = e }
    try {
      const kept = failed ? reactions.read().find((r) => r.emoji === emoji) : undefined
      if (kept) notTaken(kept, failed)
      else if (failed) onError(failed)
    } catch { onError('Could not read reactions on this device.') }
    return failed instanceof ApiError && failed.status >= 400 && failed.status < 500
  }
  /** On the message at once, until the hub has said the same. */
  const showReaction = (emoji: string, on: boolean, sent: Promise<boolean>) => {
    const n = ++presses.current
    setPressed((all) => ({ ...all, [emoji]: { on, n } }))
    // Only this press's: a later one on the same emoji stands for itself.
    const mine = (then: (all: PressedReactions) => PressedReactions) => setPressed((all) => all[emoji]?.n === n ? then(all) : all)
    const drop = () => mine(({ [emoji]: _gone, ...rest }) => Object.keys(rest).length ? rest : NOT_PRESSED)
    // The hub's news of it comes by another way, may be the later one, and never comes when it was so already.
    sent.then((took) => { if (took) store.reacted(channelId, message.id, emoji, on); mine((all) => ({ ...all, [emoji]: { on, n, answered: true } })); setTimeout(drop, 3_000) }, drop)
  }
  const react = (emoji: string, on: boolean) => {
    const sent = reactions.send(emoji, on)
    showReaction(emoji, on, sent)
    return changeReaction(sent, emoji)
  }
  // Pressed before this row was drawn, and not at the hub yet: they go by themselves (outbox.ts).
  useEffect(() => {
    try { for (const r of reactions.waiting()) showReaction(r.emoji, r.on, reactions.again(r)) } catch { /* This device's storage does not answer. */ }
  }, [reactions])
  const toggle = (emoji: string) => { haptic('light'); return react(emoji, !mineOn(emoji)) }
  const canManage = can(P.MANAGE_MESSAGES, channelId)
  // The hub takes a reaction, his own emoji beside another's too, only with the right to add one.
  const mayReact = !reads && can(P.ADD_REACTIONS, channelId)
  const pinOk = !reads && (can(P.PIN_MESSAGES, channelId) || can(P.MANAGE_MESSAGES, channelId))
  const bookmarked = useStore(() => store.isBookmarked(message.id))
  const [quicks, noteQuicks] = useSlides<HTMLDivElement>(bookmarked)
  // Deleted, and the hub has not answered yet.
  const [going, setGoing] = useState(false)
  const toggleBookmark = () => {
    noteQuicks()
    void store.toggleBookmark(channelId, message.id).catch(onError)
  }
  const name = authorName(bots, message.author, writerMachine(message.author, botName))
  // What a reader is told of the row as it steps through them: who, what, when. Rows of one writer carry no name to be read.
  const spokenName = useMemo(() => spokenMessage(message, name, ctx.userName, ctx.channelName), [message, name, ctx.userName, ctx.channelName])
  const v2 = ((message.flags ?? 0) & IS_COMPONENTS_V2) !== 0
  // type 1 references are forwards; the original rides along as a snapshot.
  const forward = message.message_reference?.type === 1 ? message.message_snapshots?.[0]?.message : undefined
  const forwardChannel = forward && message.message_reference?.channel_id ? ctx.channelName(message.message_reference.channel_id) : null
  const forwardSource = forwardChannel ? `#${forwardChannel}` : null
  const replyId = replyTarget(message)
  // Link previews turned off (SUPPRESS_EMBEDS): none show, as on Discord.
  const { embeds, files } = cardFiles((message.flags ?? 0) & SUPPRESS_EMBEDS ? [] : message.embeds.filter((embed) => !feed || !embed.type || embed.type === 'rich'), message.attachments)
  const used = message.interaction_metadata ?? message.interaction
  const usedName = message.interaction_metadata?.name ?? message.interaction?.name
  const actor = used?.user ?? message.interaction?.user
  const contextCommand = message.type === 23
  // A person's name in a line of the chat (who a reply is to, who used a command, who a system row
  // is about): in their name's colour here, as the message head's. A bot's is its machine's.
  const named = (id: string, text: ReactNode, machine?: string | null) => {
    const color = facts.nameColor(id, machine)
    return <strong dir="auto" style={color ? { color } : undefined}>{text}</strong>
  }
  const who = named(message.author.id, name, writerMachine(message.author, botName))
  // The reply to a command a control ran for him: its picker opens by itself, once.
  const replyPicker = useContext(ReplyPickerContext)
  const usedId = used?.id
  const opensPicker = Boolean(usedId && replyPicker.opens(usedId))
  const pickerOpened = useMemo(() => (opensPicker ? () => replyPicker.opened(usedId!) : undefined), [opensPicker, usedId, replyPicker.opened])
  const receipt = !contextCommand && message.author.bot && usedName === 'model' && !message.components?.length ? modelReceipt(message.content, switched && switchedLine(switched.content)) : null
  // Kimaki's permission prompt shows as an approval card.
  // What a friend's agent wrote is words alone: no card to allow something, no failure of this chat's own.
  const agents = Boolean(message.author.bot && !message.author.writer?.friend)
  const ask = agents ? parsePermission(message.content) : null
  // A link to one of the hub's requests (an agent filed it) carries the request's card,
  // so the owner approves it in the conversation.
  const requestIds = agents ? [...new Set([...messageWords(message).matchAll(/#\/requests\/([0-9a-f]{12})\b/g)].map((m) => m[1]!))] : []
  const allRequests = useStore((d) => (requestIds.length ? d.requests : NO_REQUESTS))
  const linked = requestIds.length ? allRequests.filter((r) => requestIds.includes(r.id)) : NO_REQUESTS
  const privateReply = message.private_reply
  // A file is shown once: where a component places it, or else in the attachments. A
  // Components V2 message shows files only through its components, as on Discord.
  // Kimaki's Resume controls on a failed run make the line one failure row; other components stay below.
  const parts = message.author.bot && !ask && !v2 ? resumeParts(message.components) : null
  const over = parts !== null && snowflakeGt(store.last(channelId), message.id) && waitOver(message.content, parts.controls)
  const resume = over ? null : parts
  const open = hasOpenComponents(over ? parts.rest : message.components)
  // At the free model's limit a Resume meets it again: the way on is his own plan, also beside the agent's controls.
  const ended = planCause(message)
  const plan = !resume || ended === 'free' ? ended : null
  // Its buttons wait for a machine that is not there: off, with that under them, and on again when it is back.
  const away = useAwayMachine(channelId, !reads && message.author.bot && !privateReply && open ? message.author.id : null)
  const awayNow = useRef(false)
  awayNow.current = Boolean(away)
  const note = away || v2 ? null : unheard(message)
  const Answers = resume || note ? AnswerScope : Fragment
  const components = message.components?.length && !ask && !note ? (parts ? (parts.rest.length ? parts.rest : null) : message.components) : null
  // A buttons message answered: as on Discord, the bot's own edit shows, one grey line
  // `clicked "<label>"` (edited) in place of the buttons.
  const clicked = clickedLabel(message)
  const asked = useRef(false)
  if (clicked === null && message.components?.length) asked.current = true
  const attachments = components ? (v2 ? [] : unshown(files, components)) : files
  const spoken = isVoiceNote(message)
  // In a thread: a channel's own posts stand whole, whoever wrote them.
  // What a friend's agent does has the same line in the chat with that friend.
  const said = (inThread || message.friend_job) && !feed && folds(message) ? relayed(message) : null
  const [whole, setWhole] = useFold(useContext(Found) === 0)
  // A long job's live card, in the place of the bot's text bar for it (jobs.ts).
  const job = useJobFor(channelId, message.id)
  const jobView = message.author.bot && !mine ? jobMessage(job, message) : null
  const silent = Boolean((message.flags ?? 0) & SUPPRESS_NOTIFICATIONS)
  const thinking = message.author.bot && Boolean((message.flags ?? 0) & LOADING)
  const recording = recordingOf(message)
  // One of his with files is played from the first of them, which this device has.
  const player = recording ?? (spoken && message.local ? message.local_voice ?? files[0] : undefined)
  const withNote = spoken && !message.voice_note && files.length > 1 ? files.slice(1) : null
  // Keep the heading beside a playable note. When only words are available,
  // leave them in full, even for a long transcript.
  const foldTranscript = player && message.voice_note && (message.content.length > 160 || message.content.split('\n', 4).length === 4)
  // A voice note under which he pressed: being done, it neither failed nor waits for him.
  const [chosen, setCuring] = useState(false)
  const curing = chosen || !!note?.comes
  // The one its thread waits on, as every list has it.
  const waitsOn = useStore((d) => { const s = toldSession(d, channelId); return s?.state === 'waiting' && s.ask?.messageId === message.id })
  const needs = !(note && curing) && !reads && !ask && !used && !privateReply && current && message.author.bot && (open || message.secret_ask?.state === 'open' || waitsOn || speaksTo(message.content, me))
  useNeedsLight(message.id, Boolean(needs))
  // Discord's highlight on a message that mentions the reader: their name, a role of theirs or
  // everyone, as the hub counts it. Not an agent's footer, which names them only to notify.
  const mentioned = !privateReply && !message.local && mentionsUser(message, me, myRoles) && !RUN_FOOTER.test(message.content)
  // For the picture viewer: the message's own Forward, React and drawing beside who posted it.
  const asIs = useRef(message)
  asIs.current = message
  const posted = useMemo(
    () => (privateReply || message.local ? undefined : {
      ...postedBy(message, { bots, users }, botName),
      message: message.id,
      forward: () => setDialog('forward'),
      react: mayReact ? setPicker : undefined,
      draw: onDraw && ((picture: ToDraw) => onDraw(asIs.current, picture)),
    }),
    [privateReply, message.local, message.author, message.timestamp, onDraw, mayReact, bots, botName, users, icons],
  )
  // Kimaki's errors start with a cross: they read red, and an actionable one gets a red band.
  // A waiting line whose controls are gone says when the retry was set for.
  const settled = agents && !resume ? waitLine(message.content.split('\n')[0] ?? '') : null
  const under = settled ? message.content.split('\n').slice(1).join('\n').trim() : '', settledRest = over ? rowMore(under) : under
  const failed = Boolean(resume) || (note !== null && !curing) || (note === null && agents && /^\s*[×✗✕❌]\s/.test(message.content))
  const pressedHere = useRef(false), unsay = useRef<(() => void) | null>(null)
  const interact: Interact = async (body, stillCurrent) => {
    if (body.type === 'button') pressedHere.current = true
    const at = document.activeElement
    if (body.type === 'select' && at instanceof HTMLElement && at.matches('.select-trigger')) choseFrom.current = at
    // Pressed again: what was said of the last time is no longer so.
    unsay.current?.()
    try {
      const result = await pressControl({ ...body, channelId, messageId: message.id })
      if (stillCurrent && !stillCurrent()) return false
      // Not answered in time, or it never got there. While the agent's computer is away its row says that (AnswersAway).
      if (!result.acknowledged) {
        if (!awayNow.current) unsay.current = store.fail(`${inSentence(name)} didn't respond in time`, { chat: channelId })
        return false
      }
      onResult(result, message.id)
      say(`Chosen: ${chosenWords(message.components, body)}`)
    } catch (e) {
      if (isCalledOff(e)) return store.failed(e), false
      if (stillCurrent && !stillCurrent()) return false
      unsay.current = store.fail(e, { chat: channelId })
      return false
    }
  }
  const addReaction = (at: SheetAt) => setPicker('rect' in at ? at.rect : new DOMRect(at.x, at.y, 0, 0))
  const replyRow: SheetAction = { label: 'Reply', icon: 'reply', run: () => onReply(message), ...(closed && { disabled: true, sub: closed }) }
  const mention = () => { typeIntoBox(`<@${message.author.id}> `) }
  const reminder = (at: SheetAt) => remindSheet(at, { channelId, messageId: message.id }, onError, (r) => store.notice(`Reminder set for ${remindSaid(r.at)}.`))
  const remind = (at: SheetAt) => onSheet(reminder(at))
  // The menu and P both preview the same message before making a public pin.
  // Unpin stays a direct action, including when the connection is recovering.
  const changePin = (at: SheetAt | null) => {
    const pin = !message.pinned
    const apply = () => void (pin ? orNotDone(api.pin(channelId, message.id, true), 'The message was not pinned.').then(() => store.countTip('pin', true)) : store.unpin(channelId, message.id))
      .catch(onError)
    // Shift held (the Shift bar), as Discord's: at once, without asking.
    if (!pin || !at) return apply()
    onSheet({
      at,
      title: 'Pin message?',
      confirm: true,
      subtitle: cutTo(plain(messageWords(message), ctx.userName, ctx.channelName), 80) || `Message from ${name}`,
      groups: [[{ label: 'Pin', icon: 'pin', run: apply }]],
    })
  }
  const pinAction = (at: SheetAt) => pinOk ? [{ label: message.pinned ? W.unpinMessage : W.pinMessage, icon: 'pin' as const, run: () => changePin(at), shift: () => changePin(null) }] : []
  const removePreviews = mine && embeds.length && message.channel_id === channelId && !message.local && !message.pending && !privateReply && !message.origin && !message.discord_echo && !feed && !forward && editing === null && store.data.state?.features?.includes('suppress-embeds')
    ? (button: HTMLButtonElement) => {
        const signal = actionSignal(), granted = grantGuard(channelId)
        const valid = () => !signal.aborted && button.isConnected && granted() && !store.data.pendingAccess
        if (!valid()) return
        const remove = async () => {
          if (!valid()) return
          try { await api.suppressEmbeds(channelId, message) }
          catch (e) {
            if (!valid()) return
            onError(because('The previews were not removed.', e))
            // It is another message by now: read again, so that the next try is for that one.
            if (e instanceof ApiError && e.status === 409) void store.loadMessages(channelId, { refresh: true }).catch(() => {})
          }
        }
        onSheet({
          at: below(button), title: 'Remove link previews?', confirm: true,
          subtitle: 'This hides the previews for everyone. The message and its links stay.',
          groups: [[{ label: 'Remove Previews', icon: 'close', red: true, run: () => void remove() }]],
        })
      }
    : undefined
  // Discord's iPhone sheet (from its capture): no title, the message is in view; the row of quick
  // reactions ending in Add reaction (our four, kept); the double tap line; then cards in Discord's
  // order: reply and forward; copy, unread, pin, bookmark, reminder, message and mention the author,
  // link; delete in red. What Vocorum has and that sheet lacks comes after Discord's own in its card.
  const phoneMenu = (at: SheetAt): SheetSpec => {
    // In the chat with them it leads nowhere.
    const person = !reads && !message.author.bot && !mine && dmsOn && !isDm(store.channel(channelId))
    return {
      at,
      title: name,
      headless: true,
      // Discord's stands with its top 40% down the screen (measured on its iPhone app: 382 of 956pt).
      half: { shown: 0.6 },
      lead: !mayReact ? undefined : (finish) => [
        <PhoneReactions key="quick" channelId={channelId} draw={emoji => (
          <button key={emoji} className={`sheet-quick${mineOn(emoji) ? ' on' : ''}`} onClick={() => finish(() => (rememberEmoji(emoji), toggle(emoji)))} role="menuitemcheckbox" aria-checked={mineOn(emoji)} aria-label={`React ${emoji}`}>
            <Emoji immediate emoji={emoji} />
          </button>
        )} />,
        <button key="add" role="menuitem" className="sheet-quick add" onClick={() => finish(() => addReaction(at))} aria-label={W.addReaction}>
          <Icon name="smile" size={24} />
        </button>,
        <p key="tap" className="sheet-double-tap">
          Double tap a message to <Emoji immediate emoji={doubleTapEmoji()} />{' '}
          <button role="menuitem" className="sheet-double-tap-edit" onClick={() => finish(() => setTapPicker('rect' in at ? at.rect : new DOMRect(at.x, at.y, 0, 0)))}>Edit</button>
        </p>,
      ],
      groups: [
        reads ? [] : [
          ...(editable ? [{ label: W.editMessage, icon: 'pencil' as const, run: beginEdit }] : []),
          replyRow,
          { label: 'Forward', icon: 'forward', leads: true, run: () => setDialog('forward') },
          ...(canStartThread(message, store.channel(channelId)) ? [{ label: W.createThread, icon: 'thread' as const, leads: true, run: () => setDialog('thread') }] : []),
        ],
        [
          ...copyItem(message),
          { label: W.markUnread, icon: 'markUnread', run: () => store.markUnread(channelId, message.id) },
          ...pinAction(at),
          ...(!reads && bookmarks ? [{ label: bookmarked ? 'Remove Bookmark' : 'Bookmark Message', icon: bookmarked ? ('bookmarked' as const) : ('bookmark' as const), run: toggleBookmark }] : []),
          ...(!reads && store.data.reminders ? [{ label: 'Create Reminder', icon: 'clock' as const, chevron: true, run: () => remind(at), more: () => reminder(at) }] : []),
          ...(person ? [{ label: 'Message', icon: 'chat' as const, run: () => void store.openDm({ recipient_id: message.author.id }).then((c) => goTo(`#/c/${c.id}`)).catch(() => {}) }] : []),
          ...(reads || closed ? [] : [{ label: 'Mention', icon: 'at' as const, run: mention }]),
          { label: W.copyMessageLink, icon: 'link', run: () => void copyText(`${shareOrigin()}/#/c/${channelId}/${message.id}`) },
          ...idItems({ label: W.copyMessageId, icon: 'copyId' as const, run: () => void copyText(message.id) }),
          ...(onSelect ? [{ label: 'Select Messages', icon: 'check' as const, run: () => onSelect(message.id) }] : []),
        ],
        !reads && (mine || canManage) ? [{ label: W.deleteMessage, icon: 'trash', red: true, leads: true, run: () => askNow.current(at), shift: quickDelete }] : [],
      ],
    }
  }
  const openMenu = (at: SheetAt) => {
    // A row the hub does not have is not a message yet: its menu is what can be done with the send. On its way, as in a reply only he
    // sees, its words are all there is.
    if (message.local || privateReply) {
      const unsent = unsentOf(message, waits), copy = copyItem(message)
      if (unsent) onSheet(unsentSheet(message, unsent, at))
      else if (copy.length) onSheet({ at, title: privateReply ? name : 'Sending', groups: [copy] })
      return
    }
    openSheet({ ...messageMenu(at), signal: menuSignal(), follows: (put) => {
      const own = menu.current = { at, put }
      return () => { if (menu.current === own) menu.current = null }
    } })
  }
  const messageMenu = (at: SheetAt): SheetSpec => {
    // A touch tablet's long press opens the phone's sheet, centred there (Sheet.tsx), with the phone's rows.
    return !isDesktop() ? phoneMenu(at) : {
      at,
      title: name,
      lead: !mayReact ? undefined : (finish) => menuQuick().map((emoji) => (
        <button key={emoji} className={`sheet-quick${mineOn(emoji) ? ' on' : ''}`} onClick={() => finish(() => (rememberEmoji(emoji), toggle(emoji)))} role="menuitemcheckbox" aria-checked={mineOn(emoji)} aria-label={`React ${emoji}`} title={mineOn(emoji) ? `Remove ${emoji}` : `React ${emoji}`}>
          <Emoji immediate emoji={emoji} />
        </button>
      )),
      subtitle: cutTo(plain(messageWords(message), ctx.userName, ctx.channelName), 80) || undefined,
      groups: [
        !mayReact ? [] : [
          { label: W.addReaction, icon: 'smile', more: true, run: () => setPicker('rect' in at ? at.rect : new DOMRect(at.x, at.y, 0, 0)) },
        ],
        reads ? [] : [
          ...(editable ? [{ label: W.editMessage, icon: 'pencil' as const, run: beginEdit }] : []),
          replyRow,
          { label: 'Forward', icon: 'forward', leads: true, run: () => setDialog('forward') },
          ...(canStartThread(message, store.channel(channelId)) ? [{ label: W.createThread, icon: 'thread' as const, leads: true, run: () => setDialog('thread') }] : []),
        ],
        [
          ...copyItem(message),
          ...pinAction(at),
          ...(!reads && bookmarks ? [{ label: bookmarked ? 'Remove Bookmark' : 'Bookmark Message', icon: bookmarked ? ('bookmarked' as const) : ('bookmark' as const), run: toggleBookmark }] : []),
          ...(!reads && store.data.reminders ? [{ label: 'Create Reminder', icon: 'clock' as const, run: () => onSheet(remindSheet(at, { channelId, messageId: message.id }, onError, (r) => store.notice(`Reminder set for ${remindSaid(r.at)}.`))), more: () => remindSheet(at, { channelId, messageId: message.id }, onError, (r) => store.notice(`Reminder set for ${remindSaid(r.at)}.`)) }] : []),
          { label: W.markUnread, icon: 'markUnread', run: () => store.markUnread(channelId, message.id) },
          { label: W.copyMessageLink, icon: 'link', run: () => void copyText(`${shareOrigin()}/#/c/${channelId}/${message.id}`) },
          // Vocorum's own, after Discord's.
          ...(!reads && reactionsShown?.length ? [{ label: 'Reactions', icon: 'smile' as const, leads: true, run: () => showReactions(reactionsShown[0]!.emoji) }] : []),
          ...(onSelect ? [{ label: 'Select Messages', icon: 'check' as const, run: () => onSelect(message.id) }] : []),
        ],
        !reads && (mine || canManage) ? [{ label: W.deleteMessage, icon: 'trash', red: true, leads: true, run: () => askNow.current(at), shift: quickDelete }] : [],
        // Discord's desktop shows the ID last, in Developer Mode only.
        idItems({ label: W.copyMessageId, icon: 'copyId' as const, run: () => void copyText(message.id) }),
      ],
    }
  }
  // As in Discord, deleting asks first: there is no undo.
  // Shift held as Delete is pressed, in the menu, the bar or with the key: at once, as on Discord, with Undo in its place.
  const quickDelete = () => deleteAfterUndo(channelId, message)
  const deleteIt = () => { setGoing(true); void orNotDone(api.remove(channelId, message.id), 'The message was not deleted.').catch((e: Error) => { setGoing(false); onError(e) }) }
  const confirmDelete = (at: SheetAt) => {
    const act = { icon: 'trash' as const, red: true, run: deleteIt }
    if (isDesktop()) return onSheet({
      at, title: 'Delete message?', confirm: true, groups: [[{ label: 'Delete', ...act }]],
      subtitle: cutTo(plain(messageWords(message), ctx.userName, ctx.channelName), 80) || undefined,
    })
    const { title, line } = deleteWords()
    onSheet({
      at, title, subtitle: line, confirm: true, no: 'No', groups: [[{ label: 'Yes', accent: true, ...act }]],
      preview: <StillMessage id={message.id} says={`${name}: ${summary(message, ctx.userName, ctx.channelName)}`} head={<MessageHead message={message} botName={botName} onSheet={onSheet} channelId={channelId} color={facts.nameColor(message.author.id, writerMachine(message.author, botName))} />} />,
    })
  }
  // The menu is still on its way down as this is asked, and the message may change under it: the question has the words of now.
  const askNow = useRef(confirmDelete)
  askNow.current = confirmDelete
  const showReactions = (emoji: string) => reactionsShown?.length && onSheet(reactionsSheet(channelId, message.id, emoji, reactionsShown))
  const openNow = useRef(openMenu)
  openNow.current = openMenu
  const held = usePress((at) => openNow.current(at), menuSignal)
  // A picture's own menu (image-menu.tsx), and anything drawn outside the row (the viewer), are not the row's.
  const press = { ...held, onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.target as Node) || (e.target as Element).closest?.('[data-media-menu], video[controls]')) return
    const selection = selectionMenu(e)
    if (selection) return e.preventDefault(), onSheet(selection)
    // A reply only he sees has no other menu: without words, the browser's.
    if (!privateReply || copyItem(message).length) held.onContextMenu(e)
  } }
  // A phone's double tap on the message reacts with the chosen emoji (Discord's iPhone app); a tap
  // on a link, a button or a picture stays theirs. Already given, it stays.
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null)
  const tapTwice = (e: React.MouseEvent) => {
    if ((e.target as Element).closest('.spoiler, .hidden-value')) return
    // A row of his own the hub does not have (waiting, or refused), on a phone: a tap on it offers
    // what its sender can do with it (Retry, Copy Text or Save audio, Delete), as Discord's.
    const unsent = isPhone() && !(e.target as Element).closest('button, a') ? unsentOf(message, waits) : null
    if (unsent) return onSheet(unsentSheet(message, unsent))
    if (!isPhone() || !mayReact || message.local || (e.target as Element).closest('button, a, input, textarea, video, audio, img, pre, [role=button], .sheet-layer')) return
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
    held.onPointerMove(e)
    warm.onPointerMove(e)
  }
  // A focused message takes Discord's keys: arrows move, R reply, E edit, P pin,
  // + react, Delete delete, Esc back to the message box.
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.defaultPrevented || layerOpen()) return
    const el = e.currentTarget
    if (e.metaKey || e.ctrlKey || e.altKey) {
      if (e.shiftKey) return
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'Enter' && !message.local) {
        if (!e.repeat) store.markUnread(channelId, message.id)
      } else if (!e.altKey && modOf(e) && keyOf(e) === 'c' && window.getSelection()?.isCollapsed) {
        if (!e.repeat && !copyMessage(message)) return
      } else return
      e.preventDefault()
      e.stopPropagation()
      return
    }
    const go = (to: Element | undefined) => to instanceof HTMLElement && (to.focus({ preventScroll: true }), bringIntoView(to))
    const all = () => [...(el.closest('.messages')?.querySelectorAll('.message[tabindex]') ?? [])]
    const key = keyOf(e), quote = key === 'q' && !e.shiftKey && quoteOf(message)
    if (key === 'ArrowUp' || key === 'ArrowDown') go(all()[all().indexOf(el) + (key === 'ArrowUp' ? -1 : 1)])
    else if (reads) return
    // Not a message yet: what these would do, its own menu does or nothing can.
    else if (message.local && ['r', 'e', 'p', '+', '=', 'Delete', 'Backspace'].includes(key)) openMenu(below(el))
    else if (closed && (key === 'r' || quote)) store.fail(`${closed}.`)
    else if (key === 'r') onReply(message)
    else if (quote) {
      // The focused row owns the destination, including in a split. Quote above
      // the current line without replacing a selection left in the draft.
      const box = el.closest('.chat')?.querySelector<HTMLTextAreaElement>('.composer textarea')
      if (!box || box.disabled || box.readOnly || e.repeat) return
      focusBox(box)
      const start = box.value.slice(0, box.selectionStart).lastIndexOf('\n') + 1
      box.setSelectionRange(start, start)
      typeIntoBox(quote.replace(/^/gm, '> ') + '\n', box)
    }
    else if (key === 'e' && editable) beginEdit()
    else if (key === 'p' && pinOk) changePin(e.shiftKey ? null : below(el))
    else if ((key === '+' || key === '=') && mayReact) setPicker(el.getBoundingClientRect())
    else if ((key === 'Delete' || key === 'Backspace') && (mine || canManage)) e.shiftKey ? quickDelete() : confirmDelete(below(el))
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
  if (deleting === 'sent') return null
  if (deleting === 'waiting') return (
    <div id={`m-${message.id}`} className="message system deleting" role="status">
      <Icon name="trash" size={14} />
      <span className="system-rename">
        Deleting message.{' '}
        <InlineUndo id={message.id} />
      </span>
    </div>
  )
  if (message.type === 6) {
    const target = message.message_reference?.message_id
    return (
      <SystemLine message={message} icon="pin" lit={lit}>
        {who} pinned{' '}
        {target ? <button className="line-link" onClick={() => onJump(target)}><strong>a message</strong></button> : 'a message'} to this {inThread ? 'thread' : 'channel'}.<SeeAll what="pinned messages" open={onPins} />
      </SystemLine>
    )
  }
  if (message.type === 18) return <ThreadCreated message={message} who={who} ctx={ctx} lit={lit} />
  const other = message.mentions?.[0]
  const system = systemLine(message, who, other ? named(other.id, nameOfUser(other.id) ?? displayName(other)) : <strong>someone</strong>, inThread ? 'thread' : 'group', guildName, ctx)
  if (system) return <SystemLine message={message} icon={system.icon} tone={system.tone} lit={lit}>{system.text}</SystemLine>
  if (message.type === 4) return (
    <SystemLine message={message} icon="pencil" lit={lit}>
      {who} renamed the {inThread ? 'session' : 'channel'} to <strong dir="auto" style={{ whiteSpace: 'pre-wrap' }}>{displayText(message.content)}</strong>
    </SystemLine>
  )
  const editBox = editing !== null && (
    <EditBox text={editing} busy={saving} foot={inBox ? leavesBox : undefined} canSave={!otherEdit && writable} onCompose={invalidateApproval}
      onText={(text) => { invalidateApproval(); setEditing(text); keepTyping(text) }}
      onSave={() => void saveEdit(editing)} onCancel={() => void cancelEdit()} before={<>
      {otherEdit && <div className="send-waiting" role="status">
        <span>Message changed. Current text: {inSentence(displayText(message.content))}</span>
        <button type="button" className="link-button" disabled={saving || !writable} onClick={() => { setEditBase(revision); invalidateApproval() }}>Keep my correction</button>
      </div>}
      {!writable && <div className="subtext" role="status">{unseen ? 'Another correction is saved. Copy your words before cancelling to review it.' : replaced ? 'This queue item is no longer available to edit. Your words are kept here.' : 'You can’t save this edit here right now.'}</div>}
      {editHeld && <SecretGuard key={editHeld.version} text={editHeld.text} spans={editHeld.spans} channelId={channelId} editing onSend={saveEdit} onCancel={invalidateApproval} />}
    </>} />
  )
  // Beside the row, not in it: the row's press and key handlers must not hear the dialog.
  return (
    // Media in the row are kept through an access check while this chat stays listed (useAccessScope).
    <ScopeChannel.Provider value={channelId}><MessagePlace.Provider value={{ channelId, messageId: message.id }}>
    {dialog === 'thread' && <CreateThreadDialog message={message} name={name} ctx={ctx} onClose={() => setDialog(null)} />}
    {dialog === 'forward' && <ForwardDialog message={message} name={name} ctx={ctx} onClose={() => setDialog(null)} />}
    {inBox && createPortal(editBox, inBox)}
    <MessageRow message={message} data-kept={bookmarked || undefined} className={`message${compact || said ? ' compact' : ''}${mine ? ' you' : ''}${needs ? ' needs' : ''}${mentioned ? ' mentioned' : ''}${failed ? ' failed' : ''}${privateReply ? ' private-reply' : ''}${message.local ? (message.local_failed !== undefined ? ' unsent' : waits ? ' waiting' : goesUp ? ' uploading' : ' sending') : ''}${replying || inBox ? ' replying' : ''}${going ? ' going' : ''}${lit ? ' highlight' : ''}${lastRead ? ' last-read' : ''}`} data-agent={message.author.bot && !mine ? '' : undefined} {...focusHome} data-row-action="" {...warm}
      acts={{ 'data-reply': !reads && !message.local && !privateReply && !closed && editing === null ? message.id : undefined, ...press, ...(!privateReply && { onKeyDown: onKey, onClick: (e) => (markOnAlt(e), tapTwice(e)) }), onPointerMove: handling('pointermove', moved), tabIndex: -1, role: 'article', 'aria-label': spokenName }}>
      {replyId &&
        (reference ? (
          <div className="reply-preview" {...pressable(() => onJump(reference.id))}>
            <span className="reply-spine" />
            {/* One run of text: a desktop lays its parts out in a row, a phone wraps them to two lines. */}
            <span className="reply-line">
              <span className="reply-avatar">
                <Avatar id={reference.author.id} size="inline" version={users.find((u) => u.id === reference.author.id)?.avatar} machine={writerMachine(reference.author, botName)} />
              </span>
              {named(reference.author.id, <>{message.mentions?.some((u) => u.id === reference.author.id) && reference.author.id !== message.author.id && '@'}{authorName(bots, reference.author, writerMachine(reference.author, botName))}</>, writerMachine(reference.author, botName))}
              <span className="reply-text" dir="auto">{lineOf(summary(reference, ctx.userName, ctx.channelName))}</span>
              {isVoiceNote(reference) ? <Icon name="mic" size={16} className="reply-media" /> : !reference.content && (reference.attachments.length > 0 || reference.embeds.length > 0) && <Icon name="image" size={16} className="reply-media" />}
            </span>
          </div>
        ) : (
          <MissingReply channelId={channelId} target={replyId} onJump={id => onJump(id, message.id)} />
        ))}
      {/* An answer to a press or a form (3, 5) names no command: he used none. */}
      {(contextCommand || (!reference && used && ![3, 5].includes(message.interaction_metadata?.type ?? 0))) && (
        <div className="reply-preview interaction">
          <span className="reply-spine" />
          {actor && <>
            <span className="reply-avatar">
              <Avatar id={actor.id} size="inline" version={users.find((u) => u.id === actor.id)?.avatar} />
            </span>
            {named(actor.id, nameOfUser(actor.id) ?? displayName(actor))}
          </>}
          <span className="reply-text">
            {actor && 'used '}{usedName ? <CommandName name={contextCommand ? null : usedName} title={contextCommand ? usedName : `/${usedName}`} className="used-command"><Icon name="apps" size={10} />{usedName}</CommandName> : contextCommand ? (actor ? 'a context menu command' : 'Context menu command') : 'a command'}
          </span>
        </div>
      )}
      {(compact || said) && <span className="row-time" title={fullStamp(writtenAt(message))}>{clock(writtenAt(message))}{silent && <SilentMark />}</span>}
      <div className="message-body">
        {!compact && !said && <MessageHead message={message} botName={botName} onSheet={onSheet} channelId={channelId} color={facts.nameColor(message.author.id, writerMachine(message.author, botName))} edited={receipt && message.edited_timestamp ? `Edited ${stamp(message.edited_timestamp)}` : undefined} />}
        {spoken && <div className="voice-note-label"><VoiceMark key={message.id} message={message} />Voice note</div>}
        <Folded said={said} message={message} ctx={ctx} open={whole} onOpen={setWhole}><NoAnswerScope value={away !== null}><Answers>
        {thinking ? <Thinking name={name} since={message.timestamp} /> : editing !== null && !inBox ? editBox : (
          jobView ? jobView : message.workspace ? <WorkspaceCard threadId={channelId} {...message.workspace} /> : message.secret_ask ? <SecretAskCard threadId={channelId} ask={message.secret_ask} /> : message.friend_job ? (said && message.friend_job.line ? <FriendJobTold channelId={channelId} was={message.friend_job} ctx={ctx} /> : <FriendJobCard channelId={channelId} was={message.friend_job} />) : spoken ? (!player && message.content && <div className="voice-transcript" dir={directionOf(message.content)}><PlainWords text={message.content} /></div>) : ask ? <PermissionCard ask={ask} components={message.components} interact={interact} /> : resume && !plan ? <ResumeRow content={message.content} controls={resume.controls} ctx={ctx} interact={interact} /> : note ? <VoiceNoteRow note={{ channel: message.channel_id, message: message.id }} said={errorText(message.content).error} {...note} interact={interact} onCuring={setCuring} /> : plan ? <PlanRow cause={plan} said={errorText(message.content).error} went={wentOn(message.content)} machine={writerMachine(message.author, botName)} controls={resume?.controls} interact={interact} /> : clicked !== null ? (
            <ClickedMarker label={clicked} style={message.clicked_style} at={message.edited_timestamp ?? null} arriving={asked.current} pressed={pressedHere.current} />
          ) : !v2 && !onlyEmbedLink(message.content, embeds) && (receipt || (settled ? <><SettledWait wait={settled} ctx={ctx} />{settledRest && <Markdown text={settledRest} ctx={ctx} runFooter />}</> : said ? <RelayedWords said={said} ctx={ctx} /> : message.author.writer ? <AgentWords text={message.content} ctx={ctx} /> : <Markdown text={message.content} ctx={ctx} runFooter={message.author.bot} />))
        )}
        {(editing === null || inBox) && !receipt && message.edited_timestamp && clicked === null && (!message.author.bot || used) && (
          <EditedMark at={message.edited_timestamp} />
        )}
        {forward && <Forwarded snapshot={forward} ctx={ctx} source={forwardSource} onSource={sourceOf(message, ctx)} attachments={forward.components?.length ? ((forward.flags ?? 0) & IS_COMPONENTS_V2 ? [] : unshown(forward.attachments ?? [], forward.components)) : forward.attachments ?? []} components={forward.components?.length ? <Components components={forward.components} ctx={ctx} interact={NO_INTERACT} disabled channelId={message.channel_id} files={forward.attachments ?? []} /> : null} />}
        <Embeds embeds={embeds} ctx={ctx} onRemove={removePreviews} />
        {/* Written beside it by who sent it: no transcript, whose note says so (voice_note). */}
        {player && !message.voice_note && message.content && <Markdown text={message.content} ctx={ctx} />}
        {player && <NotePlayer of={JSON.stringify([channelId, rowKey(message.id), message.author.id, sentPicture(player.url) ?? player.url])} channelId={channelId} messageId={message.id} sender={name} url={player.url} duration={player.duration_secs ?? message.voice_note?.duration_secs} waveform={player.waveform} originalSize={recording?.size} />}
        {/* Under the note, so the words that come later do not move it. */}
        {player && message.voice_note && !foldTranscript && message.content && <div className="voice-transcript" dir={directionOf(message.content)}><PlainWords text={message.content} /></div>}
        {foldTranscript && <VoiceWords words={message.content} />}
        {spoken && !player && (message.voice_note || attachments.length > 0) && (
          <div className="voice-unavailable" role="status">Recording unavailable</div>
        )}
        {message.not_shared?.length ? <NotShared what={message.not_shared} /> : null}
        {message.heard && (message.heard.length > HEARD_WHOLE ? <VoiceWords words={message.heard} files={withNote?.length} /> : <div className="voice-transcript" dir={directionOf(message.heard)}><SpokenWords text={message.heard} files={withNote?.length ?? 0} /></div>)}
        <Attachments numbered={(message.voice_marks?.length && withNote) || undefined} attachments={withNote ?? (spoken ? attachments.filter(a => a.id !== message.voice_note?.attachment_id && !/^(audio\/|application\/ogg)/i.test(a.content_type ?? '') && !/\.(ogg|opus|mp3|m4a|wav|webm)$/i.test(a.filename)) : attachments)} ctx={ctx} posted={posted} />
        {message.sticker_items?.length ? <Stickers items={message.sticker_items} /> : null}
        {message.poll && <PollCard key={message.id} initial={message.poll} channel={message.channel_id} message={message.id} readOnly={reads || !!message.origin || !!message.discord_echo} />}
        {linked.length > 0 && (
          <div className="inline-requests">
            {linked.map((r) => (
              <RequestCard key={r.id} request={r} />
            ))}
          </div>
        )}
        {components && <Components components={components} ctx={ctx} interact={interact} channelId={message.channel_id} files={message.attachments} posted={posted} onFirstOpened={pickerOpened} />}
        </Answers></NoAnswerScope></Folded>
        {(savedEdit !== null || unfinished !== null) && editing === null && <div className="send-waiting" role="status">Edit saved on this device <button className="link-button" onClick={beginEdit}>Review edit</button></div>}
        {message.local && (message.local_failed !== undefined || waits) && <SendState message={message} />}
        {(goesUp || (mine && message.local_failed === undefined && !waits && justUp(message))) && <UploadState message={message} goes={goesUp} followed={Boolean(message.inbox)} />}
        {message.local && message.local_failed === undefined && !waits && !goesUp && <BehindState message={message} />}
        {mine && (message.local ? message.local_failed === undefined && !waits && !goesUp && !justUp(message) : message.inbox) && <InboxState message={message} />}
        {mine && !message.local && <NotDelivered message={message} />}
        {(components || ask || resume || note) && <PressesWaiting channelId={channelId} messageId={message.id} />}
        {away && <AnswersAway machine={away} />}
        {privateReply && <div className="ephemeral"><Icon name="eye" size={16} full /><span>Only you can see this</span><span aria-hidden="true">•</span><button onClick={() => void orNotDone(api.dismissReply(channelId, message.id), 'Not dismissed.').then(() => store.dismissPrivateReply(channelId, message.id), onError)}>Dismiss message</button></div>}
        {reactionsShown?.length ? (
          <div ref={pills} className="reactions" {...focusHome}>
            {reactionsShown.map((r) => (
              <ReactionPill key={r.emoji} reaction={r} channelId={channelId} messageId={message.id} onToggle={() => toggle(r.emoji)} onList={() => showReactions(r.emoji)} still={!mayReact && (reads || !r.me)} />
            ))}
            {mayReact && <button className="reaction add" onClick={(e) => setPicker(e.currentTarget.getBoundingClientRect())} aria-label={W.addReaction} title={W.addReaction}>
              <Icon name="smile" size={20} />
            </button>}
          </div>
        ) : null}
        {picker && <ReactionPicker words={message.content} anchor={picker} guildId={store.guildOf(channelId)} onPick={(e) => { if (!mineOn(e)) void toggle(e) }} onClose={() => setPicker(null)} />}
        {tapPicker && <EmojiPicker anchor={tapPicker} guildId={store.guildOf(channelId)} onPick={setDoubleTap} onClose={() => setTapPicker(null)} />}
        {!feed && (message as Message & { thread?: { id: string } }).thread?.id !== channelId && message.id !== channelId && <StarterThread message={message} channelId={channelId} ctx={ctx} />}
      </div>
      {/* What a long press opens, for VoiceOver (and the iPhone's other ways in): not shown, out of the Tab order. */}
      {!privateReply && <button className="visually-hidden" tabIndex={-1} aria-label="More actions" onClick={(e) => openMenu(below(e.currentTarget))} />}
      {/* Not over the box he is editing in, whose corner it would lie on. */}
      {hot && !privateReply && !message.local && editing === null && shiftBar ? <div className="message-actions shift" role="toolbar" aria-label="Message actions">
        {/* Discord's with Shift held (MES0093): what the menu has, one press each; Pin and Delete do not ask (Delete offers Undo). */}
        {developerMode() && <button onClick={() => void copyText(message.id)} aria-label={W.copyMessageId} title={W.copyMessageId}><Icon name="copyId" size={20} /></button>}
        <button onClick={() => void copyText(`${shareOrigin()}/#/c/${channelId}/${message.id}`)} aria-label={W.copyMessageLink} title={W.copyMessageLink}><Icon name="link" size={20} /></button>
        <button onClick={() => store.markUnread(channelId, message.id)} aria-label={W.markUnread} title={W.markUnread}><Icon name="markUnread" size={20} /></button>
        {bookmarks && <button onClick={toggleBookmark} aria-label={bookmarked ? 'Remove Bookmark' : 'Bookmark Message'} title={bookmarked ? 'Remove Bookmark' : 'Bookmark Message'}><Icon name={bookmarked ? 'bookmarked' : 'bookmark'} size={20} /></button>}
        {pinOk && <button onClick={() => changePin(null)} aria-label={message.pinned ? W.unpinMessage : W.pinMessage} title={message.pinned ? W.unpinMessage : W.pinMessage}><Icon name="pin" size={20} /></button>}
        {!reads && <>
          {mayReact && <button onClick={(e) => setPicker(e.currentTarget.getBoundingClientRect())} aria-label={W.addReaction} title={W.addReaction}><Icon name="smile" size={20} /></button>}
          {!closed && <button onClick={() => onReply(message, false)} aria-label="Reply" title="Reply"><Icon name="reply" size={20} /></button>}
          <button onClick={() => setDialog('forward')} aria-label="Forward" title="Forward"><Icon name="forward" size={20} /></button>
        </>}
        {(mine || canManage) && <button className="danger" onClick={quickDelete} aria-label={W.deleteMessage} title={W.deleteMessage}><Icon name="trash" size={20} /></button>}
      </div> : hot && !privateReply && !message.local && editing === null && <div ref={quicks} className="message-actions" role="toolbar" aria-label="Message actions">
        {mayReact && quickEmoji(3).map((emoji) => (
          <button key={emoji} className={`quick${mineOn(emoji) ? ' on' : ''}`} onClick={() => toggle(emoji)} aria-pressed={mineOn(emoji)} aria-label={`React ${emoji}`} title={mineOn(emoji) ? `Remove ${emoji}` : `React ${emoji}`}>
            <Emoji emoji={emoji} />
          </button>
        ))}
        {mayReact && <i className="actions-rule" />}
        {mayReact && <button onClick={(e) => setPicker(e.currentTarget.getBoundingClientRect())} aria-label={W.addReaction} title={W.addReaction}>
          <Icon name="smile" size={20} />
        </button>}
        {/* As Discord's: Reply on another person's message, Edit on your own, then Forward; Pin is under More. */}
        {reads ? null : editable ? (
          <button onClick={beginEdit} aria-label="Edit" title="Edit">
            <Icon name="pencil" size={20} />
          </button>
        ) : !closed && (
          <button onClick={(e) => onReply(message, !e.shiftKey)} aria-label="Reply" title="Reply">
            <Icon name="reply" size={20} />
          </button>
        )}
        {!reads && (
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
    </MessageRow>
    </MessagePlace.Provider></ScopeChannel.Provider>
  )
})

// A reaction: click to add or remove yours; hover or keyboard focus names who reacted, a long press lists them.
/** His last press on each emoji that the hub's news does not have yet. `n`: which press. */
type PressedReactions = Readonly<Record<string, { on: boolean; n: number; answered?: true }>>
const NOT_PRESSED: PressedReactions = {}
const mineIn = (all: readonly ReactionSummary[] | undefined, emoji: string) => Boolean(all?.find((r) => r.emoji === emoji)?.me)
/** The hub's reactions with his presses on them. */
function withPressed(all: ReactionSummary[] | undefined, pressed: PressedReactions) {
  if (pressed === NOT_PRESSED) return all
  const shown = [...(all ?? [])]
  for (const [emoji, { on }] of Object.entries(pressed)) {
    const at = shown.findIndex((r) => r.emoji === emoji), was = shown[at] ?? { emoji, count: 0, me: false }
    if (was.me !== on) shown[at < 0 ? shown.length : at] = { emoji, count: was.count + (on ? 1 : -1), me: on }
  }
  return shown.filter((r) => r.count > 0)
}

function ReactionPill({ reaction: r, channelId, messageId, onToggle, onList, still }: { reaction: ReactionSummary; channelId: string; messageId: string; /** Seen, not pressed. */ still: boolean; /** Answers whether it was refused. */ onToggle: () => Promise<boolean>; onList: () => void }) {
  const [tip, setTip] = useState<DOMRect | null>(null)
  const timer = useRef(0)
  const touch = useRef(false)
  const press = usePress(onList)
  const [refused, setRefused] = useState(false)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const hide = () => (window.clearTimeout(timer.current), setTip(null))
  return (
    <button
      className={`reaction${r.me ? ' me' : ''}${refused ? ' refused' : ''}`}
      disabled={still}
      onClick={() => { setRefused(false); void onToggle().then((no) => { if (no) setRefused(true) }) }}
      onAnimationEnd={() => setRefused(false)}
      aria-pressed={r.me}
      aria-label={`${customName(r.emoji) ? `:${customName(r.emoji)}:` : r.emoji}, ${r.count} reaction${r.count === 1 ? '' : 's'}${r.me ? ', including yours' : ''}`}
      {...press}
      onPointerDown={(e) => ((touch.current = e.pointerType !== 'mouse'), hide(), press.onPointerDown(e))}
      // Right click is the message's menu; only a touch's long press lists the reactions.
      onContextMenu={(e) => touch.current && (e.stopPropagation(), press.onContextMenu(e))}
      onPointerEnter={(e) => {
        const el = e.currentTarget
        if (e.pointerType !== 'mouse' || !raises(el)) return
        timer.current = window.setTimeout(() => setTip(el.getBoundingClientRect()), 150)
      }}
      onPointerLeave={hide}
      onFocus={(e) => ringed(e.currentTarget) && setTip(e.currentTarget.getBoundingClientRect())}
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

// Said aloud in a thread's talk (Talk.tsx): the hub's Talk bot heard it and posted it as his.
const TalkMark = () => (
  <span className="silent-mark talk-mark" role="img" aria-label="Said aloud" title="Said aloud in a talk">
    <Icon name="headphones" size={16} />
  </span>
)

function replyTarget(message: Message) {
  return message.message_reference?.type === 1 ? undefined : message.message_reference?.message_id
}

// A missing row alone never proves deletion. Keep a bounded set of confirmed
// targets for this viewer and tab only, without keeping the original words.
const deletedKey = 'reply-deletions'
let deletedViewer = ''
const deletedTargets = new Set<string>()
function knownDeletions() {
  const viewer = store.settingsViewer()
  if (viewer !== deletedViewer) {
    deletedViewer = viewer
    deletedTargets.clear()
    try {
      const saved = JSON.parse(sessionStorage.getItem(deletedKey) ?? 'null')
      if (viewer && saved?.viewer === viewer && Array.isArray(saved.ids)) {
        for (const key of saved.ids.slice(-128)) if (typeof key === 'string') deletedTargets.add(key)
      }
    } catch { /* The in-memory record still works without session storage. */ }
  }
  return deletedTargets
}
store.onViewerChange(() => {
  deletedViewer = ''
  deletedTargets.clear()
  try { sessionStorage.removeItem(deletedKey) } catch { /* storage unavailable */ }
})
store.onEvent((type, data) => {
  if (type !== 'MESSAGE_DELETE' && type !== 'MESSAGE_DELETE_BULK') return
  const channel = data.channel_id
  if (!channel || !store.settingsViewer()) return
  // The referring row may still be on an older page or in an unopened chat.
  const removed: string[] = type === 'MESSAGE_DELETE' ? [data.id] : data.ids
  const ids = knownDeletions()
  for (const id of removed) {
    if (typeof id !== 'string' || !id) continue
    const key = `${channel}:${id}`
    ids.delete(key)
    ids.add(key)
    if (ids.size > 128) ids.delete(ids.values().next().value!)
  }
  try { sessionStorage.setItem(deletedKey, JSON.stringify({ viewer: deletedViewer, ids: [...ids] })) } catch { /* tab memory only */ }
})

// Mentions waiting in other channels, on the back button like Discord's.
// With the channel list folded (or behind the back button on a phone) every badge there is out of
// sight, so it is their sum outside this chat (inbox-count.ts). Counted here, so the chat is not drawn for them.
function BackBadge({ channelId }: { channelId: string }) {
  const elsewhere = useElsewhere(channelId)
  return <CountBadge count={elsewhere} className="back-badge" label={`${elsewhere} waiting for you elsewhere`} />
}

// A correction belongs to the author even if its row disappears. Offer
// read-only recovery without ever moving it into the message composer.
function MissingEdits({ channel, messages, loading }: { channel: Channel; messages: Message[]; loading: boolean }) {
  const viewer = useStore(d => d.viewerVersion)
  const pending = useStore(d => !!d.pendingAccess)
  const [ids, setIds] = useState(() => editIds(channel.id))
  const [open, setOpen] = useState<{ id: string; saved: EditProposal | null; unfinished: EditProposal | null; failed?: 'changed' | 'kept' } | null>(null)
  useEffect(() => {
    const refresh = () => setIds((was) => { const now = editIds(channel.id); return now.size === was.size && [...now].every((id) => was.has(id)) ? was : now })
    refresh()
    const off = store.onEvent((type, data) => {
      if ((type === 'MESSAGE_DELETE' || type === 'MESSAGE_DELETE_BULK') && data.channel_id === channel.id) refresh()
    })
    return () => { off() }
  }, [channel.id, viewer])
  // Which rows to offer is known only with the chat's history read and access settled. Meanwhile
  // (a reconnect or an access check) keep the rows already offered; only a settled answer removes one.
  const missing = useConfirmed(!loading && !pending,
    () => can(P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY, channel) ? [...ids].filter(id => !messages.some(m => m.id === id)) : [], [] as string[])
  return missing.map(id => {
    const draft = editDraft(channel.id, id)
    // Discard only the version shown when Review was opened. A rerender
    // during review must not quietly retarget that action to newer words.
    const reviewing = open?.id === id
    let saved: EditProposal | null, unfinished: EditProposal | null
    try {
      saved = reviewing ? open.saved : draft.read()
      unfinished = reviewing ? open.unfinished : draft.unfinished()
    } catch { return null }
    const words = unfinished ?? saved
    if (words === null) return null
    const discard = async () => {
      try {
        if (saved && (!unfinished || sameEdit(unfinished, saved))) await draft.change(saved, null)
        if (unfinished && sameEdit(draft.unfinished(), unfinished)) draft.typing(null)
        setOpen(null)
        setIds(editIds(channel.id))
      } catch {
        // Another window saved other words, or discarded them: those are what he looks at now, and
        // nothing of them goes until he says so again.
        try {
          const now = { saved: draft.read(), unfinished: draft.unfinished() }
          if (!sameEdit(now.saved, saved)) {
            setOpen(now.saved || now.unfinished ? { id, ...now, failed: 'changed' } : null)
            return setIds(editIds(channel.id))
          }
        } catch { /* This device's storage does not answer: said below. */ }
        setOpen({ id, saved, unfinished, failed: 'kept' })
      }
    }
    return <div key={id} className="missing-edit"><div className="send-waiting">
      <span>{knownDeletions().has(`${channel.id}:${id}`) ? 'Original message was deleted' : 'Original message not loaded'}</span>
      <button className="link-button" onClick={() => setOpen(reviewing ? null : { id, saved, unfinished })}>{reviewing ? 'Close' : 'Review edit'}</button>
      {reviewing && <button className="link-button" onClick={() => void discard()}>Discard edit</button>}
      </div>
      {reviewing && <div className="edit-box"><textarea dir="auto" aria-label="Saved correction" readOnly rows={Math.min(8, words.text.split('\n').length + 1)} value={words.text} /></div>}
      {reviewing && open.failed && <ErrorRow {...(open.failed === 'kept' && { retry: () => void discard() })}>{open.failed === 'kept' ? 'Couldn’t discard the saved edit' : 'Not discarded: it changed in another window'}</ErrorRow>}
    </div>
  })
}

function MissingReply({ channelId, target, onJump }: { channelId: string; target: string; onJump: (id: string) => void }) {
  const [deleted, setDeleted] = useState(() => knownDeletions().has(`${channelId}:${target}`))
  useLayoutEffect(() => {
    const check = () => setDeleted(knownDeletions().has(`${channelId}:${target}`))
    check()
    const off = store.onEvent(type => { if (type === 'MESSAGE_DELETE' || type === 'MESSAGE_DELETE_BULK') check() })
    return () => { off() }
  }, [channelId, target])
  const complete = useStore(d => {
    const page = d.messages[channelId]
    return page && !page.loading && !page.hasMore && !page.gaps?.length && !page.staleFrom && !page.initialPending && !page.initialFailed
  })
  const unavailable = deleted || complete
  const jump = () => onJump(target)
  return <div className="reply-preview missing" style={unavailable ? { cursor: 'default' } : undefined}
    {...(unavailable ? undefined : pressable(jump))}>
    <span className="reply-spine" />
    <span className="reply-text">{deleted ? 'Original message was deleted' : complete ? 'Original message unavailable' : 'Click to see the original message'}</span>
  </div>
}

// A message that cannot be drawn: who wrote it and its words, so nothing said is lost.
function PlainMessage({ message, name }: { message: Message; name: string }) {
  return (
    <LineRow message={message} className="message system">
      <Icon name="warn" size={16} />
      <span className="system-rename">
        <strong dir="auto">{name}</strong>{' '}
        <span dir="auto" style={{ whiteSpace: 'pre-wrap' }}>{hideSpoilers(displayText(messageWords(message)))}</span>{' '}
        <em>Some of this message could not be shown.</em>
      </span>
      <SystemTime timestamp={message.timestamp} />
    </LineRow>
  )
}

function SystemTime({ timestamp }: { timestamp: string }) {
  const full = fullStamp(timestamp)
  return <time className="message-time" dateTime={timestamp} title={full} aria-label={full}>{headTime(timestamp)}</time>
}

/** The way to a list, at the end of a line about the chat: no part of what the line says. */
const SeeAll = ({ what, open }: { what: string; open: () => void }) => (
  <span className="see-all"> See all <span className="with-stop"><button className="line-link" aria-label={`See all ${what}`} onClick={open}><strong>{what}</strong></button>.</span></span>
)

// A line about the chat (joined, pinned, renamed): its words wrap like a message's, and the time ends them.
function SystemLine({ message, icon, tone, lit, children }: { message: Message; icon: IconName; tone?: string; lit: boolean; children: ReactNode }) {
  return (
    <LineRow message={message} className={`message system${tone ? ` ${tone}` : ''}${lit ? ' highlight' : ''}`}>
      <Icon name={icon} size={20} />
      <span className="system-rename"><span>{children}</span><SystemTime timestamp={message.timestamp} /></span>
    </LineRow>
  )
}

// "X started a thread": the thread as a card you can open, like Discord's.
function ThreadCreated({ message, who, ctx, lit }: { message: Message; who: ReactNode; ctx: MarkdownContext; lit: boolean }) {
  const id = message.message_reference?.channel_id
  const thread = useStore((d) => (id && d.state ? byId(d.state.threads, id) : undefined))
  // The state lists every thread he can open, closed ones too: one it does not know was deleted, or is not his to see.
  const known = useStore((d) => Boolean(d.state))
  const threadName = plain(thread?.name ?? message.content, ctx.userName, ctx.channelName)
  return (
    <LineRow message={message} className={`message system thread-created${lit ? ' highlight' : ''}`}>
      {/* The thread glyph a thread's header carries, as Discord's row has, not a message bubble. */}
      <Icon name="thread" size={14} />
      <div className="clip">
        <span>
          {who} started a thread{threadName && <>: <strong dir="auto">{threadName}</strong></>}.<SeeAll what="threads" open={() => sessionActions.threads?.(message.channel_id)} />
        </span>
        <SystemTime timestamp={message.timestamp} />
        {id && (thread || !known) && <ThreadCard id={id} name={threadName} thread={thread} ctx={ctx} />}
      </div>
    </LineRow>
  )
}

// A message that seeded a thread (the thread has the message's id) carries its card, as in Discord. So does a command's
// answer that names the thread the command made ("Created new thread #hi"), where no message of the chat began that one.
function StarterThread({ message, channelId, ctx }: { message: Message & { thread?: { id: string } }; channelId: string; ctx: MarkdownContext }) {
  const made = message.thread ? undefined : madeBy(message), id = message.thread?.id ?? made ?? message.id
  // Asked by every message row on every event.
  const thread = useStore((d) => {
    const thread = d.state && byId(d.state.threads, id)
    return made && (thread?.parent_id !== channelId || d.messages[channelId]?.list.some((m) => m.id === made)) ? undefined : thread
  })
  if (!thread) return null
  return <ThreadCard id={thread.id} name={plain(thread.name ?? '', ctx.userName, ctx.channelName)} thread={thread} ctx={ctx} />
}
const madeBy = (message: Message) => {
  const by = message.author.bot ? message.interaction_metadata ?? message.interaction : undefined
  const [named, more] = by ? [...(message.content ?? '').matchAll(/<#(\d+)>/g)].map((m) => m[1]!) : []
  const after = by && named && !more ? snowflakeTime(named) - snowflakeTime(by.id) : -1
  return after >= 0 && after < 60_000 ? named : undefined
}

function ThreadCard({ id, name, thread, ctx }: { id: string; name: string; thread?: Channel; ctx: MarkdownContext }) {
  const session = useSession(id)
  const last = useLast(thread?.id)
  const age = useThreadAge(last ? snowflakeTime(last) : undefined)
  const writer = useLastWriter(id)
  const preview = useDmPreview(id), tip = preview?.id === last ? preview : undefined
  const state = useStore(d => d.state)
  const user = last && writer && state && thread && can(P.READ_MESSAGE_HISTORY, thread) ? userById(state.users, state.user_aliases?.[writer] ?? writer) : undefined
  const author = user && { ...user, writer: tip?.writer }
  const machine = writerMachine(author, machineOf(state, thread))
  const label = authorName(state?.machine_bots, author, machine)
  const count = useMessageCount(id)
  // Only with its writer shown: the words of a message he may not read stay out, as its writer does.
  const content = (author && tip?.content) || session?.lastStep || ''
  // Use the same non-interactive, spoiler-safe text as the DM list.
  const words = lineText({ content, writer: author?.writer, attachments: (author && tip?.attachments) || 0, carries: (author && tip?.carries) || undefined }, ctx.userName, ctx.channelName)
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
        <StateDot state={shownState(session)} session={session} />
        <span dir="auto">{name}</span>
        {/* Discord's "37 Messages ›"; its iPhone app shows the number alone, and says the word to a reader. */}
        <span className="thread-card-count num" aria-label={count ? `${count} ${count === 1 ? 'Message' : 'Messages'}` : undefined}>
          <span>{count ? <>{count}<span className="thread-card-word"> {count === 1 ? 'Message' : 'Messages'}</span></> : 'Open'}</span>
          <Icon name="chevron" size={12} />
        </span>
      </span>
      <span className="thread-card-meta">
        {author && state && <span className="thread-card-author" style={{ color: authorColor(state, thread, author.id, machine) }}>
          <Avatar id={author.id} machine={machine} size="inline" version={author.avatar} />
          {author.bot && <BotTag />}
          <span dir="auto">{label}</span>
        </span>}
        {/* Discord's: the newest message's words; an agent's last step when the hub gave none. */}
        {words && <span className="thread-card-last" dir={directionOf(words)}>{isRunFooter(content) ? <em>{words}</em> : words}</span>}
        {age && <span className="muted num">{age}</span>}
        {!words && !last && <span className="thread-card-last quiet">There are no recent messages in this thread.</span>}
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
        <span className="search-label">{guild ? <Led lead="Search " text={guild} /> : 'Search'}</span>
        <Icon name="search" size={16} />
      </button>
    </div>
  )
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
  const text = error ? 'Could not check the thread.' : late ? `The bot accepted /${name}. No reply yet.` : `Waiting for /${name}`
  useEffect(() => {
    say(text)
    return () => say('')
  }, [text, say])
  return <div className="footer-line command-receipt" data-row-action="">
    <span>{late || error ? text : <WaitLine>{text}</WaitLine>}</span>
    {late && <><small>Ref {id}</small><button className="link-button" disabled={checking} onClick={() => void refresh()}><WaitsLink on={checking} failed={error}>Check for reply</WaitsLink></button></>}
    <button className="icon-button" aria-label="Dismiss command status" onClick={dismiss}><Icon name="close" /></button>
  </div>
}

const when = (iso: string) => {
  return nearDay(iso).toLowerCase() || `on ${dayLine(iso)}`
}

// A try that comes through at once is not told of: a line that comes and goes in a moment says nothing.
const TRIES_MS = 2000
/** Whether what began at `since` has gone on for `ms`; never longer than that from when it is first seen here. */
function useLasts(since: number | null, ms: number) {
  const [lasted, setLasted] = useState<number | null>(null)
  useEffect(() => {
    if (since === null) return
    const id = window.setTimeout(() => setLasted(since), Math.min(ms, Math.max(0, since + ms - hubNow())))
    return () => window.clearTimeout(id)
  }, [since, ms])
  return since !== null && (lasted === since || hubNow() - since >= ms)
}

type Item = { kind: 'message'; message: Message; compact: boolean; switched?: Message } | { kind: 'steps'; id: string; messages: Message[]; head: boolean; after?: string; before?: string } | { kind: 'retries'; id: string; messages: Message[]; head: boolean; trying: boolean } | { kind: 'day'; id: string; label: string; count?: number }

/** What a press on a forwarded message's source opens: that message where it is named, else its chat. */
function sourceOf({ message_reference: from }: Message, ctx: MarkdownContext) {
  const { channel_id: channel, message_id: message } = from ?? {}
  if (!channel) return
  if (message && ctx.openMessage) return () => ctx.openMessage!(channel, message)
  return ctx.openChannel && (() => ctx.openChannel!(channel))
}

// Whether `message` joins the group `prev` is in, so it shows no head of its own.
// A turn said aloud (talk) keeps its head, where its mark is shown.
const follows = (prev: Message | undefined, message: Message) => Boolean(prev && !prev.private_reply && !message.private_reply && !prev.friend_job && !message.friend_job && !keepsHead(message) && !message.talk && sameWriter(prev, message) && !message.message_reference && !message.interaction_metadata && !message.interaction && (prev.type === 0 || prev.type === 19 || prev.type === 20) && sentAt(message) - sentAt(prev) < 7 * 60_000 && (!(message.written || prev.written) || Math.abs(Date.parse(writtenAt(message)) - Date.parse(writtenAt(prev))) < 7 * 60_000))

// `gaps`: no group runs across one. A gap lies between the rows on either side of the message
// it was recorded after, whether or not that message is a row here.
function items(list: Message[], over: ReadonlySet<string>, gaps?: Gap[], reveal?: string, thread = false): Item[] {
  const out: Item[] = []
  let prev: Message | undefined
  let before: Message | undefined
  // The newest steps, until the message after them is met: those two messages say which steps are meant.
  let fold: Extract<Item, { kind: 'steps' }> | undefined
  let skip = 0
  // The day the rows are in, from its midnight to the next.
  let day = 0, nextDay = 0
  const enter = (sent: number) => {
    day = new Date(sent).setHours(0, 0, 0, 0)
    nextDay = new Date(day).setDate(new Date(day).getDate() + 1)
  }
  for (const [at, message] of list.entries()) {
    // A try that is over is no row, unless a link leads to it.
    if (at < skip || (over.has(message.id) && message.id !== reveal)) continue
    const sent = sentAt(message)
    if (sent < day || sent >= nextDay) {
      enter(sent)
      out.push({ kind: 'day', id: `day-${message.id}`, label: dayLine(message.timestamp) })
      prev = undefined
    }
    const cut = Boolean(before && gaps?.some((g) => !snowflakeGt(before!.id, g.after) && snowflakeGt(message.id, g.after)))
    // Across a gap nobody can say which steps belong here.
    const above = cut ? undefined : before?.id
    if (cut) prev = fold = undefined
    before = message
    const last = cut ? undefined : out.at(-1)
    // A folded step, retry or model receipt normally has no row of its own.
    // A direct link needs the actual message, not its group's summary.
    if (message.id === reveal) {
      if (fold) fold.before = message.id
      fold = undefined
      out.push({ kind: 'message', message, compact: false })
      prev = message
      continue
    }
    if (!message.private_reply && !message.interaction_metadata && isToolOnly(message)) {
      if (last?.kind === 'steps' && sameWriter(last.messages[0]!, message)) last.messages.push(message)
      else {
        if (fold) fold.before = message.id
        out.push((fold = { kind: 'steps', id: message.id, messages: [message], head: !follows(prev, message), after: above }))
      }
      prev = message
      continue
    }
    if (fold) fold.before = message.id
    fold = undefined
    // The retry lines right before the failure they led to are one line, as are those of a run that is still trying.
    if (isRetryOnly(message)) {
      let end = at
      while (end < list.length && list[end]!.id !== reveal && isRetryOnly(list[end]!) && sameWriter(list[end]!, message)) end++
      const next = list[end], trying = !next || !sameWriter(next, message) || !isFailure(next)
      if (!trying || !(reveal && next?.id === reveal) && tryWords(message.content)) {
        out.push({ kind: 'retries', id: message.id, messages: list.slice(at, end), head: !follows(prev, message), trying })
        prev = before = list[end - 1]
        enter(sentAt(before!))
        skip = end
        continue
      }
    }
    // Kimaki's "Switched model to …" line right after a /model receipt says the same thing again.
    if (last?.kind === 'message' && last.message.type !== 23 && !last.switched && message.author.bot && sameWriter(last.message, message) && (last.message.interaction_metadata ?? last.message.interaction)?.name === 'model' && !last.message.components?.length && isModelReceipt(last.message.content) && switchedLine(message.content)) {
      last.switched = message
      prev = message
      continue
    }
    // Another agent's line parts nothing, as the steps do not: what the chat's own agent says goes on after it.
    if ((thread || message.friend_job) && folds(message)) {
      out.push({ kind: 'message', message, compact: true })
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
const rowId = (item: FeedItem) => (item.kind === 'message' ? item.message.id : item.id)
// The least it can be tall (late-rows.ts): its lines of words, with no picture, card or name over them and no address in full. What
// folds is one line, and a long one may be folded too.
const rowLow = (item: FeedItem) => {
  if (item.kind !== 'message' || folds(item.message)) return 24
  const lines = item.message.content.replace(/https?:[^\s)>]+/g, '').split('\n').reduce((n, line) => n + (line ? 1 : 0) + Math.floor((line.length * 6) / innerWidth), 0)
  return 22 * Math.min(Math.max(lines, 1), 12)
}

// The headline shape of a post, numbers and hashes blanked: "Deployed build #".
function signature(m: Message): string {
  if (m.private_reply || m.interaction_metadata || m.interaction) return ''
  const head = (m.content || m.embeds[0]?.title || m.embeds[0]?.description || '').split('\n').find((l) => l.trim()) ?? ''
  return plain(head).toLowerCase().replace(/0x[0-9a-f]+|[\d.,:%$£€+-]+/g, '#').replace(/\s+/g, ' ').slice(0, 40)
}

const RUN_MIN = 3
// An output feed: day dividers with counts, and a day's look-alike posts folded behind the newest one,
// also when others came in between, so that what is said only once stands out.
function feedItems(list: Message[]): FeedItem[] {
  const out: FeedItem[] = []
  const day = (m: Message) => new Date(m.timestamp).toDateString()
  for (let i = 0; i < list.length; ) {
    const d = day(list[i]!)
    let end = i
    while (end < list.length && day(list[end]!) === d) end++
    out.push({ kind: 'day', id: `day-${list[i]!.id}`, label: dayLine(list[i]!.timestamp), count: end - i })
    const alike = new Map<string, Message[]>()
    const today = list.slice(i, end).map((m) => {
      const sig = signature(m), same = (sig && alike.get(sig)) || []
      if (sig) alike.set(sig, same)
      same.push(m)
      return [m, same] as const
    })
    for (const [m, same] of today) {
      if (same.length < RUN_MIN) out.push({ kind: 'message', message: m, compact: false })
      else if (m === same.at(-1)) out.push({ kind: 'run', id: `run-${same[0]!.id}`, messages: same })
    }
    i = end
  }
  return out
}

const clip = (text: string, n: number) => (text.length > n ? `${cutTo(text, n - 1).trimEnd()}…` : text)
// Discord's iPhone app names a thread in quotes; a long name loses its end and the closing quote.
const threadQuote = (title: string) => `"${title.length > 22 ? inSentence(clip(title, 22)) : `${inSentence(title)}"`}`

// The output panel: the newest pinned bot message, kept on top and updated in place.
function usePanel(channelId: string, output: boolean) {
  const list = useStore((d) => d.messages[channelId]?.list)
  const pinnedKey = (list ?? []).filter((m) => m.pinned).map((m) => m.id).join(',')
  const { pins, remove } = usePins(output ? channelId : '', pinnedKey)
  const pin = pins?.find((m) => m.author.bot)
  // Prefer the loaded copy: it carries live edits.
  return [pin ? (list?.find((m) => m.id === pin.id) ?? pin) : null, remove] as const
}

// In place of a message's buttons once one was pressed and the bot answered (Discord shows a grey
// "clicked" line): a tick in the pressed button's colour, "Chose", the label, and when. Where the
// buttons stood on the screen it fades in. The tick draws itself where he pressed: one press can answer other copies of
// the same question on the screen too, and those only change.
const CLICKED_TONE: Record<number, string> = { 1: 'primary', 3: 'success', 4: 'danger' }
function ClickedMarker({ label, style, at, arriving, pressed }: { label: string; style?: number; at: string | null; arriving: boolean; pressed: boolean }) {
  const tone = (style !== undefined && CLICKED_TONE[style]) || 'neutral'
  return (
    <div className={`clicked-marker ${tone}${arriving ? ' arriving' : ''}${arriving && pressed ? ' pressed' : ''}`}>
      <Icon name="check" size={14} />
      <span>Chose</span>
      <span className="clicked-label" dir="auto">{label}</span>
      {at && <time className="clicked-at" dateTime={at} title={stamp(at)}>{clock(at)}</time>}
    </div>
  )
}

// Look-alike posts folded behind the newest: "83 more like this".
function Run({ messages, render, picked, reveal }: { messages: Message[]; render: RenderMessage; picked: Set<string> | null; reveal?: { id: string } }) {
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => { if (reveal) setOpen(true) }, [reveal])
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
  const [late, setLate] = useState(() => hubNow() >= deadline)
  useEffect(() => {
    if (late) return
    const timer = window.setTimeout(() => setLate(true), Math.min(deadline - hubNow(), 2 ** 31 - 1))
    return () => window.clearTimeout(timer)
  }, [late, deadline])
  return late
    ? <div className="thinking failed"><Icon name="warn" size={16} />The application did not respond</div>
    : <div className="thinking" role="status"><WorkingDots /><em>{inSentence(name)} is thinking…</em></div>
}

// How long the run has gone, from its own start (working.ts), never from its last message or
// typing. It sits on the line above the message box, which keeps its place: nothing joins or
// leaves the end of the chat while the agent runs. Once the run is over it stands still.
function WorkingFor({ work, line, going }: { work: Work; line: RunLine; going: boolean }) {
  const [, tick] = useState(0)
  const now = useRef(work)
  now.current = work
  useEffect(() => {
    if (!going) return
    const say = () => line.says(now.current.began(), now.current.elapsed())
    say()
    const turn = () => { tick((n) => n + 1); say() }
    const stop = whileChatShows(() => eachSecond(() => now.current.elapsed(), turn), turn)
    return () => { stop(); line.goes() }
  }, [line, going])
  const ran = useRef(0)
  if (going) ran.current = work.elapsed()
  return <span className="working-for"> · {duration(ran.current)}</span>
}

// "● 3 Online" under a channel's name (a phone's header): counted as its member list counts.
function OnlineHere({ channel }: { channel: Channel }) {
  const kept = useStore((d) => d.keptAt !== undefined)
  const presence = usePresences()
  const state = useStore((d) => d.state)
  const away = useAwaySaid(kept)
  if (!state) return null
  // Drawn from what the device kept, nobody is known to be online: the line holds its place, or the name above it would move.
  if (kept) return <span className="chat-sub sub-online" aria-hidden="true">{away ? '\u00a0' : <Unread of="12 Online" />}</span>
  const { rows, isOn } = memberRows(state, channel, presence)
  const n = rows.filter(isOn).length
  return <span className="chat-sub sub-online"><i className="presence online" aria-hidden />{n} Online</span>
}

// Job cards change independently of the message list, even in a chat without a footer.
// Keep the end in the same commit as the cards. Subscribing here lets progress tick
// without redrawing the whole chat or running the new-message and read logic.
function JobHistory({ channelId, follow }: { channelId: string; follow: Following }) {
  useReadJobs(channelId)
  const jobs = useJobs(channelId)
  useLayoutEffect(() => { follow.grew() }, [follow, jobs])
  return null
}

// A run on the line: the agent's dots, his words and its time, and beside them who else types. When it is over the dots
// draw into a tick or a cross where they stood, and the words go (send-way.css, .line-part). Where what it left running goes
// on, they empty in place instead: nothing has come to its end.
const RUN_END = { done: 'M3.5 7.5 7.3 11.2 14.5 3', failed: 'M4.5 2.5 13.5 11.5M13.5 2.5 4.5 11.5' }
function RunPart({ work, says, watch, sleep, ends }: { work: Work; says: Says; watch: RunLine; sleep: ReturnType<typeof useSleep>; ends: Ends | null }) {
  const going = says === 'work'
  const names = useRef(work.names), also = useRef<HTMLSpanElement>(null), typed = useRef<ReactNode>(null)
  if (going) names.current = work.names
  const typing = work.typing.length > 0
  if (typing) typed.current = whoTypes(work.typing)
  const drawn = useFades(typing, also)
  return <>
    <span className="run-mark" data-tip={says === 'background' ? 'In the background' : undefined}><WorkingDots />{isMark(says) && <svg className={`run-end ${says}`} viewBox="0 0 18 14"><path pathLength="1" d={RUN_END[says]} /></svg>}</span>
    {says === 'background' ? <BackgroundWords sleep={sleep} ends={ends} /> : <span className="num run-words">
      <strong>{together(names.current.map(inSentence))}</strong> {are(names.current)} working<WorkingFor work={work} line={watch} going={going} />
      {drawn && <span ref={also} className="fades" data-gone={!typing || undefined}> · {typed.current}</span>}
    </span>}
  </>
}
const are = (names: string[]) => (names.length > 1 ? 'are' : 'is')
const whoTypes = (names: string[]) => (names.length > 3 ? 'Several people are typing' : <><strong>{together(names.map(inSentence))}</strong> {are(names)} typing</>)

/** What he scheduled here and that did not go. A press opens the list, where it can be sent now, moved or dismissed. */
function UnsentLink({ channelId, count }: { channelId: string; count: number }) {
  return <button className="link-button scheduled-link unsent num" onClick={() => sessionActions.scheduled?.(channelId)}>
    <Icon name="error" size={14} />
    {count} scheduled {count === 1 ? 'message' : 'messages'} not sent
  </button>
}

// Above the message box: who is working or typing, else when the agent sleeps until, else what is
// scheduled here. The line lies over room the chat keeps for it at its end (.status-room), so it
// never changes the chat's height. In a thread whose agent takes it, the same line also says at its
// far end what waits in its queue (SendWay.tsx). On a desktop as on a phone the line is above the
// message box, never inside its panel. What it says goes through one place (line-state.ts) and
// moves in one way (LineParts.tsx).
function FooterStatus({ channelId, scheduled, unsent, next, onJump }: { channelId: string; scheduled: number; unsent: number; /** When the first of them goes. */ next: number | null; onJump?: (messageId: string) => void }) {
  const work = useWork(channelId)
  const watch = useMemo(() => new RunLine(), [channelId])
  // A long job running here keeps its progress in view as the chat moves on (jobs.ts); a click goes to its card.
  const jobs = useJobs(channelId)
  const sleep = useSleep(channelId, work.busy)
  const background = useInBackground(channelId), ends = useStore((d) => sampledEnds(toldSession(d, channelId)) ?? null)
  const end = useStore((d) => runEnd(toldSession(d, channelId)))
  // What it did when it was last heard of, also of one the app only opened on.
  const unheard = useStore((d) => { const s = d.sessions[channelId]; return shownState(s) === 'unheard' ? unheardWords(s!) : null })
  // Whose run is out of reach, or who would have to answer what he wrote last and is not there. A message the hub keeps
  // for its agent says under itself whom it waits for.
  const away = useAwayMachine(channelId), asked = useStore((d) => { const last = d.messages[channelId]?.list.at(-1); return !last?.inbox && last?.author.id === d.state?.me.id })
  const lost = useStore((d) => { const s = toldSession(d, channelId); return s?.activity?.outOfReach ? s.machine : null }) ?? (asked ? away : null)
  const typed = useHasDraft(channelId), nobody = useStore((d) => (typed || awaitsAnswer(d, channelId)) && nobodyHere(d, channelId))
  // Only the hub's owner can, and Setup and health is where.
  const connects = useStore((d) => d.state?.hub_owner === true && d.state.features?.includes('setup-health') === true)
  const lostWords = awayAround(useComputer(lost))
  const machineName = useMachineName()
  const slot = useRef<HTMLDivElement>(null)
  const { says, thing } = useLineState({
    work: work.busy && !unheard,
    end,
    rest: work.typing.length ? 'typing' : unsent > 0 ? 'unsent' : unheard ? 'unheard' : lost !== null ? 'lost' : background ? 'background' : sleep ? 'sleep' : scheduled > 0 ? 'scheduled' : nobody ? 'nobody' : null,
  })
  const part = useLineMotion(slot, thing, says)
  useRunAloud(channelId, says, slot, useStore((d) => (d.sessions[channelId]?.state === 'waiting' ? d.sessions[channelId]!.ask?.messageId ?? null : null)))
  return <div ref={slot} className="status-line" data-place={ROW_PLACE}>
    <SendStrip channelId={channelId} busy={work.busy} jobs={jobs} onJump={onJump} onEdit={id => editors.get(id)?.()}>
      {thing && <LinePart key={thing} part={part} says={says}>
        {says === 'typing' ? <><span className="busy-dot" /><span className="num">{whoTypes(work.typing)}</span></>
          : says === 'unheard' ? <span className="num"><Said state="unheard" dot>{unheard}</Said>{lost && <>&nbsp;· {lostWords[0]}<strong>{machineName(lost)}</strong>{lostWords[1]}</>}</span>
          : says === 'lost' ? <span className="num">{lostWords[0]}<strong>{lost && machineName(lost)}</strong>{lostWords[1]}</span>
          : says === 'nobody' ? <span>No agent answers here yet{connects && <> · <button className="link-button connect-one" onClick={() => sessionActions.settings?.('health')}>Connect one</button></>}</span>
          : says === 'sleep' ? sleep && <AsleepPart channelId={channelId} sleep={sleep} />
          : says === 'unsent' ? <UnsentLink channelId={channelId} count={unsent} />
          : says === 'scheduled' ? (
            <button className="link-button scheduled-link num" onClick={() => sessionActions.scheduled?.(channelId)}>
              <Icon name="clock" size={14} />
              {scheduled} scheduled {scheduled === 1 ? 'message' : 'messages'}{next && ` · ${scheduled > 1 ? 'next ' : ''}${remindTime(next)}`}
            </button>
          ) : <RunPart work={work} says={says} watch={watch} sleep={sleep} ends={ends} />}
      </LinePart>}
    </SendStrip>
  </div>
}

// The fade's height above the line over the message box (08-composer.css, --fade-above).
const UNDER_PX = 54
// What one read of a chat's newest messages holds (api.ts).
const PAGE = 50
// What was written longer ago than this was missed, and is there at once.
const NEWS_MS = 5000
// So long a chat he has opened comes to rest: a picture that finds its size meanwhile takes it at once. Once he presses
// something in it he looks on, and what that brings glides.
const OPENING_MS = 1000
// A hole that closes by itself, after a wake or as a chat opens, needs no counting.
const COUNT_MS = 600

// `done` once `pane` stands still where it is shown: no scroll of it for 160 ms (a glide to a row is a
// scroll on each frame, with a `scrollend` after each), nothing moves it (a slide of the chat around it, a ghost of the chat it replaces), and the page is in
// view. At most 3 s, so a list that live rows keep nudging is not held forever.
function stillList(pane: HTMLElement, done: () => void) {
  const from = performance.now()
  let scrolled = from
  const listeners = new AbortController()
  listen(pane, 'scroll', () => { scrolled = performance.now() }, { passive: true, signal: listeners.signal })
  const moved = (a: Animation) => {
    const el = a.playState === 'running' && a.effect instanceof KeyframeEffect ? a.effect.target : null
    return !!el && !el.closest('.message') && (el.contains(pane) || el.classList.contains('chat-ghost'))
  }
  const frame = () => {
    if (!pane.isConnected) return listeners.abort()
    const now = performance.now()
    const still = now - scrolled >= 160 && !document.getAnimations().some(moved) && document.visibilityState === 'visible'
    if (still || now - from > 3000) {
      listeners.abort()
      return done()
    }
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

const undrawn = (m: Message) => Boolean(m.board_carrier) || (m.type === 21 && !m.content)

const CrumbName = ({ name, channel }: { name: string; channel?: Channel }) => <><Icon name={channel ? channelIcon(channel) : 'hash'} size={18} /><span className="crumb-parent-label" dir="auto">{name}</span></>

// Whether everything new up to this message stands in view, whole, with nothing new above it that is not here: then he has read so far.
function newInView(el: HTMLElement, page: ChannelMessages | undefined, read: string, to: string) {
  if (!page || !snowflakeGt(to, read) || (page.staleFrom && snowflakeGt(to, page.staleFrom)) || page.gaps?.some((g) => snowflakeGt(g.before, read) && snowflakeGt(to, g.after))) return false
  const rows = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')], view = el.getBoundingClientRect()
  if (page.hasMore && !rows.some((m) => !snowflakeGt(m.id.slice(2), read))) return false
  const fresh = rows.filter((m) => snowflakeGt(m.id.slice(2), read) && !snowflakeGt(m.id.slice(2), to)).map((m) => m.getBoundingClientRect())
  return fresh.length > 0 && fresh.every((r) => r.top >= view.top - 1 && r.bottom <= view.bottom + 1)
}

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
  moveStep('chat')
  // Not in memory yet: what this device kept of the chat (message-cache.ts) draws it from the first
  // frame, and the store takes the same page over as the chat loads.
  // Never once the hub said he may not read it.
  const mayRead = historyGiven(channel)
  const keptEntry = useMemo(() => { const list = mayRead ? keptPage(channel.id) : undefined; return list?.length ? { list, hasMore: !keptWhole(channel.id), loading: true, kept: true as const } : undefined }, [channel.id, mayRead])
  const entry = useStore((d) => d.messages[channel.id]) ?? keptEntry
  const { asked, waiting } = useWorkspaceWaiting(channel.id, entry?.list)
  const { replyTo, replyPing } = useReply(channel.id, entry?.list, Boolean(entry && !entry.loading && !entry.initialPending))
  // Shift-clicking Reply starts the reply without pinging the author, as on Discord.
  const [drawing, setDrawing] = useState<(ToDraw & { message: Message; left?: Drawn }) | null>(null)
  const setDrawingOn = useCallback((message: Message, { url, name, width, height, seen }: ToDraw) => setDrawing({ message, url, name, width, height, seen }), [])
  const [replies, setReplies] = useState(0)
  const startReply = useCallback((m: Message, ping = true) => { setReply(channel.id, { id: m.id, ping, message: m }); setReplies((n) => n + 1) }, [channel.id])
  const [receipts, setReceipts] = useState<Array<{ id: string; name: string; channelId: string }>>([])
  const [said, setSaid] = useState('')
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  // The header's name field. One that comes back with a name not saved (RenameThread.tsx) as the chat
  // opens leaves the focus where it is, so a message typed then is not typed into the name.
  const givenBack = () => { const text = split?.headless ? undefined : offeredName(channel.id); return text ? { text, focus: false } : null }
  const [renaming, setRenaming] = useState<{ text: string; focus: boolean } | null>(givenBack)
  const rename = (name: string) => setRenaming({ text: unsavedName(channel.id) ?? name, focus: true })
  const nameField = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => { if (renaming?.focus) nameField.current?.focus() }, [renaming?.focus])
  useEffect(() => { if (renaming) nameOffered(channel.id) }, [renaming, channel.id])
  const viewer = store.settingsViewer()
  const [nameOwner, setNameOwner] = useState(viewer)
  if (nameOwner !== viewer) {
    setNameOwner(viewer)
    setRenaming(givenBack)
  }
  // What went wrong here, said over this chat's box; about finding a message in it, only while it is open.
  const fail = useCallback((why: unknown) => void store.fail(why, { chat: channel.id }), [channel.id])
  const failHere = useCallback((text: string) => { opens.current(); void store.fail(text, { chat: channel.id, here: true }) }, [channel.id])
  const scheduledHere = useStore((d) => d.scheduled.filter((s) => s.channel_id === channel.id && s.status === 'pending').length)
  const unsentHere = useStore((d) => d.scheduled.filter((s) => s.channel_id === channel.id && s.status === 'failed').length)
  const scheduledNext = useStore((d) => d.scheduled.find((s) => s.channel_id === channel.id && s.status === 'pending')?.next_at ?? null)
  const schedulesOn = useStore((d) => d.reminders !== null)
  // Scrolled a screen or more above the newest.
  const [away] = useState(() => new Told(false))
  const [caughtUp, setCaughtUp] = useState(false)
  // What he passed by on the way to the newest (the arrow, a message sent from far above it): read, and yet it keeps its line
  // and its bar for as long as he is in the chat, or until he has gone through it. The bar is his way back to where he was.
  const [passed, setPassed] = useState<{ after: string; through: string }>()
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
  const [reveal, setReveal] = useState<{ id: string }>()
  // The message a jump has just landed on, lit for two seconds. The row draws it from this: a class
  // put on the element by hand went with the element when the list made a new one for the same
  // message (the New messages line above it leaving once he has caught up), or when React wrote
  // the row's classes again.
  // Its two seconds are counted from when the list is at rest on it (stillList): it is lit at once, but
  // its light holds (data-lit-waits on the list) while a smooth scroll or the chat's arrival slide is
  // still moving it, so a slow device does not spend the light before the message stands still.
  const [lit, setLit] = useState<string>()
  const litOut = useRef(0)
  const lighting = useRef(0)
  const light = (id: string) => {
    window.clearTimeout(litOut.current)
    const at = ++lighting.current, pane = scroller.current
    pane?.setAttribute('data-lit-waits', '')
    setLit(id)
    const count = () => {
      if (at !== lighting.current) return
      pane?.removeAttribute('data-lit-waits')
      litOut.current = window.setTimeout(() => setLit(undefined), 2000)
    }
    if (pane) stillList(pane, count)
    else count()
  }
  useEffect(() => () => { lighting.current++; window.clearTimeout(litOut.current) }, [])
  const retryFirst = useRef<HTMLDivElement>(null)
  const waitingJump = useRef<(() => void) | null>(null)
  // Jump to present pressed while the newest messages were still on their way, and no hand since.
  const awaitsPresent = useRef<number>(undefined)
  useEffect(() => () => {
    follow.stop(null)
    jumping.current++
  }, [])
  // The place the reader left this chat at, until it is restored or given up.
  // On a hash change the channel can commit before the message request
  // arrives as a prop. The cached tail must not be read during that commit.
  const hasDestination = Boolean(jumpTo || /^#\/c\/(\d+)\/\d+/.exec(location.hash)?.[1] === channel.id)
  const [asLeft] = useState(() => hasDestination ? undefined : placeIn(channel.id))
  // A link or a search result opens the chat at a message that is not here yet, and so can the place he left it at, in a
  // chat let go of since: until it is here, or cannot be had, or the hub takes too long, the outlines stand. (The newest
  // page came first: he was shown the end, and taken away from it.)
  const [bound, setBound] = useState(() => hasDestination ? jumpTo?.messageId ?? /^#\/c\/\d+\/(\d+)/.exec(location.hash)?.[1] : asLeft?.rows[0]?.id)
  useEffect(() => {
    if (!bound) return
    const late = window.setTimeout(() => setBound(undefined), BOUND_MS)
    return () => window.clearTimeout(late)
  }, [bound])
  const place = useRef(asLeft?.rows)
  // The messages jumped to, each with the number of its last jump: what is folded in them is open (found.ts).
  const [found, setFound] = useState<ReadonlyMap<string, number>>(() => new Map(asLeft?.open.map((id) => [id, 0])))
  const restoring = useRef(false)
  // He opens the chat at a place that is not its end, and is not there yet: `hub` while its messages are asked for.
  const opensAt = useRef<'place' | 'hub' | null>(hasDestination || place.current ? 'place' : null)
  const opens = useRef(() => {})
  useEffect(() => ownScroll(scroller.current, 'list-scroll'), [])
  // Swipe to reply (swipe-reply.ts): one listener for every message row of the list.
  const replyable = useRef(entry?.list)
  replyable.current = entry?.list
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    return swipeToReply(el, (id) => { const m = replyable.current?.find((x) => x.id === id); if (m) startReply(m) })
  }, [startReply])
  const isThread = THREAD_TYPES.has(channel.type)
  // The hub's owner, before any machine has connected: the start of a channel shows what to do first.
  const firstRun = useStore(noAgentYet)
  // There the line over the message box says it, not a second one under his message.
  const noAgent = useNoAgent(isDm(channel) ? undefined : channel)
  const unanswered = useStore((d) => nobodyAnswers(channel.guild_id)(d) && !nobodyHere(d, channel.id))
  const manageThread = isThread && (can(P.MANAGE_THREADS, channel) || channel.owner_id === state.me.id)
  const linkCount = useStore((d) => d.links[channel.id] ?? 0)
  const noAgents = useStore(agentless)
  const guest = useGuest()
  const newPins = usePinNews(channel.id)
  const favourite = useStore((d) => d.favourites.includes(channel.id))
  const muted = useStore((d) => (d.state ? effective(d.state, channel).mutedUntil !== null : false))
  const header = useRef<HTMLElement>(null)
  // At its place in a computer's toolbar, and beside Talk on a phone and an iPad.
  const workspaceButton = (where: string) => onWorkspace && !dm && !guest && (
    <button className={`icon-button ${where}${waiting ? ' with-dot' : ''}`} onClick={onWorkspace} aria-pressed={open === 'workspace'} aria-label={asked ? 'Workspace: the agent asks you to look' : 'Workspace'} title={asked ? 'Workspace: the agent asks you to look' : 'Workspace: what this thread made'}>
      <Icon name="sidebar" />
    </button>
  )
  // What the stylesheet has taken off the toolbar (`.fold` in a narrow header, everything on a
  // phone) is listed in More. The stylesheet alone decides when: this only reads the result.
  const folded = () => !header.current?.querySelector('.fold')?.getClientRects().length
  // The options capture permissions and actions at opening. A new viewer
  // or a permissions refresh invalidates that snapshot even in the same chat.
  const menuViewer = useStore(d => d.viewerVersion)
  useLayoutEffect(() => setSheet(null), [menuViewer])
  // Title tap: everything the header holds, as one sheet (the only way in on phones).
  // The More menu (desktop "…", phone title tap): everything that isn't on the toolbar. Opened over the
  // chat's own page (ChannelPage) it leaves out what that page shows, and a row about the chat
  // itself first leaves the page (`leave`), so what it does is seen.
  const optionsSpec = (at: SheetAt, page?: { open: (spec: SheetSpec) => void; leave: () => void }): SheetSpec => {
    const open = page?.open ?? setSheet
    const inChat = (run: () => void) => () => { page?.leave(); run() }
    const [alerts = [], membership = []] = isThread && !dm ? threadActions(state, channel, at, open) : []
    // The page has the agent in its first tab.
    const agent = !page && !guest && hasAgent(store.data, channel.id)
    return {
      at,
      plain: true,
      title,
      subtitle: sideBySide([inName ? `#${inName}` : null, topic]) || undefined,
      groups: [
        agent ? agentActions(channel.id, (spec) => open({ ...spec, at })) : [],
        [
          ...(isThread && !dm ? [...giveAction(channel, at, open), ...passAction(channel, at, open)] : []),
          ...(list.length ? [{ label: W.jumpToTop, icon: 'arrowUp' as const, run: inChat(() => void toTop()) }] : []),
          ...(!selection.picked && (list.some(selectable) || (panel && selectable(panel))) ? [{ label: 'Select Messages', icon: 'check' as const, run: inChat(() => startsAt()) }] : []),
        ],
        // Everywhere the header holds only the title and Search: a phone and a touch tablet.
        guest ? (isDesktop() || page ? [] : [{ label: 'Notifications', icon: 'bell', run: () => setSheet(bellSheet(state, channel, at, setSheet)), more: () => bellSheet(state, channel, at, setSheet) }]) : (!isDesktop()
          ? [
              // A thread's page has no Threads.
              ...(!page || isThread ? [{ label: 'Threads', icon: 'thread', leads: true, run: onThreads }] : []),
              ...(page ? [] : [
              { label: 'Notifications', icon: 'bell', run: () => setSheet(bellSheet(state, channel, at, setSheet)), more: () => bellSheet(state, channel, at, setSheet) },
              { label: W.pinnedMessages, icon: 'pin', run: onPins },
              { label: 'Members', icon: 'members', run: onMembers },
              { label: 'Search', icon: 'search', run: onSearch },
              ]),
            ]
          : []) as SheetAction[],
        schedulesOn && !guest ? [{ label: `Scheduled${scheduledHere ? ` (${scheduledHere})` : ''}`, icon: 'calendar' as const, leads: true, run: () => sessionActions.scheduled?.(channel.id) }] : [],
        [
          // In a narrow header these leave the toolbar for this menu, so the title keeps room.
          ...(!dm && !guest && onWorkspace && isDesktop() && folded() ? [{ label: waiting ? 'Workspace · needs you' : 'Workspace', icon: 'sidebar' as const, run: onWorkspace }] : []),
          ...(!dm && !guest && !noAgents ? [{ label: `Linked Sessions${linkCount ? ` (${linkCount})` : ''}`, icon: 'linked' as const, leads: true, run: onLinks }] : []),
          ...(isThread && !guest && hasAsked() ? [{ label: 'What You Asked', icon: 'check' as const, leads: true, run: () => sessionActions.asked?.(channel.id) }] : []),
        ],
        [
          ...(manageThread ? [{ label: 'Rename', icon: 'pencil' as const, leads: Boolean(renamer()), run: () => (renamer() ? renameThread(channel.id, title) : inChat(() => rename(title))()) }] : []),
          ...(guest ? [] : [{ ...pinItem(channel, favourite), run: () => void store.toggleFavourite(channel.id).catch(fail) }]),
          ...outputActions(channel, inChat),
        ],
        alerts,
        manageThread ? [{ label: channel.thread_metadata?.archived ? W.openThread : W.closeThread, icon: channel.thread_metadata?.archived ? 'unarchive' : 'archive', run: inChat(() => void store.setThreadClosed(channel.id, !channel.thread_metadata?.archived).catch(fail)) }] : [],
        [
          ...(guest || (!isThread && !can(P.MANAGE_CHANNELS, channel) && !can(P.MANAGE_ROLES, channel)) ? [] : [{ label: isThread ? W.editThread : W.editChannel, icon: 'gear' as const, leads: true, run: () => sessionActions.channelSettings?.(channel.id) }]),
          ...(dm ? [] : shareAction(isThread ? 'thread' : 'channel', channel)),
          { label: W.copyLink, icon: 'link', run: () => void copyText(`${shareOrigin()}/#/c/${channel.id}`) },
          ...elsewhereRow(`#/c/${channel.id}`, open, at),
        ],
        membership.map((a) => ({ ...a, run: inChat(a.run) })),
        agent ? stopAction(store.data.sessions[channel.id]) : [],
      ].filter((g): g is SheetAction[] => g.length > 0) as SheetAction[][],
    }
  }
  const threadSheet = (at: SheetAt) => setSheet(optionsSpec(at))
  const output = useStore(() => store.isOutput(channel))
  const [panel, removePins] = usePanel(channel.id, output)
  const selection = useMessageSelection(channel.id, (ids) => { store.removeMessages(channel.id, ids); removePins(ids) })
  // Escape ends it, after any menu over it, wherever the focus is: as the list's selection (BulkBar.tsx).
  useLayer(Boolean(selection.picked), selection.cancel, { late: true })
  // A thread opened beside its channel is the pane last used, as Discord focuses the thread it opens.
  usePane(selection.pane, Boolean(split && !split.headless))
  const manageMessages = can(P.MANAGE_MESSAGES, channel)
  const selectable = (m: Message) => m.channel_id === channel.id && !m.private_reply && !m.local && (m.author.id === state.me.id || manageMessages)
  // Read up to here when the thread was opened: the "New messages" line goes after it.
  // Marking a message unread moves the line to it.
  const heldAt = useStore((d) => d.held[channel.id])
  const seen = useStore((d) => d.seen[channel.id])
  const last = useLast(channel.id)
  // A chat remounts on navigation. Keep the initial backlog bounded to what was
  // there on entry; later arrivals follow the live read cursor.
  const [onEntry, setOnEntry] = useState(() => ({ after: seen, through: last }))
  // Entering a chat that moved on since he last read it, as Discord's iPhone app opens
  // one: at the message he read last, its top under the room of the bar that says how many are new, the New
  // messages line after it and what is new below. What is new and fits the view leaves him at the newest.
  // Over with the first frame that draws the line, and with any move of his. A place he had moved to and left is
  // kept instead (place). An output feed opens at its newest: that is what it is read for.
  const entering = useRef(!hasDestination && !place.current && !output)
  // The app starts, and wakes, with the state it kept: how far he has read is known only once the hub has said it
  // again, or is out of reach. While the event line is open and has never spoken, its answer to a plain question will do.
  const told = useStore((d) => d.presencePending === false || (d.eventsClosed ? !d.online : Boolean(d.stateHeard)))
  const tail = entering.current ? entry?.list.findLast((m) => !m.local)?.id : undefined, newest = snowflakeGt(tail, last) ? tail : last
  if (entering.current && (onEntry.after !== seen || onEntry.through !== newest)) setOnEntry({ after: seen, through: newest })
  // What follows the message he read last cannot be read: he is at that message all the same, and the hole after it
  // offers to try again.
  const alone = useRef(false)
  // Something is new, and the message he read last or what follows it is not on this device (more is new than the
  // newest page holds, or he read on elsewhere): the stretch round it is read in (seek), and he is not taken to the
  // newest meanwhile. Until anything has been drawn the outlines stay, unless the hub is overdue.
  const isWaiting = (page: ChannelMessages | undefined) => Boolean(entering.current && page?.list.length && !page.initialPending &&
    (onEntry.after ? snowflakeGt(onEntry.through, onEntry.after) && !reaches(page, onEntry.after, alone.current) : !told))
  // Nothing is read by itself meanwhile, nor before the hub has said how far he had read: that is where he enters.
  // Nor across a hole that could not be read, until he moves on himself (left).
  const awaited = useRef(isWaiting)
  awaited.current = (page) => isWaiting(page) || (entering.current && !told) || Boolean(alone.current && page && !reaches(page, onEntry.after!))
  // He came for one message, and has not moved since. If it is gone, he enters as one who came for none.
  const cameFor = useRef(hasDestination)
  const left = () => { entering.current = alone.current = cameFor.current = false }
  const drawn = useRef(false)
  // A frame with them has been on the screen, since the chat was opened or came out from under the list.
  const inSight = useRef(false), readEnd = useRef(() => {})
  // The message a jump has just brought him to, until he looks at it or leaves the chat.
  const cameTo = useRef<string | null>(null)
  // He had never read here before that: no line said what is new, and none comes up under what he reads.
  const unlined = useRef(false)
  const whenDrawn = useWhenDrawn()
  const comesInSight = () => whenDrawn(() => {
    inSight.current = !scroller.current?.closest('[data-covered]')
    if (lineDue.current !== entryDrawn.current) readEnd.current()
  })
  // Back in a chat with something new its line is drawn first: read before that, there would be none. That drawing reads by itself.
  const entryDrawn = useRef(onEntry), lineDue = useRef<typeof onEntry>(undefined)
  const veiled = !drawn.current && !entry?.overdue && (isWaiting(entry) || Boolean(bound && entry?.list.length && beyond(entry, bound) && !entry.list.some((m) => m.id === bound)))
  // Nothing older or missing is asked for until he is at his place.
  // The message he opens the chat at, where it is in what is here: the rows round it are drawn first, as round any place.
  const [atMessage] = useState(() => hasDestination && entry?.list.some((m) => m.id === bound) ? bound : undefined)
  const goesTo = jumpTo?.messageId ?? /^#\/c\/\d+\/(\d+)/.exec(location.hash)?.[1]
  const late = useLateRows(scroller, follow, output || (hasDestination && goesTo !== atMessage) || Boolean(reveal || selection.picked))
  // Where he reads (reading-place.ts), unless the chat is still putting him somewhere (a jump, the New line, a place put
  // back, a catch-up whose missing messages are on their way): that is the placement's to hold, as it is for reading
  // the end. And a chat not shown (kept under the list on a phone, or the window hidden) is not being read.
  const placing = useRef((_el: HTMLElement): boolean => false)
  const [spot] = useState(() => new ReadingPlace(follow, (el) => placing.current(el), (row) => go.current?.off(row) ?? 0))
  spot.seen = () => inSight.current
  placing.current = (el) => Boolean(place.current || travellingList(el) || hasDestination || waitingJump.current || catchingUp() || el.closest('[aria-hidden="true"]') || document.visibilityState !== 'visible')
  useEffect(() => () => spot.forget(), [channel.id, spot])
  // He begins to pick messages, or is done with it: seen to before anything else measures the rows.
  const picks = Boolean(selection.picked), picked = useRef(picks)
  useLayoutEffect(() => {
    const el = scroller.current
    if (picked.current === picks || !el) return
    picked.current = picks
    spot.turned(el, picks)
    noteLast(el)
    if (performance.now() - openedAt.current > OPENING_MS) go.current?.go(null, { turned: true })
    else go.current?.stands()
  }, [picks])
  const history = useMessageHistory(channel.id, entry, scroller, follow, spot, () => late.on || veiled || isWaiting(entry), late.few)
  const seeking = useRef<object>(undefined)
  const [, gaveUp] = useState(0)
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
  useEffect(() => () => { store.release(channel.id); forgetCards() }, [channel.id])
  const parent = isThread ? state.channels.find((c) => c.id === channel.parent_id) : undefined
  // The channel's name alone, where he has the thread and not the channel.
  const inName = isThread ? parentName(state, channel) : null
  const project = parent ?? channel
  const topic = topicText(project.topic)
  const privateReplies = useStore((d) => d.privateReplies[channel.id])
  // The message carrying the thread's board is shown in the Workspace, not in the chat. The note that points at the
  // message a thread began with (type 21) has no words of its own, and that message stands above it.
  const list = useMemo(() => {
    const all = privateReplies?.length ? [...entry?.list ?? [], ...privateReplies].sort((a, b) => snowflakeGt(a.id, b.id) ? 1 : -1) : entry?.list ?? []
    return withWords(all.some(undrawn) ? all.filter((m) => !undrawn(m)) : all)
  }, [entry?.list, privateReplies])
  useEffect(() => {
    if (!receipts.length) return
    const keep = receipts.filter((r) => !list.some((m) => (m.interaction_metadata ?? m.interaction)?.id === r.id))
    if (keep.length !== receipts.length) setReceipts(keep)
  }, [list, receipts])
  const category = state.channels.find((c) => c.id === project.parent_id)
  const coming = useComing(channel.id)
  const botName = useStore((d) => machineOf(d.state, channel)) ?? coming

  // The channel page's More opens this chat's options over the page.
  const options = useRef<NonNullable<typeof sessionActions.options>>(() => {})
  options.current = (page) => {
    page.open(optionsSpec(page.at, page))
  }
  useEffect(() => {
    if (split) return
    sessionActions.options = (page) => options.current(page)
    return () => { sessionActions.options = undefined }
  }, [split])

  // The sheet's Rename lands here: an inline field in the header, like message edit.
  useEffect(() => {
    if (split) return
    sessionActions.rename = (id) => {
      if (id === channel.id) {
        // Chosen in the list that lies over this chat on a phone: the field is under it.
        if (isPhone()) sessionActions.openThread?.(id)
        rename(plain(channel.name ?? ''))
      } else {
        sessionActions.pendingRename = id
        goTo(`#/c/${id}`)
      }
    }
    if (sessionActions.pendingRename === channel.id) {
      sessionActions.pendingRename = undefined
      rename(plain(channel.name ?? ''))
    }
    return () => {
      sessionActions.rename = undefined
    }
  }, [channel.id, channel.name])
  useEffect(() => split?.headless ? undefined : nameHeader(channel.id, (name, why) => {
    if (why) fail(why)
    // A field he has open since keeps what he is typing; a message he is writing keeps the focus.
    setRenaming(r => name === null ? (r?.focus ? r : null) : r ?? { text: name, focus: !document.activeElement || document.activeElement === document.body })
  }), [channel.id, split?.headless])

  // An arrival moves the channel's last message id even when the reader is pages
  // back or in another app. Acknowledge only a committed, visible tail.
  const renderedTail = useRef<Message | undefined>(undefined)
  // Only a visible first-page placeholder gives way to a fade. Cached rows,
  // older history, edits and reconnects keep their opacity and scroll anchor.
  // A chat known to hold nothing but its start keeps that while it is read again.
  const gone = useHubGone(Boolean(entry?.initialFailed)), placeholder = !entry || (entry.loading && !pageKnown(entry)) || veiled
  const wasPlaceholder = useRef(false)
  useLayoutEffect(() => {
    const el = content.current
    if (wasPlaceholder.current && !placeholder && el && entry?.list.length) {
      const { ms, ease } = motionAt(el, '--nav', '--nav-ease')
      if (ms) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: ease })
    }
    wasPlaceholder.current = placeholder
  }, [placeholder])
  // He is back after a while, in a chat that stood open at its end: what came meanwhile stands there all at once, and by that
  // it was read, with nothing to say where he had been. It keeps its line and its bar, as what he jumps over does. A device that
  // slept learns only a moment later that its line is gone: until then, and until all is known again, nothing is read.
  const cameBack = useRef<{ at: number; until: number; known?: boolean; after?: string; through?: string } | undefined>(undefined)
  const unsure = () => cameBack.current !== undefined && !store.stateKnown()
  // The bar leads to what is out of sight: with nobody here it comes and goes with the line, and as he is back it is measured
  // once more, before he sees any of it.
  const [unwatched, setUnwatched] = useState(idling)
  const back = useRef(() => {})
  back.current = () => {
    const from = cameBack.current
    if (!from || !attended()) return
    // He can have read on elsewhere meanwhile: the hub says so as its line is back.
    if (unsure()) return void (from.through || (cameBack.current = { at: from.at, until: from.until }))
    // From before the first of them: what comes at the end is read as it comes.
    const after = from.after ??= store.data.seen[channel.id], last = store.last(channel.id)
    // One that comes with him here already he sees coming. The others come in one after the other, or at once.
    const missed = (id?: string) => Boolean(id && new Date(snowflakeDate(id)).getTime() < from.at)
    const through = missed(last) ? last : store.data.messages[channel.id]?.list.findLast((m) => !m.local && missed(m.id))?.id
    const more = snowflakeGt(through, from.through ?? after), first = !from.known
    from.known = true
    if (after && through && more && onScreen() && follow.state === 'end' && !heldAt && !entering.current) {
      lineTaken.current = after
      setCaughtUp(true)
      setPassed({ after, through: from.through = through })
    }
    if (Date.now() > from.until) cameBack.current = undefined
    if (more || first) readEnd.current()
  }
  useEffect(() => {
    const off = onAttended((gone) => {
      if (gone === undefined) return setUnwatched(onScreen())
      if (gone >= LONG_AWAY_MS && onScreen()) cameBack.current = { at: hubNow(), until: Date.now() + LINE_LOST_MS }
      flushSync(() => {
        setUnwatched(false)
        back.current()
      })
    }), heard = store.subscribe(() => back.current())
    return () => { off(); heard() }
  }, [channel.id])
  // Where he is, no more: how far that reads the chat is the store's (reached), which knows what is loaded.
  const onScreen = useCallback(() => Boolean(scroller.current?.clientHeight && !scroller.current.closest('[data-covered]')), [])
  const looking = useCallback(() => Boolean(onScreen() && !place.current && !hasDestination && !waitingJump.current &&
    !awaited.current(store.data.messages[channel.id]) && attended() && !unsure()), [onScreen, hasDestination])
  const atEnd = useCallback(() => {
    const el = scroller.current
    return Boolean(el && follow.state === 'end' && isEnd(el) && looking())
  }, [looking])
  // He has read the newest message once it stands in view to its last line, also a little short of the end, with
  // only the room under it below the view: the chat stayed unread there until he scrolled those few px.
  // Not before he has seen it: told as it came in, the list and the chat itself were drawn once more before the first picture.
  const readVisibleEnd = useCallback(() => {
    const last = renderedTail.current, el = scroller.current
    if (!el || !inSight.current) return
    // All that was in it is deleted: nothing is left to read, and it was unread for good.
    const page = store.data.messages[channel.id], end = store.last(channel.id)
    if (page && end && !page.list.length && !page.hasMore && !page.loading && !page.staleFrom && looking()) return store.reached(channel.id, end)
    if (last?.channel_id !== channel.id) return
    const to = cameTo.current
    if (to && looking()) {
      cameTo.current = null
      const read = store.data.seen[channel.id]
      if (newInView(el, page, read ?? '0', to)) {
        if (!read) unlined.current = true
        store.readTo(channel.id, to)
      }
    }
    const seen = () => {
      if (typeof follow.state === 'object' || fromEnd(el) > el.clientHeight) return false
      const foot = el.ownerDocument.getElementById(`m-${last.id}`)?.getBoundingClientRect(), view = el.getBoundingClientRect()
      return Boolean(foot?.height && foot.bottom <= view.bottom + 1 && foot.bottom > view.top)
    }
    if (atEnd() || (seen() && looking())) store.reached(channel.id, last.id)
  }, [channel.id, atEnd, looking])
  readEnd.current = readVisibleEnd
  // He has read to the last message there was, and it stands in his view or ends less than a screen below it.
  const hasReadAll = (el: HTMLElement) => {
    const read = store.data.seen[channel.id], last = renderedTail.current?.id
    if (!read || !last || typeof follow.state === 'object') return false
    if (!snowflakeGt(last, read)) return fromEnd(el) < el.clientHeight
    const row = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].findLast((m) => !snowflakeGt(m.id.slice(2), read))?.getBoundingClientRect()
    const view = el.getBoundingClientRect()
    return Boolean(row?.height && row.bottom > view.top && row.bottom - view.bottom < el.clientHeight)
  }
  const readAll = useRef(hasReadAll)
  readAll.current = hasReadAll
  useEffect(() => store.follow(channel.id, { open: onScreen, atEnd }), [channel.id, onScreen, atEnd])
  useEffect(() => {
    // Returning to the same mounted chat from the phone list need not
    // change its messages or produce a scroll event.
    const chat = scroller.current?.closest('.app > .chat')
    const visibility = new MutationObserver(() => {
      // Back to Channels keeps this chat mounted. Retire its destination
      // on departure, even if the same chat reopens before the reply lands.
      if (chat?.hasAttribute('data-covered')) {
        inSight.current = false
        cameTo.current = null
        unlined.current = false
        setPassed(undefined)
        chatGone(channel.id, scroller)
        jumping.current++
        waitingJump.current = null
        history.supersede()
        store.release(channel.id)
        const el = scroller.current
        if (el && follow.state === 'free' && !place.current && readAll.current(el)) {
          follow.settle(el, 'end')
          follow.keep(el)
        }
      } else {
        if (drawn.current) comesInSight()
        // Shown again from the list is an entry too: what came meanwhile is new from where he had read to.
        const read = store.data.seen[channel.id], last = store.last(channel.id)
        if (follow.state === 'end' && snowflakeGt(last, read)) {
          entering.current = true
          alone.current = false
          lineDue.current = entryDrawn.current
          setOnEntry({ after: read, through: last })
          setCaughtUp(false)
        } else readEnd.current()
      }
    })
    if (chat) visibility.observe(chat, { attributes: true, attributeFilter: ['data-covered'] })
    const read = () => readEnd.current()
    window.addEventListener('focus', read)
    document.addEventListener('visibilitychange', read)
    return () => {
      visibility.disconnect()
      window.removeEventListener('focus', read)
      document.removeEventListener('visibilitychange', read)
    }
    // One watch for as long as the chat stands. A new one took the place of the last with a link into the chat, in the same moment as
    // the chat came out from under the list: that was heard by neither, and the chat stayed unread however long he read it.
  }, [channel.id])
  // History that arrived without live events (an import, a state refetch) loads when the
  // channel's last message moves past what is shown. Opening loads fresh; while open, what
  // the reader has stays and anything out of reach becomes a gap.
  const opened = useRef<string | null>(null)
  useEffect(() => {
    const inPlace = opened.current === channel.id
    opened.current = channel.id
    // The first page has its own retry line. A second error over the footer
    // would still cover Jump to present after a successful retry on a tablet.
    // With no hub in reach the note at the top says so, and a chat this device kept is asked for again by itself.
    void store.loadMessages(channel.id, { inPlace }).catch((e: unknown) => {
      if (!inPlace && !hubAway(e) && !store.data.messages[channel.id]?.initialFailed) fail(e)
    })
  }, [channel.id, last])
  const readFirst = () => void store.loadMessages(channel.id, { refresh: true, inPlace: true }).catch(() => {})
  // By itself too, when the hub or he is back.
  const firstFailed = Boolean(entry?.initialFailed), again = useRef(readFirst)
  again.current = readFirst
  useEffect(() => (firstFailed ? onBack(() => again.current(), true) : undefined), [firstFailed])
  // A gap opened under the reader (back from sleep): like Discord, they stay where they were,
  // even if that was the bottom, and the jump bar takes them to the newest. Not when they have read
  // past it already (on another device, or here after the page the device kept was saved) or have just
  // asked for the newest: a list at its end then follows to it, as it does over a page or less.
  const gapKey = entry?.gaps?.map((g) => g.after).join() ?? ''
  const seenGaps = useRef(gapKey)
  if (seenGaps.current !== gapKey) {
    if (awaitsPresent.current !== jumping.current && gapKey.split(',').some((after) => after && !seenGaps.current.split(',').includes(after) && (heldAt || !snowflakeGt(seen, after)))) follow.release()
    seenGaps.current = gapKey
  }
  if (drawn.current && isWaiting(entry)) follow.release()
  useEffect(() => { if (entry && !entry.staleFrom && !entry.loading) awaitsPresent.current = undefined }, [entry])

  // His access is being checked again (a start, a reconnect), which retires what was asked before.
  const checking = useStore((d) => Boolean(d.pendingAccess))
  // Give the destination the first real page before keep() can scroll to
  // the tail. Its delayed scroll event could otherwise acknowledge the tail
  // while the older page containing the target is still on its way.
  useLayoutEffect(() => {
    if (!entry || entry.initialPending || entry.initialFailed || jumpTo) return
    const resume = waitingJump.current
    waitingJump.current = null
    resume?.()
  }, [entry, jumpTo, checking])
  // Where the last rows stand on the screen with the list at its end, and whether their page was whole: how far what comes
  // under them moves them up. The last may be the outline of what comes, and go as it does.
  const lastRows = useRef<{ whole: boolean; width: number; height: number; rows: Array<{ row: HTMLElement; y: number }> }>({ whole: false, width: 0, height: 0, rows: [] })
  const standsAt = (el: HTMLElement, row: HTMLElement) => row.offsetTop - roomIn(el)
  // `go`: from where they stood before they go to where they stand. That is set off once all is measured: after it each measure has
  // the styles of all rows on their way worked out first. `foot`: what the foot took or gave in the same moment (foot-grows.ts), and
  // it is one move with that. True: they are on their way.
  const noteLast = (el: HTMLElement, whole = lastRows.current.whole, go = false, foot?: { by: number; pace: Pace }) => {
    const rows: Array<{ row: HTMLElement; y: number }> = []
    let row = follow.state === 'end' ? content.current?.lastElementChild : null
    for (; row && rows.length < 3; row = row.previousElementSibling) if (row instanceof HTMLElement) rows.push({ row, y: standsAt(el, row) })
    const now = { whole, width: el.clientWidth, height: paneOf(el), rows }, by = go ? wentBy(el) : 0
    const rises = Boolean(by || foot) && follow.rise(el, by, fadeUnder(el), foot)
    if (by && rises) rose.current = by
    lastRows.current = now
    for (const part of ways.current.keys()) ways.current.set(part, part.offsetHeight)
    return rises
  }
  // What in the last row, or under it, is on a way of its own to another height (the line under what he sent, a job's card),
  // and how tall it was drawn last: the chat goes with that as it is, frame by frame, its last one too.
  const ways = useRef(new Map<HTMLElement, number>())
  const growing = (el: HTMLElement, row?: Element) => {
    const parts = new Set<HTMLElement>()
    for (const { effect } of el.getAnimations({ subtree: true })) if (effect instanceof KeyframeEffect && effect.target instanceof HTMLElement
      && !(row && effect.target.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
      && effect.getKeyframes().some((k) => 'height' in k || 'gridTemplateRows' in k)) parts.add(effect.target)
    return [...parts].filter((part) => { for (let e = part.parentElement; e && e !== el; e = e.parentElement) if (parts.has(e)) return false; return true })
  }
  const startOf = (part: HTMLElement) => {
    for (const { effect } of part.getAnimations()) if (effect instanceof KeyframeEffect) {
      const first = effect.getKeyframes()[0], from = first?.['height'] ?? first?.['gridTemplateRows']
      if (from !== undefined) return /^0(fr|px)?$/.test(String(from)) ? 0 : /^[\d.]+px$/.test(String(from)) ? parseFloat(String(from)) : undefined
    }
    return undefined
  }
  // How far the end of the chat has moved by something in it that came or went whole, an agent's next step too: without what is on
  // a way of its own, and what the foot took or gave.
  const wentBy = (el: HTMLElement) => {
    const { rows, height, width } = lastRows.current, last = rows.find(({ row }) => row.isConnected)
    if (!last || width !== el.clientWidth) return 0
    let by = last.y - standsAt(el, last.row) - (height - paneOf(el))
    if (Math.abs(by) < 1) return 0
    const were = ways.current, now = growing(el, last.row)
    ways.current = new Map(now.map((part) => [part, part.offsetHeight]))
    // One that sets out has shown the height it starts from.
    for (const part of now) if (!were.has(part)) {
      const from = startOf(part)
      if (from === undefined) return 0
      by -= part.offsetHeight - from
    }
    for (const [part, height] of were) if (part.isConnected) by -= part.offsetHeight - height
    // Two heights rounded to a pixel each.
    return Math.abs(by) > (were.size ? 1 : 0) ? by : 0
  }
  const rose = useRef(0), wasStale = useRef(false), setsOff = useRef<() => void>(undefined)
  // Whose words are being written on: a message grows with them at once, line by line, and all of the chat with it.
  const written = useRef(new Set<string>())
  const wordsOf = useRef(new Map<string, Message>())
  const go = useRef<RowsGo | undefined>(undefined)
  // Whether what he reads ever moves by itself (read-moved.ts).
  const watch = useRef<ReadWatch | undefined>(undefined)
  const shownList = useRef<Message[] | undefined>(undefined)
  const fit = useRef(() => {})
  const lastWords = useRef<{ id: string; text: string } | undefined>(undefined)
  const openedAt = useRef(0)
  useLayoutEffect(() => {
    const had = wordsOf.current
    wordsOf.current = new Map(entry?.list.map((m) => [m.id, m]))
    for (const m of entry?.list ?? []) {
      const was = had.get(m.id)
      if (was && was !== m && was.content !== m.content && !turned(was, m) && m.author.id !== state.me.id && !started.current.has((m.interaction_metadata ?? m.interaction)?.id ?? '')) written.current.add(m.id)
    }
    const before = renderedTail.current
    renderedTail.current = entry?.list.findLast((m) => !m.local && !m.board_carrier)
    const el = scroller.current
    if (!el) return
    const atNewest = follow.state === 'end' && !entering.current && !place.current && !hasDestination
    const stands = Boolean(entry && !entry.initialPending && !entry.loading), page = stands && !entry!.staleFrom && !wasStale.current
    wasStale.current = Boolean(entry?.staleFrom)
    let answer = false
    if (started.current.size) for (const m of list) {
      const id = (m.interaction_metadata ?? m.interaction)?.id
      if (!id || !started.current.has(id) || hubNow() - new Date(snowflakeDate(id)).getTime() > DEFER_TTL_MS) continue
      const shown = JSON.stringify([m.content, m.flags, m.edited_timestamp, m.embeds.length, m.components, m.attachments.length])
      if (answered.current.get(m.id) !== shown) { answered.current.set(m.id, shown); answer = true }
    }
    // Sending from this window, and a reply to
    // a command or click from it, also bring a reader who scrolled up straight to the bottom:
    // not while his hand or his fling has the list (a file confirmed, an answer streaming in,
    // as he flings up to read): that is his, and he is followed again once back at the end.
    if (((entry?.sent && entry.sent !== lastSent.current) || (answer && !atNewest)) && !follow.reading(el)) {
      place.current = undefined
      setBound(undefined)
      left()
      passBy.current(el)
      if (entry?.sent && entry.sent !== lastSent.current) {
        follow.stop(el)
        follow.settle(el, 'end')
      } else follow.arrive(el, false)
    }
    lastSent.current = entry?.sent
    // A transient tail on the first render is not the reader's destination.
    if (place.current || hasDestination) follow.release()
    if (entering.current && entry && !entry.initialPending) {
      // Before the end is kept and read: at the message he read last he is not at the newest, and nothing is read
      // that he has not come to. What the hub says later of how far he has read places him once more.
      if (isWaiting(entry)) {
        if (!veiled && !drawn.current) {
          // What the device kept, at its end, until his place is here.
          follow.settle(el, 'end')
          follow.keep(el)
        }
        follow.release()
      } else if (placeAtRead(el)) entering.current = !told
      else if (told && !entry.staleFrom && !entry.filling && !(entry.loading && snowflakeGt(onEntry.through, tail))) {
        // The newest are here, whatever older ones are still being read in, and nothing is new.
        entering.current = false
        follow.settle(el, 'end')
      }
    }
    if (!placeholder && entry?.list.length && !drawn.current) {
      const row = atMessage && el.querySelector(`#m-${atMessage}`)
      if (row) follow.place(el, follow.restOf(el, ...landing(row)))
      drawn.current = true
      comesInSight()
    // Nothing in it: that he sees too.
    } else if (!placeholder && stands && !entry!.list.length && !inSight.current) comesInSight()
    follow.keep(el)
    // What others and agents write glides in, in a chat he has before him, and so does what then changes there whole: a
    // reaction, a thread's card, a step that is told anew, a message that is taken away. What he sends stands there at
    // once, and what is written on in a message.
    const now = renderedTail.current, words = lastWords.current, stood = words && had.get(words.id), newest = entry?.list.findLast((m) => !m.board_carrier)
    lastWords.current = newest && { id: newest.id, text: newest.content }
    // What a page brings is there at once. What changes in the messages meanwhile, by his press too, goes as ever (fitted).
    let go = false
    if (atNewest && page && lastRows.current.whole && before && now && before.channel_id === channel.id) {
      const wrote = now.author.id === state.me.id && [0, 19].includes(now.type)
      const news = snowflakeGt(now.id, before.id)
      if (news ? !wrote && !startsQueued(now) && hubNow() - new Date(snowflakeDate(now.id)).getTime() < NEWS_MS
        : now.id !== before.id || (newest?.id === words?.id && (newest?.content === words?.text || isToolOnly(newest!) || (stood && turned(stood, newest!)) || answer))) go = true
    }
    // With the hub away newer ones may be missing, and those come at once; what the app itself says there glides all the same.
    measure(el, before?.channel_id === channel.id)
    entryDrawn.current = onEntry
    readVisibleEnd()
    setsOff.current = () => noteLast(el, stands, go)
    if (entry && before && before.id !== renderedTail.current?.id && before.channel_id === channel.id) {
      for (const m of entry.list) if (snowflakeGt(m.id, before.id) && startsQueued(m)) comesFromQueue(el, m.id)
    }
    if (entry && !entry.loading && !entry.staleFrom) listOpened(el)
    // staleFrom, through: the newest page came and changed no message, and he has read what it vouches for.
  }, [list, entry?.list, entry?.sent, entry?.staleFrom, entry?.through, entry?.loading, startedCount, readVisibleEnd, onEntry, told])
  // Closed histories are trimmed and let go of, so the saved row can be beyond what is here.
  useLayoutEffect(() => {
    const saved = place.current, el = scroller.current
    if (!saved?.length || !el) return
    if (!store.data.pendingAccess && (!entry || (entry.initialPending && !entry.initialFailed))) store.windowAhead(channel.id, saved[0]!.id)
    if (!entry) return
    // Behind the outlines no pane is filled.
    const settled = !entry.loading && (veiled || !history.filling)
    // The leading row can be deleted while away. Keep the next surviving
    // row at its own offset, including when the chat has a split pane.
    let restored = false
    const after = entry.list.find((m) => snowflakeGt(m.id, saved[0]!.id)), rows = asLeft?.from ? [asLeft.from, ...saved] : saved
    for (const at of after && settled && !beyond(entry, saved[0]!.id) ? [...rows, { id: after.id, y: saved[0]!.y }] : rows) {
      const row = el.querySelector<HTMLElement>(`#m-${CSS.escape(at.id)}`)
      if (!row) continue
      go.current?.stop()
      follow.scroll(el, el.scrollTop + row.getBoundingClientRect().top - el.getBoundingClientRect().top - at.y)
      follow.settle(el)
      go.current?.stands()
      measure(el)
      restored = true
      break
    }
    if (!restored && settled && !entry.staleFrom && !store.data.pendingAccess && beyond(entry, saved[0]!.id)) {
      // The stretch round it, in one question; the history between is not read. Without an answer he is at the newest.
      if (!restoring.current) {
        restoring.current = true
        opensAt.current = 'hub'
        const mine = () => place.current === saved && scroller.current === el
        void store.loadJumpWindow(channel.id, saved[0]!.id, mine, knownDeletions(), history.landing, true).catch(() => false).then((landed) => {
          if (landed || !mine()) return
          place.current = undefined
          setBound(undefined)
          opens.current()
          follow.settle(el, 'end')
          follow.keep(el)
        })
      }
      return
    }
    if (restored || settled) opensAt.current = null
    if (!settled) return
    place.current = undefined
    store.dropAhead(channel.id, saved[0]!.id)
  }, [entry, history.filling])
  // How long he waited for it (chat-open.ts): after what places the list, so that it stands where he opens it.
  const stands = () => {
    const shows = entry && !placeholder && !entry.initialPending && !entry.initialFailed
    chatDrawn(scroller, channel.id, !shows || opensAt.current === 'hub' ? undefined : hasDestination || opensAt.current ? null : entry.kept ? 'kept' : 'hub',
      store.data.keptAt === undefined ? 'hub' : 'kept', () => scroller.current?.getElementsByClassName('message').length ?? 0,
      Boolean(entry && !entry.kept && !entry.staleFrom && ![entry.through, entry.list.at(-1)?.id].every((id) => snowflakeGt(store.last(channel.id), id))))
  }
  opens.current = () => { opensAt.current = null; setBound(undefined); stands() }
  useLayoutEffect(stands)
  useLayoutEffect(() => () => chatGone(channel.id, scroller), [channel.id])
  // The message he pressed something in last, which can be what he leaves the chat by.
  const pressedIn = useRef<{ row?: string; until: number }>({ until: 0 })
  // `moves`: the page ends, not his stay here. He finds the chat where it is, also with all of it read.
  const leaves = (moves = false) => {
    const el = scroller.current
    places.delete(channel.id)
    store.left(channel.id)
    if (!el) return
    const { row, until } = pressedIn.current, by = !moves && row && performance.now() < until ? el.querySelector(`#${CSS.escape(row)}`) : null
    const end = follow.toEnd || isEnd(el)
    if (end && !by) return
    // Where they stand, not where a way of theirs has them drawn.
    const view = el.getBoundingClientRect(), saved: ReadingRow[] = [], placed = (row: Element) => ({ id: row.id.slice(2), y: row.getBoundingClientRect().top - view.top - (go.current?.off(row) ?? 0) })
    for (const row of el.querySelectorAll<HTMLElement>('[id^="m-"]')) {
      const at = placed(row)
      if (row.offsetHeight && at.y >= 0) saved.push(at)
      if (saved.length === 3) break
    }
    const from = by ? placed(by) : undefined
    // It can be the last one, and begin above the view.
    if (from && !saved.length) saved.push(from)
    const open = [...el.querySelectorAll('.message-body > .steps.open')].map((line) => line.closest('[id^="m-"]')!.id.slice(2))
    if (saved.length) places.set(channel.id, { rows: saved, readAll: !moves && (end || readAll.current(el)), last: store.last(channel.id), from, open })
    store.left(channel.id, saved[0]?.id)
  }
  useLayoutEffect(() => {
    const stays = beforeMove(() => {
      leaves(true)
      keepPlaces()
    })
    return () => { stays(); leaves() }
  }, [])

  // The newest page is on its way: the first load, or the one after a sleep.
  const catchingUp = () => {
    const page = store.data.messages[channel.id]
    return !page || Boolean(page.staleFrom || page.initialPending || page.initialFailed)
  }
  // On touch the bar of what is new goes once its line is in view, as Discord's, and stays gone: it is the way to
  // the line. While more is new than is loaded it stays, to say so.
  const [lineSeen] = useState(() => new Told<string | undefined>(undefined))
  const lineAhead = useRef<string>(undefined)
  const passBy = useRef<(el: HTMLElement) => void>(() => {})
  // He comes in at the line as a rule, so it is taken for seen until it is measured: the bar was made for each such chat
  // and taken away again before the first picture.
  const lineTaken = useRef<string>(undefined), lineWas = useRef<string>(undefined)
  // At the end what comes in glides up from below: with nobody at the window that is in sight already.
  const measure = (el: HTMLDivElement, laid = false) => {
    const line = lineAhead.current && el.querySelector('.new-divider')?.getBoundingClientRect(), view = line && el.getBoundingClientRect()
    if (line && view && line.top >= view.top + (follow.lift?.px ?? 0) && (line.bottom <= view.bottom || (idling() && follow.state === 'end'))) {
      lineSeen.set(lineAhead.current)
      if (!idling()) lineAhead.current = undefined
    } else if (lineTaken.current || idling()) lineSeen.set(undefined)
    lineTaken.current = undefined
    // On the way to the end the reader has already asked for the present: no bar offers it again.
    const far = !follow.toEnd && fromEnd(el) > Math.max(el.clientHeight, 400)
    // Rows just laid over what he sees count as a way down until the browser has put him back in his place: the button came,
    // went and came again as a found message landed. One that is there to stay is there a frame later.
    if (laid && far) return void requestAnimationFrame(() => { if (scroller.current === el) measure(scroller.current) })
    away.set(far || (away.get() && pressed.current))
  }
  // A page that lands can bring the end within reach while his finger is on the arrow. A button taken away
  // under a finger or the mouse gets no end to its press: it stays until that has been handled.
  const pressed = useRef(false)
  const pressPresent = () => {
    pressed.current = true
    const lift = new AbortController()
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => {
      lift.abort()
      requestAnimationFrame(() => {
        pressed.current = false
        if (scroller.current) measure(scroller.current)
      })
    }, { capture: true, signal: lift.signal })
  }
  // The message he read last goes to the top of the list, under the bar's room.
  const placeAtRead = (el: HTMLDivElement) => {
    const line = el.querySelector<HTMLElement>('.new-divider')
    if (!line) return false
    // Measured where the rows stand, not where a way of theirs has them drawn; and being put there is no way to go.
    go.current?.stop()
    let from = onEntry.after ? el.querySelector<HTMLElement>(`#m-${CSS.escape(onEntry.after)}`) : null
    // Deleted since, or folded into a run: the row before the line.
    for (let row = line.previousElementSibling; !from && row; row = row.previousElementSibling) if (!row.matches('.day-divider, [data-gap]')) from = row as HTMLElement
    const dock = el.parentElement?.querySelector<HTMLElement>(':scope > .jump-dock.top')
    const room = (dock && parseFloat(getComputedStyle(dock).getPropertyValue('--new-bar-height'))) || 0
    // The end of a long one, so that what is new begins in the upper half of the view.
    const top = Math.max((from ?? line).getBoundingClientRect().top - room, line.getBoundingClientRect().bottom - el.clientHeight / 2)
    // Where what is new fits under the line he is at the newest, and it is kept.
    follow.place(el, el.scrollTop + top - el.getBoundingClientRect().top)
    go.current?.stands()
    return true
  }
  const seek = () => {
    const page = store.data.messages[channel.id], access = store.data.accessVersion
    // The newest page first: it says what is new. And under the access he has: not while that is being checked.
    const waits = told && !store.data.pendingAccess && isWaiting(page)
    if (!waits && onEntry.after) store.dropAhead(channel.id, onEntry.after)
    // It is still being read, but what is here holds a page of new messages without an end: the newest page will not
    // reach him either. (Read on elsewhere, it may: then what is here ends before him.)
    else if (!seeking.current && page?.loading && onEntry.after && page.list.length >= PAGE && snowflakeGt(page.list[0]!.id, onEntry.after)) store.windowAhead(channel.id, onEntry.after)
    if (seeking.current || !told || !page || page.loading || page.staleFrom || store.data.pendingAccess || !isWaiting(page)) return
    const mine = seeking.current = {}
    const current = () => seeking.current === mine && entering.current && store.data.accessVersion === access
    let failed = false
    void store.loadJumpWindow(channel.id, onEntry.after!, current, knownDeletions(), () => {}, true).catch(() => { failed = true }).finally(() => {
      if (seeking.current !== mine) return
      seeking.current = undefined
      if (!awaited.current(store.data.messages[channel.id])) return gaveUp((n) => n + 1)
      if (!failed && (store.data.accessVersion !== access || store.data.pendingAccess)) return seek()
      const page = store.data.messages[channel.id]
      if (!alone.current && page && reaches(page, onEntry.after!, true)) alone.current = true
      else {
        // It cannot be read: the newest, as before.
        entering.current = false
        if (scroller.current) follow.settle(scroller.current, 'end')
      }
      gaveUp((n) => n + 1)
    })
  }
  // Also as his access has been checked again.
  useEffect(seek, [entry, onEntry, checking, told])
  useEffect(() => () => store.dropAhead(channel.id), [channel.id])
  // Jump to present, one press to the newest message (follow.arrive). From far back, or above a stretch
  // that is not loaded, the list becomes its newest messages (gliding down what is loaded went one page
  // at a time, through the stretch loading by itself, and flashed what it passed).
  const toPresent = () => {
    const el = scroller.current
    if (!el) return
    left()
    waitingJump.current = null
    jumping.current++
    if (catchingUp()) awaitsPresent.current = jumping.current
    place.current = undefined
    passBy.current(el)
    away.set(false)
    const view = el.getBoundingClientRect().top
    const top = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].find((n) => n.getBoundingClientRect().bottom > view)
    follow.toPresent(el)
    history.forget()
    window.setTimeout(() => { if (scroller.current) landed(fromEnd(scroller.current), follow.toEnd ? 'end' : follow.lost) }, 1000)
    follow.arrive(el, store.toPresent(channel.id, top?.id.slice(2)))
  }
  // Discord's Jump To Top: the chat's oldest message, loaded where it is not yet, at the top of the view.
  const toTop = async () => {
    if (!scroller.current) return
    late.whole()
    waitingJump.current = null
    const mine = ++jumping.current
    const page = store.data.messages[channel.id]
    const whole = page && !page.initialPending && !page.hasMore && !page.gaps?.length
    let first: string | undefined
    if (!whole) {
      try {
        first = (await api.messagesAfter(channel.id, '0')).messages.find((m) => m.channel_id === channel.id)?.id
      } catch {
        if (mine === jumping.current) failHere('Could not reach the top. Try again.')
        return
      }
      if (mine !== jumping.current) return
    }
    if (first) await jump(first, undefined, undefined, true)
    else onTop()
  }
  const onTop = () => {
    const pane = scroller.current
    if (!pane) return
    place.current = undefined
    follow.show(pane)
  }
  // A jump that takes him down to the newest message has shown him all there is: it is read, as after a scroll there.
  // Its last scroll came while the glide still ran, so no other will say it.
  // The New messages line stays where the jump is how he opened the chat (an alert, a link): he comes to it here first.
  const arrived = (opened = false) => {
    readEnd.current()
    if (follow.state !== 'end') return
    if (!opened && document.hasFocus()) setCaughtUp(true)
  }
  // What a jump to a row brings into view, and what hangs over the list's top: a first new message
  // brings its line, under the bar that says how many there are.
  const landing = (row: Element): [Element, number] => {
    const above = row.previousElementSibling, over = above?.matches('.day-divider') ? above.previousElementSibling : above
    const line = over?.matches('.new-divider') ? over : row
    const bar = scroller.current?.parentElement?.querySelector<HTMLElement>(':scope > .jump-dock.top > *')
    return [line, (bar?.offsetHeight ?? 0) + (line === row ? 0 : 8)]
  }
  // A tap during a fling can have a touchend but no click: the browser consumes
  // it to stop the fling. Only take a single stationary tap on the jump button.
  const presentTouch = useRef<React.Touch | undefined>(undefined)
  // Input supersedes a pending message lookup as well as a glide.
  const stopGlide = (target?: EventTarget, jumps = false) => {
    // The retry is part of the same request, not a new scroll or destination.
    if (retryFirst.current?.contains(target as Node | null ?? null)) return
    // Over the outlines there is nothing yet to move.
    if (drawn.current) left()
    waitingJump.current = null
    jumping.current++
    place.current = undefined
    // Where his hand has it is where he opens it.
    if (!jumps) opens.current()
    const el = scroller.current, toEnd = follow.toEnd
    follow.stop(el)
    if (toEnd && el) measure(el)
  }
  // His hand on the list (follow.ts): from a finger or a mouse button going down on it until the
  // last finger or the button lifts. A finger's pointer is cancelled once the browser pans the list,
  // so a finger is followed by its touches. Only a finger that went down on the list itself can drag
  // the keyboard away; one in a sheet drawn from inside it (a portal) is not on the list.
  const lift = useRef(() => {})
  const hold = (touch?: React.TouchEvent<HTMLDivElement>) => {
    lift.current()
    // A second finger interrupts the drag. Its lift can go to another row.
    if (touch && touch.touches.length !== 1) return
    go.current?.hold(true)
    follow.hold(true, touch?.currentTarget.contains(touch.target as Node) ? touch.touches[0] : undefined)
    const up = () => lift.current()
    const offs = touch
      ? [followTouch(touch.nativeEvent, { end: up })]
      : ['pointerup', 'pointercancel'].map((type) => (window.addEventListener(type, up, true), () => window.removeEventListener(type, up, true)))
    lift.current = () => {
      for (const off of offs) off()
      lift.current = () => {}
      follow.hold(false)
      go.current?.hold(false)
    }
  }
  useEffect(() => () => lift.current(), [])
  // A tap on the iPhone's status bar (status-tap.ts) sends the list in front to its top. When that
  // list is this chat, the move is his, as a wheel's or a finger's is: a row that grows in the same
  // moment (a live job's card, an image) must not make the list take it for the page's layout and
  // keep him at the newest message.
  const unseenWhole = useRef(() => {})
  // Back at the newest after reading far back: let the old pages go, once the list is still. What is left of a wheel or a
  // fling writes its own offset on, and in the shorter list that was seven hundred px or a whole list further up (WebKit).
  const trimming = useRef(0)
  const letGo = useRef(() => {})
  letGo.current = () => {
    trimming.current = 0
    if (!scroller.current || follow.state !== 'end' || selection.picked) return
    if (follow.handOn()) trimming.current = window.setTimeout(() => letGo.current(), 300)
    else if (list.length > 2 * KEEP_AT_BOTTOM) {
      // As many as its window wants above him stay: let go, they were asked for again, and let go again, without end.
      const oldest = oldestNeeded(scroller.current), at = oldest ? list.findIndex((m) => m.id === oldest) : -1
      if (at > 0) store.trimMessages(channel.id, Math.max(KEEP_AT_BOTTOM, list.length - at))
    }
  }
  useEffect(() => () => { window.clearTimeout(trimming.current); trimming.current = 0 }, [channel.id])
  const whole = useRef(late.whole)
  whole.current = late.whole
  useEffect(() => {
    const tapped = (e: Event) => {
      if (!scroller.current || (e as CustomEvent).detail !== scroller.current) return
      whole.current()
      follow.room?.()
      follow.nudge(false, true)
      stopGlide()
    }
    window.addEventListener(TO_TOP, tapped)
    return () => window.removeEventListener(TO_TOP, tapped)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // His finger's drag of the list has scrolled it, or gone past the slop where it cannot scroll:
  // the keyboard goes, timed from that drag's first move.
  const dragged = (el: HTMLElement, drag: { timeStamp: number } | undefined) => {
    if (drag && dragKeyboardDown(el)) mark('kb-dismiss-scroll', { at: drag })
  }
  const page = (el: HTMLDivElement, key: string) => {
    left()
    jumping.current++
    waitingJump.current = null
    place.current = undefined
    const max = el.scrollHeight - el.clientHeight
    const to = Math.min(max, Math.max(0, follow.heading(el) + (key === 'PageUp' ? -1 : 1) * pageStep(el)))
    // A step that reaches the end lands on the end as it is then, and is kept there. One that
    // leaves it is on a glide from the key on: the list must not pull it back down when
    // history lands above, nor the hold for that history skip it.
    const end = key === 'End' || (key === 'PageDown' && to >= max - 1)
    if (end) away.set(false)
    if (key === 'End') passBy.current(el)
    follow.glide(el, key === 'Home' ? 0 : end ? 'end' : to)
  }

  // Measured with the rest of it, before the slide that brings it in is set off: after that all of it is styled once more first.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el) spot.note(el)
  }, [])
  // Late images, expanding steps and the keyboard change heights: keep a reader at the bottom.
  useEffect(() => {
    const el = scroller.current
    const inner = content.current
    if (!el || !inner) return
    const unbind = follow.bind(el), pane = el.parentElement!
    openedAt.current = performance.now()
    const presses = () => { openedAt.current = -OPENING_MS }
    for (const press of ['click', 'contextmenu']) pane.addEventListener(press, presses, { capture: true, once: true })
    const going = go.current = new RowsGo(el, inner)
    const foot = pane.querySelector<HTMLElement>(':scope > .chat-foot')
    const grown = foot && footGrows(foot, () => (follow.state === 'end' || (follow.state === 'free' && !follow.moves)) && performance.now() - openedAt.current > OPENING_MS && !document.hidden && !el.closest('[aria-hidden="true"], [data-covered]') && !unfolding(el), {
      placed: (by, edge, pace) => {
        if (!spot.changed(el)) follow.keep(el)
        spot.sized(el)
        follow.draws(el, Math.max(0, Math.ceil(edge)))
        if (follow.state !== 'end') {
          going.go(null, { turned: true, pace })
          return pace
        }
        const all = (noteLast(el, undefined, true, { by, pace }) && follow.pace) || pace
        elsewhere(true, all)
        return all
      },
      held: (down) => {
        follow.stand(down)
        going.hold(down)
      },
      there: () => follow.draws(el, 0),
    })
    // What he opens or closes in it stands where he pressed, or at the end he is at. What changes while that shows its way
    // is held once it is there.
    const folds = foldsIn(el, {
      still: () => {
        follow.room?.()
        follow.risen()
        going.stop()
        return typeof follow.state !== 'object' && !el.dataset['prepending']
      },
      placed: (up) => {
        if (up !== undefined) {
          follow.release('his')
          follow.scroll(el, el.scrollTop - up)
          follow.settle(el, 'free')
        } else {
          follow.keep(el)
          follow.cutShort(el)
        }
        spot.folded(el)
        noteLast(el)
        going.stands()
      },
      settled: () => fitted(),
      rests: () => { if (follow.state === 'free') follow.settle(el) },
    })
    const fitted = () => {
      if (unfolding(el)) {
        if (follow.state === 'end') follow.keep(el)
        noteLast(el)
        return
      }
      const before = lastRows.current
      const whole = before.width === el.clientWidth && before.height === paneOf(el) && performance.now() - openedAt.current > OPENING_MS
      if (!spot.changed(el)) follow.keep(el)
      spot.sized(el)
      // Before anything is written: the list has its places.
      moved.seen(shownList.current, true)
      const last = whole ? undefined : before.rows.find(({ row }) => row.isConnected)
      underLine(el)
      // What set out in the chat's first moment is on its way already as that is over.
      if (last) ways.current = new Map(growing(el, last.row).map((part) => [part, part.offsetHeight]))
      noteLast(el, undefined, whole)
      elsewhere(before.rows.length > 0)
    }
    // What changes elsewhere than at the end goes there too, unless it is on a way of its own already, or his. Of a list that
    // came to its end only by the change (its last messages deleted) the last rows go so as well: none `stood` there. `pace`: of
    // the foot, where that goes in the same moment.
    const elsewhere = (stood: boolean, pace?: Pace) => {
      const words = [...written.current], risen = rose.current
      written.current.clear()
      rose.current = 0
      const apart = going.grows(growing(inner), startOf)
      const own = performance.now() - openedAt.current <= OPENING_MS || typed || typeof follow.state === 'object' || follow.moves || el.dataset['prepending'] || travellingList(el)
        || words.some((id) => el.querySelector(`#m-${CSS.escape(id)}`)) || !apart
      if (own) {
        going.stop()
        going.stands()
      } else going.go(follow.state === 'end' && stood ? risen : null, { pace: pace ?? (risen ? follow.pace : undefined) })
    }
    const moved = watch.current = new ReadWatch(el, inner, follow, () => spot.kept, () => !drawn.current || placing.current(el))
    fit.current = () => { if (going.tall === inner.offsetHeight) fitted() }
    let typed = false
    const types = () => { typed = true; requestAnimationFrame(() => requestAnimationFrame(() => { typed = false })) }
    inner.addEventListener('input', types, true)
    const observer = new ResizeObserver(fitted)
    observer.observe(inner)
    observer.observe(el)
    return () => {
      for (const press of ['click', 'contextmenu']) pane.removeEventListener(press, presses, true)
      folds(); grown?.(); unbind(); observer.disconnect(); inner.removeEventListener('input', types, true); going.gone(); moved.stop()
    }
  }, [])
  // A change of the list that leaves its height as it was (one row taller, another as much shorter)
  // is not seen by the observer: the hold is tried on every change of the messages too.
  useLayoutEffect(() => {
    if (scroller.current) spot.steadied(scroller.current)
    shownList.current = entry?.list
    watch.current?.seen(entry?.list)
  }, [entry?.list])
  // How much of the chat runs on under the line above the message box, for the fade there
  // (08-composer.css): none at the end, so the newest message is never dimmed; full once a
  // message's height of it is under the fade.
  // A new footer (another chat, the box back after an archive) takes the value at once.
  // Otherwise on the next frame, not in the render's own commit: read on every render of the
  // chat, the list's height had the page laid out before a panel or sheet that a tap opened could
  // draw its first frame (on an iPhone, 12 to 26 ms of script in a side panel's first gap).
  const underFrame = useRef(0), underOf = useRef<HTMLElement | null>(undefined)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const line = lineOver(el)
    if (underOf.current !== line) {
      underOf.current = line
      return underLine(el)
    }
    if (underFrame.current) return
    underFrame.current = requestAnimationFrame(() => {
      underFrame.current = 0
      if (scroller.current) underLine(scroller.current)
    })
  })
  useEffect(() => () => cancelAnimationFrame(underFrame.current), [])
  const lineOver = (el: HTMLElement) => el.parentElement?.querySelector<HTMLElement>(':scope > .chat-foot > .footer > .status-line')
  // What glides in passes under the line too, though the list is at its end.
  const fadeUnder = (el: HTMLElement) => (by: number, clock: KeyframeAnimationOptions) => {
    const line = lineOver(el)
    if (by < 1 || !line || getComputedStyle(line, '::before').opacity !== '0') return undefined
    const most = Math.min(1, by / UNDER_PX)
    return line.animate([{ opacity: most }, { opacity: most, offset: Math.max(0, 1 - UNDER_PX / by) }, { opacity: 0 }], { ...clock, pseudoElement: '::before' })
  }
  const underLine = (el: HTMLDivElement) => {
    const line = lineOver(el)
    const value = String(Math.round(Math.min(1, Math.max(0, fromEnd(el) / UNDER_PX)) * 100) / 100)
    if (line && (line.style.getPropertyValue('--under') || '0') !== value) line.style.setProperty('--under', value)
  }
  const onResult = (result: InteractionResult, messageId?: string) => {
    if (result.acknowledged && !started.current.has(result.interactionId)) {
      started.current.add(result.interactionId)
      setStartedCount((n) => n + 1)
    }
    if (result.type === 9 && result.data) onModal({ channelId: channel.id, messageId, data: result.data })
    else if (!result.acknowledged) fail("The bot didn't answer. Try again, or type your reply.")
  }

  // A slash command's answer, typed in the box or run by a control that stands in for it.
  const commandResult = (result: InteractionResult, name: string) => {
    if (result.acknowledged && (result.type === 4 || result.type === 5)) setReceipts((rows) => [...rows.slice(-4), { id: result.interactionId, name, channelId: channel.id }])
    onResult(result)
  }

  // A control that stands in for a bot command (the model chip for /model) runs it here, as if
  // typed. The reply names the interaction; its first usable menu opens by itself (ReplyPicker).
  const [opensReply, setOpensReply] = useState<ReadonlySet<string>>(NO_IDS)
  const unreached = useAwayMachine(channel.id)
  const runCommand = async (name: string) => {
    if (unreached) return fail(`/${name} was not run. ${awayLine(unreached)}.`)
    try {
      const result = await api.command(channel.id, name, [])
      if (!result.acknowledged) return fail(`/${name} may have run. Check the thread.`)
      setOpensReply((ids) => new Set(ids).add(result.interactionId))
      commandResult(result, name)
    } catch (e) {
      fail(because(`/${name} was not run.`, e))
    }
  }
  const pickerOpened = useCallback((id: string) => setOpensReply((ids) => { const next = new Set(ids); next.delete(id); return next }), [])
  const replyPicker = useMemo<ReplyPicker>(() => ({
    opens: (id) => opensReply.has(id) && hubNow() - new Date(snowflakeDate(id)).getTime() <= DEFER_TTL_MS,
    opened: pickerOpened,
  }), [opensReply, pickerOpened])

  /** It is a message of this chat with a row of its own. */
  const hasRow = (m: Message, list: Message[]) => m.channel_id === channel.id && !m.private_reply && !undrawn(m) && !isWords(m, list)
  // The first new message he can read after the one he read to, with nothing missing between them: the
  // stretch after that one is read in when it is not here yet, never the pages between it and the newest.
  const firstUnread = async (after: string, current: () => boolean) => {
    let landed = false
    for (let from = after, tries = 0; tries < 5; tries++) {
      const page = store.data.messages[channel.id]
      if (!page || !current()) return
      const first = page.list.find(m => hasRow(m, page.list) && (heldAt || m.author.id !== state.me.id) && snowflakeGt(m.id, after))
      const hole = page.hasMore && snowflakeGt(page.list[0]?.id, after) ? after
        : page.gaps?.find(g => snowflakeGt(g.before, after) && !(first && snowflakeGt(g.before, first.id)))?.after
      if (hole === undefined) return first && { id: first.id, landed }
      from = snowflakeGt(hole, from) ? hole : from
      follow.release()
      landed = await store.loadJumpWindow(channel.id, from, current, knownDeletions(), history.landing, true) || landed
    }
    throw new Error('not reached')
  }

  // A jump that leads to the newest message: at once as the chat opens (`unseen`: he does not see it yet), or as Jump to present goes.
  const atNewest = (unseen: boolean) => {
    const el = scroller.current
    if (!el) return
    if (!unseen && performance.now() - openedAt.current > OPENING_MS) return toPresent()
    follow.settle(el, 'end')
    follow.keep(el)
    opens.current()
    arrived(true)
  }

  // A message is opened with the stretch around it, however far back.
  // One jump at a time: it ends when another starts or the chat closes.
  const jump = async (id: string, unreadAfter?: string, fromReply?: string, top = false, opened = false) => {
    if (scroller.current) unfolded(scroller.current)
    const came = opened && cameFor.current
    left()
    stopGlide(undefined, true)
    cameFor.current = came
    if (opened) opensAt.current ??= 'place'
    const unseen = opened && !inSight.current
    const mine = jumping.current
    const access = store.data.accessVersion
    const wanted = () => {
      if (jumping.current !== mine) return false
      if (!fromReply) return true
      // Deleting either end retires this lookup, including a late paging error.
      const removed = knownDeletions()
      return !removed.has(`${channel.id}:${fromReply}`) && !removed.has(`${channel.id}:${id}`)
    }
    const current = () => wanted() && store.data.accessVersion === access
    const to = id, again = () => { if (wanted()) void jump(to, unreadAfter, fromReply, top, opened) }
    // His access is checked again on every start and reconnect, which retires what was asked for before. He still
    // wants to be there: asked for anew once it is known.
    const retired = () => {
      if (!wanted() || (!store.data.pendingAccess && store.data.accessVersion === access)) return false
      if (store.data.pendingAccess) waitingJump.current = again
      else again()
      return true
    }
    const notHere = (why: string) => {
      if (cameFor.current) {
        left()
        entering.current = !output
        setOnEntry((now) => ({ ...now }))
      }
      failHere(why)
    }
    const page = store.data.messages[channel.id]
    // An incomplete first page says nothing about whether the message exists.
    // Wait for a real page, even across retries, without polling or reading its tail.
    if (!firstPageIn(page)) {
      waitingJump.current = again
      if (!store.data.pendingAccess) store.windowAhead(channel.id, id)
      return
    }
    // Where he comes from: the stretch the message is in lands between the two.
    const reading = spot.reading?.slice(2) ?? page.list.at(-1)?.id
    let landed = false
    // The oldest visible NEW can be the start of a later page.
    if (unreadAfter) try {
      const first = await firstUnread(unreadAfter, current)
      if (!first || !current()) return void retired()
      ;({ id, landed } = first)
    } catch {
      if (!retired() && current()) failHere('Could not reach the first new message. Try again.')
      return
    }
    let located = false, newest = false, revealing = 0, waits = 0
    while (current() && waits < 10) {
      if (scroller.current?.querySelector(`#m-${id}`)) break
      const loaded = store.data.messages[channel.id]
      const note = standsIn(loaded?.list, id, (m) => hasRow(m, loaded!.list) && !isToolOnly(m))
      if (note) { id = note; continue }
      // Another page being fetched does not prevent revealing a loaded job.
      if (loaded?.list.some(m => m.id === id && m.channel_id === channel.id)) {
        if (!revealing) setReveal({ id })
        if (++revealing > 3) break
        await new Promise(r => requestAnimationFrame(r))
        continue
      }
      if (!loaded || loaded.loading || stillToCome(loaded, id)) {
        if (opened) opensAt.current = 'hub'
        await store.read(channel.id, 2000, id)
        waits++
        continue
      }
      // A moment is the message nearest to it, once what is round it is here. The newest is where the chat stands by itself.
      if (isMoment(id) && (located || !beyond(loaded, id))) {
        const rows = loaded.list.filter(m => hasRow(m, loaded.list) && !m.local), near = nearestTo(id, rows)
        if (near && near !== rows.at(-1)) { id = near.id; continue }
        newest = true
        break
      }
      const gap = loaded.gaps?.some(g => snowflakeGt(id, g.after) && snowflakeGt(g.before, id))
      if (!gap && !loaded.hasMore) break
      if (located || knownDeletions().has(`${channel.id}:${id}`)) break
      if (retired()) return
      follow.release()
      located = true
      if (opened) opensAt.current = 'hub'
      try {
        landed = Boolean(await store.loadJumpWindow(channel.id, id, current, knownDeletions(), history.landing, isMoment(id)))
      } catch (error) {
        if (!retired() && current()) {
          const deniedReply = error instanceof ApiError && error.status === 403 && page.list.some(m => replyTarget(m) === id)
          notHere(deniedReply ? 'You do not have access to that message.' : 'Could not load that message. Try again.')
        }
        return
      }
    }
    store.dropAhead(channel.id, to)
    if (newest) return atNewest(unseen)
    const el = scroller.current?.querySelector<HTMLElement>(`#m-${id}`)
    if (!current() || !el) {
      if (retired() || !current()) return
      // The chat's first message has no row in this view (a board's carrier, a private reply to
      // someone else): its start is loaded, and the top of it is the first one that is drawn.
      if (top && revealing) return onTop()
      if (revealing) return notHere('That message is hidden in this view.')
      if (waits >= 10) return notHere('Could not reach that message. Try again.')
      return notHere('That message is no longer here')
    }
    const pane = scroller.current
    if (!pane?.contains(el)) return
    // A same-turn link can be visible again before the cover observer runs.
    history.supersede(el)
    if (top) return onTop()
    // Opened before it is measured. A jump to the first new message, or to a moment, is a place to read on from, not words he looked for.
    if (!unreadAfter && !isMoment(to) && el.querySelector(FOLDED)) {
      // Not within the effect that may have started the jump: nothing can be drawn at once in there.
      await null
      if (!current()) return void retired()
      flushSync(() => setFound(was => new Map(was).set(id, (was.get(id) ?? 0) + 1)))
    }
    const [row, under] = landing(el)
    // The moment is in view with the chat at its newest: he is there.
    if (isMoment(to) && row.getBoundingClientRect().top - pane.getBoundingClientRect().top - fromEnd(pane) >= under) atNewest(unseen)
    else follow.show(pane, row, under, () => { cameFor.current = false; cameTo.current = id; arrived(opened); opens.current() }, unseen ? 'here' : !landed ? undefined : snowflakeGt(id, reading) ? 'above' : 'below')
    light(id)
  }
  useEffect(() => {
    if (!jumpTo) return
    onJumpStarted?.(jumpTo)
    setBound((now) => now && jumpTo.messageId)
    void jump(jumpTo.messageId, undefined, undefined, false, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTo?.nonce])

  const byId = useMemo(() => new Map(list.map((m) => [m.id, m])), [list])
  // Grouped again only when the messages change (or the day and the zone, for "Today"): the chat is drawn
  // again for many events that change none of them, and grouping reads every message.
  const times = useTimes()
  const threadStart = isThread && !entry?.hasMore && !split?.headless
  // The starter may belong to the parent channel and have a different author.
  const owner = threadStart && channel.owner_id ? userById(state.users, channel.owner_id) : undefined
  const tried = useMemo(() => list.some(isRetryOnly), [list])
  const working = useAgentBusy(tried ? channel.id : '')
  const trying = useLasts(useMemo(() => tried ? tryingSince(list, sameWriter, folds) : null, [list, tried]), TRIES_MS) && working
  const over = useMemo(() => triesOver(list, trying, sameWriter, folds), [list, trying])
  const rows: FeedItem[] = useMemo(
    () => (output ? feedItems(list.filter((m) => m.id !== panel?.id && m.type !== 6)) : items(list, over, entry?.gaps, reveal?.id, isThread)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [output, list, over, panel?.id, entry?.gaps, times, reveal],
  )
  // A gap's place is under the last row at or before the gap. The message the gap was recorded
  // after may have no row of its own: a board's carrier, a line folded into the row above, a
  // message since deleted.
  const gapBars = new Map<number, Gap[]>()
  for (const g of entry?.gaps ?? []) {
    const at = rows.findLastIndex((item) => item.kind !== 'day' && !snowflakeGt(item.kind === 'message' ? item.message.id : item.messages[0]?.id, g.after))
    gapBars.set(at, [...(gapBars.get(at) ?? []), g])
  }
  // The outlines of older messages stand above the list, not only its quiet edge.
  // So they do while the hub is out of reach: the page comes by itself as it is back.
  const loads = history.filling || (history.state === 'loading' && Boolean(entry?.loading))
  const earlier = loads || history.state === 'again' || (history.waits && history.state === 'error')
  // What a gap shows until its messages are in: their outlines, as older history shows while it
  // loads (it loads by itself: useMessageHistory). A page that failed: one quiet line to try again.
  const gapBar = (gap: Gap) => (
    <div key={`gap-${gap.after}`} className="history-gap" data-gap={gap.after}>
      {history.failed === gap.after && !history.waits
        ? <PageFailed what="Couldn't load the messages." retry={history.retry} />
        : <HistoryRoom page={gap.before} label="Loading messages" />}
    </div>
  )
  // Only the current turn can still be waiting: an answer from the owner settles everything above it.
  const following = follow.state === 'end' && attended()
  const isNew = (id: string) => {
    if (heldAt) return !snowflakeGt(heldAt, id)
    const { after, through } = passed ?? (caughtUp ? {} : onEntry)
    const onReturn = after && through && snowflakeGt(id, after) && !snowflakeGt(id, through)
    return Boolean(onReturn || (!following && seen && (caughtUp || !unlined.current) && snowflakeGt(id, seen) && !(passed && !snowflakeGt(id, passed.through))))
  }
  // A friend's agent that ran without him is no message to him.
  const unread = entry?.list.filter((m) => isNew(m.id) && !m.friend_job?.line && !over.has(m.id) && hasRow(m, entry.list)
    && Boolean(heldAt || !(m.author.id === state.me.id || calledBy(m, state.me.id))))
  // The oldest loaded message is already new and older history is not loaded, or new messages
  // run into a gap that is not loaded: there are more.
  const moreNew = Boolean(unread?.length && ((entry?.hasMore && unread[0]!.id === entry.list.find((m) => hasRow(m, entry.list))?.id) || entry?.gaps?.some((g) => !snowflakeGt(unread[0]!.id, g.before))))
  // On the way to the newest the list lets go of all before the last page: what is new still began where it did, and is
  // no fewer. The bar said another number and another time for as long as it still stood.
  const began = useRef<{ id: string; count: number; at?: string }>(undefined)
  const outOfReach = (id: string) => Boolean(entry && ((entry.hasMore && snowflakeGt(entry.list[0]?.id, id)) || entry.gaps?.some((g) => snowflakeGt(id, g.after) && snowflakeGt(g.before, id))))
  const cut = began.current && unread?.length && snowflakeGt(unread[0]!.id, began.current.id) && isNew(began.current.id) && (moreNew || outOfReach(began.current.id)) ? began.current : undefined
  const firstNew = cut?.id ?? unread?.[0]?.id
  // What is not here only the hub can count: with the page he comes in on, else asked for once it is known to stay out.
  const newAfter = heldAt ? String(BigInt(heldAt) - 1n) : passed?.after ?? ((!caughtUp && onEntry.after) || seen)
  const inAll = useStore((d) => { const c = d.counted[channel.id]; return c && c.after === newAfter ? c : undefined })
  useEffect(() => {
    if (!moreNew || !newAfter || inAll) return
    const timer = window.setTimeout(() => void store.countNew(channel.id, newAfter).catch(() => {}), COUNT_MS)
    return () => window.clearTimeout(timer)
  }, [moreNew, newAfter, inAll])
  const newCount = Math.max(inAll && firstNew ? inAll.count + unread!.filter((m) => snowflakeGt(m.id, inAll.through)).length : 0, cut?.count ?? 0, unread?.length ?? 0)
  const firstNewAt = cut ? cut.at : firstNew ? byId.get(firstNew)?.timestamp : undefined
  began.current = firstNew ? { id: firstNew, count: newCount, at: firstNewAt } : undefined
  const wayThere = !veiled && (passed || unwatched || (!moreNew && fits('(pointer: coarse)'))) ? firstNew : undefined
  // He is taken to the newest message. What he glides past on the way he has seen.
  passBy.current = (el) => {
    setCaughtUp(true)
    if (heldAt || !firstNew || (passed && lineSeen.get() !== firstNew)) return
    const foot = el.getBoundingClientRect().bottom
    const here = [...el.querySelectorAll<HTMLElement>('.message[id^="m-"]')].findLast((row) => row.getBoundingClientRect().top < foot)?.id.slice(2)
    const from = snowflakeGt(here, firstNew) ? here! : firstNew, rest = unread!.filter((m) => !snowflakeGt(from, m.id)), through = store.last(channel.id)
    if (!through || (fromEnd(el) <= NEAR * el.clientHeight && !entry?.gaps?.some((g) => snowflakeGt(g.before, from)))) return setPassed(undefined)
    const after = String(BigInt(from) - 1n), gone = unread!.length - rest.length
    began.current = { id: from, count: newCount - gone, at: (rest[0] ?? byId.get(from))?.timestamp }
    if (inAll) store.setCounted(channel.id, after, inAll.through, inAll.count - gone)
    setPassed({ after, through })
  }
  const lineNew = Boolean(unwatched && wayThere && wayThere !== lineWas.current)
  lineWas.current = wayThere
  if (wayThere && (lineNew || (entering.current && (!drawn.current || entryDrawn.current !== onEntry)))) lineSeen.start(lineTaken.current = wayThere)
  const ahead = lineAhead.current = lineTaken.current || unwatched || wayThere !== lineSeen.get() ? wayThere : undefined
  // A message in view that he marks unread has its line there at once, with no move of the list: the bar blinked over it.
  useLayoutEffect(() => {
    const el = scroller.current
    if (ahead && el && !placing.current(el)) measure(el)
  }, [ahead, passed, unwatched])
  // The last of them: what is on its way costs whatever is measured after it.
  useLayoutEffect(() => {
    setsOff.current?.()
    setsOff.current = undefined
  })
  const markRead = () => {
    setCaughtUp(true)
    setPassed(undefined)
    store.markSeen(channel.id)
  }
  const lastOwnerId = list.findLast((m) => m.author.id === state.me.id && !m.local && (m.type === 0 || m.type === 19))?.id
  const sending = list.at(-1)?.local === true && !list.at(-1)!.local_failed && list.at(-1)!.author.id === state.me.id
  const lastEditable = list.findLast((m) => m.author.id === state.me.id && !m.local && (m.type === 0 || m.type === 19) && editsWords(m) && !isVoiceNote(m))?.id
  useEffect(() => {
    const onEditLast = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== channel.id || !lastEditable) return
      if (!editors.has(lastEditable)) unseenWhole.current()
      editors.get(lastEditable)?.()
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
  // No message box, and why; with one, the chat keeps room at its end for the line above it.
  const friend = useStore(() => friendIn(channel.id))
  const closed = noMessageBox(channel)
  const composing = !closed

  // Row callbacks that never change identity, so a memoised row skips redrawing when
  // nothing it shows has changed. They call the latest versions of these functions.
  const startsAt = (id?: string) => {
    const el = scroller.current
    if (el) { spot.pressed(el, id && `m-${id}`); spot.note(el) }
    selection.start(id)
  }
  const latest = useRef({ jump, onPins, onResult, start: startsAt, runCommand })
  latest.current = { jump, onPins, onResult, start: startsAt, runCommand }
  const commands = useStore(() => store.commandsFor(channel.id))
  // Where there is no message box no command can be put into it.
  const boxTakes = useMemo(() => new Set(composing ? typedCommands(commands).map((c) => c.name) : []), [commands, composing])
  const has = (name: string) => commands.some((c) => c.name === name)
  const hasModel = has('model'), hasVariant = has('model-variant'), hasLogin = has('login') && can(P.ADMINISTRATOR, channel)
  // Kimaki takes a login from the server's owner or an administrator alone.
  const login = useMemo(() => hasLogin ? () => void latest.current.runCommand('login') : undefined, [hasLogin])
  useAskedLogin(channel.id, login)
  // A bot that takes a model by name: the thread's own sheets, at the chip; an older one: its commands.
  const direct = hasModel && switchesDirect(channel.id)
  const modelChange = useMemo<ModelChange>(() => {
    const model = () => store.data.sessions[channel.id]?.model
    const open = (from: Element) => (spec: SheetSpec) => setSheet({ ...spec, at: belowInChat(from) })
    return direct ? {
      model: (from) => open(from)(modelSheet(channel.id, model(), open(from))),
      effort: (from) => open(from)(levelSheet(channel.id, model())),
    } : {
      model: hasModel ? () => latest.current.runCommand('model') : undefined,
      effort: hasVariant ? () => latest.current.runCommand('model-variant') : undefined,
    }
  }, [channel.id, direct, hasModel, hasVariant])
  const facts = useRowFacts(channel.id)
  const rowJump = useCallback((id: string, fromReply?: string) => void latest.current.jump(id, undefined, fromReply), [])
  const rowPins = useCallback(() => latest.current.onPins(), [])
  const rowResult = useCallback((result: InteractionResult, messageId: string) => latest.current.onResult(result, messageId), [])
  const rowSelect = useCallback((id: string) => latest.current.start(id), [])
  const [forwards, setForwards] = useState<Message | null>(null), [reacts, setReacts] = useState<{ message: Message; at: DOMRect } | null>(null)
  const reacting = !facts.reads && can(P.ADD_REACTIONS, channel.id)
  const reel = useMemo((): ChatReel => ({ channel: channel.id, jump: rowJump,
    posted: (m) => ({ ...postedBy(m, facts, botName), forward: () => setForwards(m), react: reacting ? (at) => setReacts({ message: m, at }) : undefined, draw: composing ? (picture) => setDrawingOn(m, picture) : undefined }) }), [channel.id, rowJump, facts, botName, composing, reacting])
  const rowOf = (id: string) => rows.findIndex((item) => (item.kind === 'message' ? item.message.id === id : item.kind !== 'day' && item.messages.some((m) => m.id === id)))
  // The first new message's row, the row the New messages line stands above, and the one right above that line.
  const newAt = firstNew ? rowOf(firstNew) : -1
  // The line goes to another message: the rows between change places, and no height tells of it.
  useLayoutEffect(() => fit.current(), [firstNew])
  // A day that begins with it is new too: the line stands above its date.
  const lineAt = rows[newAt - 1]?.kind === 'day' && !gapBars.has(newAt - 1) ? newAt - 1 : newAt
  const readAt = lineAt - 1
  const readRow = newAt > 0 && !gapBars.has(readAt) ? rows[readAt] : undefined
  const lastRead = readRow?.kind === 'message' ? readRow.message.id : undefined
  // On a phone what lies round his place is drawn first, the rest once the chat has slid in. Where all of it is new his place
  // is its first row: a thread begun while he was away stood at its end instead, and by that it was read.
  const his = !late.on ? 0 : atMessage ? rowOf(atMessage) : place.current ? place.current.map((p) => rowOf(p.id)).find((at) => at >= 0) ?? 0 : entering.current && newAt >= 0 ? Math.max(0, readAt) : rows.length
  const part = late.on ? late.part(rows, rowId, his, rowLow, atMessage && !fits('(pointer: coarse)') ? innerHeight / 2 : 0) : undefined
  late.useRest(!placeholder && rows.length > 0)
  // Nor is every row an agent wrote below him while he reads further up. A gap keeps the rows round it.
  const rowIds = useMemo(() => rows.map((item) => item.kind === 'message' ? item.message.id : undefined), [rows])
  const unseen = useHeldRows(scroller, follow, rowIds, Math.max(lineAt, ...gapBars.keys()), late.on || placeholder || output || hasDestination || Boolean(reveal || selection.picked))
  unseenWhole.current = unseen.whole
  const message = (m: Message, compact: boolean, inPanel = false, switched?: Message) => {
    const item = <MessageItem facts={facts} feed={output} current={!inPanel && (!lastOwnerId || snowflakeGt(m.id, lastOwnerId))} botName={botName} onSheet={setSheet} onSelect={selectable(m) ? rowSelect : undefined} message={m} compact={compact} ctx={ctx} channelId={channel.id} reference={byId.get(replyTarget(m) ?? '')} closed={closed?.words} onReply={startReply} onDraw={composing ? setDrawingOn : undefined} replying={replyTo?.id === m.id} lit={!inPanel && lit === m.id} lastRead={!inPanel && lastRead === m.id} onJump={rowJump} onPins={rowPins} onResult={rowResult} onError={fail} switched={switched} />
    return <Failsafe key={rowKey(m.id)} of={m} instead={() => <PlainMessage message={m} name={authorName(facts.bots, m.author, writerMachine(m.author, botName))} />}><Found.Provider value={found.get(m.id)}>{item}</Found.Provider></Failsafe>
  }

  return (
    <ReelOf.Provider value={reel}><ModelChangeContext.Provider value={modelChange}>
    <LoginContext.Provider value={login}>
    <ChatCommands.Provider value={boxTakes}>
    <ReplyPickerContext.Provider value={replyPicker}>
    <Picking.Provider value={selection.picked && { selection, allowed: selectable }}>
    <section ref={selection.pane} role={split ? undefined : 'main'} className={`chat${split ? ' split' : ''}${adminHere ? ' admin' : ''}${selection.picked ? ' picking' : ''}`} style={{ '--wall': adminHere ? '245 166 35' : wallHue(project.name ?? '') } as CSSProperties} onKeyDownCapture={(e) => {
      // As Discord: Page Up and Page Down in the message box page the messages, the browser's own step and glide.
      const el = scroller.current
      if ((e.key === 'PageUp' || e.key === 'PageDown') && el && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.target as Element).closest('.composer textarea')) {
        e.preventDefault()
        history.key(e.key, false)
        page(el, e.key)
      }
    }}>
      {!split?.headless && <header className="chat-header" ref={header}>
        {!split && <ChannelsButton onMenu={onMenu}>
          <BackBadge channelId={channel.id} />
        </ChannelsButton>}
        <div className="chat-titles">
          {renaming !== null ? (
            <input
              dir="auto"
              ref={nameField}
              className="rename"
              enterKeyHint="done"
              maxLength={100}
              value={renaming.text}
              aria-label="Session name"
              onChange={(e) => { const text = e.target.value; editUnsavedName(channel.id, text); setRenaming(r => r && { ...r, text }) }}
              onBlur={() => setRenaming(null)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  dropUnsavedName(channel.id)
                  setRenaming(null)
                }
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  const name = renaming.text.trim()
                  setRenaming(null)
                  if (name && name !== title) void saveName(channel.id, title, name)
                  else dropUnsavedName(channel.id)
                }
              }}
            />
          ) : (
            <div className="crumbs" role="heading" aria-level={1}>
              {inName && !split && (
                <>
                  {parent
                    ? <a className="crumb-parent desk-only wide-only" href={`#/c/${parent.id}`} title={`Go to ${inSentence(`#${inName}`)}`}><CrumbName name={inName} channel={parent} /></a>
                    : <span className="crumb-parent desk-only wide-only"><CrumbName name={inName} /></span>}
                  <Icon name="chevron" size={14} className="crumb-sep desk-only wide-only" />
                </>
              )}
              <button className="chat-title" onContextMenu={(e) => {
                if (!isDesktop()) return
                e.preventDefault()
                threadSheet({ x: e.clientX, y: e.clientY })
              }} onClick={(e) => {
                if (isDesktop()) return
                // A direct message: the person's profile, as Discord's (NAV0168); the rest is under its More.
                if (dm && dmWith && !channel.machine) return setSheet({ ...profileSheet({ user: dmWith }, below(e.currentTarget, 'start'), channel.id), page: true })
                // A channel or a thread: its own page, as Discord's (Panels.tsx ChannelPage); the
                // rest of its options are under More there. Beside its channel (split), its menu. So too for a
                // guest: members, pins, media and search, all that page has, are not his to read.
                if (!split && !dm && !guest && sessionActions.channelPage) return sessionActions.channelPage(channel.id)
                threadSheet(below(e.currentTarget, 'start'))
              }} aria-label={dm && dmWith && !channel.machine ? `${title}: profile` : `${title}: options`} title={isThread && wasTitle(channel) ? `was: ${wasTitle(channel)}` : undefined}>
                {dm ? (
                  <span className="title-avatar">
                    <DmAvatar channel={channel} size="inline" />
                    <DmPresence channel={channel} />
                  </span>
                ) : (
                  <Icon name={isThread ? 'thread' : channelIcon(channel)} size={isThread ? 20 : 18} className="title-icon" />
                )}
                <span className="title-text" dir="auto"><E>{title}</E></span>
                {/* A phone's header, as Discord's: "# motion-test ›", a tap opens the options. */}
                <Icon name="chevron" size={16} className="title-more" />
              </button>
            </div>
          )}
          {/* A channel with no topic says who is online in it, on a phone, as Discord's ("● 3 Online"). */}
          {!topic && !isThread && !dm && <OnlineHere channel={channel} />}
          {((topic && !isThread) || (isThread && (inName || channel.role_line))) && (
            <span className="chat-sub">
              {isThread && inName && <span className="sub-parent" dir="auto">{inName}</span>}
              {topic && !isThread && <ChannelTopic topic={topic} />}
              {/* A thread's role line stands where a channel's topic does. */}
              {isThread && channel.role_line && <span className="sub-topic sub-role" dir="auto">{channel.role_line}</span>}
            </span>
          )}
        </div>
          {!selection.picked && <CollapseHere pane={scroller} content={content} follow={follow} />}
          {split ? (
          <span className="chat-actions">
            {isThread && <TalkButton channel={channel} />}
            <ReadersMark id={channel.id} onSheet={setSheet} />
            <button className={`icon-button${muted ? ' muted-bell' : ''}`} onClick={(e) => setSheet(bellSheet(state, channel, below(e.currentTarget), setSheet, 'header'))} aria-label={W.notificationSettings} title={W.notificationSettings}>
              <Icon name="bell" />
            </button>
            <button className="icon-button" onClick={(e) => threadSheet(below(e.currentTarget))} aria-label="More" title="More">
              <Icon name="more" />
            </button>
            <a className="icon-button" href={`#/c/${channel.id}`} onClick={split.onClose} aria-label="Open in full view" title="Open in full view">
              <Icon name="external" />
            </a>
            <button className="icon-button" onClick={split.onClose} aria-label="Close thread" title="Close">
              <Icon name="close" />
            </button>
          </span>
        ) : (
        <span className="chat-actions">
            {isThread && <TalkButton channel={channel} />}
            {dm && <CallButton channel={channel} state={state} />}
            {workspaceButton('phone-only-button')}
            <ReadersMark id={channel.id} onSheet={setSheet} />
            {!guest && <button className="icon-button phone-only-button" onClick={onSearch} aria-label="Search messages">
              <Icon name="search" />
            </button>}
            {/* Discord's own, in Discord's order (Threads, Notification Settings, Pinned Messages, Members); then ours. */}
            {!dm && !guest && (
              <button className="icon-button desk-only" onClick={onThreads} aria-pressed={open === 'threads'} aria-label="Threads" title="Threads">
                <Icon name="thread" />
              </button>
            )}
            <button className={`icon-button desk-only${muted ? ' muted-bell' : ''}`} onClick={(e) => setSheet(bellSheet(state, channel, below(e.currentTarget), setSheet, 'header'))} aria-label={W.notificationSettings} title={W.notificationSettings}>
              <Icon name="bell" />
            </button>
            {!guest && <button className={`icon-button desk-only${newPins ? ' with-dot' : ''}`} onClick={onPins} aria-pressed={open === 'pins'} aria-label={W.pinnedMessages} aria-description={newPins ? 'New pins' : undefined} title={newPins ? 'Pinned Messages: new pins' : 'Pinned Messages'}>
              <Icon name="pin" />
            </button>}
            {!dm && !guest && (
              <button className="icon-button desk-only" onClick={onMembers} aria-pressed={open === 'members'} aria-label="Members" title="Members">
                <Icon name="members" />
              </button>
            )}
            {workspaceButton('desk-only fold')}
            <button className={`icon-button desk-only${waiting && onWorkspace && !dm ? ' folded-dot' : ''}`} onClick={(e) => threadSheet(below(e.currentTarget))} aria-label="More" title="More">
              <Icon name="more" />
            </button>
            {!guest && <SearchField onSearch={onSearch} guildId={dm ? null : (channel.guild_id ?? state.guild.id)} />}
          </span>
        )}
      </header>}
      {!split?.headless && !output && <LockedBanner channel={channel} />}
      {dm && !split && <CallStage channel={channel} state={state} />}
      {output && panel && (
        <div className="output-panel">
          {message(panel, false, true)}
          <div className="panel-fresh num">Updated {relative(panel.edited_timestamp ?? panel.timestamp)}</div>
        </div>
      )}
      <div className="jump-dock top">
        {/* As Discord's, from the chat's first frame while there are new messages, wherever their line is
            (it was drawn only once the line was out of sight above, so it came seconds late or not at all). */}
        {firstNew && !veiled && <While told={lineSeen} is={(id) => id !== firstNew}>
          <div className="new-bar" role="status">
            <button className="new-bar-jump" onClick={() => {
              if (moreNew || cut) return void jump(firstNew, heldAt ? String(BigInt(heldAt) - 1n) : passed?.after ?? ((!caughtUp && onEntry.after) || seen))
              if (scroller.current?.querySelector(`#m-${firstNew}`)) return void jump(firstNew)
              // A folded run has a visible divider but no individual message row.
              follow.release()
              const line = scroller.current?.querySelector('.new-divider')
              if (line) follow.show(scroller.current!, ...landing(line), () => arrived())
            }}>
              {numberText(newCount)}{moreNew && !inAll ? '+' : ''} new {newCount === 1 && !moreNew ? 'message' : 'messages'} since {firstNewAt ? `${clock(firstNewAt)}${nearDay(firstNewAt) === 'Today' ? '' : ` ${when(firstNewAt)}`}` : 'you were last here'}
            </button>
            <button className="new-bar-read" onClick={markRead}>
              {W.markAsRead}
              <Icon name="markRead" size={18} />
            </button>
            <button className="new-bar-close" onClick={markRead} aria-label={W.markAsRead}>
              <Icon name="close" size={24} />
            </button>
          </div>
        </While>}
        <VoiceMini channelId={channel.id} title={title} jump={rowJump} />
      </div>
      <div
        className={`messages chat-history${output ? ' feed' : ''}`}
        data-late={late.begun}
        ref={scroller}
        {...focusHome}
        tabIndex={0}
        aria-label="Messages"
        onWheelCapture={handling('wheel', (e) => {
          if (e.ctrlKey || !wheelOn(e.currentTarget, e.target, e.deltaY)) return
          follow.nudge(e.deltaY < 0 || 'down')
          stopGlide()
          history.onWheel(e)
        })}
        onTouchStartCapture={handling('touchstart', (e) => { hold(e); stopGlide(e.target) })}
        onTouchMoveCapture={handling('touchmove', (e) => dragged(e.currentTarget, follow.moved(e.currentTarget, e.nativeEvent)))}
        onPointerDownCapture={(e) => {
          if (e.pointerType !== 'touch') stopGlide(e.target)
          const row = (e.target as Element).closest?.('.message[id^="m-"]')
          spot.pressed(e.currentTarget, row?.id)
          // After that note: under a held button no row is the one he pressed.
          if (e.pointerType === 'mouse') hold()
        }}
        onTouchStart={handling('touchstart', history.onTouchStart)}
        onTouchMove={handling('touchmove', history.onTouchMove)}
        onPointerDown={history.onPointerDown}
        onClickCapture={(e) => { pressedIn.current = { row: (e.target as Element).closest('.message[id^="m-"]')?.id, until: performance.now() + 10_000 } }}
        onKeyDownCapture={(e) => {
          if (e.altKey || e.ctrlKey || e.metaKey || (e.target as Element).closest('textarea,input,[role=dialog]')) return
          if ((entry?.initialFailed && e.key === 'Tab') || (retryFirst.current?.contains(e.target as Node) && (e.key === 'Enter' || e.key === ' '))) return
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
          pick.focus({ preventScroll: true })
          bringIntoView(pick)
        }}
        onScroll={handling('scroll', (e) => {
          const el = e.currentTarget
          history.refused(el)
          // Under his hand the hold is tried on the scroll too: a change in the same frame is seen only here.
          go.current?.scrolled()
          spot.changed(el, follow.handOn())
          const was = follow.state
          dragged(el, follow.scrolled(el))
          spot.sized(el)
          watch.current?.seen(entry?.list)
          underLine(el)
          const end = follow.state === 'end'
          if (drawn.current && follow.handOn()) left()
          else if (drawn.current && was === 'end' && !end) entering.current = false
          if (end && was !== 'end') {
            // Not when a change that is still to be seen to brought him there (fitted): it goes by where the rows stood.
            if (go.current?.tall === content.current?.offsetHeight) noteLast(el)
            if (document.hasFocus()) {
              setCaughtUp(true)
              if (passed && lineSeen.get() === firstNew) setPassed(undefined)
            }
          }
          readVisibleEnd()
          if (end && list.length > 2 * KEEP_AT_BOTTOM) trimming.current ||= window.setTimeout(() => letGo.current(), 300)
          unseen.scrolled(el)
          late.scrolled(el)
          measure(el)
          history.scrolled(el)
        })}
      >
        <div ref={content} className={entry?.initialFailed && !gone ? 'chat-unread' : undefined}>
          {/* A chat opened for the first time shows its messages' outlines until they come, as
              Discord's (MES0011). */}
          <JustBefore read={history.before} />
          {(placeholder || (gone && entry?.initialFailed)) && <FirstOutlines />}
          {entry?.initialFailed && !gone && <div ref={retryFirst}><NotLoaded retry={readFirst}>Couldn't load the messages.</NotLoaded></div>}
          {!veiled && <>
          {/* While earlier pages load by themselves as he scrolls up, the button is not shown (still
              there for a keyboard, and its room kept); only a page that failed shows it (MES0004). */}
          {!part?.from && <>
          {entry?.hasMore && entry.list.length > 0 && <div className={earlier ? undefined : 'fetching-room at-edge'}>
            {!earlier && history.state !== 'error' && <Fetching key={entry.list[0]!.id} />}
            {earlier ? <HistoryRoom page={entry.list[0]!.id} />
              : history.state === 'error' ? <PageFailed what="Couldn't load earlier messages." retry={() => void history.older()} />
              : <div className="history-edge quiet"><button aria-label="Load earlier messages" onClick={() => void history.older()}>
                <Icon name="back" size={14} /><span>Load earlier messages</span>
              </button></div>}
          </div>}
          {entry && !entry.initialPending && !entry.initialFailed && !entry.hasMore && dm && (
            <div className="channel-start dm-start">
              <DmAvatar channel={channel} size="panel" />
              <h2 dir="auto">{title}</h2>
              <span className="dm-start-user" dir="auto">{channel.machine ? 'Agent' : friend ? 'In a Vocorum of their own' : dmWith?.username}</span>
              <p>
                {channel.machine ? (
                  <>
                    Direct messages from the agent on <b dir="auto">{title}</b> show here.
                  </>
                ) : (
                  <>
                    This is the beginning of your direct message history with <b dir="auto">{title}</b>.
                  </>
                )}
              </p>
            </div>
          )}
          {entry && !entry.initialPending && !entry.initialFailed && !entry.hasMore && !dm && (
            <ChannelStart key={channel.id} channel={channel} title={title} topic={topic} parentName={inName ?? undefined} firstRun={firstRun && !split?.headless}
              started={list[0] && !owner ? when(list[0].timestamp) : undefined}
              startedBy={owner && <b dir="auto" style={{ color: facts.nameColor(owner.id, writerMachine(owner, botName)) ?? undefined }}>{authorName(state.machine_bots, owner, botName)}</b>} />
          )}
          {gapBars.get(-1)?.map(gapBar)}
          </>}
          {/* One flat list: a row keeps its key, and so all it holds (an open menu, a sound), as the New line or a gap beside it comes and goes. */}
          {rows.flatMap((item, at) => {
            if (at === part?.to) return <div key="late" ref={late.box} aria-hidden="true" style={{ height: part.height }} />
            if ((part && (at < part.from || at > part.to)) || (unseen.on && at > unseen.start && at < unseen.end)) return []
            if (unseen.on && at === unseen.start) return <div key="held" ref={unseen.box} aria-hidden="true" style={{ height: unseen.height }} />
            const render = () => {
              const head = item.kind === 'retries' && item.head ? <MessageHead message={item.messages[0]!} botName={botName} onSheet={setSheet} channelId={channel.id} color={facts.nameColor(item.messages[0]!.author.id, writerMachine(item.messages[0]!.author, botName))} /> : undefined
              if (item.kind === 'retries') return <Retries key={item.id} messages={item.messages} ctx={ctx} render={message} picked={selection.picked} head={head} trying={item.trying} />
              if (item.kind === 'steps') return <Steps key={item.id} messages={item.messages} after={item.after} before={item.before} ctx={ctx} render={selection.picked ? message : NO_ROWS} picked={selection.picked} tailOf={item.messages.at(-1) === list.at(-1) ? channel.id : ''} head={Boolean(item.head)} botName={botName} onSheet={setSheet} channelId={channel.id} />
              if (item.kind === 'day')
                return (
                  <div key={item.id} className="day-divider">
                    <span>
                      {item.label}
                      {item.count !== undefined && <span className="num"> · {item.count} {item.count === 1 ? 'post' : 'posts'}</span>}
                    </span>
                  </div>
                )
              if (item.kind === 'run') return <Run key={item.id} messages={item.messages} render={message} picked={selection.picked} reveal={reveal && item.messages.some(m => m.id === reveal.id) ? reveal : undefined} />
              return message(item.message, item.compact && item.message.id !== firstNew, false, item.kind === 'message' ? item.switched : undefined)
            }
            const bars = gapBars.get(at)?.map(gapBar)
            if (at !== lineAt) return bars ? [render(), ...bars] : render()
            return [
              <div key={`new-${firstNew}`} className="new-divider" role="separator" aria-label="New messages">
                <span aria-hidden="true">New<i> messages</i></span>
              </div>,
              render(),
              ...(bars ?? []),
            ]
          })}
          </>}
          {/* From his message's first frame, also before the hub has it: the line came after it and pushed the chat up once more. In here
              the chat keeps its end as it grows: its button came in under the message box. */}
          {unanswered && !dm && (sending || (lastOwnerId && lastOwnerId === list.at(-1)?.id)) && <NobodyAnswers channel={channel.id} message={sending ? null : lastOwnerId!} />}
          {noAgent.line && (sending || (lastOwnerId && lastOwnerId === list.at(-1)?.id)) && <div className="nobody-answers" role="status"><span>{noAgent.line}</span>{noAgent.button}</div>}
          {noAgent.dialog}
        </div>
        <JobHistory channelId={channel.id} follow={follow} />
        <PassRows key={`passes-${channel.id}`} chat={channel.id} open={setSheet} follow={follow} />
        {entry && <MissingEdits key={`${state.me.id}:${channel.id}`} channel={channel} messages={entry.list} loading={!!entry.loading} />}
        {composing && <div className="status-room" aria-hidden="true" />}
      </div>
      {/* The chat's foot (.chat-foot): the jump button's dock, and under it the bar the chat ends in, whichever it
          is: the message box, the bar of a chat he cannot write in, an output's (a locked thread
          he may not write in has none: its banner above says so, as Discord's notice does). The bar is
          the last thing in it; while he picks messages their dock stands above the bar, which is then hidden.
          What stands at the chat's foot is told by that name: a keyboard lying over the page lifts it, and the
          list ends at it (keyboard.ts, composer.css). It is one box, so what it holds is painted in one order
          wherever it is lifted: the jump button over the line above the box, and under the lists and the drawer
          that open from the box. (Lifted each by itself in the iPhone and iPad app, the dock and the bar were two
          layers, the bar's the lower: the jump button lay over the commands and the + drawer, and an iPad's
          channel list cut the drawer off.) */}
      <div className="chat-foot">
        {/* A sheet opened from the foot (the box's menus, the new thread's model, a schedule) is a sheet of
            the screen, drawn at the body (Sheet.tsx HoldsLayers). The foot is a moved box where the keyboard
            lies over the page, and holds fixed layers to itself: drawn in place there, a sheet had no dim, a
            tap beside it reached the chat, and it rode the box down with the keyboard. */}
        <HoldsLayers.Provider value>
        <div className="jump-dock bottom" onPointerDownCapture={pressPresent}>
          <While told={away} is={Boolean}>
            <div className="present-bar">
              <span>You're viewing older messages</span>
              <button onClick={toPresent}>
                Jump To Present
                <Icon name="down" size={16} />
              </button>
            </div>
            <button className="present-button" data-floats=".messages" onClick={toPresent} aria-label="Jump To Present"
              onTouchStart={handling('touchstart', e => { presentTouch.current = e.touches.length === 1 ? e.touches[0] : undefined })}
              onTouchMove={handling('touchmove', e => {
                const start = presentTouch.current, t = e.touches[0]
                if (!start || !t || e.touches.length !== 1 || Math.hypot(t.clientX - start.clientX, t.clientY - start.clientY) > SLOP) presentTouch.current = undefined
              })}
              onTouchCancel={handling('touchcancel', () => { presentTouch.current = undefined })}
              onTouchEnd={handling('touchend', e => {
                const start = presentTouch.current
                presentTouch.current = undefined
                if (!start || e.touches.length || e.changedTouches[0]?.identifier !== start.identifier || e.defaultPrevented) return
                e.preventDefault()
                toPresent()
              })}>
              <Icon name="arrowDown" />
            </button>
          </While>
        </div>
        {selection.picked && <SelectionDock selection={selection} />}
        {/* Where nothing can be written there is no line to say it on. */}
        {closed && unsentHere > 0 && <div className="unsent-row"><UnsentLink channelId={channel.id} count={unsentHere} /></div>}
        {closed?.by === 'output' || closed?.by === 'note' ? (
          <div className="output-bar" {...liveRows}>
            <NoticeSlot chat={channel.id} />
            <span>{closed.by === 'note' ? closed.words : 'Output only. Agents post here; there is nothing to reply to.'}</span>
            {closed.by === 'output' && (
              <button className="link-button" onClick={() => void store.setOutput(channel, false)}>
                Allow replies
              </button>
            )}
            <ConnectAgain channelId={channel.id} />
          </div>
        ) : closed?.by === 'locked' ? null : closed ? (
          <div className="archived-bar" role="status">
            <NoticeSlot chat={channel.id} />
            <Icon name="info" size={18} />
            <span>You don’t have permission to send messages here.</span>
          </div>
        ) : (
          <div className="footer" {...liveRows} onChange={(event) => {
            if (event.target instanceof HTMLTextAreaElement && !heldAt && follow.state === 'end' && document.hasFocus()) {
              setCaughtUp(true)
              if (passed && lineSeen.get() === firstNew) setPassed(undefined)
            }
          }}>
            <NoticeSlot chat={channel.id} />
            <FooterStatus key={channel.id} channelId={channel.id} scheduled={scheduledHere} unsent={unsentHere} next={scheduledNext} onJump={rowJump} />
            <span className="visually-hidden" role="status">{said}</span>
            {receipts.filter((r) => r.channelId === channel.id).map((r) => <CommandReceipt key={r.id} {...r} say={setSaid} dismiss={() => setReceipts((rows) => rows.filter((x) => x.id !== r.id))} />)}
            <Profiler id="composer" onRender={rendered}>
              <Composer
                channelId={channel.id}
                placeholder={adminHere && !isThread ? 'Ask your admin agent' : `Message ${dm ? inSentence(`@${title}`) : isThread ? (isPhone() ? threadQuote(title) : `"${inSentence(title)}"`) : inSentence(`#${channel.name ?? ''}`)}`}
                commands={commands}
                channels={state.channels.filter((c) => c.type === 0 && (c.guild_id ?? state.guild.id) === (channel.guild_id ?? state.guild.id) && can(P.VIEW_CHANNEL, c)).map((c) => ({ id: c.id, name: c.name ?? '' }))}
                replyTo={replyTo}
                replyPing={replyPing}
                replies={replies}
                onReplyPing={(ping) => { if (replyTo) setReply(channel.id, { id: replyTo.id, ping, message: replyTo }) }}
                onCancelReply={() => setReply(channel.id, null)}
                drawing={drawing}
                onDrawn={(done, left) => {
                  if (done && drawing) startReply(drawing.message)
                  setDrawing(null)
                  if (left && drawing) store.notice('Changes discarded', { label: 'Undo', run: () => setDrawing({ ...drawing, left }) }, { chat: channel.id, here: true })
                }}
                onResult={commandResult}
                onError={fail}
              />
            </Profiler>
          </div>
        )}
        </HoldsLayers.Provider>
      </div>
      {sheet && <Sheet spec={sheet} onClose={() => setSheet(null)} />}
    </section>
    </Picking.Provider>
    </ReplyPickerContext.Provider>
    </ChatCommands.Provider>
    </LoginContext.Provider>
    {forwards && <ForwardDialog message={forwards} name={reel.posted(forwards).name} ctx={ctx} onClose={() => setForwards(null)} />}
    {reacts && <ReelReaction {...reacts} channelId={channel.id} onClose={() => setReacts(null)} />}
    </ModelChangeContext.Provider></ReelOf.Provider>
  )
}
