import { say, usePlaceAloud } from './aloud.ts'
import { awayState, awayTogether } from './computer-away.ts'
import { BotTag } from './BotTag.tsx'
import { copyText } from './clipboard.tsx'
import { developerMode, idItems } from './developer.ts'
import { MediaExport } from './media-export.tsx'
import { useHasDraft } from './draft.ts'
import { placedAs, placedThreads, shownState, type Placed } from './background.ts'
import { RowName } from './Unheard.tsx'
import { ALL_MARKS, BusyHalo, markBit, ThreadFilter, useThreadFilter } from './ThreadFilter.tsx'
import { navigationViewer } from './navigation-viewer.ts'
import { favouriteActions, outputActions, PinMark, usePinnedRows, type Pin } from './favourite-rows.tsx'
// App shell: passkey gate, channel list with sessions hung under projects,
// message pane. On phones the list is a full screen and a thread pushes over it.

import { createContext, useContext, memo, Fragment, Profiler, useCallback, useEffect, useId, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { FormError } from './ErrorNote.tsx'
import { undoDelete, useDeletes } from './deferred-delete.ts'
import { api, ApiError, connectEvents, onTryFailed, windowStands, reconnectNow, reportWaits, signedIn, type Channel, type Guild, type HubState, type LinkKind, type PresenceStatus, type SessionSummary, type User } from './api.ts'
import { hubAway } from './writes.ts'
import { remindSaid } from './remind.ts'
import { PillBody, useConnectionSays, useFlash, usePillSize } from './ConnectionSays.tsx'
import { orNotDone, useAwaySaid, useHubRestarting, useLineAnswers, useLineHoped, useSaidThere } from './hub-away.ts'
import { stopAction } from './run-actions.tsx'
import { usePicture } from './picture.ts'
import { CustomStatusModal, liveCustom, ownStatus, STATUS_TEXT, StatusItems } from './Status.tsx'
import { Avatar, DmAvatar, dmStatus, guildPicture, machineIcon, StatusDot, useNamedFaces, useTypes } from './Avatar.tsx'
import { GuildMark, initials, ServerRail } from './ServerRail.tsx'
import { AddServer, ChannelPage, CreateChannelDialog, DashboardPanel, FolderSettings, LeaveServer, ManageThreads, ProjectDialogs, ServicesPanel, ShareDialog, WorkspacePopover } from './parts.ts'
import { ADD_HUB, HubRail, newHub, NameNewHub, OtherCallHost, OtherHubs } from './hubs/Hubs.tsx'
import { useHubName } from './hubs/hubs.ts'
import { closeFolders, openFolders } from './open-folders.ts'
import { categoryMachine } from '../../src/category-machine.ts'
import { isFolder, type ServerFolder } from '../../src/server-order.ts'
import { Chat, editMessage } from './Chat.tsx'
import { ChannelsButton } from './ChannelsButton.tsx'
import { leftOn, useNeedsYou, useWaits } from './Overview.tsx'
import { toldSession } from './kept-fleet.ts'
import { formIn, openForm } from './open-forms.ts'
import type { OpenForm } from '../../src/form-types.ts'
import type { ServicesScope } from './Services.tsx'
import { useCopyTrouble } from './Replicas.tsx'
import { AskedPanel } from './Asked.tsx'
import { agentTabs, firstAgentTab, MACHINE_TABS, SCHEDULED_KEY, scheduledStood, useServiceCounts, type DashboardView } from './dashboard-tabs.ts'
import { byKey, hovers, keyLast, ringed } from './last-input.ts'
import { useRowLight } from './arrivals.ts'
import { keptTab } from './tab-memory.ts'
import { scrollList, useOtherList } from './scroll-anchor.ts'
import { restTop, useRowsGlide } from './rows-glide.ts'
import { extensions, type ClientExtension, type RailEntry } from './extensions.tsx'
import { pageAt } from './pages.tsx'
import { goHelp, HelpButton } from './help/HelpButton.tsx'
import { WalkHost } from './help/WalkHost.tsx'
import { ShellMark, useLeftShells } from './ShellMark.tsx'
import { inShell } from './terminal-live.ts'
import { useInboxAlerts } from './inbox-alerts.ts'
import { channelParent, dropChannel, moveChannel } from './channel-choice.ts'
import { SettingsHost } from './SettingsHost.tsx'
import { currentGuild, invitesHere, showsGuild } from './SettingsKit.tsx'
import { can, canArrange, canCopyChannel, canInvite, canMakeChannel, canSend, channelIcon, isPrivate, kindIcon, P } from './perms.ts'
import { AskInGeneral, FirstSteps } from './FirstSteps.tsx'
import { Empty } from './Empty.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { ChatMentions, InboxPanel, type InboxStart, LinksPanel, MembersPanel, OverPage, PanelDrawer, drawerGoes, PinsPanel, ThreadsPanel, pageOverAll, panelCoversChat, panelShut } from './Panels.tsx'
import { below, beside, HoldsLayers, measured, Sheet, sessionActions, usePress, type SheetAction, type SheetAt, type SheetSpec } from './Sheet.tsx'
import type { MarkdownContext } from './markdown.tsx'
import { ModalDialog, type OpenModal } from './Modal.tsx'
import { leaveForm, useLeftForm } from './asked-form.ts'
import { peopleIn, rolesIn, sameGuild } from './scope.ts'
import { clearDevice, loggingOut, setWhyOut, signOut, whyOut } from './signout.ts'
import { forgetMessages } from './message-cache.ts'
import { IncomingCalls } from './friends/DmCall.tsx'
import { missed } from './friends/call-words.ts'
import { NewComputerLine } from './AddComputer.tsx'
import { FullAccessLine } from './friends/FullAccess.tsx'
import { framesOf, isGuest, useGuest } from './guests/frames.ts'
import { useArranged } from './arrange.ts'
import { giveAction } from './give-to-agent.tsx'
import { passAction } from './passes.tsx'
import { shareAction } from './guests/share-action.ts'
import { PersonHost, ShareHost } from './guests/hosts.tsx'
import { ConnectHost } from './friends/Connect.tsx'
import { friendBy, mayConnect, openConnect } from './friends/connect.ts'
import { stateCount, stateWord, type StateWord } from './state-words.ts'
import { agentTalks, allChats, byChannelOrder, byId, DM_GUILD, dmName, dmUser, grantGuard, isDm, machineNamed, machineOf, nameOfChannel, nameOfUser, nameVersion, onceHeld, placeName, roleById, sameShown, sameThing, snowflakeGt, store, THREAD_TYPES, machineName, sameValues, useDmPreview, useGrant, useLasts, useMachineName, usePresence, usePresences, useSession, useStore, useMarks, directTotal, mentionTotal, userById, writerMachine } from './store.ts'
import { digitOf, keyOf, modOf, writes } from './shortcut-keys.ts'
import { offTop } from './scroller.ts'
import { alertActions, bellSheet, effective, serverMuteAction, threadActions, useFocusReporting, useAlertsOver, useNotificationClicks } from './notify.ts'
import { appCan, appPlatform, native, shareOrigin, signInApp } from './native.ts'
import { setPlace, useAlertsTarget, type PlaceMark } from './TitleBar.tsx'
import { HubUnreachable, isKeyKept, type KeyKept, keyKeptWords, NEW_CERTIFICATE } from './HubUnreachable.tsx'
import { hubComputer, lastSeen, unanswered, useWhyAway, whySaid } from './why-away.ts'
import { listAgo, seenTime } from './time-format.ts'
import { RETRY_MS, useRetry } from './retry.ts'
import { NativeLogin } from './NativeLogin.tsx'
import { YourName } from './YourName.tsx'
import { PasteField } from './PasteField.tsx'
import { Field, First, Head, Row, Rows } from './first/First.tsx'
import { HubUpdateBadge, useUpdateAction } from './HubUpdate.tsx'
import { accountRefused, deviceName, loginError } from './login.ts'
import { explain, Tooltips } from './Tooltip.tsx'
import { ThreadCard, useSidebarPreview, useThreadCard } from './ThreadCard.tsx'
import { BulkModelHost, modelActions } from './ModelMenus.tsx'
import { BulkBar, bulkSheet } from './BulkBar.tsx'
import { pickClick, selection, useSelection } from './bulk.ts'
import './thread-bulk.ts'
import { WhenHost } from './When.tsx'
import { RenameHost, renameThread } from './RenameThread.tsx'
import { SignInHost } from './SignInAll.tsx'
import { WORKSPACE_OPEN, boardForLocation, setBoardLocation } from './board-route.ts'
import { clearAsked, markAsked } from './board-asks.ts'
import { copyUserId, profileSheet, selfSheet, userMenu } from './Profile.tsx'
import { QuickSwitcher, ShortcutSheet } from './Switcher.tsx'
import { SearchPanel } from './SearchPage.tsx'
import { rememberVisit } from './visits.ts'
import { canManageMany, MANY, type Scope } from './pick-threads.ts'
import type { Creating } from './CreateChannel.tsx'
import { liveFleet, offersProjects, plansAgents, oneChat } from './home-machine.ts'
import { titled, wasTitle } from './thread-names.ts'
import { quietly } from './device-db.ts'
import { discardShare, keepShare, readShare, type Shared } from './share-kept.ts'
import { inputOwner } from './input-owner.ts'
import { readJobsAhead } from './jobs.ts'
import { cameBack, isBack } from './update-press.ts'
import { useUpdateSeen } from './updates.ts'
import { reducedMotion } from './motion.ts'
import { DESKTOP, PHONE, dropKeyboard, isDesktop, isPhone, isTablet, useDesktop, useMediaQuery } from './viewport.ts'
import { chatsIn, chatStack, ghost, pageCopy, show, snapshots } from './chat-stack.ts'
import { navFrame } from './nav-motion.ts'
import { goingShield, lift, lower, navSlide, navSliding, pageCovered, pageGoes, pageStands, navStop, navTurn, pageHold, whenStill } from './nav-slide.ts'
import { cover } from './pane-rest.ts'
import { readNearest } from './next-chats.ts'
import { keepLastScreens } from './last-screens.ts'
import { holdEdge } from './edge.ts'
import { followSwipe, scrollsAcross, swallowRelease } from './gesture.ts'
import { DOCK_SETTLE_MS, PILL_HOLD_MS, PILL_NEAR_PX, PILL_SETTLE_MS, springPill } from './list-pill.ts'
import { PageWaits, Splash } from './LoadingRows.tsx'
import { columnSlides } from './column-slides.ts'
import { initColumns, keys, startResize, toggleColumn, useColumnKeys, useColumns, type ColumnId } from './columns.ts'
import { Led } from './Led.tsx'
import { narrowed } from '../../src/finder.ts'

initColumns()
keepLastScreens()
import { atMost, CountBadge, mentionsSaid } from './CountBadge.tsx'
import { Icon, VocorumGlyph, type IconName } from './icons.tsx'
import { iconUrl, THEME_ICON, useHomeIcon } from './app-icon.ts'
import { afterLanding, goTo, layerOpen, linkEntry, pageStamped, passingEntry, pastMenus, restsAt, useLayer, watchLayers, wentItself, writeEntry } from './layers.ts'
import { chatAsked, chatGone, forgetStart, notPressed, pressedOutside } from './chat-open.ts'
import { editable, focusBox, lendBox, lentBox, messageBox, resumeBox } from './message-box.ts'
import { afterPress } from './own-press.ts'
import { E } from './emoji.tsx'
import { Forum } from './Forum.tsx'
import { ConfirmHereNotice, elsewhereRow, OpenHereNotice } from './elsewhere.tsx'
import { Notice } from './Notice.tsx'
import { Notices } from './notices.tsx'
import { callOffElsewhere, useWaitsElsewhere, waitsText } from './Waits.tsx'
import { CallPill, VoicePeople, VoiceStrip, VoiceView, UserAudioControls } from './Voice.tsx'
import { TalkCall } from './Talk.tsx'
import { toggleDeaf, toggleMute, useRoom } from './voice.ts'
import { takenOff } from './taken-off.ts'
import { foldEnded, lineText, plain, displayName, handleOf, motion, topicText } from './text.ts'
import { useTimes } from './day-turn.ts'
import { indexThreads, inList, isActiveThread, newestThreadFirst, snowflakeTime } from './thread-list.ts'
import { useMessageAge, useThreadAge } from './message-age.ts'
import { useLinkedList } from './linked-list.ts'
import { drawn, handling, listen, rendered } from './perf.ts'
import { useRowState } from './working.ts'
import { askLogOut, LogOutHost } from './LogOut.tsx'
import { FINDS, NAME } from './keyboard-asks.ts'
import { DockAsks } from './dock/DockAsks.tsx'
import { DockDialogs } from './dock/DockDialogs.tsx'
import { DockList } from './dock/DockList.tsx'
import { PairLinkHost } from './PairLinkNotice.tsx'
import { accentChoices, useChosenAccent, saveAccent, savedAccent } from './accent.ts'
import { SelfCard } from './SelfCard.tsx'
import { readItem, W } from './menu-words.ts'
import { failureText } from './failure.ts'
import { moveStep } from './first-picture.ts'
import { beforeMove } from './fresh.ts'
import { keyboardBack } from './keyboard-back.ts'
import { WaitLine, Waits } from './WaitRing.tsx'
import { Tally } from './Tally.tsx'
import { haptic } from './haptics.ts'
import { usePlaces, type Spot } from './notice-spot.ts'
import { openOutside } from './outside.ts'
import { inSentence, sideBySide } from './direction.ts'
import { hubNow } from './hub-clock.ts'
import { useInboxCount } from './inbox-count.ts'


// Themes live in themes.ts (/theme.js applies the saved one before the first paint).

// A pairing link (#pair=CODE) opens straight onto creating this device's passkey. The
// fragment is read once and cleared so the code never stays in the address bar or history.
const PAIR_CODE = (() => {
  const code = /^#pair=([A-Z0-9]{10})$/.exec(location.hash)?.[1] ?? null
  if (/^#pair=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search)
  return code
})()

type SignIn = Pick<Parameters<typeof NativeLogin>[0], 'again' | 'onBack' | 'onDone' | 'gone' | 'onGone'>
const Login = (way: SignIn) => (native ? <NativeLogin {...way} /> : <BrowserLogin {...way} />)

function BrowserLogin({ onDone, gone, onGone }: SignIn) {
  const [code, setCode] = useState(PAIR_CODE ?? '')
  const [pairing, setPairing] = useState(PAIR_CODE !== null)
  // Advanced: a name for this device instead of the one it gives itself (iPad (Safari)).
  const [named, setNamed] = useState<string | null>(null)
  const [error, setError] = useState<{ on: 'signin' | 'pair'; text: string } | null>(null)
  const [doing, setDoing] = useState<'signin' | 'pair' | null>(null)
  const [added, setAdded] = useState(false)
  const phone = useMediaQuery(PHONE)
  const run = async (on: 'signin' | 'pair', fn: () => Promise<void>) => {
    setDoing(on)
    setError(null)
    try {
      await fn()
      setAdded(true)
    } catch (e) {
      setError({ on, text: loginError(e) })
      setDoing(null)
    }
  }
  const enter = async (seen: Promise<unknown>) => {
    haptic('success')
    if (await onDone(seen)) return
    setAdded(false)
    setDoing(null)
  }
  const pairError = error?.on === 'pair' ? error.text : undefined
  const now = added ? 'Connected' : doing === 'pair' ? 'Adding this device' : doing && 'Signing in'
  return (
    <First
      state={added ? 'added' : doing ? 'adding' : error ? 'failed' : 'open'}
      named={!pairing}
      name={pairing ? undefined : <h1>Vocorum</h1>}
      line={pairing ? undefined : (phone && now) || (whyOut() ?? "Sign in with this device's passkey.")}
      onAdded={(seen) => void enter(seen)}
      gone={gone}
      onGone={onGone}
    >
      {(pairing || (now && !phone)) && <Head title={now ?? 'Pair this device'} over={!pairing} done={added}>{pairing && <p>Create a passkey on this device to finish.</p>}</Head>}
      <form
        className="first-choices"
        onChange={() => setError(null)}
        onSubmit={(e) => {
          e.preventDefault()
          void run('pair', async () => {
            const { challengeId, options } = await api.registerOptions(code, named?.trim() || deviceName())
            await api.register(challengeId, await startRegistration({ optionsJSON: options }))
          })
        }}
      >
        {!pairing && (
          <button
            type="button"
            className="button success wide"
            disabled={doing !== null}
            onClick={() =>
              void run('signin', async () => {
                const { challengeId, options } = await api.loginOptions()
                await api.login(challengeId, await startAuthentication({ optionsJSON: options }))
              })
            }
          >
            Sign in with passkey
          </button>
        )}
        {error?.on === 'signin' && <FormError>{error.text}</FormError>}
        <Rows title={pairing ? undefined : 'New device'}>
          <Field label="Pairing code" htmlFor="pairing-code" bad={pairError}>
            <PasteField id="pairing-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoComplete="one-time-code" autoCapitalize="characters" />
          </Field>
          {named !== null && (
            <Field label="This device's name" htmlFor="device-name">
              <input dir="auto" {...NAME} enterKeyHint="done" id="device-name" value={named} maxLength={64} placeholder={deviceName()} onChange={(e) => setNamed(e.target.value)} autoComplete="off" />
            </Field>
          )}
        </Rows>
        <button className={`button wide${pairing ? ' success' : ''}`} disabled={doing !== null || code.trim().length < 6} autoFocus={pairing}>
          {pairing ? 'Create passkey' : 'Pair this device'}
        </button>
        {!pairing && <p className="first-help">No code? Ask who invited you. Where you’re signed in: Settings, Devices, Add a device.</p>}
        {(pairing || named === null) && (
          <Rows>
            {pairing ? <Row icon="key" onClick={() => setPairing(false)}>This device already has a passkey? Sign in</Row> : <Row icon="filter" onClick={() => setNamed('')}>Advanced setup</Row>}
          </Rows>
        )}
      </form>
    </First>
  )
}

// Markdown and keyboard listeners depend on this callback. Navigation does not
// capture the current route, so a background activity update need not replace it.
// A route asked for here is taken at once, in the same render as whatever the same tap changes
// (the list closing): the browser's hashchange comes a task later and then finds it taken. Taken
// from that event, a row tapped on a phone closed the list a render before its chat came, so the
// slide set off on the chat being left and the new one, drawn in its place, snapped in
// (item 31). Back, links and the address bar still arrive by the event.
const takeRoute: { current: (() => void) | null } = { current: null }
// The longest a tapped chat waits for its first messages before it slides in anyway. On an iPhone
// a chat not in memory took about 400 ms from the hub (chat-open in the push table),
// and the finger down on the row has asked for it some 100 ms before the tap; a wait past
// this reads as the tap not taken.
const OPEN_WAIT_MS = 250
// He asked for this chat: how long it takes is counted from his press (chat-open.ts).
const askChat = (id: string | null) => (id && /^\d+$/.test(id) ? chatAsked(id, store.data.messages[id]) : chatAsked(null))
const routeNow = () => (/^#\/x\/help(\/|$)/.test(location.hash) ? 'x:help' : /^#\/x\/[\w-]+$/.test(location.hash) ? `x:${location.hash.slice(4)}` : (/^#\/c\/(\d+)/.exec(location.hash)?.[1] ?? null))
function navigate(next: string) {
  if (next !== routeNow()) askChat(next)
  goTo(next === 'inbox' ? `#/${next}` : next.startsWith('x:') ? `#/x/${next.slice(2)}` : `#/c/${next}`, () => takeRoute.current?.())
}

// Runs as the route changes, before anything renders for the new one (the chat stack's copy).
const beforeRoute: { current: ((next: string | null, back: boolean, carried: boolean) => void) | null } = { current: null }

// Routes this window has shown, and the entries it created. A route seen here
// and later withdrawn is not a destination for Back or Forward: the traversal
// steps over its entry in the direction of travel, as layers.ts does for a
// closed layer. A link to it still opens and says it is unavailable.
const visitedRoutes = new Set<string>()
const entries = { first: 0, last: 0, at: 0 }
// The route each entry this window has been on shows, by its number.
const entryRoutes = new Map<number, string | null>()
const withdrawn = (id: string) => visitedRoutes.has(id) && !store.channel(id) && Boolean(store.data.state) && !store.data.pendingAccess
/** The entry of a chat that is taken away becomes the one of the chat it went to. */
const becomes = (to: string) => history.replaceState(history.state, '', `#/c/${to}`)
// A new one lies over the entry he is on. Those he had gone back from are dropped by the browser, and their numbers with them.
function stampEntry() {
  entries.at = entries.last = entries.at + 1
  entryRoutes.set(entries.at, routeNow())
  history.replaceState({ ...history.state, vocorumRoute: entries.at }, '')
  pageStamped(entries.at)
}

// The Dashboard was a page of its own at this address (taken out: Agents and Machines hold what it had).
// An old link, a bookmark, a restored window or an entry of before the update leads to his last chat.
const OLD_DASHBOARD = '#/overview'
const lastChat: { current: () => string | null } = { current: () => null }
function leaveOldDashboard() {
  if (location.hash !== OLD_DASHBOARD) return
  const id = lastChat.current()
  history.replaceState(history.state, '', id ? `#/c/${id}` : '#/')
}

function useRoute(): [string | null, (id: string) => void] {
  const read = routeNow
  const [id, setId] = useState(() => (leaveOldDashboard(), read()))
  useEffect(() => {
    let taken = read()
    if (typeof history.state?.vocorumRoute !== 'number') {
      stampEntry()
      entries.first = entries.at
    } else pageStamped(entries.first = entries.at = entries.last = history.state.vocorumRoute)
    entryRoutes.set(entries.at, taken)
    let takenAt = entries.at
    // The browser has moved the pages itself (a swipe back in Safari): the app moves nothing after it.
    let carried = false
    const onPop = (e: PopStateEvent) => { carried = e.hasUAVisualTransition === true }
    const onHash = () => {
      // Inbox links open a panel over the current route. Keep the chat and its draft mounted.
      if (location.hash === '#/inbox' || location.hash.startsWith('#/requests/')) return
      const old = location.hash === OLD_DASHBOARD
      const at = history.state?.vocorumRoute
      // Followed from the chat it would lead to: no entry of its own, or the next Back would do nothing.
      if (old && typeof at !== 'number' && taken && taken === lastChat.current()) return void history.back()
      let next = old ? lastChat.current() : read()
      if (typeof at !== 'number') {
        stampEntry()
        // An alert he tapped or a link in another app: the app around the page writes the address.
        if (!wentItself(location.hash)) {
          pressedOutside(true)
          // The app names no more than the chat. With no message in it, it is of the form that waits beside that chat.
          const form = native && /^#\/c\/\d+$/.test(location.hash) && toldSession(store.data, next!)?.state !== 'waiting' && formIn(next!)
          if (form) history.replaceState(history.state, '', `${location.hash}?w=${form.id}`)
        }
      } else {
        const back = at < entries.at, under = at === entries.at
        entries.at = at
        entryRoutes.set(at, next)
        // An old Dashboard entry is stepped over also from before a reload: the entry under it is this window's too.
        const gone = Boolean(next && next !== taken && withdrawn(next))
        if (back ? at > (old ? 1 : entries.first) && (old || gone) : at < entries.last && (old || gone)) {
          if (back) history.back()
          else history.forward()
          return
        }
        // Deleted with a layer over it: its address stands on under the layer's, which alone was made the next chat's.
        const to = gone && under ? store.data.withdrawn?.[next!] : null
        if (to && store.channel(to)) {
          becomes(to)
          next = to
        }
      }
      entryRoutes.set(entries.at, next)
      leaveOldDashboard()
      // An entry history only passes through (layers.ts) is not drawn: the route is taken where the
      // steps end, which may have the same address and then no event of its own.
      if (passingEntry()) {
        const his = carried
        return void afterLanding(() => { carried ||= his; ended() })
      }
      take(next)
    }
    const take = (next: string | null) => {
      const back = entries.at < takenAt
      takenAt = entries.at
      if (next === taken) return
      taken = next
      // The chat Back leads to is shown as he left it (Chat.tsx).
      if (back && next) chatStack.cameBack(next)
      askChat(next)
      beforeRoute.current?.(next, back, carried)
      setId(next)
    }
    const ended = () => {
      const at = history.state?.vocorumRoute
      if (typeof at === 'number') {
        entries.at = at
        entryRoutes.set(at, read())
      }
      take(read())
    }
    takeRoute.current = onHash
    window.addEventListener('popstate', onPop)
    window.addEventListener('hashchange', onHash)
    return () => {
      takeRoute.current = null
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('hashchange', onHash)
    }
  }, [])
  return [id, navigate]
}

/** One function for the life of what draws it, that does what the latest `fn` does: a memoised part keeps its props. */
function useSteady<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn)
  latest.current = fn
  return useCallback((...args: A) => latest.current(...args), [])
}

// The thread tree: one continuous trunk from under the project to the last elbow.
function Tree({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const trunk = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      // To the last row's own elbow, wherever its styles put that (a role line makes a row taller). The
      // sessions linked to it, open or folded, hang below.
      const last = [...el.querySelectorAll<HTMLElement>('.channel:not(.linked-row)')].at(-1)
      const elbow = last && getComputedStyle(last, '::before')
      // Two into the bend, where the two lines are still one: further down the trunk would stand out of the curve.
      const bend = Math.max(4, parseFloat(elbow?.borderBottomLeftRadius.split(' ').at(-1) ?? '') - 2 || 0)
      const height = last && elbow ? restTop(last) - restTop(el) + parseFloat(elbow.height) - bend || 0 : 0
      // Written here, not drawn: the line is right in the frame its rows change in.
      trunk.current!.style.height = `${height}px`
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    // Another row can come last with the tree as tall as before: observed anew, it is measured after this frame's layout.
    const rows = (all: NodeList) => [...all].some((n) => n instanceof Element && (n.matches('.channel') || n.querySelector('.channel')))
    const order = new MutationObserver((all) => { if (all.some((m) => rows(m.addedNodes) || rows(m.removedNodes))) { observer.unobserve(el); observer.observe(el) } })
    order.observe(el, { childList: true, subtree: true })
    return () => { observer.disconnect(); order.disconnect() }
  }, [])
  return (
    <div className="tree">
      <i className="trunk" ref={trunk} />
      <div ref={ref}>{children}</div>
    </div>
  )
}

const OpenDashboard = createContext<(view: DashboardView) => void>(() => {})
type BarItem = { kind: 'agents' | 'machines' | 'inbox'; name: string; icon: IconName; label: string; count: number; open: () => void }

// What the bar's own buttons open: Agents, Machines and the Inbox, each with its count. The buttons,
// and the menu that holds them where the bar has no room for them (PanelMore), are drawn from these.
function useBarItems(): BarItem[] {
  const show = useContext(OpenDashboard)
  const waits = useWaits()
  const waiting = waits.rows.length
  const services = useServiceCounts()
  const oldCopies = useCopyTrouble()
  const machines = [services.label, oldCopies.length > 0 && (oldCopies.length === 1 ? 'a live copy needs you' : `${oldCopies.length} live copies need you`)].filter(Boolean).join(', ')
  const inbox = useInboxCount().bell
  if (useGuest()) return []
  return [
    { kind: 'agents', name: 'Agents', icon: 'robot', label: waiting ? `Agents: ${waiting} ${waiting === 1 ? 'needs' : 'need'} you` : 'Agents', count: waiting, open: () => {
      // His own last tab, unless an agent began waiting since he last had Agents open: then Waiting.
      const tab = keptTab('agents', agentTabs(), waits.keys)
      show(tab ? { kind: 'agents', tab } : { kind: 'agents', tab: waiting ? 'waiting' : firstAgentTab(), chosen: false })
    } },
    { kind: 'machines', name: 'Machines', icon: 'server', label: machines ? `Machines: ${machines}` : 'Machines', count: services.failed + oldCopies.length, open: () => {
      // The same: what went wrong since he last had Machines open takes him to its tab, where its count stands too.
      const tab = keptTab('machines', MACHINE_TABS, [...services.broken, ...oldCopies])
      show(tab ? { kind: 'machines', tab } : { kind: 'machines', tab: services.failed ? 'services' : 'stats', chosen: false })
    } },
    { kind: 'inbox', name: 'Inbox', icon: 'bell', label: inbox ? `Inbox: ${inbox} waiting for you` : 'Inbox', count: inbox, open: () => sessionActions.inbox?.() },
  ]
}

function DashboardButtons() {
  return <>
    {useBarItems().filter((i) => i.kind !== 'inbox').map((i) => (
      <PanelMark key={i.kind} kind={i.kind} icon={i.icon} label={i.label} onOpen={i.open}>
        <CountBadge count={i.count} />
      </PanelMark>
    ))}
  </>
}

// Where the bar is narrower than it opens at (the list dragged narrow), its own buttons fold into
// this one menu, so his name keeps its room, as Discord's narrow web keeps only its own controls
// there. The stylesheet alone decides when (03-user-panel.css): the menu lists what it took off.
function PanelMore() {
  const items = useBarItems()
  const update = useUpdateAction()
  const button = useRef<HTMLButtonElement>(null)
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const total = items.reduce((n, i) => n + i.count, 0)
  const off = (selector: string) => !button.current?.parentElement?.querySelector(selector)?.getClientRects().length
  const open = () => {
    const el = button.current
    if (!el) return
    const rows: SheetAction[] = items.filter((i) => off(`:scope > .${i.kind}-button`)).map((i) => ({ label: i.name, icon: i.icon, sub: i.count ? i.label.slice(i.name.length + 2) : undefined, run: i.open }))
    if (update && off(':scope > .hub-update-badge')) rows.push({ label: 'Update Available', icon: 'download', run: update })
    if (!rows.length) return
    setSheet({ at: { rect: el.getBoundingClientRect(), above: 'start', measure: measured(() => (el.isConnected ? el.getBoundingClientRect() : null)) }, plain: true, title: 'More', groups: [rows] })
  }
  const label = total ? `More: ${total} waiting` : 'More'
  return <>
    <button ref={button} className="icon-button user-panel-more" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={Boolean(sheet)} onClick={open}>
      <Icon name="more" />
      <CountBadge count={total} />
    </button>
    {sheet && createPortal(<Sheet spec={sheet} onClose={() => setSheet(null)} />, document.body)}
  </>
}

function UserPanel({ state }: { state: HubState }) {
  const [open, setOpen] = useState(false)
  const guest = useGuest()
  const [customOpen, setCustomOpen] = useState(false)
  const [accent, setAccent] = useState(savedAccent)
  const chosen = useChosenAccent(accent)
  const me = state.users.find((u) => u.id === state.me.id)
  const name = me?.global_name ?? me?.username ?? 'You'
  const status = ownStatus(state, usePresence(state.me.id))
  const pending = useStore(d => !d.quiet && (!d.online || d.presencePending))
  const custom = liveCustom(state.user_status?.custom_status)
  // The name the hub gives its own computer (auth.ts) tells nobody there anything, and the bar at its first width cuts it.
  const unnamedHere = state.device.name === 'This computer'
  // A phone's bar has the form of Discord's You Bar (phone-list.css): there his name has its chevron.
  const phone = useMediaQuery(PHONE)
  // Drawn again when the custom status expires, whether or not the hub says so.
  const expires = custom?.expires_at
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!expires) return
    const timer = window.setTimeout(() => redraw((n) => n + 1), Math.min(expires - hubNow() + 1, 2 ** 31 - 1))
    return () => window.clearTimeout(timer)
  }, [expires])
  // Closing the menu puts focus back on its button, so what an item opens next (the custom
  // status dialog, settings) returns focus there too.
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  useLayer(open, close)
  // A tap anywhere outside the menu and its button puts it away (the button toggles it itself),
  // and does only that, as a menu does on iOS: the tap does not go on to what lies under it. The Undo of what
  // was cleared in it is no tap beside it.
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || panel.current?.contains(e.target) || (e.target instanceof Element && e.target.closest('.modal-layer, .sheet-layer, [role=dialog], .snackbar'))) return
      setOpen(false)
      swallowRelease()
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [open])
  // A long press on himself, as Discord's You Bar: on his avatar, straight into Settings (NAV0200);
  // anywhere else on the bar, his status at once (NAV0197). A tap is as before.
  const statusPress = usePress((at) => {
    const face = trigger.current?.querySelector('.member-avatar')?.getBoundingClientRect()
    if (face && at.x >= face.left && at.x <= face.right && at.y >= face.top && at.y <= face.bottom) return void sessionActions.settings?.()
    setStatusOpen({})
  })
  const [statusOpen, setStatusOpen] = useState<object | null>(null)
  const statusSheet: SheetSpec | null = statusOpen ? {
    title: 'Change Online Status',
    // From the bottom on an iPad too, as Discord's: not a menu loose over the chat (R167).
    tablet: true,
    headings: ['Online Status'],
    groups: [[
      ...(['online', 'idle', 'dnd', 'invisible'] as const).map((s) => ({ label: STATUS_TEXT[s], art: <i className={`status-icon ${s}`} aria-hidden="true" />, radio: true, checked: (state.user_status?.status ?? 'online') === s, run: () => void store.setUserStatus({ status: s }).catch(store.failed) })),
    ], [{ label: liveCustom(state.user_status?.custom_status)?.text ?? 'Set Custom Status', art: <Icon name="smile" className="status-own" />, leads: true, run: () => setCustomOpen(true) }]],
  } : null
  const alertsTarget = useAlertsTarget()
  const alerts = !phone && alertsTarget
  const bar = useBarItems()
  const desktop = useDesktop()
  // A phone's own profile, as Discord's iPhone app opens it in place of the menu, and an iPad's in a form sheet as its iPad
  // app shows it (its stills show a card 936pt wide, not a popover on the user bar).
  const profile = (user: User): SheetSpec => ({ ...selfSheet(user, {
    onStatus: () => setStatusOpen({}),
    onCustom: () => setCustomOpen(true),
    settings: () => sessionActions.settings?.(),
    panels: isTablet() && document.documentElement.dataset['sideCollapsed'] === 'true' ? bar : undefined,
  }), form: isTablet() })
  const [self, setSelf] = useState(() => (cameBack?.self && me ? profile(me) : null))
  const pick = (value: string) => {
    setAccent(value)
    saveAccent(value)
  }
  return (
    <div className={`user-panel${desktop && !alerts ? ' with-global-controls' : ''}`} ref={panel}>
      <button ref={trigger} className="user-panel-me" {...(!guest && statusPress)} onClick={() => {
        // What is his here is all in Settings.
        if (guest) return void sessionActions.settings?.()
        if ((isPhone() || isTablet()) && me) return setSelf(profile(me))
        setOpen(!open)
        setAccent(savedAccent())
      }} aria-expanded={open || Boolean(self)} aria-label="Settings" title="Settings">
        <span className="member-avatar">
          <Avatar id={state.me.id} size="panel" version={me?.avatar} immediate />
          <SystemLight status={status} />
          {/* With the list folded, what the bar's buttons count rides on his avatar (03-user-panel.css). */}
          {!phone && !alerts && <CountBadge className="you-fold-count" count={bar.reduce((n, i) => n + i.count, 0)} />}
        </span>
        <span className="user-panel-name">
          <span className="user-panel-line">
            <span dir="auto">{name}</span>
            {phone && <Icon name="down" size={16} />}
            {/* Shown only while this page records how he uses the app (telemetry.ts marks the page's root). */}
            <i className="recording-mark" role="img" aria-label="Recording how you use the app" title="Recording how you use the app, on your hub only. Settings, Privacy turns it off." />
          </span>
          <small dir="auto">{custom?.text ?? (status !== 'online' && !pending ? STATUS_TEXT[status] : unnamedHere ? (pending ? '\u00a0' : STATUS_TEXT.online) : state.device.name)}</small>
        </span>
      </button>
      {statusSheet && createPortal(<Sheet spec={statusSheet} opening={statusOpen!} onClose={() => setStatusOpen(null)} />, document.body)}
      {alerts ? createPortal(<><HubUpdateBadge /><DashboardButtons /><InboxButton desktop />{state.help_in_bar !== false && <HelpButton />}</>, alerts) : <><DashboardButtons /><InboxButton /></>}
      {!alerts && <HubUpdateBadge />}
      {desktop && !alerts && !guest && <PanelMore />}
      {desktop && !guest && <UserAudioControls />}
      {open && (
        <SelfCard name={name} device={state.device.name} handle={me?.username} status={pending ? 'Status unavailable' : STATUS_TEXT[status]} mark={pending ? 'unknown' : status} custom={custom?.text}
          face={<><Avatar id={state.me.id} size="panel" version={me?.avatar} immediate /><SystemLight status={status} /></>}
          presence={<StatusItems state={state} onDone={close} onCustom={() => setCustomOpen(true)} />}
          colours={accentChoices(accent).map((c) => (
            <button key={c.id} aria-pressed={chosen === c.id} className={`menu-item${chosen === c.id ? ' on' : ''}`} onClick={() => pick(c.value)}>
              <i className="swatch" style={{ background: c.hex }} /> {c.name}
            </button>
          ))}>
          {/* With the list folded the bar is only his avatar: what its buttons open is here (03-user-panel.css shows it then). */}
          {desktop && !alerts && <div className="self-fold">
            {bar.map((i) => (
              <button key={i.kind} className="menu-item" onClick={() => (close(), i.open())}>
                <Icon name={i.icon} size={20} /> {i.name}{i.count > 0 && <CountBadge count={i.count} />}
              </button>
            ))}
          </div>}
          <button className="menu-item" onClick={() => (close(), sessionActions.settings?.())}>
            <Icon name="gear" size={20} /> User Settings
          </button>
          <button className="menu-item" onClick={() => (close(), sessionActions.settings?.('add-device'))}>
            <Icon name="handset" size={20} /> Add a Device
          </button>
          {/* The app has it in its title bar, a browser has none. */}
          {!alerts && <button className="menu-item" onClick={() => (close(), goHelp())}>
            <Icon name="help" size={20} /> Help
          </button>}
          <button className="menu-item" onClick={() => (close(), void copyUserId(state.me.id))}>
            <Icon name="copy" size={20} /> {W.copyUserId}
          </button>
          {!signedIn.local && (
            <button className="menu-item red" onClick={() => (close(), askLogOut())}>
              <Icon name="signout" size={20} /> Log Out
            </button>
          )}
        </SelfCard>
      )}
      {/* Like the status sheet, anchor to the screen. The bar's keyboard translate contains fixed children even at zero. */}
      {self && createPortal(<Sheet spec={self} onClose={() => setSelf(null)} />, document.body)}
      {customOpen && <CustomStatusModal state={state} onClose={() => setCustomOpen(false)} />}
      <SettingsHost />
    </div>
  )
}

const NO_MACHINES: never[] = []
const NO_STATES: Record<string, Placed> = {}

// The system light is connectivity: green when this device reaches the hub and every
// machine is up, amber when a machine is offline, red when the hub can't be reached.
// Service alerts show on Machines. Hover or focus shows the detail.
function SystemLight({ status }: { status: PresenceStatus }) {
  const online = useStore((d) => d.online || d.quiet)
  const connecting = useStore(d => !d.eventsClosed)
  const pending = useStore(d => !d.quiet && d.presencePending)
  const restarting = useHubRestarting()
  // Machine and service health are the hub owner's; others see the hub and this device.
  const machines = useStore((d) => ((!d.quiet && (!d.online || d.presencePending)) || d.state?.hub_owner === false ? NO_MACHINES : d.machines))
  const needs = useNeedsYou()
  const push = useStore((d) => d.state?.notifications?.push_subscribed)
  const icons = useStore((d) => d.state?.machine_icons)
  const named = useMachineName()
  // Connectivity only: the hub and the machines. Service alerts are on Machines.
  const down = machines.filter((m) => m.online === false)
  const waiting = !online && (restarting || connecting)
  const level = !online ? (waiting ? 'amber' : 'red') : pending || down.length ? 'amber' : 'green'
  const headline = !online ? (waiting ? connectionText(restarting) : 'Can’t reach the hub, retrying')
    : pending ? 'Connected, refreshing status…' : down.length ? awayTogether(down, named) : 'Connected'
  return (
    <span className={`system-light ${level} ${status}`} tabIndex={0} role="status" aria-live="off" aria-label={level === 'green' ? `${headline}, ${STATUS_TEXT[status]}` : headline}>
      <i />
      <span className="system-pop" role="tooltip">
        <b>{headline}</b>
        <span className="sys-row">
          <i className={online ? 'ok' : waiting ? 'idle' : 'bad'} />
          Hub {online ? 'connected' : waiting ? (restarting ? 'restarting' : 'connecting') : 'disconnected'}
        </span>
        {machines.map((m) => (
          <span key={m.name} className="sys-row">
            <i className={m.online === false ? 'bad' : m.online ? 'ok' : 'idle'} />
            <MarkIcon className="sys-icon" src={machineIcon(icons, m.name, 'avatar')} />
            {named(m.name)} {m.online === false ? awayState(m).toLowerCase() : m.online ? 'online' : 'no agent'}
            {m.running > 0 && <Tally of="running" n={m.running} />}
            {leftOn(m, 'waiting', needs) > 0 && <Tally of="waiting" n={leftOn(m, 'waiting', needs)} />}
          </span>
        ))}
        <span className="sys-row">
          <i className={push ? 'ok' : 'idle'} />
          Notifications {push ? 'on' : 'off'} on this device
        </span>
      </span>
    </span>
  )
}

// The same count on the installed app's icon, where the platform has app badges.
function useAppBadge(count: number | null) {
  useEffect(() => {
    if (count === null) return
    const say = () => void (count ? navigator.setAppBadge?.(count) : navigator.clearAppBadge?.())?.catch(() => {})
    say()
    // An app counts the alerts of a page that stood still (waits.rs): back again, its own number holds.
    const back = () => { if (document.visibilityState === 'visible') say() }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [count])
}

// What the page counts beside his chats, for the hub, which goes on with it when this window is closed (icon-number.ts).
function useWaitsTold({ beside, rows }: ReturnType<typeof useInboxCount>) {
  const threads = rows.map((r) => r.id).join(' ')
  useEffect(() => onceHeld(countKnown, () => reportWaits(beside, threads ? threads.split(' ') : [])), [beside, threads])
}

// Everything the count is made of has been read.
const countKnown = (d: typeof store.data) => {
  const read = (list: 'requests' | 'reminders') => !!d.inboxReads?.[list] && d.inboxReads[list] !== 'loading'
  return d.online && !d.pendingAccess && d.sessionsRead && read('reminders') && (d.state?.hub_owner === false || read('requests'))
}
// From when the icon has the page's number. While a page that opens still reads, its number begins at nothing: a move to a new
// build while he is away (fresh.ts) took it off the icon for a moment. With no hub it is what this device kept, and a guest has mentions alone.
function useIconCounts() {
  return useStore((d) => countKnown(d) || d.keptAt !== undefined || isGuest(d.state), (was) => was)
}

// What waits for him, on the app's icon, to the hub, and before the tab's title. It moves with every agent that asks or
// fails, so it is a part of its own: the whole app is not drawn for a number.
function WaitingCount({ title }: { title: string }) {
  const waits = useInboxCount(), count = waits.all
  useAppBadge(useIconCounts() ? count : null)
  useWaitsTold(waits)
  useEffect(() => {
    // The window's own name goes to the system: after the picture that a press waits for.
    const put = () => { document.title = count ? `(${count}) ${title}` : title }
    if (document.hidden) return put()
    const soon = window.setTimeout(put, 50)
    return () => window.clearTimeout(soon)
  }, [count, title])
  return null
}

// The three marks of the user panel say what their counts count, the same three ways: a mouse's
// hover and a keyboard's focus (Tooltips reads the title), and a hold on a touch screen (explain).
function PanelMark({ kind, label, icon, onOpen, at, children }: { kind: string; label: string; icon: IconName; onOpen: () => void; at?: RefObject<HTMLButtonElement | null>; children?: ReactNode }) {
  const own = useRef<HTMLButtonElement>(null)
  const button = at ?? own
  const held = usePress(() => explain(button.current))
  return (
    <button ref={button} className={`icon-button ${kind}-button`} {...held} onClick={onOpen} aria-label={label} title={label}>
      <Icon name={icon} full={byFinger()} />
      {children}
    </button>
  )
}

// Something new needs him: the button swells once, as Discord's Inbox does. What the app only learns as it
// opens is not new, and what came while the hub was away is.
function useSwell(count: number) {
  const button = useRef<HTMLButtonElement>(null), was = useRef<number | null>(null)
  const desktop = useDesktop()
  useEffect(() => onceHeld(countKnown, () => {
    const more = was.current !== null && count > was.current
    was.current = count
    if (more && desktop && !reducedMotion()) button.current?.animate({ scale: [1, 1.35, 1] }, { duration: 600, easing: 'ease-in-out', id: 'inbox-swell' })
  }), [count])
  return button
}

// The inbox bell: what is waiting on him, but for the agents (the robot's).
function InboxButton({ desktop = false }: { desktop?: boolean }) {
  const inbox = useBarItems().find((i) => i.kind === 'inbox')
  const count = inbox?.count ?? 0
  const button = useSwell(count)
  if (!inbox) return null
  if (desktop) return (
    <button ref={button} className="icon-button inbox-button" title="Inbox" aria-label={count ? `Inbox: ${count} waiting for you` : 'Inbox'} onClick={() => sessionActions.inbox?.()}>
      <Icon name="inbox" />
      <CountBadge count={count} />
    </button>
  )
  return (
    <PanelMark at={button} kind="inbox" icon="bell" label={inbox.label} onOpen={inbox.open}>
      <CountBadge count={count} />
    </PanelMark>
  )
}

// How much of the screen's width a page, a panel or the list has come when letting go takes it the rest of the way.
const GOES = 0.3

// Phones, on the list: swipe left to bring the conversation behind it back in from the right,
// as Discord's app does; it follows the finger and settles on the navigation curve.
function useListSwipe(enabled: boolean, onClose: () => void) {
  useEffect(() => {
    if (!enabled || !isPhone()) return
    const root = document.documentElement
    const page = () => document.querySelector<HTMLElement>('.app > .chat')
    let letGo: ((settle: boolean) => void) | null = null
    const down = (e: TouchEvent) => {
      const t = e.target instanceof Element ? e.target : null
      if (e.touches.length !== 1 || !t?.closest('.sidebar.open') || t.closest('input, textarea, .sheet-layer, .overlay, [data-swipe="off"]') || scrollsAcross(t, -1) || !page()) return
      const width = window.innerWidth
      const still = motion() === 'auto'
      letGo = followSwipe(e, {
        way: -1,
        past: width * GOES,
        take: () => (1 - (navStop() ?? 1)) * width,
        move(dx) {
          const chat = page()
          if (still || !chat) return
          const p = Math.max(0, 1 - dx / width)
          if (!('stack' in root.dataset)) root.dataset['stack'] = ''
          lift(chat)
          chat.style.transform = navFrame(p).transform
          holdEdge(chat, p)
        },
        end(dx, velocity, done) {
          if (still) return void (done && onClose())
          const chat = page()
          const clear = () => {
            if (chat) chat.style.transform = ''
            lower(chat)
            holdEdge(chat, null)
            delete root.dataset['stack']
          }
          navSlide(Math.max(0, 1 - dx / width), done ? 0 : 1, clear, undefined, done ? onClose : undefined, -velocity / width)
        },
      })
    }
    const offDown = listen(document, 'touchstart', down, { passive: true })
    return () => {
      offDown()
      // Taken away in the middle of a swipe: it settles from where it is, never left there.
      letGo?.(true)
    }
  }, [enabled, onClose])
}

// Phones: swipe right on a thread to pull the session list back over it, like iOS back. Swiping left
// on a chat opens nothing here: on a message it is that message's swipe to reply (swipe-reply.ts),
// as Discord's; the member list comes only from the chat's header.
// A panel with Back (Search, Pinned, ...) follows a swipe right off to the right, as iOS back does.
// With the list open (`listed`) only a panel over it takes a swipe.
// `stacked`: with chats on the stack (chat-stack.ts) the one before shows beneath instead of the
// list, and letting go past the mark goes back to it.
/** `alike`: as navSlide's, with that chat beneath. `back`: whether the chat stays, under a page. */
type Stacked = { under: () => HTMLElement | null; alike: (under: HTMLElement) => boolean; back: (under: HTMLElement) => boolean | void }
// An iPad has columns, so there only its whole pages do.
function usePhoneSwipes(enabled: boolean, listed: boolean, onOpen: () => void, stacked: { current: Stacked | null }) {
  useEffect(() => {
    if (!enabled || !(isPhone() || isTablet())) return
    const root = document.documentElement
    const page = () => document.querySelector<HTMLElement>('main > .chat, .app > .chat, section.chat')
    // What still scrolls back under the finger keeps it: wide code, a table, a rail.
    const skip = (el: EventTarget | null) => !(el instanceof Element) || Boolean(el.closest('.sheet-layer, .overlay, .settings-layer:not(.cards), .lightbox, input, textarea, video, audio, .composer, [data-swipe="off"]')) || scrollsAcross(el, 1, el.closest('.app'))
    let letGo: ((settle: boolean) => void) | null = null
    const down = (e: TouchEvent) => {
      if (e.touches.length !== 1 || skip(e.target)) return
      const at = (e.target as Element).closest<HTMLElement>('.side-panel')
      const pushed = at?.matches(isPhone() ? '.side-panel:not(.members-panel, .with-action, .dashboard-panel, .popout)' : '.whole-page') && panelShut.has(at)
      if (at ? !pushed || pageCovered(at) : listed || !isPhone()) return
      const width = window.innerWidth
      letGo = followSwipe(e, { way: 1, past: width * GOES, ...(at ? panelSwipe(at, width) : backSwipe(width)) })
    }
    type Moves = Pick<Parameters<typeof followSwipe>[1], 'take' | 'move' | 'end'>
    // A page with Back goes off to the right, and what it was opened from comes back with it (nav-slide.ts).
    const panelSwipe = (side: HTMLElement, width: number): Moves => {
      const still = motion() === 'auto'
      const held = pageHold(side)
      return {
        // Still on its way in: the finger takes it from there.
        take: () => held.take() * width,
        move: (dx) => void (still || held.at(dx / width)),
        end(dx, velocity, done) {
          const shut = () => void (done && side.isConnected && panelShut.get(side)?.())
          if (still) return shut()
          held.go(Math.min(1, dx / width), done ? 1 : 0, velocity / width, shut)
        },
      }
    }
    // iOS back: the thread slides off to the right, the list (or the chat before) shows beneath.
    const backSwipe = (width: number): Moves => {
      let behind: HTMLElement | null = null
      let still = false, alike = false
      return {
        take() {
          still = motion() === 'auto'
          // A push still on its way in: the finger takes it from here.
          const at = (navStop() ?? 0) * width
          behind = still ? null : (stacked.current?.under() ?? null)
          alike = Boolean(behind && stacked.current?.alike(behind))
          return at
        },
        move(dx) {
          const top = page()
          if (still || !top) return
          lift(top)
          top.style.transition = 'none'
          top.style.transform = `translateX(${dx}px)`
          holdEdge(top, dx / width)
          top.setAttribute('data-swiping', alike ? 'alike' : '')
        },
        end(dx, velocity, done) {
          if (still) return void (done && onOpen())
          const top = page()
          const prior = behind
          if (!top) return
          const clear = () => {
            top.style.transform = top.style.transition = ''
            lower(top)
            holdEdge(top, null)
            top.removeAttribute('data-swiping')
          }
          const from = Math.min(1, dx / width), to = done ? 1 : 0
          // From where the finger let go, on the same curve as a tap on Back. The chat before
          // takes over once this one is off screen.
          const shield = prior && done ? goingShield(top, prior) : null
          if (prior) return navSlide(from, to, () => {
            if (shield) {
              // Held where the slide ended until the chat before replaces both.
              top.style.transform = 'translateX(100%)'
              if (stacked.current?.back(prior)) clear()
              return takenOff(() => !prior.isConnected, () => shield(false), () => shield(true))
            }
            clear()
            prior.remove()
          }, top, undefined, velocity / width, alike)
          navSlide(from, to, clear, undefined, done ? onOpen : undefined, velocity / width)
        },
      }
    }
    const offDown = listen(document, 'touchstart', down, { passive: true })
    return () => {
      offDown()
      // Taken away in the middle of a swipe: it settles from where it is, never left there.
      letGo?.(true)
    }
  }, [enabled, listed, onOpen])
}

/** The first part of a row in a tree: what is empty under it, and the row's (.row-reach, 52-accessibility.css). */
const rowReach = <i className="row-reach" aria-hidden="true" />

// Activity colours the gutter. Unread still brightens the title and both are announced.
function threadMark(shown: StateWord | undefined, unread: boolean, session: SessionSummary | undefined) {
  const activity = shown === 'idle' || shown === 'done' ? undefined : shown
  const description = [activity && stateWord(activity, session), unread && 'Unread messages'].filter(Boolean).join(', ')
  return { 'data-thread-row': '', 'data-thread-activity': activity, 'aria-description': description || undefined }
}

const DraftMark = memo(function DraftMark({ channelId }: { channelId: string }) {
  return useHasDraft(channelId) ? <span className="channel-draft" role="img" aria-label="Draft" title="Unsent draft"><Icon name="pencil" size={14} /></span> : null
})

/** Menus are ordered for the hand that opens them: a finger's sheet stands at half height. */
const finger = window.matchMedia('(pointer: coarse)')
const byFinger = () => finger.matches

// Memoised: a message anywhere replaces the workspace state and redraws the sidebar, and
// each row should redraw only when its own thread, session, unread or mention count does.
const ThreadRow = memo(function ThreadRow({ thread, title, current, unread, muted, pin, mentions, onOpen, onSheet }: { thread: Channel; title: string; current: boolean; unread: boolean; muted: boolean; pin?: Pin; mentions: number; onOpen: (id: string) => void; onSheet: (spec: SheetSpec) => void }) {
  drawn('list-row')
  // Its own session: one changes with every message of its agent, and only this row shows it.
  const session = useSession(thread.id)
  // Working as the chat says it (working.ts): the run, its live steps or the agent typing. The
  // summary's own busy also covers a message still unanswered, which is not an agent at work.
  const state = useRowState(thread.id, session)
  const shown = shownState(session, state, thread.id)
  const mark = threadMark(shown, unread, session)
  const row = useRef<HTMLButtonElement>(null)
  useRowLight(row, session && state === 'waiting')
  const manage = can(P.MANAGE_THREADS, thread) || thread.owner_id === store.data.state?.me.id
  // Thread names that last: the first title on hover, the role under the name, a routine's mark.
  const was = wasTitle(thread)
  const role = thread.role_line?.trim() || null
  const picked = useSelection()
  const isPicked = picked.kind === 'threads' && picked.ids.includes(thread.id)
  const card = useThreadCard()
  const press = usePress((at) => {
    // A picked row among others: the menu acts on all of them.
    if (isPicked && selection.get().ids.length > 1) return onSheet(bulkSheet('threads', at))
    const [alerts, membership] = store.data.state ? threadActions(store.data.state, thread, at, onSheet) : []
    const give = [...giveAction(thread, at, onSheet), ...passAction(thread, at, onSheet)]
    const models = modelActions(thread.id, session?.model, (spec) => onSheet({ ...spec, at }))
    const view: SheetAction[] = [...outputActions(thread), ...elsewhereRow(`#/c/${thread.id}`, onSheet, at)]
    const rename: SheetAction[] = manage ? [{ label: 'Rename', icon: 'pencil' as const, leads: true, run: () => renameThread(thread.id, title) }] : []
    const link: SheetAction = { label: W.copyLink, icon: 'link', run: () => void copyText(`${shareOrigin()}/#/c/${thread.id}`) }
    const guest = isGuest(store.data.state)
    const edit: SheetAction[] = guest ? [] : [{ label: W.editThread, icon: 'gear', leads: true, run: () => sessionActions.channelSettings?.(thread.id) }]
    const ids = idItems({ label: W.copyChannelId, icon: 'copyId' as const, run: () => void copyText(thread.id) })
    const close: SheetAction[] = manage ? [{ label: thread.thread_metadata?.archived ? W.openThread : W.closeThread, icon: (thread.thread_metadata?.archived ? 'unarchive' : 'archive') as 'archive', run: () => void store.setThreadClosed(thread.id, !thread.thread_metadata?.archived).catch(store.failed) }] : []
    // Asks first, on the thread's own Delete page: it cannot be undone.
    const remove: SheetAction[] = can(P.MANAGE_THREADS, thread) ? [{ label: W.deleteThread, icon: 'trash', red: true, leads: true, run: () => sessionActions.channelSettings?.(thread.id, 'delete') }] : []
    const stop = stopAction(session)
    onSheet({
      of: thread.id,
      at,
      title,
      subtitle: sideBySide([session?.project, session?.machine && machineName(session.machine), shown === 'idle' ? null : stateWord(shown, session)]),
      badge: <><GuildBadge channel={thread} />{mark['data-thread-activity'] && <i className={`st ${mark['data-thread-activity']}`} />}</>,
      // A finger's sheet has what is done most, all of it in reach without a scroll, and the rest under More. Stop is
      // on top while there is something to stop, away from Delete. A finger has no Ctrl or Shift, so Select starts
      // picking, then taps add and remove.
      ...(byFinger() && { half: { shown: 0.8 } }),
      groups: byFinger() ? firstThenMore(title, [
        stop,
        [...models, ...give.slice(0, 1)],
        [...(alerts ?? []).slice(0, 1), ...close, ...rename],
      ], [
        [...give.slice(1), readAction(thread.id), ...favouriteActions(thread, pin), ...shareAction('thread', thread), ...(guest ? [] : [{ label: 'Select', icon: 'todo' as const, run: () => selection.start('threads', thread.id) }])],
        (alerts ?? []).slice(1),
        [...edit, link, ...view, ...ids],
        [...(membership ?? []), ...remove],
      ]) : [
        [readAction(thread.id)],
        favouriteActions(thread, pin),
        [...give, ...models],
        view,
        alerts ?? [],
        [...rename, ...shareAction('thread', thread), link, ...edit, ...ids, ...close],
        membership ?? [],
        remove,
        stop,
      ],
    })
  })
  return (
    <button ref={row} data-nav={thread.id} {...mark} aria-selected={picked.kind === 'threads' ? isPicked : undefined} aria-current={current ? 'page' : undefined} className={`channel${current ? ' active' : ''}${unread ? ' unread' : ''}${muted ? ' muted' : ''}${thread.thread_metadata?.archived ? ' dim' : ''}${role ? ' has-role' : ''}${isPicked ? ' picked' : ''}`} onClick={(e) => {
      // Ctrl or Cmd adds or removes it, Shift adds the rows from the last picked (bulk.ts).
      const list = e.currentTarget.closest('.channel-list')
      const order = () => [...(list?.querySelectorAll<HTMLElement>('[data-thread-row][data-nav]') ?? [])].map((el) => el.dataset['nav']!)
      if (pickClick('threads', thread.id, e, order, list?.querySelector<HTMLElement>('[data-thread-row][aria-current=page]')?.dataset['nav'])) return e.preventDefault()
      selection.clear()
      onOpen(thread.id)
    }} {...press} {...card.hover} {...pin?.props}>
      {rowReach}
      {shown === 'busy' && <BusyHalo still={session?.asOf !== undefined} />}
      <RowName name={title} unheard={shown === 'unheard'} />
      {pin && <PinMark />}
      <DraftMark channelId={thread.id} />
      {thread.routine && <span className="channel-routine" role="img" aria-label="Routine" title="Routine: started on a schedule"><Icon name="repeat" size={14} /></span>}
      {mentions > 0 && <span className="badge num" aria-label={mentionsSaid(mentions)}>{atMost(mentions)}</span>}
      {role && <span className="channel-role" dir="auto">{role}</span>}
      {card.at && <ThreadCard at={card.at} out={card.out} title={title} role={role} was={was} session={session} state={state} />}
    </button>
  )
})

/** What is done most, then More with the rest; all of it in one where so little is done that nothing needs putting away. */
const firstThenMore = (title: string, first: SheetAction[][], rest: SheetAction[][]): SheetAction[][] =>
  first.flat().length < 4 ? [...first, ...rest] : [...first, [{ label: 'More', icon: 'more', more: () => ({ title, groups: rest }), run: () => {} }]]

const LINK_LABEL: Record<LinkKind, string> = { liaison: 'liaison', friend: 'a friend’s agent', parent: 'started this', spawned: 'started here', mentions: 'mentioned here', mentioned: 'mentions this' }
const LINKED_ROWS = 4
const SHORT_KIND: Record<LinkKind, string> = { liaison: 'liaison', friend: 'friend', parent: 'parent', spawned: 'child', mentions: '', mentioned: '' }

// What a folded list hides that needs you: a session waiting for you comes before one that failed.
const needsYou = (states: Array<StateWord | undefined>) => (states.includes('waiting') ? 'waiting' : states.includes('failed') ? 'failed' : undefined)

// A mouse pointer resting on a trigger opens a popout beside it, and leaving both closes it.
// A finger has no peek: its tap is the click.
function usePeek(enabled: boolean, anchor: () => Element | null | undefined) {
  const [at, setAt] = useState<Element | null>(null)
  const timer = useRef(0)
  const close = useCallback(() => {
    clearTimeout(timer.current)
    setAt(null)
  }, [])
  const enter = (e: React.PointerEvent) => {
    if (!enabled || e.pointerType !== 'mouse') return
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setAt(anchor() ?? null), at ? 0 : 350)
  }
  const leave = () => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setAt(null), 250)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    if (!enabled) close()
  }, [enabled, close])
  // It hangs beside its row, so it goes when the list under the pointer scrolls.
  useEffect(() => {
    if (!at) return
    const scrolled = (e: Event) => e.target instanceof Node && e.target.contains(anchor() ?? null) && close()
    const offScrolled = listen(window, 'scroll', scrolled, true)
    return () => offScrolled()
  }, [at, close])
  useLayer(Boolean(at), close, { late: true, hover: true })
  return { at, close, hover: { onPointerEnter: enter, onPointerLeave: leave } }
}

// The open thread's linked sessions: a quick hop between liaising agents. They stay folded
// behind a count on the thread's row, so opening a thread moves no row. The count unfolds them
// under the row, and a resting pointer peeks at them in a popout. With "Always shown" in
// Settings they unfold with the thread and there is no count.
type ChipAt = { margin: string; left: string; top: string }
const chipAt = new Map<string, ChipAt>()
function LinkedRows({ threadId, title, unread, onOpen, mask }: { mask:number; threadId: string; title: (t: Channel) => string; unread: (t: Channel) => boolean; onOpen: (id: string) => void }) {
  const always = useLinkedList() === 'shown'
  const links = useStore((d) => d.linked[threadId])
  // The hub counts a thread's links before they are fetched: the count is there with the thread.
  const known = useStore((d) => d.links[threadId] ?? 0)
  const threads = useStore((d) => d.state?.threads)
  const states = useStore((d) => Object.fromEntries((d.linked[threadId] ?? []).map((l) => [l.id, shownState(d.sessions[l.id], undefined, l.id)])), sameValues)
  const [unfolded, setUnfolded] = useState(false)
  // The rows stay drawn while the list folds away over them.
  const [leaving, setLeaving] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const chip = useRef<HTMLButtonElement>(null)
  const rowsId = useId()
  useEffect(() => whenStill(() => void store.loadLinks(threadId).catch(() => {})), [threadId])
  const eligible = !links ? [] : mask === ALL_MARKS ? links : links.filter(l => { const t = threads?.find(x => x.id === l.id); return t && (mask & markBit(placedAs(store.data.sessions[t.id], t.id),unread(t))) })
  const count = links ? eligible.length : mask === ALL_MARKS ? known : 0
  const counted = count > 0 && !always
  const peek = usePeek(counted && !unfolded, () => box.current?.previousElementSibling)
  const pop = useSidebarPreview(peek.at, 'linked')
  // A button cannot sit inside the row, itself a button. The count is laid over a slot the row
  // keeps for it: after the name, before the run clock and the mention badge.
  useLayoutEffect(() => {
    const row = box.current?.previousElementSibling
    const name = row?.querySelector<HTMLElement>('.channel-name')
    if (!counted || !chip.current || !(row instanceof HTMLElement) || !name) return
    // Where it stood is said first, and then measured: what is written after a measure has all of the page laid out once more.
    const put = (at: ChipAt) => {
      if (name.style.marginRight !== at.margin) name.style.marginRight = at.margin
      const { style } = chip.current!
      if (style.left !== at.left) style.left = at.left
      if (style.top !== at.top) style.top = at.top
    }
    const stood = chipAt.get(threadId)
    if (stood) put(stood)
    const place = () => {
      if (!box.current || !chip.current) return
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0
      const { offsetWidth: wide, offsetHeight: tall } = chip.current
      const margin = `${wide + gap}px`
      if (name.style.marginRight !== margin) name.style.marginRight = margin
      const left = name.getBoundingClientRect().right + gap - box.current.getBoundingClientRect().left
      // By where they stand, not where they are drawn: a row that grows sends what is below it on its way (rows-glide.ts).
      const top = row.offsetTop - box.current.offsetTop + (row.offsetHeight - tall) / 2
      const at = { margin, left: `${left}px`, top: `${top}px` }
      put(at)
      chipAt.set(threadId, at)
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(row)
    observer.observe(name)
    observer.observe(chip.current)
    return () => {
      observer.disconnect()
      name.style.removeProperty('margin-right')
    }
  }, [counted])
  if (!count) return null
  const sorted = [...eligible].sort(newestThreadFirst)
  const shown = sorted.slice(0, LINKED_ROWS)
  const rest = sorted.slice(LINKED_ROWS)
  const open = always || unfolded
  const stateOf = (list: typeof sorted) => list.map((l) => states[l.id])
  const hidden = stateOf(open ? rest : sorted)
  const needs = needsYou(hidden)
  const toggle = () => {
    peek.close()
    // Reduced motion leaves no time to fold over.
    const time = parseFloat(getComputedStyle(box.current!).transitionDuration) * 1000 || 0
    setLeaving(unfolded && time > 0)
    setUnfolded(!unfolded)
  }
  const settle = (e: React.TransitionEvent) => { if (!open && foldEnded(e)) setLeaving(false) }
  const tally = (state: 'waiting' | 'failed') => {
    const n = hidden.filter((s) => s === state).length
    return n ? `, ${stateCount(state, n)}` : ''
  }
  return (
    <div ref={box} className="linked-fold" data-open={open || undefined} onTransitionEnd={settle} onTransitionCancel={settle}>
      {counted && (
        <button ref={chip} type="button" className="link-chip" data-needs={needs} aria-expanded={unfolded} aria-controls={rowsId} aria-label={`${count} linked ${count === 1 ? 'session' : 'sessions'}${tally('waiting')}${tally('failed')}`} onClick={toggle} {...peek.hover}>
          <Icon name="link" size={14} />
          <span className="num">{count}</span>
          {needs === 'waiting' && <i className="st waiting" />}
        </button>
      )}
      <div id={rowsId} className="linked-clip" inert={!open}>
        {(open || leaving) && shown.length > 0 && (
          <div className="linked" aria-label="Linked sessions">
            {shown.map((link) => {
              const thread = threads?.find((t) => t.id === link.id)
              return <LinkedRow key={link.id} link={link} name={thread ? title(thread) : link.name ?? 'A thread not on this hub'} unread={Boolean(thread && unread(thread))} onOpen={onOpen} />
            })}
            {rest.length > 0 && (
              <button className="channel linked-row more-links" onClick={() => sessionActions.links?.(threadId)}>
                {rowReach}
                <span className="channel-name">{rest.length} more linked</span>
              </button>
            )}
          </div>
        )}
      </div>
      {peek.at &&
        createPortal(
          <div ref={pop} className="threads-popout linked-peek" role="dialog" aria-label="Linked sessions" {...peek.hover}>
            <div className="threads-popout-title">Linked sessions</div>
            {shown.map((link) => {
              const thread = threads?.find((t) => t.id === link.id)
              const state = states[link.id] ?? 'idle'
              const quiet = state === 'idle' || state === 'done'
              return (
                <button key={link.id} data-opens={link.id} className="threads-popout-row" onClick={() => { peek.close(); onOpen(link.id) }} title={[LINK_LABEL[link.kind], !quiet && stateWord(state, store.data.sessions[link.id])].filter(Boolean).join('\n')}>
                  <Icon name={link.kind === 'friend' ? 'linked-friend' : 'link'} size={16} />
                  <span className="threads-popout-name" dir="auto"><E>{thread ? title(thread) : link.name ?? 'A thread not on this hub'}</E></span>
                  {quiet ? <span className="threads-popout-age">{SHORT_KIND[link.kind]}</span> : <i className={`st ${state}`} aria-label={stateWord(state, store.data.sessions[link.id])} />}
                </button>
              )
            })}
            {rest.length > 0 && (
              <button className="threads-popout-row threads-popout-all" onClick={() => { peek.close(); sessionActions.links?.(threadId) }}>
                <Icon name="link" size={16} />
                {rest.length} more linked
              </button>
            )}
          </div>,
          document.body,
        )}
    </div>
  )
}

// One linked session under the open thread, marked as its own row would be (working as the chat says it).
function LinkedRow({ link, name, unread, onOpen }: { link: { id: string; kind: LinkKind }; name: string; unread: boolean; onOpen: (id: string) => void }) {
  const session = useSession(link.id)
  const state = useRowState(link.id, session)
  const shown = shownState(session, state), mark = threadMark(shown, unread, session)
  const row = useRef<HTMLButtonElement>(null)
  useRowLight(row, session && state === 'waiting')
  return (
    <button ref={row} data-opens={link.id} {...mark} className={`channel linked-row${unread ? ' unread' : ''}`} onClick={() => onOpen(link.id)} title={[LINK_LABEL[link.kind], mark['aria-description']].filter(Boolean).join('\n')}>
      {rowReach}
      {shown === 'busy' && <BusyHalo still={session?.asOf !== undefined} />}
      <Icon name={link.kind === 'friend' ? 'linked-friend' : 'link'} size={14} />
      <RowName name={name} unheard={shown === 'unheard'} />
      <DraftMark channelId={link.id} />
      {(!state || state === 'idle' || state === 'done') && <span className="meta">{SHORT_KIND[link.kind]}</span>}
    </button>
  )
}

// A button that also opens a menu on right click or a long press.
function PressButton({ onPress, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { onPress: (at: { x: number; y: number }) => void }) {
  return <button {...usePress(onPress)} {...props} />
}

// The server's picture (or its initials) at the head of a sheet about one of its channels, as Discord's.
function GuildBadge({ channel }: { channel: Channel }) {
  const guild = store.guilds().find((g) => g.id === (channel.guild_id ?? store.data.state?.guild.id))
  if (!guild) return null
  return <GuildMark guild={guild} className="sheet-guild" />
}

function MarkIcon({ src: given, className }: { src: string | null; className: string }) {
  const [src, failed] = usePicture(given)
  return src && <img className={className} src={src} alt="" onError={failed} />
}

// Discord's Move to: a submenu of the server's other categories; the channel goes in the one picked.
function moveToActions(shown: Channel, at: SheetAt, show: (spec: SheetSpec) => void): SheetAction[] {
  const state = store.data.state
  if (!state) return []
  // The list may show it where an earlier move is still to put it (arrange.ts).
  const channel = store.channel(shown.id) ?? shown
  const guild = channel.guild_id ?? state.guild.id
  const parent = channelParent(channel, guild)
  const targets = () => state.channels.filter((c) => c.type === 4 && (c.guild_id ?? state.guild.id) === guild && c.id !== parent && can(P.MANAGE_CHANNELS, c)).sort(byChannelOrder)
  if (!targets().length) return []
  const granted = grantGuard(channel.id)
  const move = (category: Channel) => {
    // A sheet can finish its callback after its rows or grant have changed.
    if (!granted()) return
    const live = store.channel(channel.id)
    if (!live || !sameThing(live, channel) || !sameThing(store.channel(category.id), category) || channelParent(live, guild) !== parent) return store.fail('The channel list changed. Choose a category again.')
    moveChannel(live, guild, category.id)
  }
  const list = (): SheetSpec => ({ at, of: channel.id, plain: true, title: W.moveTo, groups: [targets().map((c) => ({ label: c.name ?? '', icon: 'menu' as const, run: () => move(c) }))] })
  return [{ label: W.moveTo, icon: 'forward', run: () => show(list()), more: list }]
}

// A row's read item, as the Mentions page's: Mark As Read while it or a thread of it has something
// new, else Mark Unread, from its newest message on, to come back to. Where nothing was ever written it has nothing to do.
function readAction(id: string, threads: Channel[] = []): SheetAction {
  const ids = [id, ...threads.map((t) => t.id)], last = store.last(id)
  const unread = ids.some((x) => snowflakeGt(store.last(x), store.data.seen[x]))
  if (!last || unread) return { ...readItem(() => store.readAll(ids, id)), disabled: !unread }
  return { label: W.markUnread, icon: 'markUnread', run: () => store.unreadAgain(id, store.last(id) ?? last) }
}

// A channel row's glyph sizes, so each draws as tall as the # beside it.
const LIST_GLYPH: Partial<Record<IconName, number>> = { forum: 18, 'forum-lock': 18, megaphone: 18, 'megaphone-lock': 18, speaker: 21, 'voice-lock': 21 }

const newest = (list: Channel[]): Channel | undefined => [...list].sort((a, b) => (snowflakeGt(store.last(a.id) ?? a.id, store.last(b.id) ?? b.id) ? -1 : 1))[0]
// What a server opens with: its first text channel, or for a guest who has threads alone the one written in last.
const firstChat = (state: HubState, here: (c: Channel) => boolean) => state.channels.find((c) => c.type === 0 && here(c)) ?? (isGuest(state) ? newest(state.threads.filter(here)) : undefined)

/** The channel of threads he has without it: their heading, and nothing to press. */
function FrameRow({ name }: { name: string }) {
  return <div className="channel frame-row" role="heading" aria-level={4}><span className="hash">#</span><span className="channel-name" dir="auto"><E>{name}</E></span></div>
}

// Memoised as a thread's row is, so what it shows of his rights and his pointer is given to it. Its threads only its menu
// needs, and asks for then.
const ProjectRow = memo(function ProjectRow({ channel, current, unread, muted, manage, invite, finger, threadsOf, mentions, pin, drag, onOpen, onSheet, onCreate, onMany }: { channel: Channel; current: boolean; unread: boolean; muted: boolean; manage: boolean; invite: boolean; finger: boolean; threadsOf: (channelId: string) => Channel[]; mentions: number; pin?: Pin; drag?: React.HTMLAttributes<HTMLElement>; onOpen: (id: string) => void; onSheet: (spec: SheetSpec) => void; onCreate: (spec: Creating) => void; onMany: (scope: Scope) => void }) {
  drawn('list-row')
  const press = usePress((at) => {
    const guildId = channel.guild_id ?? store.data.state?.guild.id, threads = threadsOf(channel.id)
    const parentCategory = channel.parent_id ? store.channel(channel.parent_id) ?? undefined : undefined
    const read = readAction(channel.id, threads)
    // On touch the row's invite icon never shows (hover only): this is the way in, as Discord's menu has it.
    const share: SheetAction[] = [
      ...(invite ? [{ label: W.inviteToServer, icon: 'invite' as const, leads: true, run: () => sessionActions.settings?.('invite') }] : []),
      ...favouriteActions(channel, pin),
      ...shareAction('channel', channel),
      { label: W.copyLink, icon: 'link', run: () => void copyText(`${shareOrigin()}/#/c/${channel.id}`) },
    ]
    const alerts = store.data.state ? alertActions(store.data.state, channel, at, onSheet) : []
    const move = manage ? moveToActions(channel, at, onSheet) : []
    const edit: SheetAction[] = [
      ...(manage || can(P.MANAGE_ROLES, channel) ? [{ label: W.editChannel, icon: 'gear' as const, leads: true, run: () => sessionActions.channelSettings?.(channel.id) }] : []),
      ...(manage && guildId && canCopyChannel(channel, guildId, parentCategory) ? [{ label: W.duplicateChannel, icon: 'copy' as const, leads: true, run: () => onCreate({ guildId, category: false, parent: parentCategory, copy: channel }) }] : []),
      ...(manage && guildId && canMakeChannel(guildId, parentCategory) ? [{ label: W.createTextChannel, icon: 'plus' as const, leads: true, run: () => onCreate({ guildId, category: false, parent: parentCategory }) }] : []),
    ]
    const view: SheetAction[] = [...outputActions(channel), ...elsewhereRow(`#/c/${channel.id}`, onSheet, at)]
    // Its threads (not for a voice channel, which has none).
    const inside: SheetAction[] = channel.type === 2 ? [] : [
      { label: 'Threads', icon: 'thread', leads: true, run: () => {
        // Held in a phone's list: its threads come over the list, and Back leads there. Opening the chat too took them away again.
        if (!isPhone()) onOpen(channel.id)
        sessionActions.threads?.(channel.id)
      } },
      ...(guildId && threads.length && canManageMany() ? [{ label: MANY, icon: 'thread' as const, leads: true, run: () => onMany({ guildId, channelId: channel.id }) }] : []),
    ]
    // Asks first, on the channel's own Delete page: it cannot be undone.
    const remove: SheetAction[] = manage ? [{ label: W.deleteChannel, icon: 'trash', red: true, leads: true, run: () => sessionActions.channelSettings?.(channel.id, 'delete') }] : []
    const ids = idItems({ label: W.copyChannelId, icon: 'copyId' as const, run: () => void copyText(channel.id) })
    onSheet({
      at,
      of: channel.id,
      title: placeName(channel, store.data.state?.me.id ?? ''),
      subtitle: topicText(channel.topic) || undefined,
      badge: <GuildBadge channel={channel} />,
      // Discord's own rows in its order, its iPad's for a finger and its computer's for a mouse;
      // Vocorum's own come before Delete Channel.
      groups: byFinger()
        ? [share, [read, ...alerts], inside, [...move, ...edit, ...view, ...ids], remove]
        : [[read], share, alerts, move, edit, view, inside, remove, ids],
    })
  })
  const locked = isPrivate(channel)
  const glyph = channelIcon(channel)
  // A channel that is one conversation has a session of its own and shows it as a thread's row does.
  // Only then: a row's state watches its live run, and the hub sends those of so many places only.
  const session = useSession(channel.id)
  const state = useRowState(session ? channel.id : '', session), shown = session && shownState(session, state)
  const { 'data-thread-row': _, ...mark } = threadMark(shown, unread, session)
  const row = useRef<HTMLButtonElement>(null)
  useRowLight(row, session && state === 'waiting')
  return (
    <button ref={row} data-nav={channel.id} {...(session ? mark : { 'aria-description': mark['aria-description'] })} aria-current={current ? 'page' : undefined} data-private={locked || undefined} data-voice-channel={channel.type === 2 || undefined} className={`channel${current ? ' active' : ''}${unread ? ' unread' : ''}${muted ? ' muted' : ''}`} onClick={() => onOpen(channel.id)} {...press} {...(pin ? pin.props : drag)}>
      {/* A computer's plain # is the row's own text; the others are drawn at the size of their ink beside it. */}
        <span className="hash" role={locked ? 'img' : undefined} aria-label={locked ? 'Private Channel (locked)' : undefined}>{finger && (glyph === 'hash' || glyph === 'hash-lock' || glyph === 'speaker') ? <Icon name={glyph} className="list-mark" full /> : glyph === 'hash' ? '#' : glyph === 'hash-lock' ? <Icon name={glyph} className="hash-lock" /> : <Icon name={glyph} size={LIST_GLYPH[glyph] ?? 20} />}</span>
      <RowName name={channel.name} unheard={shown === 'unheard'} />
      {session && shown === 'busy' && <BusyHalo still={session.asOf !== undefined} />}
      {pin && <PinMark />}
      <DraftMark channelId={channel.id} />
      {mentions > 0 && <span className="badge num" aria-label={mentionsSaid(mentions)}>{atMost(mentions)}</span>}
      {invite && <span
        className="row-invite"
        role="button"
        tabIndex={-1}
        aria-label="Invite people"
        title="Invite people"
        onClick={(e) => {
          e.stopPropagation()
          sessionActions.settings?.('invite')
        }}
      >
        <Icon name="invite" size={16} />
      </span>}
      {manage && <span
        className="row-gear"
        role="button"
        tabIndex={-1}
        aria-label={W.editChannel}
        title={W.editChannel}
        onClick={(e) => {
          e.stopPropagation()
          sessionActions.channelSettings?.(channel.id)
        }}
      >
        <Icon name="gear" size={16} />
      </span>}
    </button>
  )
})

// The draggable right edge of a column: invisible until hovered, a hairline while dragging.
// It lies over the first pixels of the next column, so only a drag and a double click are its own:
// a right click, or a left or middle click that did not drag, belongs to what lies under it, as on
// Discord's edge. That click goes to what was pressed, and only if the pointer is still over it.
const underGrip = (grip: HTMLElement, x: number, y: number) => document.elementsFromPoint(x, y).find((el) => !grip.contains(el))
function ColumnHandle({ id, label }: { id: ColumnId; label: string }) {
  const columns = useColumns()
  const collapsed = columns[id].collapsed
  const press = useRef<{ x: number; button: number; under?: Element } | null>(null)
  const pass = (e: React.MouseEvent<HTMLElement>, type: 'click' | 'auxclick' | 'contextmenu', under = underGrip(e.currentTarget, e.clientX, e.clientY)) => {
    if (!under) return
    e.preventDefault()
    // The grip's press kept the focus where it was; a control that is clicked takes it, as it would.
    if (type !== 'contextmenu') under.closest<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')?.focus({ preventScroll: true })
    under.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, composed: true, view: window, detail: e.detail,
      button: e.button, buttons: e.buttons, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
      ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
    }))
  }
  // The second click of a double click is the fold's, not the row's.
  const release = (e: React.MouseEvent<HTMLElement>, type: 'click' | 'auxclick') => {
    const down = press.current
    press.current = null
    if (!down || down.button !== e.button || e.detail > 1 || Math.abs(e.clientX - down.x) > 2) return
    if (!down.under || underGrip(e.currentTarget, e.clientX, e.clientY) !== down.under) return
    pass(e, type, down.under)
  }
  return (
    <div
      className={`col-handle col-${id}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`${label}: drag to resize, double click to ${collapsed ? 'open' : 'fold'}`}
      title={`${collapsed ? 'Open' : 'Fold'} the ${label.toLowerCase()} (${keys(id === 'rail')}), or drag`}
      onPointerDown={(e) => {
        press.current = { x: e.clientX, button: e.button, under: underGrip(e.currentTarget, e.clientX, e.clientY) }
        startResize(id, e)
      }}
      onClick={(e) => release(e, 'click')}
      onAuxClick={(e) => release(e, 'auxclick')}
      onContextMenu={(e) => pass(e, 'contextmenu')}
      onDoubleClick={() => toggleColumn(id)}
    />
  )
}

// The thread is on the right. Change only its preferred width: the shared wide-panel
// rule still decides how much room is available as the window or the sidebar changes.
function ThreadDivider() {
  const edge = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; width: number; before: string } | null>(null)
  const key = 'column:thread'
  const write = (panel: HTMLElement, size: number | null) => {
    if (size === null) panel.style.removeProperty('--thread-width')
    else panel.style.setProperty('--thread-width', `${Math.max(380, Math.round(size))}px`)
  }
  const save = (panel: HTMLElement, reset = false) => {
    const width = reset ? null : panel.offsetWidth
    write(panel, width)
    try {
      if (width === null) localStorage.removeItem(key)
      else localStorage.setItem(key, String(width))
    } catch { /* the size still holds in this view */ }
  }
  useLayoutEffect(() => {
    const grip = edge.current!, panel = grip.parentElement!
    try {
      const saved = Number(localStorage.getItem(key))
      if (Number.isFinite(saved) && saved >= 380) write(panel, saved)
    } catch { /* keep automatic sizing */ }
    const measure = () => {
      grip.setAttribute('aria-valuenow', String(panel.offsetWidth))
      grip.setAttribute('aria-valuetext', `${panel.offsetWidth} pixels`)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [])
  const cancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (d?.id !== e.pointerId) return
    drag.current = null
    e.currentTarget.parentElement!.style.setProperty('--thread-width', d.before)
  }
  return <div ref={edge} className="thread-divider" role="separator" aria-orientation="vertical" aria-label="Resize thread" aria-valuemin={380} tabIndex={0}
    title="Drag to resize the thread, double click to reset"
    onPointerDown={(e) => {
      if (e.button !== 0 || !e.isPrimary || drag.current) return
      e.preventDefault()
      const panel = e.currentTarget.parentElement!
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = { id: e.pointerId, x: e.clientX, width: panel.offsetWidth, before: panel.style.getPropertyValue('--thread-width') }
    }}
    onPointerMove={handling('pointermove', (e) => {
      const d = drag.current
      if (d?.id === e.pointerId) write(e.currentTarget.parentElement!, d.width + d.x - e.clientX)
    })}
    onPointerUp={(e) => {
      const d = drag.current
      if (d?.id !== e.pointerId) return
      if (Math.abs(e.clientX - d.x) < 3) return cancel(e)
      drag.current = null
      const panel = e.currentTarget.parentElement!
      write(panel, d.width + d.x - e.clientX)
      save(panel)
    }}
    onLostPointerCapture={cancel} onPointerCancel={cancel}
    onDoubleClick={(e) => save(e.currentTarget.parentElement!, true)}
    onKeyDown={(e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      const panel = e.currentTarget.parentElement!
      if (e.key === 'Enter') return save(panel, true)
      write(panel, panel.offsetWidth + (e.key === 'ArrowLeft' ? 16 : -16))
      save(panel)
    }} />
}

// Discord's Home button and, under it, a direct message with unread messages as its
// person's avatar with the count; a line parts them from the global entries.
function DmRail({ current, onGuild }: { current: string | null; onGuild: (id: string) => void }) {
  const { current: icon } = useHomeIcon()
  const state = useStore((d) => d.state, sameShown)!
  const mentions = useStore((d) => d.mentions)
  useMarks()
  // A muted one claims nothing here, as a muted channel of a server does not.
  const unread = state.channels.filter((c) => isDm(c) && snowflakeGt(store.last(c.id), store.data.seen[c.id]) && effective(state, c).mutedUntil === null)
  const home = current === DM_GUILD
  return (
    <>
      <button className={`rail-item${home ? ' active' : ''}${!home && unread.length ? ' unread' : ''}`} onClick={() => onGuild(DM_GUILD)} title="Direct Messages" aria-label="Direct Messages" aria-description={!home && unread.length ? 'Unread messages' : undefined} aria-current={home}>
        <i className="rail-pip"><i /></i>
        <span className={`rail-guild rail-home${icon === THEME_ICON ? '' : ' has-icon'}`}>
          {icon === THEME_ICON ? <VocorumGlyph size={40} /> : <img src={iconUrl(icon)} alt="" draggable={false} />}
        </span>
      </button>
      {unread.slice(0, 5).map((c) => {
        const name = dmName(c, state.me.id)
        const count = mentions[c.id] ?? 0
        return (
          <a key={c.id} className="rail-item unread" href={`#/c/${c.id}`} title={name} aria-label={`${name}${count ? `, ${count} unread` : ''}`}>
            <i className="rail-pip"><i /></i>
            <span className="rail-guild has-icon rail-dm">
              <DmAvatar channel={c} size="panel" />
            </span>
            <CountBadge count={count} className="rail-badge" />
          </a>
        )
      })}
      <i className="rail-line" aria-hidden />
    </>
  )
}

// An edition's own page still lives on the rail, between Direct messages and the servers.
function GlobalRail({ railPick, onEntry }: { railPick: string | null; onEntry: (id: string) => void }) {
  const owner = useStore((d) => d.state?.hub_owner === true)
  return (
    <>
      {owner && extensions.map((e) => e.rail && <ExtensionRail key={e.id} useEntry={e.rail.useEntry} active={railPick === e.id} onClick={() => onEntry(e.id)} />)}
    </>
  )
}

function ExtensionRail({ useEntry, active, onClick }: { useEntry: () => RailEntry | null; active: boolean; onClick: () => void }) {
  const entry = useEntry()
  if (!entry) return null
  const count = entry.working ? 0 : (entry.count ?? 0)
  const tell = [entry.status ?? (entry.presence === 'down' ? 'down' : entry.presence === 'call' ? 'in a call' : ''), entry.working ? 'working' : '', count ? `${count} ${count === 1 ? 'needs' : 'need'} you` : ''].filter(Boolean).join(', ')
  return (
    <>
      <RailEntryButton label={entry.label} tell={tell} active={active} count={count} presence={entry.presence} face onClick={onClick}>
        <img src={entry.image} alt="" />
      </RailEntryButton>
      <i className="rail-line" aria-hidden />
    </>
  )
}

function RailEntryButton({ label, tell, active, count, quiet, presence, face, onClick, children }: { label: string; tell: string; active: boolean; count: number; quiet?: boolean; presence?: RailEntry['presence']; face?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button className={`rail-item rail-global${active ? ' active' : ''}`} onClick={onClick} title={tell ? `${label}: ${tell}` : label} aria-label={tell ? `${label}, ${tell}` : label} aria-current={active}>
      <i className="rail-pip"><i /></i>
      <span className={`rail-guild ${face ? 'has-icon rail-face' : 'rail-home'}`}>{children}</span>
      {presence && <i className={`rail-presence ${presence}`} aria-hidden />}
      <CountBadge count={count} quiet={quiet} className="rail-badge" />
    </button>
  )
}

function ThreadAge({ at }: { at: number }) {
  return <span className="threads-popout-age num">{useThreadAge(at)}</span>
}

// A thread's row in the popout carries the picture of who started it, as Discord's; the thread
// glyph when the hub doesn't know them.
function ThreadStarter({ thread }: { thread: Channel }) {
  const owner = useStore((d) => (thread.owner_id && d.state ? userById(d.state.users, thread.owner_id) : undefined))
  const machine = useStore((d) => machineOf(d.state, thread))
  if (!owner) return <Icon name="thread" size={16} />
  return <Avatar id={owner.id} size="inline" version={owner.avatar} machine={owner.bot ? machine : null} />
}

// Hovering "N older", or a text channel with active threads, previews those threads, as
// Discord's "More Active Threads" popout does, with See All opening the channel's threads.
// Pointer devices only; Escape, a scroll or a press closes it. `limit`: Discord's popout lists three.
// `threads`: one or more, asked for while they are shown.
function OlderThreads({ threads, lasts, title = 'More Threads', limit = 8, onOpen, onSeeAll, children }: { threads: () => Channel[]; lasts: Record<string, string>; title?: string; limit?: number; onOpen: (id: string) => void; onSeeAll?: () => void; children: ReactNode }) {
  const [at, setAt] = useState<HTMLElement | null>(null)
  const timer = useRef(0)
  const wrap = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    clearTimeout(timer.current)
    setAt(null)
  }, [])
  useLayer(Boolean(at), close, { late: true, hover: true })
  useEffect(() => {
    if (!at) return
    const scrolled = (e: Event) => e.target instanceof Node && wrap.current && e.target.contains(wrap.current) && close()
    const offScrolled = listen(window, 'scroll', scrolled, true)
    return () => offScrolled()
  }, [at, close])
  const pop = useSidebarPreview(at, 'threads')
  // Only the pointer on the row or on the popout itself: React also reports an enter when the
  // popout goes from under the pointer, which would bring it straight back.
  const enter = (e: React.MouseEvent) => {
    const on = e.target as Node
    if (!wrap.current?.contains(on) && !pop.current?.contains(on)) return
    if (!hovers(e.currentTarget)) return
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setAt(wrap.current), at ? 0 : 220)
  }
  // The popout is a child of the row's box, so React reports no enter when the pointer goes from it back to the row.
  const leave = (e: React.MouseEvent) => {
    clearTimeout(timer.current)
    if (e.relatedTarget instanceof Node && wrap.current?.contains(e.relatedTarget)) return
    timer.current = window.setTimeout(() => setAt(null), 150)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <div ref={wrap} onMouseEnter={enter} onMouseLeave={leave} onPointerDown={(e) => wrap.current?.contains(e.target as Node) && close()}>
      {children}
      {at &&
        createPortal(
          <div ref={pop} className="threads-popout" role="dialog" aria-label={title} onMouseEnter={enter} onMouseLeave={leave}>
            <div className="threads-popout-title">{title}</div>
            {threads().slice(0, limit).map((t) => (
              <button key={t.id} data-opens={t.id} className="threads-popout-row" onClick={() => { close(); onOpen(t.id) }}>
                <ThreadStarter thread={t} />
                <span className="threads-popout-name" dir="auto">{plain(t.name ?? '')}</span>
                <span className="threads-popout-dot" aria-hidden="true">•</span>
                <ThreadAge at={snowflakeTime(lasts[t.id] ?? t.id)} />
              </button>
            ))}
            {onSeeAll && (
              <button className="threads-popout-row threads-popout-all" onClick={() => {
                close()
                // Focus goes back to the row when what See all opens is closed.
                wrap.current?.querySelector<HTMLElement>('.channel')?.focus({ preventScroll: true })
                onSeeAll()
              }}>
                <Icon name="thread" size={16} />
                See All
              </button>
            )}
          </div>,
          document.body,
        )}
    </div>
  )
}

// "N older", folded: marked as its threads' own rows would be when it hides one that waits on
// him or failed (the status mark), is unread (bright) or mentions him (the count).
function OlderRow({ threads, unread, mentions, onClick, where }: { threads: Channel[]; unread: (t: Channel) => boolean; mentions: number; onClick: () => void; where?: string }) {
  const ids = useMemo(() => new Set(threads.map((t) => t.id)), [threads]), ours = (list: string[]) => list.filter((id) => ids.has(id)).length
  const waiting = useStore((d) => ours(placedThreads(d).waiting)), failed = useStore((d) => ours(placedThreads(d).failed))
  const needs = waiting ? 'waiting' : failed ? 'failed' : undefined
  const fresh = threads.filter(unread).length
  const tell = [needs && stateCount(needs, waiting || failed), fresh && `${fresh} unread`, mentions && mentionsSaid(mentions)].filter(Boolean).join(', ')
  return (
    <button className={`channel older${fresh ? ' unread' : ''}`} data-thread-row="" data-thread-activity={needs} onClick={onClick} aria-label={`${threads.length} older ${threads.length === 1 ? 'thread' : 'threads'}${where ? ` in #${where}` : ''}${tell ? `: ${tell}` : ''}`}>
      {rowReach}
      <span className="channel-name">{`${threads.length} older`}</span>
      {mentions > 0 && <span className="badge num">{atMost(mentions)}</span>}
    </button>
  )
}

// Discord's "NEW MENTIONS" (top, red) and "NEW UNREADS" (bottom) pills: a pill floats over the rows
// (it takes no room, so no row moves) when mentioned or unread rows lie out of view past its edge,
// decided only once the list has rested after a scroll (as Discord's); it springs in, holds a moment
// and springs away by itself (list-pill.ts). It comes back for a row that turns unread out of view, not for rows he has already been told of; on a computer also when one
// he scrolled near scrolls away again. A click on it brings the nearest one into view.
// Memoised: its layout effect measures the list, and running that on every sidebar redraw
// forced a layout of every row for each message anywhere.
const ListPills = memo(function ListPills({ list, edge }: { list: React.RefObject<HTMLDivElement | null>; edge: 'top' | 'bottom' }) {
  const [kind, setKind] = useState<'mentions' | 'unreads' | null>(null)
  const [phase, setPhase] = useState<'hidden' | 'in' | 'out'>('hidden')
  const desktop = useDesktop()
  const desktopRef = useRef(desktop)
  desktopRef.current = desktop
  const dockRef = useRef<HTMLDivElement>(null)
  const pillRef = useRef<HTMLButtonElement>(null)
  const floorRef = useRef(0)
  // The pill hangs from a zero-height dock. Where it stands over the user panel is the stylesheet's
  // (its gap, its sides); this only tells it, after every layout, how far above the dock the panel's
  // top lies.
  const place = () => {
    if (edge !== 'bottom' || !pillRef.current || !dockRef.current) return
    dockRef.current.style.setProperty('--pill-lift', `${dockRef.current.getBoundingClientRect().top - floorRef.current}px`)
  }
  const placeRef = useRef(place)
  placeRef.current = place
  useLayoutEffect(() => place())
  // The spring: in when it is called, away when its hold ends or nothing is left past its edge.
  useLayoutEffect(() => {
    const pill = pillRef.current
    if (!pill || phase === 'hidden') return
    const run = springPill(pill, edge, phase, desktopRef.current)
    if (phase === 'out') run.onfinish = () => setPhase((now) => (now === 'out' ? 'hidden' : now))
  }, [phase, edge])
  const target = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = list.current
    if (!el) return
    let frame = 0
    let dirty = true
    let hold = 0
    let showing = false
    // The dock can move out as soon as its row scrolls into view. Entry
    // waits until movement settles. A computer's header always waits for rest.
    const dock = () => edge === 'bottom' && desktopRef.current
    // Under a finger the list rests only at its very top, long past the row, where there is nothing to see:
    // there either pill goes with the row, as the dock does.
    const follows = () => edge === 'bottom' || !desktopRef.current
    let settle = 0
    let scrolling = false
    let heldOut = false
    let mentionedRows: HTMLElement[] = [], unreadRows: HTMLElement[] = []
    // The unread rows he has been told of or has seen: a pill is called only for one that is not.
    const known = new Set<string | Element>()
    const key = (row: Element) => (row as HTMLElement).dataset['nav'] ?? (row as HTMLElement).dataset['opens'] ?? row
    // One folded away or on its way out has a place in the list, and nothing to see there.
    const seen = (row: HTMLElement) => {
      const shut = row.closest('[inert]')
      return row.getClientRects().length > 0 && !(shut && shut !== el && el.contains(shut))
    }
    const pane = el.closest('.sidebar')
    const away = (visible = false) => {
      if (scrolling && !visible) return void (heldOut = true)
      heldOut = false
      window.clearTimeout(hold)
      if (showing) setPhase('out')
      showing = false
    }
    const call = () => {
      window.clearTimeout(hold)
      hold = window.setTimeout(away, PILL_HOLD_MS)
      showing = true
      setPhase('in')
    }
    const check = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        // A phone's chat covers the list: he is told of nothing there, so nothing is known to him yet.
        if ((scrolling && !(follows() && showing)) || pane?.hasAttribute('data-covered')) return
        if (dirty) {
          dirty = false
          mentionedRows = Array.from(el.querySelectorAll<HTMLElement>('.channel .badge'), b => b.closest<HTMLElement>('.channel')!).filter(seen)
          unreadRows = Array.from(el.querySelectorAll<HTMLElement>('.channel.unread')).filter(seen)
        }
        const box = el.getBoundingClientRect()
        // The floating user panel covers the list's foot: what sits under it is out of view,
        // and the bottom pill sits 6px above it (Discord). During a call the voice strip
        // floats above the panel, so it is the strip the pill has to clear; while rows are
        // picked the selection's bar stands under the list, above both, and it is the bar.
        // The connection's pill counts where it stands, also on its way in or out.
        const bulk = document.querySelector('.side-main > .bulk-bar'), offline = document.querySelector<HTMLElement>('.sidebar > .offline-pill')
        const panel = !bulk && offline ? restsAt(offline) : (bulk ?? document.querySelector('.sidebar > .shell-mark') ?? document.querySelector('.voice-strip') ?? document.querySelector('.access-line') ?? document.querySelector('.user-panel'))?.getBoundingClientRect()
        const floor = panel && panel.top < box.bottom ? panel.top : box.bottom
        floorRef.current = panel ? panel.top : box.bottom
        // Rows occur in vertical order. Find where those past the edge end without measuring every
        // channel on every scroll frame (a row come within PILL_NEAR_PX of the edge counts as in view).
        // Re-read membership on DOM changes.
        const split = (rows: HTMLElement[]) => {
          const boundary = (top: boolean) => {
            let lo = 0, hi = rows.length
            while (lo < hi) {
              const mid = (lo + hi) >>> 1, r = rows[mid]!.getBoundingClientRect()
              if (top ? r.bottom < box.top - PILL_NEAR_PX : r.top <= floor + PILL_NEAR_PX) lo = mid + 1
              else hi = mid
            }
            return lo
          }
          // A linked destination may also have its own row on screen.
          const first = boundary(true), end = boundary(false)
          const visible = new Set(rows.slice(first, end).map(key))
          return (edge === 'top' ? rows.slice(0, first) : rows.slice(end)).filter(row => !visible.has(key(row)))
        }
        const mentioned = split(mentionedRows), unread = split(unreadRows)
        const mention = edge === 'top' ? mentioned.at(-1) : mentioned[0]
        const nearest = mention ?? (edge === 'top' ? unread.at(-1) : unread[0])
        target.current = nearest ?? null
        // What the pill says stays while it springs away from the last of them.
        if (nearest) setKind(mention ? 'mentions' : 'unreads')
        const past = [...mentioned, ...unread]
        if (!past.length) {
          if (scrolling && desktopRef.current) known.clear()
          away(true)
        }
        if (scrolling) return
        if (past.some((row) => !known.has(key(row)))) call()
        // A phone and an iPad know every unread row he has been told of or seen; a computer forgets
        // the ones that came near, so a pill comes back when they scroll away again.
        const now = new Set([...mentionedRows, ...unreadRows].map(key))
        for (const k of known) if (!now.has(k)) known.delete(k)
        if (desktopRef.current) {
          const out = new Set(past.map(key))
          for (const k of known) if (!out.has(k)) known.delete(k)
          for (const k of out) known.add(k)
        } else for (const k of now) known.add(k)
        placeRef.current()
      })
    }
    check()
    const offCheck = listen(el, 'scroll', () => {
      scrolling = true
      if (follows() && showing) check()
      window.clearTimeout(settle)
      settle = window.setTimeout(() => {
        scrolling = false
        if (heldOut) away()
        check()
      }, dock() ? DOCK_SETTLE_MS : PILL_SETTLE_MS)
    }, { passive: true })
    const watch = new MutationObserver(() => { dirty = true; check() })
    watch.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'inert'] })
    window.addEventListener('resize', check)
    // Back at the list, once it stands.
    let back = 0
    const uncovered = new MutationObserver(() => { window.clearTimeout(back); back = window.setTimeout(check, PILL_SETTLE_MS) })
    if (pane) uncovered.observe(pane, { attributeFilter: ['data-covered'] })
    // The list shrinks when the voice strip appears and grows back when it goes.
    const sized = new ResizeObserver(check)
    sized.observe(el)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(hold)
      window.clearTimeout(settle)
      window.clearTimeout(back)
      offCheck()
      watch.disconnect()
      uncovered.disconnect()
      sized.disconnect()
      window.removeEventListener('resize', check)
    }
  }, [list, edge])
  const shown = phase !== 'hidden' && kind
  return (
    <div ref={dockRef} className={`list-pill-dock ${edge}${shown ? ' shown' : ''}`}>
      {shown && (
        <button ref={pillRef} className={`list-pill ${kind}`} data-phase={phase} data-floats=".channel-list" onClick={() => {
          const el = list.current, row = target.current
          if (el && row && el.contains(row)) scrollList(el, () => row.scrollIntoView({ block: 'center', behavior: motion() }), row)
        }}>
          <span className="pill-words">{kind === 'mentions' ? 'New mentions' : 'New unreads'}</span>
          {/* A phone, as Discord's iPhone list: "NEW" and an arrow the way they lie (NAV0252), or the @ of a mention. */}
          <span className="pill-short" aria-hidden="true">{kind === 'mentions' ? <Icon name="at" size={14} /> : <Icon name="arrowDown" size={14} className={edge === 'top' ? 'up' : undefined} />}NEW</span>
        </button>
      )}
    </div>
  )
})

// A message moves its channel's newest message id several times a minute. On its own
// that changes nothing the sidebar shows unless a row turns unread or an expired thread comes
// back into the list, so the sidebar skips the redraw otherwise (`marks`, store.ts). The same goes
// for a read mark that moves without changing whether its row is unread (the open chat reading each
// new message). Every other prop and part of the hub state must be the same object.
type SidebarProps = Parameters<typeof SidebarView>[0]
function sameSidebar(a: SidebarProps, b: SidebarProps) {
  if (a.current !== b.current || a.coming !== b.coming || a.open !== b.open || a.ctx !== b.ctx || a.guild !== b.guild || a.railPick !== b.railPick) return false
  if (a.marks !== b.marks) return false
  return sameShown(a.state, b.state)
}
// The column's layout containment (18-columns.css) holds fixed layers to its box: what it opens is
// a sheet of the screen (Sheet.tsx HoldsLayers).
const SidebarMemo = memo((props: SidebarProps) => <HoldsLayers.Provider value><SidebarView {...props} /></HoldsLayers.Provider>, sameSidebar)
// Where the list stood as the page before this one ended for a newer build (fresh.ts): its first list stands there again.
const LIST = 'list-place'
type StoodAt = { key: string; top: number; rows: Array<[string, number]> }
function stoodAt(): StoodAt | null {
  try {
    const kept = sessionStorage.getItem(LIST)
    sessionStorage.removeItem(LIST)
    return JSON.parse(kept ?? 'null') as StoodAt | null
  } catch { return null }
}
let stood = stoodAt()
// A filter replaces the list, unlike an incoming row. Start each result set at
// its first match and return to the original place when the search is cleared.
function useListSearch(scope: string) {
  const listRef = useRef<HTMLDivElement>(null)
  const [queries, change] = useState<Record<string, string>>({})
  const query = queries[scope] ?? ''
  const q = query.trim().toLowerCase()
  // The list node is reused across servers. Remember the search results and
  // the unfiltered list separately, only for this mounted sidebar.
  const [before] = useState(stood)
  useEffect(() => { stood = null }, [])
  const places = useRef(new Map<string, number>(before ? [[before.key, before.top]] : []))
  // A reconnect can remove or insert rows above the reader while the full
  // list is hidden. Remember visible destinations, not just a pixel offset.
  const anchors = useRef(new Map<string, Map<string, number>>(before ? [[before.key, new Map(before.rows)]] : []))
  const key = q ? `results:${scope}` : `list:${scope}`
  const rememberPlace = () => {
    const list = listRef.current
    if (!list || q) return
    places.current.set(key, list.scrollTop)
    const rows = new Map<string, number>()
    if (offTop(list)) {
      const view = list.getBoundingClientRect()
      for (const row of list.querySelectorAll<HTMLElement>('[data-nav]')) {
        const box = row.getBoundingClientRect()
        if (box.bottom <= view.top || !box.height) continue
        if (box.top >= view.bottom) break
        rows.set(row.dataset['nav']!, restTop(row) - view.top)
      }
    }
    anchors.current.set(key, rows)
  }
  useEffect(() => beforeMove(() => {
    rememberPlace()
    const top = places.current.get(key)
    if (!q && top !== undefined) sessionStorage.setItem(LIST, JSON.stringify({ key, top, rows: [...anchors.current.get(key) ?? []] } satisfies StoodAt))
  }), [key, q])
  const setQuery = (value: string) => {
    const next = value.trim().toLowerCase()
    if (next !== q) {
      rememberPlace()
      places.current.delete(`results:${scope}`)
    }
    change(old => ({ ...old, [scope]: value }))
  }
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    el.scrollTop = places.current.get(key) ?? 0
    const saved = anchors.current.get(key)
    if (saved?.size) {
      const top = el.getBoundingClientRect().top
      // Whole sections can disappear. Use all surviving visible destinations,
      // counting the nearest row for each destination only once.
      const offsets = new Map<string, number>()
      for (const row of el.querySelectorAll<HTMLElement>('[data-nav]')) {
        const id = row.dataset['nav']!, was = saved.get(id)
        if (was === undefined) continue
        const box = row.getBoundingClientRect()
        if (!box.height) continue
        const shift = restTop(row) - top - was
        if (Math.abs(shift) < Math.abs(offsets.get(id) ?? Infinity)) offsets.set(id, shift)
      }
      const shifts = [...offsets.values()].sort((a, b) => a - b)
      if (shifts.length) el.scrollTop += shifts[Math.floor(shifts.length / 2)]!
    }
    anchors.current.delete(key)
    const remember = () => places.current.set(key, el.scrollTop)
    return listen(el, 'scroll', remember, { passive: true })
  }, [key, q])
  const [composing, setComposing] = useState(false)
  useLayoutEffect(() => { setComposing(false) }, [scope])
  const composition = {
    onCompositionStart: () => setComposing(true),
    onCompositionEnd: () => setComposing(false),
    onBlur: () => setComposing(false),
  }
  return { listRef, query, setQuery, q, composing, composition, rememberPlace, stood: before?.key === key }
}

// A chat opened from somewhere else (a search, a link, a notice, another chat) has its row in the part of the list that is
// really in sight: its scroll padding is what the user panel covers (03-user-panel.css). The list moves the least it
// can, so a row he pressed here does not move it, and a server he comes back to stands where he left it.
// `stood`: the list stands where he left it, so the chat that was open then moves it no more.
function useOpenRowInSight(listRef: RefObject<HTMLDivElement | null>, scope: string, current: string | null, searching: boolean, stood: boolean) {
  const told = useRef(new Map<string, string>(stood && current ? [[scope, current]] : []))
  useLayoutEffect(() => {
    const list = listRef.current
    if (!current || told.current.get(scope) === current || !list?.clientHeight) return
    moveStep('laid')
    // A search's results are its own: the list comes back to its place after it.
    if (searching) return void told.current.set(scope, current)
    const rows = [...list.querySelectorAll<HTMLElement>(`[data-nav="${CSS.escape(current)}"]`)]
    if (!rows.length) return
    told.current.set(scope, current)
    const view = list.getBoundingClientRect(), style = getComputedStyle(list)
    const top = view.top + (parseFloat(style.scrollPaddingTop) || 0), bottom = view.bottom - (parseFloat(style.scrollPaddingBottom) || 0)
    // A favourite has a second row.
    if (rows.some((row) => { const at = restTop(row); return at >= top - 1 && at + row.offsetHeight <= bottom + 1 })) return
    const row = rows.at(-1)!
    scrollList(list, () => row.scrollIntoView({ block: 'nearest', behavior: 'instant' }), row)
  })
}

function Sidebar(props: Omit<SidebarProps, 'marks'>) {
  return <SidebarMemo {...props} marks={useMarks()} />
}

function SidebarView({ state, current, coming, open, onOpen: openLatest, ctx, guild, onGuild, onEntry, onThreads, onSwitch, railPick = null }: { state: HubState; /** Another once a row turned unread or read, or a thread came back. */ marks: number; current: string | null; /** Pressed, and shown as soon as its messages are here: its row alone is marked as the open one already. */ coming?: string; open: boolean; onOpen: (id: string) => void; ctx: MarkdownContext; guild: string; onGuild: (id: string) => void; onEntry: (id: string) => void; onThreads?: (channelId: string) => void; onSwitch: () => void; railPick?: string | null }) {
  const { seen } = store.data, { lasts } = store, marked = coming ?? current
  // A phone and an iPad follow Discord's iOS list where it differs from its desktop one: the name's
  // chevron leads on, Invite stands beside Search, and a category has no "+" and no picture.
  const desktop = useDesktop()
  // One open handler for the life of the sidebar, so memoised rows keep their props equal.
  const latestOpen = useRef(openLatest)
  latestOpen.current = openLatest
  const onOpen = useCallback((id: string) => latestOpen.current(id), [])
  const scope = railPick ? `extension:${railPick}` : guild
  const old = useStore((d) => d.keptAt !== undefined)
  useEffect(() => { if (!old && guild !== DM_GUILD) showsGuild(state, guild, true) }, [old, guild])
  const menuGrant = useGrant(guild)
  const columns = useColumns()
  const narrow = useMediaQuery(PHONE)
  const railFolded = !narrow && columns.rail.collapsed
  const sideFolded = !narrow && columns.side.collapsed
  const sidebar = useRef<HTMLElement>(null)
  const menuOwner = useRef<{ column: ColumnId; guild: string; category?: string; controller: AbortController } | null>(null)
  useLayoutEffect(() => {
    setSheet(null)
    return () => {
      menuOwner.current?.controller.abort()
      menuOwner.current = null
    }
  }, [scope, menuGrant, state.me.id])
  const searchState = useListSearch(desktop && scope === DM_GUILD ? 'desktop:dms' : scope)
  const { listRef, query, setQuery, q, composing, composition } = searchState
  useLayoutEffect(() => {
    if (selection.get().kind === 'threads') selection.clear()
  }, [scope])
  useOtherList(listRef, `${scope}:${q}`)
  useRowsGlide(listRef, `${scope}:${q}`)
  useOpenRowInSight(listRef, scope, current, Boolean(q), searchState.stood)
  drawn('sidebar')
  // Of a machine the list shows its name and whether it is up; its session counts change with every turn.
  const machines = useStore((d) => d.machines.map(m => ({ name: m.name, online: m.online, away: m.away, projects: liveFleet(d) && offersProjects(m) })), (a, b) => a.length === b.length && a.every((m, i) => m.name === b[i]!.name && m.away?.why === b[i]!.away?.why && m.projects === b[i]!.projects && m.online === b[i]!.online))
  const favourites = useStore((d) => d.favourites)
  const mentionCounts = useStore((d) => d.mentions)
  const held = useStore((d) => d.held)
  const [sheet, setSheet] = useState<(SheetSpec & { signal?: AbortSignal }) | null>(null)
  // Discord's Create Channel dialog, from the server menu.
  const [creating, setCreating] = useState<Creating | null>(null)
  const [many, setMany] = useState<Scope | null>(null)
  // New project on a machine, from its category's "+" (Rails from #general to projects).
  const [project, setProject] = useState<string | null>(null)
  const [mask, changeMask] = useThreadFilter(state.me.id,guild)
  const collapseKey = `collapsed:${navigationViewer(state)}`
  const filtering = mask !== ALL_MARKS
  const pins = usePinnedRows(favourites, scope, !q && !filtering)
  // A session changes with every message of its agent, and each row reads its own. The list is
  // drawn again for a change of state only while a filter sorts by it.
  const states = useStore((d) => (filtering ? placedThreads(d).of : NO_STATES), sameValues)
  const search = useRef<HTMLInputElement>(null)
  // If a filtered row disappears, typing on the body would continue the
  // open chat's draft. Only recover this list's focus, never a new owner's.
  const focusedMatch = useRef<Element | null>(null)
  const watchMatch = (target: EventTarget) => {
    focusedMatch.current = (q || filtering) && target instanceof Element ? target.closest('[data-nav]') : null
  }
  useLayoutEffect(() => { focusedMatch.current = null }, [scope, state.me.id])
  useLayoutEffect(() => {
    if (!focusedMatch.current || focusedMatch.current.isConnected) return
    focusedMatch.current = null
    if ((q || filtering) && document.activeElement === document.body) search.current?.focus({ preventScroll: true })
  })
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem(collapseKey) ?? '{}'))
  const [showOlder, setShowOlder] = useState<Record<string, boolean>>({})
  // The sticky heading folds from above; Hide older folds from below. Keep
  // the control the reader used in place, even when both rows become one.
  const folding = useRef<{ block: HTMLElement; centre?: number } | null>(null)
  useLayoutEffect(() => {
    const saved = folding.current, list = listRef.current
    folding.current = null
    if (!saved || !list?.contains(saved.block)) return
    const older = saved.block.querySelector<HTMLElement>('.channel.older')
    if (!older) return
    const view = list.getBoundingClientRect()
    const box = older.getBoundingClientRect()
    const delta = saved.centre !== undefined
      ? restTop(older) + box.height / 2 - view.top - saved.centre
      : Math.min(0, restTop(saved.block) - view.top - (parseFloat(getComputedStyle(list).paddingTop) || 0))
    if (Math.abs(delta) >= 1) scrollList(list, () => { list.scrollTop += delta })
    older.focus({ preventScroll: true })
  }, [showOlder])
  // Search and status filters reveal matches even under a folded heading.
  // Folding those results must not change the saved, unfiltered layout.
  const filterKey = q || filtering ? JSON.stringify([guild, q, mask]) : ''
  const [temporary, setTemporary] = useState<{ key: string; folds: Record<string, boolean> }>()
  const folds = filterKey ? (temporary?.key === filterKey ? temporary.folds : {}) : collapsed
  useEffect(() => setTemporary(undefined), [filterKey])
  const fold = (patch: Record<string, boolean>) => {
    if (filterKey) return setTemporary({ key: filterKey, folds: { ...folds, ...patch } })
    const next = { ...collapsed, ...patch }
    setCollapsed(next)
    localStorage.setItem(collapseKey, JSON.stringify(next))
  }
  const toggle = (id: string) => fold({ [id]: !folds[id] })
  // A title is worked out once per thread object: a message anywhere redraws the sidebar,
  // and most of its rows have not changed.
  const titles = useMemo(() => new WeakMap<Channel, string>(), [ctx])
  const title = (c: Channel) => {
    let t = titles.get(c)
    if (t === undefined) titles.set(c, (t = plain(c.name ?? '', ctx.userName, ctx.channelName) || 'untitled'))
    return t
  }
  // Discord greys a muted row and gives it no unread mark; its mentions still count.
  const muted = (c: Channel) => effective(state, c).mutedUntil !== null
  // The open channel's own row shows nothing new, unless it was marked unread by hand.
  const unread = (c: Channel) => (THREAD_TYPES.has(c.type) || c.id !== current || c.id in held) && snowflakeGt(lasts[c.id], seen[c.id]) && !muted(c)
  // Hide Muted Channels, as Discord's: a muted channel or thread leaves the list unless it is open or
  // mentions you. A thread you left leaves it the same way.
  const hideMuted = Boolean(state.notifications?.hide_muted?.includes(guild))
  const left = useMemo(() => new Set(state.left_threads), [state.left_threads])
  const kept = (c: Channel) => c.id === current || (mentionCounts[c.id] ?? 0) > 0 || (!left.has(c.id) && (!hideMuted || !muted(c)))
  const passes = (t:Channel) => !filtering || Boolean(mask & markBit(states[t.id],unread(t)))
  const checking = useStore(d => d.pendingAccess?.has('*') || d.pendingAccess?.has(guild))
  const guilds = store.guilds()
  // A replacement menu can occupy the same point and have the same title.
  // The original server and column own even an action still waiting for Back.
  useLayoutEffect(() => {
    const owner = menuOwner.current
    if (!owner) return
    const folded = owner.column === 'rail' ? railFolded : sideFolded
    const replaced = sheet && sheet.signal !== owner.controller.signal
    const present = owner.category ? state.channels.some(c => c.id === owner.category && c.type === 4) : guilds.some(g => g.id === owner.guild) || store.serverItems().some(item => isFolder(item) && item.id === owner.guild)
    if (!folded && !replaced && present) return
    menuOwner.current = null
    owner.controller.abort()
    if (folded && sheet && !replaced) {
      const next = !sideFolded ? '.side-title' : !railFolded ? '.rail-item.active' : '.user-panel-me'
      sidebar.current?.querySelector<HTMLElement>(next)?.focus({ preventScroll: true })
    }
  }, [railFolded, sideFolded, guilds, state.channels, sheet])
  const openMenu = (gid: string, column: ColumnId, build: (show: (spec: SheetSpec) => void) => SheetSpec, category?: string) => {
    const pending = store.data.pendingAccess
    if (pending?.has('*') || pending?.has(gid)) return
    if (column === 'rail' ? railFolded : sideFolded) return
    // A quick reopen on the very same target keeps the chosen write, but an
    // old child menu must never reopen over the new one.
    const previous = menuOwner.current
    const same = previous?.guild === gid && previous.column === column && previous.category === category
    if (!same) previous?.controller.abort()
    const controller = same ? previous.controller : new AbortController()
    const owner = menuOwner.current = { column, guild: gid, category, controller }
    const show = (spec: SheetSpec) => {
      if (menuOwner.current === owner && !controller.signal.aborted) setSheet({ of: category ?? gid, ...spec, signal: controller.signal })
    }
    show(build(show))
    return controller.signal
  }
  // The server name's own menu, while it is open: its pill held and its chevron turned, as Discord's.
  const [titleMenu, setTitleMenu] = useState<AbortSignal | null>(null)
  const titleOpen = titleMenu !== null && sheet?.signal === titleMenu
  // A rail entry's own column in the channel list's place, while it is picked.
  const column = railPick ? extensions.find((e) => e.id === railPick) : undefined
  const inGuild = (c: Channel) => (c.guild_id ?? state.guild.id) === guild
  const guildName = guilds.find((g) => g.id === guild)?.name ?? state.guild.name
  const channels = useArranged(state.channels)
  const categories = channels.filter((c) => c.type === 4 && inGuild(c)).sort(byChannelOrder)
  // Kimaki can make its own voice channel before an import brings Discord's of the same
  // name: one row for the two, unless the later one is open or has people in it.
  const inCall = new Set((state.voice_states ?? []).map((v) => v.channel_id))
  // A frame (guests/frames.ts) stands in the list as a heading of its threads.
  const frames = framesOf(state).filter((c) => c.guild_id === guild).map((c, i): Channel => ({ ...c, position: i, parent_id: null }))
  const text = [...channels, ...frames]
    .filter((c) => (c.type === 0 || c.type === 2 || c.type === 5 || c.type === 15) && inGuild(c))
    .sort(byChannelOrder)
    .filter((c, i, all) => c.type !== 2 || c.id === current || inCall.has(c.id) || !all.slice(0, i).some((o) => o.type === 2 && o.name === c.name && o.parent_id === c.parent_id))
  const hits = q && !checking ? new Set(narrowed([...text, ...state.threads.filter(inGuild)], q, (c) => titled(c, title(c))).map((c) => c.id)) : null
  const hit = (c: Channel) => !q || Boolean(hits?.has(c.id))
  const groups: Array<{ category: Channel | null; channels: Channel[] }> = [
    { category: null, channels: text.filter((c) => !c.parent_id || !categories.some((cat) => cat.id === c.parent_id)) },
    ...categories.map((category) => ({ category, channels: text.filter((c) => c.parent_id === category.id) })),
  ]
  const [clock, tick] = useState(0)
  // The threads whose agent works or waits for him, as one string so the list redraws only when
  // that set changes, not for every step of a run.
  const activeIds = useStore((d) => placedThreads(d).listed)
  // Under a channel, as Discord: the threads that are recent (read or not), active or unread (or
  // mention him), and the open one. The rest are behind "N older".
  const listedNow = useMemo(() => {
    const working = new Set(activeIds.split(' '))
    return indexThreads(state.threads, lasts, hubNow(), (t) => working.has(t.id) || unread(t) || (mentionCounts[t.id] ?? 0) > 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unread() reads these, and a recent thread's end (the clock)
  }, [state, activeIds, lasts, seen, held, mentionCounts, clock])
  // While the pointer rests on the channel list, or keyboard focus is in it, its threads stay as they
  // are: one gone quiet and read, or one he opened and then left for another, does not pull the rows
  // up under the pointer, and a new one or one turning active or unread does not push them down. Only
  // the thread he opens joins, as he asked for it. Names, marks and counts change in place; the rest
  // lands when the pointer leaves. The hold keeps a list drawn with the sessions' states: until the
  // hub's sessions have been read once no thread is known to be active, and holding that first list
  // would keep the active ones out for as long as the pointer stayed.
  const sessionsRead = useStore((d) => d.sessionsRead)
  const [holding, setHolding] = useState(false)
  // The threads he opened while it held are kept apart from those listed for themselves: an unfolded
  // channel's "Hide older" row stands for the latter, so which thread he opens adds or removes no row.
  const hold = useRef<{ ids: Set<string>; visible: Set<string>; opened: Set<string>; closed: Set<string> } | null>(null)
  // A closed thread leaves the list, as on Discord: a search finds it, and the channel's Threads has it. It is
  // listed while he has it open, pinned it, or something in it waits for him.
  const waits = (t: Channel) => unread(t) || (mentionCounts[t.id] ?? 0) > 0
  // A hub has thousands of closed ones, and each press on a chat draws this list: they are gone through when something in them can
  // have changed, as `listedNow` is.
  const closedWait = useMemo(() => new Set(state.threads.filter((t) => t.thread_metadata?.archived && waits(t)).map((t) => t.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
    [state, lasts, seen, held, mentionCounts, clock])
  const closedListed = (t: Channel) => t.id === current || pins.rank.has(t.id) || closedWait.has(t.id)
  // One he just closed has a place kept while the hub has not answered: refused, it comes back to it.
  if (!holding || !sessionsRead) hold.current = null
  else hold.current ??= { ids: new Set(state.threads.map((t) => t.id)), visible: new Set([...listedNow.visible, ...store.closing()]), opened: new Set(),
    closed: new Set(state.threads.filter((t) => t.thread_metadata?.archived && closedListed(t)).map((t) => t.id)) }
  if (hold.current && current) hold.current.opened.add(current)
  const threadList = useMemo(() => {
    const kept = hold.current
    if (!kept) return { ...listedNow, opened: new Set<string>(), closed: new Set<string>() }
    const byParent = new Map<string, Channel[]>()
    for (const [parent, list] of listedNow.byParent) byParent.set(parent, list.filter((t) => kept.ids.has(t.id) || t.id === current))
    return { byParent, visible: kept.visible, opened: kept.opened, closed: kept.closed, nextExpiry: listedNow.nextExpiry }
  }, [listedNow, holding, sessionsRead, current])
  const threadsOf = useSteady((id: string) => threadList.byParent.get(id) ?? [])
  const holdHandlers = {
    // The ground under and between the rows, as Discord's: a short menu of the server's own.
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      if (!desktop || e.defaultPrevented || (e.target as Element).closest('button, a, input')) return
      e.preventDefault()
      openMenu(guild, 'side', show => serverMenu(guild, { x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect(), show, 'list'))
    },
    onFocusCapture: (e: React.FocusEvent) => watchMatch(e.target),
    onBlurCapture: (e: React.FocusEvent) => { if (e.relatedTarget) focusedMatch.current = null },
    // WebKit can blur the input on press without focusing the button.
    onMouseDownCapture: (e: React.MouseEvent) => {
      if (e.button === 0 && document.activeElement === search.current) watchMatch(e.target)
    },
    onMouseUpCapture: () => { if (document.activeElement !== focusedMatch.current) focusedMatch.current = null },
    onPointerEnter: (e: React.PointerEvent) => e.pointerType === 'mouse' && setHolding(true),
    onPointerLeave: (e: React.PointerEvent) => e.pointerType === 'mouse' && !(document.activeElement && e.currentTarget.contains(document.activeElement) && ringed(document.activeElement)) && setHolding(false),
    // Keyboard focus walking the rows holds them too; a row focused by its click does not.
    onFocus: (e: React.FocusEvent) => ringed(e.target) && setHolding(true),
    onBlur: (e: React.FocusEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && !e.currentTarget.matches(':hover') && setHolding(false),
  }
  // The list redraws when the soonest of the recent threads stops being recent. Under a resting pointer the
  // hold above keeps the rows until it leaves.
  const nextChange = listedNow.nextExpiry
  useEffect(() => {
    if (!Number.isFinite(nextChange)) return
    const timer = window.setTimeout(() => tick((n) => n + 1), Math.max(1, Math.min(2_147_483_647, nextChange - hubNow())))
    return () => window.clearTimeout(timer)
  }, [nextChange, clock])
  // A machine that's down dims its category; the reason lives in the status light.
  const machineNameOf = (category: Channel) => machineNamed(state, category.name ?? '') ?? categoryMachine(category.name ?? '', machines.map((x) => x.name))
  const machineOf = (category: Channel) => {
    const machine = machineNameOf(category)?.toLowerCase()
    return machines.find((x) => x.name.toLowerCase() === machine)
  }
  // The state names it before anything is known of what the machine does.
  const categoryIcon = (category: Channel) => machineIcon(state.machine_icons, machineNameOf(category) ?? category.name?.replace(/^kimaki\s+/i, ''), 'guild_icon')
  // A text channel with active threads previews them on hover, newest activity first.
  const active = (channel: Channel, threads: Channel[], node: ReactNode) => {
    const live = (t: Channel) => !t.thread_metadata?.archived
    if ((channel.type !== 0 && channel.type !== 5) || !threads.some(live)) return node
    const recent = () => threads.filter(live).sort((a, b) => (snowflakeGt(lasts[b.id] ?? b.id, lasts[a.id] ?? a.id) ? 1 : -1))
    return (
      <OlderThreads title="More Active Threads" limit={3} threads={recent} lasts={lasts} onOpen={onOpen} onSeeAll={onThreads ? () => onThreads(channel.id) : undefined}>
        {node}
      </OlderThreads>
    )
  }
  const row = (thread: Channel, pin?: Pin) => (
    <Fragment key={thread.id}>
      <ThreadRow thread={thread} title={title(thread)} current={thread.id === marked} unread={unread(thread)} muted={muted(thread)} pin={pin} mentions={thread.id === current && !(thread.id in held) ? 0 : (mentionCounts[thread.id] ?? 0)} onOpen={onOpen} onSheet={setSheet} />
      {thread.id === current && !q && <LinkedRows mask={mask} unread={unread} threadId={thread.id} title={title} onOpen={onOpen} />}
    </Fragment>
  )
  // Count the rows we actually offer. A thread in the snapshot may have been
  // left, muted or held out of the list while the pointer rests on it.
  let hasResults = false

  // Drag to reorder, as Discord, for people who can manage channels, with a mouse; not on phones.
  const mouse = useMediaQuery(DESKTOP)
  const arrange = mouse && !q && !filtering && can(P.MANAGE_CHANNELS, null, guild)
  const [drag, setDrag] = useState<{ id: string; category: boolean } | null>(null)
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null)
  const ended = () => (setDrag(null), setDrop(null))
  useLayoutEffect(() => { ended() }, [scope, arrange, menuGrant])
  // Deleted under the pointer: a row that is gone says nothing as it is let go, and its line stayed in the list.
  const lost = drag && !byId(state.channels, drag.id)
  useLayoutEffect(() => { if (lost) ended() }, [lost])
  // One for each channel's object: a row that did not change keeps its own.
  const sources = useMemo(() => new WeakMap<Channel, React.HTMLAttributes<HTMLElement>>(), [])
  const source = (c: Channel) => {
    if (!arrange || !can(P.MANAGE_CHANNELS, c)) return undefined
    let made = sources.get(c)
    if (!made) sources.set(c, made = {
      draggable: true,
      onDragStart: (e) => {
        e.stopPropagation()
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('application/x-vocorum-channel', c.id)
        setDrag({ id: c.id, category: c.type === 4 })
      },
      onDragEnd: ended,
    })
    return made
  }
  const takesDrop = (id: string) => {
    const to = channels.find((c) => c.id === id)
    if (!to || !drag) return false
    if (drag.category) return canArrange(categories)
    const parent = to.type === 4 ? to : categories.find((k) => k.id === to.parent_id)
    return (!parent || can(P.MANAGE_CHANNELS, parent)) && canArrange(channels.filter((c) => inGuild(c) && c.type !== 4 && parentOf(c) === (parent?.id ?? null)))
  }
  const over = (e: React.DragEvent<HTMLElement>, id: string, box: Element, into = false) => {
    if (!takesDrop(id)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    const r = box.getBoundingClientRect()
    const after = into || e.clientY > r.top + r.height / 2
    if (drop?.id !== id || drop.after !== after) setDrop({ id, after })
  }
  const parentOf = (c: Channel) => (c.parent_id && categories.some((k) => k.id === c.parent_id) ? c.parent_id : null)
  const place = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const moving = drag, target = drop && channels.find((c) => c.id === drop.id)
    const dragged = moving && state.channels.find((c) => c.id === moving.id)
    ended()
    if (!arrange || !moving || !drop || !target || !dragged || target.id === dragged.id || !inGuild(target) || !inGuild(dragged)) return
    dropChannel(dragged, guild, target, drop.after)
  }
  const line = (id: string) => (drop?.id === id ? (drop.after ? ' drop-after' : ' drop-before') : '')
  // Picked threads that left the hub leave the selection.
  useEffect(() => selection.keep((id) => Boolean(byId(state.threads, id))), [state.threads])

  // A server's menu: from the list's title, and from its icon in the rail (a right click; on a
  // phone "More Options" of what a long press on the icon shows). Settings are the open server's,
  // so for another server it is opened first.
  const serverMenu = (gid: string, at: SheetAt, r: DOMRect, show: (spec: SheetSpec) => void, from: 'title' | 'icon' | 'list' = 'title'): SheetSpec => {
    const within = (c: Channel) => (c.guild_id ?? state.guild.id) === gid
    const ids = [...state.channels, ...state.threads].filter(within).map((c) => c.id)
    const cats = state.channels.filter((c) => c.type === 4 && within(c))
    const muted = Boolean(state.notifications?.hide_muted?.includes(gid))
    const server = { id: gid, type: -1 } as Channel
    const notifications = () => bellSheet(state, server, { x: r.left + 8, y: r.bottom + 8 }, show)
    const there = (run: () => void) => { if (gid !== guild) onGuild(gid); else showsGuild(state, gid); run() }
    const invite: SheetAction[] = canInvite(gid) ? [{ label: W.inviteToServer, icon: 'invite', leads: true, run: () => there(() => sessionActions.settings?.('invite')) }] : []
    const settings: SheetAction[] = can(P.MANAGE_GUILD, null, gid) || can(P.MANAGE_CHANNELS, null, gid) || can(P.MANAGE_ROLES, null, gid) ? [{ label: W.serverSettings, icon: 'gear', leads: true, run: () => there(() => sessionActions.settings?.('server')) }] : []
    // As Discord's server menu, for people who can manage channels.
    const create: SheetAction[] = can(P.MANAGE_CHANNELS, null, gid) ? [{ label: W.createChannel, icon: 'plus', leads: true, run: () => setCreating({ guildId: gid, category: false }) }, { label: W.createCategory, icon: 'menu', leads: true, run: () => setCreating({ guildId: gid, category: true }) }] : []
    const alerts: SheetAction = { label: W.notificationSettings, icon: 'bell', run: () => show(notifications()), more: notifications }
    const privacy: SheetAction[] = isGuest(state) ? [] : [{ label: W.privacySettings, icon: 'privacy', leads: true, run: () => there(() => sessionActions.settings?.('server-privacy')) }]
    const read: SheetAction = readItem(() => store.readAll(ids))
    const many: SheetAction[] = canManageMany() && state.threads.some((t) => (t.guild_id ?? state.guild.id) === gid) ? [{ label: MANY, icon: 'thread', leads: true, run: () => setMany({ guildId: gid }) }] : []
    const collapse: SheetAction[] = cats.length ? [{ label: W.collapseAllCategories, icon: 'down', run: () => fold(Object.fromEntries(cats.map((c) => [c.id, true]))) }] : []
    const copyId = idItems({ label: W.copyServerId, icon: 'copyId' as const, run: () => void copyText(gid) })
    const it = guilds.find((x) => x.id === gid)
    const leave: SheetAction[] = !isGuest(state) && it?.owner_id && it.owner_id !== state.me.id ? [{ label: W.leaveServer, icon: 'signout', red: true, leads: true, run: () => setLeaving(it) }] : []
    const hide: SheetAction = { label: W.hideMutedChannels, icon: 'eyeOff', check: true, checked: muted, run: () => void store.setHideMuted(gid, !muted).catch(store.failed) }
    return {
      at,
      plain: true,
      title: it?.name ?? state.guild.name,
      // Discord has the two in orders of their own: its icon's begins with what one does to a server from outside.
      groups: from === 'list' ? [[hide], create, invite] : from === 'icon'
        ? [[read], invite, [serverMuteAction(state, gid, at, show), alerts, hide], [...settings, ...privacy], [...create, ...many, ...collapse], leave, copyId]
        : [[...invite, ...settings, ...create], [alerts, ...privacy, read, ...many], ...(byFinger() ? [[...collapse, hide, ...copyId]] : [[...collapse, ...copyId], [hide]]), leave],
    }
  }
  // A long press on a server's icon (phone or tablet): its name over Mark As Read,
  // Notifications and More Options, beside the icon. A right click: the server's menu.
  const pressServer = (gid: string, el: HTMLElement, at: { x: number; y: number }) => {
    const r = el.getBoundingClientRect()
    // Leave the rail exposed so a second right click can pick another server.
    if (desktop) return openMenu(gid, 'rail', show => serverMenu(gid, { x: r.right + 4, y: at.y }, r, show, 'icon'))
    const icon = beside(el.querySelector('.rail-guild') ?? el, 'right')
    const ids = [...state.channels, ...state.threads].filter((c) => (c.guild_id ?? state.guild.id) === gid).map((c) => c.id)
    openMenu(gid, 'rail', show => ({
      at: icon,
      popover: true,
      title: guilds.find((x) => x.id === gid)?.name ?? state.guild.name,
      groups: [[
        readItem(() => store.readAll(ids)),
        { label: 'Notifications', icon: 'bell', run: () => show(bellSheet(state, { id: gid, type: -1 } as Channel, icon, show)) },
        { label: 'More Options', icon: 'gear', run: () => show(serverMenu(gid, at, r, show)) },
      ]],
    }))
  }
  // A server folder's menu, as Discord's.
  const [folderSettings, setFolderSettings] = useState<ServerFolder | null>(null)
  const [adding, setAdding] = useState(false)
  const [leaving, setLeaving] = useState<Guild | null>(null)
  const pressFolder = (folder: ServerFolder, el: HTMLElement, at: { x: number; y: number }) => {
    const ids = [...state.channels, ...state.threads].filter((c) => folder.servers.includes(c.guild_id ?? state.guild.id)).map((c) => c.id)
    openMenu(folder.id, 'rail', () => ({
      ...(desktop ? { at: { x: el.getBoundingClientRect().right + 4, y: at.y }, plain: true } : { at: beside(el.querySelector('.rail-guild') ?? el, 'right'), popover: true }),
      title: folder.name ?? 'Server Folder',
      groups: [[
        readItem(() => store.readAll(ids), W.markFolderAsRead),
        { label: W.folderSettings, icon: 'gear', leads: true, run: () => setFolderSettings(folder) },
        ...(openFolders().length ? [{ label: W.closeAllFolders, icon: 'folder' as const, run: closeFolders }] : []),
      ]],
    }))
  }
  // The rail stands still while he goes from chat to chat: it is given nothing that is new at each draw.
  const railOpen = current === 'inbox' || railPick ? null : guild
  const toGuild = useSteady(onGuild), toEntry = useSteady(onEntry), serverPress = useSteady(pressServer), folderPress = useSteady(pressFolder)
  const dropMenu = useCallback(() => setSheet(null), []), addServer = useCallback(() => setAdding(true), [])
  const hasDms = Boolean(state.private_channels)
  const aboveServers = useMemo(() => <>
    <HubRail />
    {hasDms && <DmRail current={railOpen} onGuild={toGuild} />}
    <GlobalRail railPick={railPick} onEntry={toEntry} />
  </>, [hasDms, railOpen, railPick])

  return (
    <nav ref={sidebar} className={`sidebar${open ? ' open' : ''}${guilds.length ? ' with-rail' : ''}`} aria-label="Channels">
      {guilds.length > 0 && (
        // A rail entry above the line is open: no server shows as the open one.
        <ServerRail current={guild} open={railOpen} onGuild={toGuild} onPress={serverPress} onFolder={folderPress} onLift={dropMenu} onAdd={state.features?.includes('make-server') ? addServer : appCan('two-hubs') ? newHub : undefined} adds={state.features?.includes('make-server') ? undefined : ADD_HUB}>
          {aboveServers}
        </ServerRail>
      )}
      {guilds.length > 0 && <ColumnHandle id="rail" label="Server list" />}
      <div className="side-main" inert={sideFolded}>
      {column?.rail?.Column ? (
        <column.rail.Column current={current} onOpen={onOpen} />
      ) : guild === DM_GUILD ? (
        <DmList state={state} current={current} marked={marked} onOpen={onOpen} onSwitch={onSwitch} searchState={searchState} shown={open || !isPhone()} />
      ) : (
      <>
          <div className="side-head" onClick={(e) => {
            // Empty space beside the server name is also a way back to the top on touch.
            const el = listRef.current
            if (!desktop && e.target === e.currentTarget && el) scrollList(el, () => el.scrollTo({ top: 0, behavior: motion() }))
          }}>
            <button
              className="side-title"
          aria-haspopup="menu"
          aria-expanded={titleOpen}
          disabled={checking}
          aria-busy={checking}
          title={checking ? 'Checking server access…' : undefined}
          onContextMenu={(e) => {
            if (!desktop) return
            e.preventDefault()
            setTitleMenu(openMenu(guild, 'side', show => serverMenu(guild, { x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect(), show)) ?? null)
          }}
          onClick={(e) => setTitleMenu(openMenu(guild, 'side', show => serverMenu(guild, below(e.currentTarget.querySelector('.side-title-pill') ?? e.currentTarget, 'start'), e.currentTarget.getBoundingClientRect(), show)) ?? null)}
        >
          <span className="side-title-pill">
            {guild === state.admin_guild_id && <Icon name="shield" size={16} className="admin-mark" />}
            <span dir="auto">{guildName}</span>
            {/* Discord's iOS chevron leads on; a computer's opens a menu under the name. */}
            <Icon name={desktop ? 'down' : 'chevron'} size={desktop ? 16 : 13} />
          </span>
        </button>
        {guild === state.admin_guild_id && (
          <p className="admin-note">
            <Icon name="shield" size={14} />
            Only you and your admin agent.
          </p>
        )}
        <div className="thread-search-tools"><label className="search">
          <Icon name="search" size={18} />
          <input dir="auto" {...FINDS} ref={search} {...composition} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => !e.nativeEvent.isComposing && e.key === 'Escape' && setQuery('')} placeholder="Search" aria-label="Search sessions" />
          {query && (
            <button className="icon-button" onClick={(e) => {
              // The clear button disappears. Keep keyboard navigation in the field.
              if (e.detail === 0) search.current?.focus({ preventScroll: true })
              setQuery('')
            }} aria-label="Clear search">
              <Icon name="close" />
            </button>
          )}
        </label>
          {/* Beside Search, as Discord's iOS list has it: Invite, for who may invite. */}
          {!desktop && canInvite(guild) && (
            <button className="icon-button side-tool field-box" onClick={() => sessionActions.settings?.('invite')} aria-label="Invite people" title="Invite people">
              <Icon name="invite" full />
            </button>
          )}
          {/* The thread filter, ours, takes the place Discord gives Events: there it is a square like Invite. */}
          {!isGuest(state) && <span className={desktop ? 'side-filter' : 'side-filter side-tool field-box'}><ThreadFilter key={guild} mask={mask} change={changeMask}/></span>}</div>
      </div>
      {/* Each goes with the list that called it: over the next server's it would take a press meant for a row. */}
      <ListPills key={`top-${guild}`} list={listRef} edge="top" />
      <div className="channel-list" ref={listRef} {...holdHandlers}>
        {!q && extensions.map((e) => e.SidebarRow && <e.SidebarRow key={e.id} active={current === `x:${e.id}`} onOpen={() => onOpen(`x:${e.id}`)} />)}
        {!q && extensions.map(e => e.BeforeChannels && <e.BeforeChannels key={e.id} current={current} onOpen={onOpen} />)}
        {groups.map(({ category, channels }) => {
          if (channels.length === 0 && !category) return null
          const hidden = Boolean(category && folds[category.id])
          let anyKept = false
          let foldedMatch = false
          const ordered = pins.first(channels)
          const channelPin = pins.forList(hidden ? [] : ordered.filter(kept))
          const rows = ordered.flatMap((channel) => {
            const threads = threadList.byParent.get(channel.id) ?? []
            const open = (t: Channel) => !t.thread_metadata?.archived || Boolean(q) || closedListed(t) || threadList.opened.has(t.id) || threadList.closed.has(t.id)
            const matching = threads.filter(t=>open(t)&&hit(t)&&passes(t)&&kept(t))
            anyKept ||= kept(channel) || matching.length > 0
            if (filtering && !matching.length) return []
            if (q && !hit(channel) && matching.length === 0) return []
            if (hidden && (kept(channel) || matching.length)) foldedMatch = true
            const shown = (t: Channel) => inList(t, threadList.visible, pins.rank, waits) || (filtering && markBit(states[t.id],unread(t)) !== 16)
            const listed = (t: Channel) => t.id === current || threadList.opened.has(t.id) || threadList.closed.has(t.id) || shown(t)
            const live = q ? matching : matching.filter(listed)
            const older = q ? [] : matching.filter((t) => !listed(t))
            // Unfolded, "Hide older" stays while any thread would hide without the open one counted.
            const foldable = q ? [] : matching.filter((t) => !shown(t))
            const needsRow = (c: Channel) => c.id === current || unread(c) || (mentionCounts[c.id] ?? 0) > 0
            const visible = pins.first(hidden ? matching.filter(needsRow) : showOlder[channel.id] ? matching : live)
            const threadPin = pins.forList(visible)
            if (hidden && !needsRow(channel) && visible.length === 0) return []
            if (!kept(channel) && visible.length === 0) return []
            const unfolded = !hidden && foldable.length > 0 && showOlder[channel.id]
            const heading = frames.includes(channel) ? <FrameRow name={channel.name ?? ''} /> : active(channel, threads, <ProjectRow channel={channel} current={channel.id === marked} unread={unread(channel)} muted={muted(channel)} manage={can(P.MANAGE_CHANNELS, channel)} invite={canInvite(channel.guild_id)} finger={byFinger()} threadsOf={threadsOf} mentions={channel.id === marked && !(channel.id in held) ? 0 : (mentionCounts[channel.id] ?? 0)} pin={channelPin(channel.id)} drag={source(channel)} onOpen={onOpen} onSheet={setSheet} onCreate={setCreating} onMany={setMany} />)
            const fold = (e: React.MouseEvent) => {
              const button = e.currentTarget, list = listRef.current
              const block = button.closest<HTMLElement>('[data-unfolded]')
              if (block && list) {
                const view = list.getBoundingClientRect(), box = button.getBoundingClientRect()
                const below = button.classList.contains('older') && block.getBoundingClientRect().top < view.top
                folding.current = { block, centre: below ? box.top + box.height / 2 - view.top : undefined }
              }
              setShowOlder(s => ({ ...s, [channel.id]: false }))
            }
            return [
              <div key={channel.id} data-unfolded={unfolded || undefined} data-older-only={!hidden && !visible.length && older.length > 0 && !unfolded || undefined}
                className={drag && !drag.category ? `drop-target${line(channel.id)}` : undefined} onDragOver={drag && !drag.category ? (e) => over(e, channel.id, e.currentTarget.firstElementChild!) : undefined} onDrop={drag ? place : undefined}>
                {unfolded ? <div className="unfolded-head">
                  {heading}
                  <button className="row-fold" aria-label={`Show less in #${channel.name}`} onClick={fold}>
                    Show less <Icon name="down" size={14} />
                  </button>
                </div> : heading}
                {channel.type === 2 && <VoicePeople state={state} channel={channel} />}
                {(visible.length > 0 || (!hidden && older.length > 0)) && (
                  <Tree>
                    {visible.map(t => row(t, threadPin(t.id)))}
                    {/* Folded: "N older" with its hover preview. Unfolded: the threads, then
                        "Hide older" under them (no preview: they are all in view). */}
                    {!hidden && older.length > 0 && !showOlder[channel.id] && (
                      <OlderThreads threads={() => older} lasts={lasts} onOpen={onOpen} onSeeAll={onThreads ? () => onThreads(channel.id) : undefined}>
                        <OlderRow threads={older} where={channel.name ?? undefined} unread={unread} mentions={older.reduce((n, t) => n + (mentionCounts[t.id] ?? 0), 0)} onClick={() => setShowOlder({ ...showOlder, [channel.id]: true })} />
                      </OlderThreads>
                    )}
                    {unfolded && (
                      <button className="channel older" onClick={fold}>
                        {rowReach}
                        <span className="channel-name">Hide older</span>
                      </button>
                    )}
                  </Tree>
                )}
              </div>,
            ]
          })
          if (q || filtering ? !rows.length && !foldedMatch : channels.length > 0 && !anyKept) return null
          if (rows.length || foldedMatch) hasResults = true
          return (
            <div
              key={category?.id ?? 'root'}
              className={`category${category && drag?.category ? ` drop-target${line(category.id)}` : ''}`}
              onDragOver={category && drag?.category ? (e) => over(e, category.id, e.currentTarget.querySelector('.category-name')!) : undefined}
              onDrop={drag ? place : undefined}
            >
              {/* A heading for VoiceOver's rotor; it takes no box of its own (display: contents). */}
              {category && (
                <h3 className="category-head">
                <PressButton
                  onPress={(at) =>
                    openMenu(guild, 'side', show => ({
                      at,
                      title: category.name ?? '',
                      groups: [
                        [readItem(() => store.readAll(channels.flatMap((c) => [c.id, ...(threadList.byParent.get(c.id) ?? []).map((t) => t.id)])))],
                        ...(can(P.MANAGE_CHANNELS, category) ? [[
                          ...(canMakeChannel(guild, category) ? [{ label: W.createChannel, icon: 'plus' as const, leads: true, run: () => setCreating({ guildId: guild, category: false, parent: category }) }] : []),
                          { label: W.editCategory, icon: 'gear' as const, leads: true, run: () => sessionActions.channelSettings?.(category.id) },
                        ]] : []),
                        [
                          { label: hidden ? W.expandCategory : W.collapseCategory, icon: 'down', run: () => toggle(category.id) },
                          { label: W.collapseAllCategories, icon: 'down', run: () => fold(Object.fromEntries(categories.map((c) => [c.id, true]))) },
                        ],
                        shareAction('category', category),
                        alertActions(state, category, at, show),
                        can(P.MANAGE_CHANNELS, category) ? [{ label: W.deleteCategory, icon: 'trash' as const, red: true, leads: true, run: () => sessionActions.channelSettings?.(category.id, 'delete') }] : [],
                        idItems({ label: W.copyCategoryId, icon: 'copyId' as const, run: () => void copyText(category.id) }),
                      ],
                    }), category.id)
                  }
                  className={`category-name${hidden ? ' collapsed' : ''}${machineOf(category)?.online === false ? ' down' : ''}${drag && !drag.category ? line(category.id) : ''}`}
                  onClick={() => toggle(category.id)}
                  aria-expanded={!hidden}
                  title={machineOf(category)?.online === false ? `${inSentence(category.name)}: ${awayState(machineOf(category)).toLowerCase()}` : undefined}
                  onDragOver={drag && !drag.category ? (e) => over(e, category.id, e.currentTarget, true) : undefined}
                  {...source(category)}
                >
                  <Icon name="down" size={14} />
                  {desktop && categoryIcon(category) && <MarkIcon className="category-icon" src={categoryIcon(category)} />}
                  <bdi>{category.name}</bdi>
                </PressButton>
                </h3>
              )}
              {/* Discord's "+" on a category: a new channel in it, for who may manage its channels. A
                  phone's and an iPad's list has none, as Discord's there: it is in the category's own
                  menu (a long press) and in the server's. */}
              {/* On a hub from before Create Channel made the agent too, a machine's "+" is a new project there. */}
              {category && !drag && desktop && state.hub_owner === true && machineOf(category)?.projects && !plansAgents(state, store.data.machines.find((m) => m.name === machineOf(category)!.name), guild) ? (
                <button className="icon-button category-add" onClick={() => setProject(machineOf(category)!.name)} aria-label={`New project on ${machineOf(category)!.name}`} title="New project">
                  <Icon name="plus" />
                </button>
              ) : category && !drag && desktop && canMakeChannel(guild, category) && (
                <button className="icon-button category-add" onClick={() => setCreating({ guildId: guild, category: false, parent: category })} aria-label="Create Channel" title="Create Channel">
                  <Icon name="plus" />
                </button>
              )}
              {rows}
            </div>
          )
        })}
        {!hasResults && !composing && (filtering ? (
          <div className="mark-empty" role="status">
            No matching threads. <button onClick={() => changeMask(ALL_MARKS)}>Show all statuses</button>
          </div>
        ) : q ? (
          <div role="status"><Empty icon="search" title="No matching channels or threads">{!isGuest(state) && <button className="link-button" onClick={() => sessionActions.search?.(undefined, q)}>Search messages</button>}</Empty></div>
        ) : null)}
      </div>
        <ListPills key={`bottom-${guild}`} list={listRef} edge="bottom" />
        <BulkBar kind="threads" onSheet={setSheet} />
      </>
      )}
      </div>
      <div className="list-ground" aria-hidden="true"><i /></div>
      <ShellMark place="list" current={current} onOpen={onOpen} />
      <VoiceStrip state={state} onOpen={onOpen} />
      <FullAccessLine />
      <NewComputerLine />
      <UserPanel key={store.settingsViewer()} state={state} />
      <ColumnHandle id="side" label="Channel list" />
      {/* On the body: the sidebar is a containing block (contain: layout), so a backdrop left
          inside it would cover the list only and a click in the chat would not close the menu. */}
      {sheet && createPortal(<Sheet spec={sheet} onClose={() => setSheet(null)} />, document.body)}
      {project && <ProjectDialogs machine={project} onClose={() => setProject(null)} />}
      {folderSettings && <FolderSettings folder={folderSettings} onClose={() => setFolderSettings(null)} />}
      {adding && <AddServer onMade={onGuild} onClose={() => setAdding(false)} />}
      {leaving && <LeaveServer guild={leaving} onClose={() => setLeaving(null)} />}
      {many && <ManageThreads scope={many} name={many.channelId ? `#${state.channels.find((c) => c.id === many.channelId)?.name ?? ''}` : guilds.find((g) => g.id === many.guildId)?.name ?? state.guild.name} title={title} current={current} onClose={() => setMany(null)} />}
      {creating && <CreateChannelDialog guildId={creating.guildId} category={creating.category} parent={creating.parent} copy={creating.copy} onClose={() => setCreating(null)} />}
    </nav>
  )
}

// Direct messages in the channel list's place: a finder, then people, newest first, as
// Discord's DM list (avatar, name, status; bold when unread, a red count for new ones).
// A direct message in the list: a tap opens it; a long press (a phone) or a right click shows its
// menu, as Discord's: Profile, Favorite, Mark As Read, Mute Conversation and Close DM. Through the
// one press (usePress) and sheet every row in the app uses.
function DmRow({ channel, user, name, pin, onSheet, ...rest }: React.ComponentProps<'button'> & { channel: Channel; user: User | undefined; name: string; pin?: Pin; onSheet: (spec: SheetSpec) => void }) {
  const press = usePress((at) => {
    const state = store.data.state
    if (!state) return
    const granted = grantGuard(channel.id)
    const current = () => granted() && !!store.channel(channel.id)
    const [mute] = alertActions(state, channel, at, onSheet)
    onSheet({
      of: channel.id,
      at,
      title: name,
      groups: [
        user && !channel.machine ? [{ label: 'Profile', icon: 'user', run: () => onSheet(profileSheet({ user }, at, channel.id)) }] : [],
        [
          ...favouriteActions(channel, pin),
          readAction(channel.id),
          ...(mute ? [mute] : []),
        ],
        [{ label: W.closeDm, icon: 'close', red: true, run: () => {
          if (!current()) return
          void store.setDmClosed(channel.id, true).then(() => {
            store.offerBack('Conversation closed', () => store.setDmClosed(channel.id, false), 'The conversation is not back.')
            // A new message can reopen the row before the close reply arrives.
            if (current() && location.hash === `#/c/${channel.id}` && dmClosed(channel.id, store.data.closedDms, store.lasts)) goTo('#/dms')
          }, store.failed)
        } }],
        idItems({ label: W.copyChannelId, icon: 'copyId' as const, run: () => { if (current() && developerMode()) void copyText(channel.id) } }),
      ].filter((g) => g.length > 0) as SheetAction[][],
    })
  })
  return <button {...rest} {...press} {...pin?.props} />
}

// The hub watches at most 20 conversations, with the open one first. Rows
// outside the scroller must not crowd out the people actually on screen.
const dmVisibility = new WeakMap<Element, (visible: boolean) => void>()
let dmObserver: IntersectionObserver | undefined
function DmRowAvatar({ channel, peer, status }: { channel: Channel; peer?: string; status: string | null }) {
  const picture = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!peer) return
    const el = picture.current!
    dmObserver ??= new IntersectionObserver(entries => {
      for (const e of entries) dmVisibility.get(e.target)?.(e.intersectionRatio >= 0.01)
    }, { threshold: 0.01 })
    dmVisibility.set(el, setVisible)
    dmObserver.observe(el)
    return () => {
      dmObserver?.unobserve(el)
      dmVisibility.delete(el)
    }
  }, [peer])
  const live = useTypes(visible ? channel.id : null, peer)
  return <span className="dm-avatar" ref={picture}>
    <DmAvatar channel={channel} size="panel" />
    {status && <StatusDot status={status} typing={live} />}
  </span>
}

// How long ago a DM's newest message came, as Discord's list says it (8h, 10d, 2mo).
function DmAgo({ channelId }: { channelId: string }) {
  const last = useDmPreview(channelId)?.id
  const at = last ? snowflakeTime(last) : undefined
  const age = useMessageAge(at, listAgo)
  return at === undefined ? null : <time className="dm-ago num" dateTime={new Date(at).toISOString()}>{age}</time>
}

// Who said what last: "You: …", or their name; a message of only files says how many.
function DmLastLine({ channelId, me }: { channelId: string; me: string }) {
  const last = useDmPreview(channelId)
  const users = useStore((d) => d.state?.users)
  if (!last) return null
  const name = (id: string) => users && nameOfUser(id)
  const who = last.author_id === me ? 'You' : (name(last.author_id) ?? 'Someone')
  if (last.call) return <span className="dm-last">{missed(last.call, me) ? <Led lead="You missed a call from " text={who}><E>{who}</E></Led> : <E>{`${inSentence(who)} started a call`}</E>}</span>
  const text = lineText(last)
  if (!text) return null
  return <span className="dm-last"><Led by={who} lead=": " text={text}><E>{text}</E></Led></span>
}

function DmList({ state, current, marked, onOpen, onSwitch, searchState, shown }: { state: HubState; current: string | null; marked: string | null; onOpen: (id: string) => void; onSwitch: () => void; searchState: ReturnType<typeof useListSearch>; /** Not beneath a phone's chat. */ shown: boolean }) {
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  const presences = usePresences()
  const mentions = useStore((d) => d.mentions)
  const held = useStore((d) => d.held)
  const machines = useStore((d) => d.machines)
  const favourites = useStore((d) => d.favourites)
  const closed = useStore((d) => d.closedDms)
  useStore((d) => d.friends)
  const { listRef, query, setQuery, q, composing, composition } = searchState
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const me = state.me.id
  // A server visit unmounts this list. Conversations can cross the reader's
  // position while away, just as they do behind a search.
  const leaving = useRef(searchState.rememberPlace)
  leaving.current = searchState.rememberPlace
  useLayoutEffect(() => () => leaving.current(), [])
  // A closed DM stays out of the list until a message newer than its closing, or until it is
  // opened again (then it is open: the closing is undone).
  const grant = useGrant()
  useLayoutEffect(() => setSheet(null), [grant, me, current])
  const shut = (c: Channel) => c.id !== current && dmClosed(c.id, closed, lasts)
  const pins = usePinnedRows(favourites, DM_GUILD, !q)
  // Only an actual visit reopens a DM. A close notification is not a visit.
  useEffect(() => { if (current && store.data.closedDms[current] !== undefined) void store.setDmClosed(current, false).catch(store.failed) }, [current])
  const dms = narrowed(state.channels
    .filter(isDm)
    .filter((c) => !shut(c))
    .map((c) => ({ c, user: dmUser(c, me), name: dmName(c, me) })), q, ({ user, name }) => ({ names: [name, user?.username] }))
    // Manual order for pinned conversations, newest message for the rest.
    .sort((a, b) => {
      const fa = favourites.indexOf(a.c.id), fb = favourites.indexOf(b.c.id)
      if (fa >= 0 || fb >= 0) return fa < 0 ? 1 : fb < 0 ? -1 : fa - fb
      return snowflakeGt(lasts[a.c.id] ?? a.c.id, lasts[b.c.id] ?? b.c.id) ? -1 : 1
    })
  const dmPin = pins.forList(dms.map(({ c }) => c))
  const canWatch = useStore(d => d.online && !d.pendingAccess)
  const start = (at: SheetAt) => setSheet(newDmSheet(state, at, onOpen))
  // Desktop opens the same switcher as Ctrl+K. Touch filters the list in place.
  const touch = !useDesktop()
  // Their head is Discord's iOS one (2130/010, ipad/005): Search, Add Friends and New Message under the
  // title; Search puts the field in their place until Cancel. Add Friends invites a person (Members).
  const [finding, setFinding] = useState(false)
  const searching = finding || query !== ''
  const inviter = invitesHere(state)
  const connects = useStore(() => mayConnect())
  return (
    <>
      {!touch ? (
        <div className="side-head dm-desktop-head">
          <button className="button" aria-haspopup="dialog" onClick={onSwitch}>Find or start a conversation</button>
        </div>
      ) : <div className="side-head dm-phone-head">
        <div className="side-title static">
          <span className="side-title-pill">
            <span>Messages</span>
          </span>
        </div>
        {searching ? (
          <div key="find" className="dm-search-row">
            <label className="search">
              <Icon name="search" size={18} />
              <input dir="auto" {...FINDS} {...composition} autoFocus={finding} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => !e.nativeEvent.isComposing && e.key === 'Escape' && setQuery('')} placeholder="Find a conversation" aria-label="Find a conversation" />
            </label>
            <button className="dm-cancel" onClick={() => { setQuery(''); setFinding(false) }}>Cancel</button>
          </div>
        ) : (
          <div key="actions" className="dm-actions">
            <button className="icon-button side-tool field-box dm-find" onClick={() => setFinding(true)} aria-label="Find a conversation" title="Find a conversation">
              <Icon name="search" full />
            </button>
            {inviter && <button className="field-box dm-add" {...(connects && { 'aria-haspopup': 'menu' as const })} onClick={(e) => connects ? setSheet({ at: below(e.currentTarget), title: 'Add Friends', groups: waysToFriends(false) }) : sessionActions.settings?.('invite')}>
              <Icon name="addFriend" size={20} />
              Add Friends
            </button>}
            <button className="icon-button side-tool dm-start" onClick={(e) => start(below(e.currentTarget, 'end'))} aria-label="New Message" title="New Message">
              <Icon name="plus" />
            </button>
          </div>
        )}
      </div>}
      <div className="channel-list dm-list" ref={listRef}>
        <div className="category">
          {!touch && <div className="category-name static dm-head">
            Direct Messages
            <button className="icon-button dm-new" onClick={(e) => start(below(e.currentTarget, 'end'))} aria-label="New Message" title="New Message">
              <Icon name="plus" />
              <i className="reach" aria-hidden="true" />
            </button>
          </div>}
          {dms.map(({ c, user, name }) => {
            const open = c.id === current && !(c.id in held)
            const muted = effective(state, c).mutedUntil !== null, unread = !open && !muted && snowflakeGt(lasts[c.id], seen[c.id])
            const count = open ? 0 : (mentions[c.id] ?? 0)
            const status = dmStatus(c, user, machines, user ? presences[user.id] : undefined)
            return (
              <DmRow key={c.id} channel={c} user={user} name={name} pin={dmPin(c.id)} onSheet={setSheet} data-nav={c.id} className={`channel dm-row${c.id === marked ? ' active' : ''}${unread ? ' unread' : ''}${muted ? ' muted' : ''}`} onClick={() => onOpen(c.id)}>
                <DmRowAvatar channel={c} status={status} peer={status && shown && canWatch && c.type === 1 && !c.machine && user && !user.bot && user.id !== me ? user.id : undefined} />
                {touch ? (
                  // Discord's iPhone row: the name and how long ago, then who said what last.
                  <span className="dm-text">
                    <span className="dm-line">
                      <span className="channel-name" dir="auto"><E>{name}</E></span>
                      {(c.machine || user?.bot) && <BotTag />}
                      <DmAgo channelId={c.id} />
                    </span>
                    <DmLastLine channelId={c.id} me={me} />
                  </span>
                ) : <>
                  <span className="channel-name" dir="auto"><E>{name}</E></span>
                  {(c.machine || user?.bot) && <BotTag />}
                </>}
                {pins.rank.has(c.id) && <PinMark />}
                <DraftMark channelId={c.id} />
                {count > 0 && <span className="badge num">{atMost(count)}</span>}
              </DmRow>
            )
          })}
        </div>
        {dms.length === 0 &&
          (q ? (
            !composing && <Empty icon="search" title="No conversations match" />
          ) : (
            isPhone() && <NoDms onNew={start} />
          ))}
        {!q && <DockList current={current} touch={touch} onOpen={onOpen} onSheet={setSheet} />}
      </div>
      {sheet && createPortal(<Sheet spec={sheet} onClose={() => setSheet(null)} />, document.body)}
    </>
  )
}

/** No direct message at all: on a phone in the list's place, elsewhere in the chat's, never in both. */
const NoDms = ({ onNew }: { onNew: (at: SheetAt) => void }) => (
  <div className="dm-empty">
    <Empty icon="chat" title="No direct messages yet">
      Talk to one person, away from the channels.
    </Empty>
    <button className="button success" onClick={(e) => onNew(below(e.currentTarget))}>
      New Message
    </button>
  </div>
)
/** The chat's place on the page of direct messages, while none is open. */
function NoConversation({ state, onNew }: { state: HubState; onNew: (at: SheetAt) => void }) {
  const closed = useStore((d) => d.closedDms), lasts = useLasts()
  if (!state.channels.some((c) => isDm(c) && !dmClosed(c.id, closed, lasts))) return isPhone() ? null : <NoDms onNew={onNew} />
  return (
    <Empty icon="chat" title="No conversation open">
      Pick someone on the left.
      <button className="link-button" onClick={(e) => onNew(below(e.currentTarget))}>
        New Message
      </button>
    </Empty>
  )
}

// Who to write to: the people you share a server with (agents work in project channels).
function dmClosed(id: string, closed: Record<string, number>, lasts: Record<string, string>) {
  return closed[id] !== undefined && snowflakeTime(lasts[id]) <= closed[id]!
}

/** Who is not here yet: one with a Vocorum of their own, and one let into this one. */
const waysToFriends = (known: boolean): SheetAction[][] => [
  mayConnect() ? [{ label: 'Connect with Someone', sub: 'In a Vocorum of their own', icon: 'link', leads: true, run: openConnect }] : [],
  known ? [] : [{ label: W.inviteToServer, sub: 'Into your own Vocorum', icon: 'invite', leads: true, run: () => sessionActions.settings?.('invite') }],
]

function newDmSheet(state: HubState, at: SheetAt, onOpen: (id: string) => void): SheetSpec {
  // Who is no friend any more, or in no server of his any more: their chat can be read, not written in. Nor a friend where the hub does not offer them.
  const shut = new Set(state.channels.filter((c) => isDm(c) && !canSend(c)).flatMap((c) => c.recipients ?? []).map((u) => u.id))
  const people = state.users.filter((u) => u.id !== state.me.id && !u.bot && !shut.has(u.id) && (friendBy(u.id)?.state ?? (handleOf(u) ? 'on' : 'off')) === 'on').sort((a, b) => displayName(a).localeCompare(displayName(b)))
  const open = (to: { recipient_id: string } | { machine: string }) => void store.openDm(to).then((c) => onOpen(c.id)).catch(() => {})
  return {
    at,
    title: 'New Message',
    groups: [
      people.length
        ? people.map((u) => ({ label: displayName(u), sub: friendBy(u.id) ? 'In a Vocorum of their own' : `@${u.username}`, art: <Avatar id={u.id} size="panel" version={u.avatar} immediate />, run: () => open({ recipient_id: u.id }) }))
        : [],
      ...waysToFriends(people.some((u) => !friendBy(u.id))),
    ].filter((g) => g.length > 0),
  }
}

// A new server: what to do first.
function Welcome({ name }: { name: string }) {
  return (
    <div className="welcome">
      <h1>
        Welcome to
        <br />
        {inSentence(name)}
      </h1>
      <AskInGeneral />
      <FirstSteps />
    </div>
  )
}

// Lost the hub for more than a few seconds (not a quick reconnect): one pill at the top,
// gone when the socket is back. The system light in the user panel says the same, quietly.
// A hub that said it is restarting is not out of reach: the pill says so plainly, without the alarm.
// Opened on what this device kept, with the hub reached or not yet known to be away: the line is slow.
const connectionText = (restart: { update: boolean } | null, kept = false) => restart ? (restart.update ? 'Updating the hub' : 'Restarting the hub') : kept ? 'The connection is slow' : 'Connecting to the hub'
// Whether the stylesheet has this pill in sight, or on its way there (styles/53-offline-skeleton-gaps.css).
const standsUp = (pill: Element) => getComputedStyle(pill).getPropertyValue('--up').trim() === '1'
// A try that fails at once still shows its ring for this long: he sees that his press did something.
const TRY_SEEN_MS = 600
const AWAY_ALOUD_MS = 3000
/** Retry's own try: under way until it has ended. A press meanwhile starts nothing. `fails`: how many tries have failed, the
 *  app's own too. */
function useHubTry() {
  const [tried, setTried] = useState({ on: false, failed: false, fails: 0 })
  const fail = () => setTried((t) => ({ ...t, fails: t.fails + 1 }))
  useEffect(() => onTryFailed(fail), [])
  const busy = useRef(false)
  const retry = async () => {
    if (busy.current) return
    busy.current = true
    haptic('light')
    setTried((t) => ({ ...t, on: true, failed: false }))
    const from = performance.now()
    const online = await reconnectNow()
    if (!online) await new Promise((r) => setTimeout(r, TRY_SEEN_MS - (performance.now() - from)))
    busy.current = false
    if (!online) fail()
    setTried((t) => ({ ...t, on: false, failed: !online }))
  }
  return { ...tried, retry }
}
function OfflineNotice({ chat, listed, phone }: { /** Its place in what he is in; `listed`: a phone's list lies over that. */ chat: Spot; listed: boolean; phone: boolean }) {
  const online = useStore((d) => d.online)
  const connecting = useStore((d) => !d.eventsClosed)
  const restarting = useHubRestarting()
  const waiting = useWaitsElsewhere()
  // Opened on what this device kept: how old that is, from the first moment.
  const keptAt = useStore((d) => d.keptAt)
  const shown = useAwaySaid()
  // The update he looks at says it there, or a dialog of its own.
  const updateSeen = useUpdateSeen(), saidThere = useSaidThere(), told = updateSeen || saidThere
  const { on, failed, fails, retry } = useHubTry()
  // Back is hidden at once, not after the effect: the hello is told before the restart is over,
  // and in between the pill would flash the alarm.
  const away = !told && (shown || waiting > 0) && (keptAt !== undefined || !online)
  // It answers again (line-back.ts): that is the line, before its events are there. What was kept is under its words until the
  // hub's own is here, after "Connected" where they were red, but they say no more that there is no connection.
  const near = useLineAnswers() || online, hoped = useLineHoped()
  const reason = useWhyAway(), computer = useStore(hubComputer), why = restarting || near || hoped ? null : reason
  // A computer that sleeps is no fault. A device that has no way to it is cut off: red. Either is said once, with nothing to
  // press: it goes on by itself.
  const asleep = why === 'asleep', cut = why === 'no-tailnet' || why === 'offline'
  const calm = !cut && Boolean(restarting || connecting || near || hoped || asleep)
  const { says, gone, again, back, end, setDrawn } = useConnectionSays({ away, calm, unsure: reason === 'unsure', online: near, elsewhere: told })
  const { pills, ruler } = usePlaces(!gone, chat, listed, phone)
  // "Connected" is for who saw it red, and is said once: not where none is up, nor after it was sent away.
  const up = pills.some((p) => p.up)
  if (back && !up) end()
  useLayoutEffect(() => setDrawn(pills.length > 0))
  useFlash(says === 'failed' && !gone && !back && up, gone, on, cut ? 0 : fails)
  const size = usePillSize(() => ruler.current)
  const old = keptAt !== undefined && reason !== 'asleep', stop = old || waiting > 0 ? '.' : ''
  const waits = <>{old && <> <span className="offline-age">Last updated {remindSaid(keptAt)}.</span></>}{waiting > 0 && ` ${waitsText(waiting)}`}</>
  // One pill for all of it, so it changes its words and colour in place. It tries again by itself; Retry tries now. One thing
  // said has no full stop.
  const quiet = says === 'away'
  const line = asleep ? `${computer} seems to be asleep or off, last seen ${seenTime(lastSeen())}` : cut || (why === 'stopped' && !quiet) ? whySaid(why, computer) : quiet ? connectionText(restarting, keptAt !== undefined) : 'Couldn’t connect to the hub'
  // Said aloud once, however its words and colour change; what is over in a moment, the grey pill, not at all. That it is back
  // only after that.
  const heardLost = useRef(false), stands = !gone && !back && pills.length > 0
  useEffect(() => {
    if (stands && !heardLost.current) {
      const timer = window.setTimeout(() => { heardLost.current = true; say(line) }, quiet ? AWAY_ALOUD_MS : 0)
      return () => window.clearTimeout(timer)
    }
    if (near && heardLost.current) { heardLost.current = false; say('Connected') }
  }, [stands, near, quiet, line])
  const words = (tab?: number) => <>
    <span className="offline-words">{quiet && !asleep && !cut ? <WaitLine>{line}{stop}</WaitLine> : `${line}${stop}`}{waits}</span>
    {waiting > 0 && <button className="offline-act" tabIndex={tab} onClick={callOffElsewhere}>Cancel</button>}
    {!quiet && !cut && <button className="offline-act round" tabIndex={tab} aria-label="Retry" title="Retry" aria-disabled={on || undefined} onClick={() => void retry()}><Waits on={on} failed={failed} soon icon="retry" size={14} /></button>}
  </>
  // Back: it goes with the words it had.
  const last = useRef(words)
  if (!gone && !back) last.current = words
  // The same pill in each of its places (notice-spot.ts); he is told of one, and a keyboard does not come to the window's own.
  return <>{pills.map(({ key, in: within, host, spot, told, up, over, bar, twin }) => {
    const pill = (
      <div key={key} ref={twin || (!phone && !over && spot === chat) ? ruler : undefined} className={`offline-pill${told ? ' offline-notice' : ''}${says === 'away' ? ' restarting' : ''}${gone ? ' leaving' : ''}`} {...(told && !gone ? { role: 'status', 'aria-live': 'off' } : { 'aria-hidden': true, inert: !twin })} data-says={says} data-again={again || undefined} data-in={within} data-spot={spot} data-up={up || undefined} data-over={over || undefined} data-twin={twin || undefined} data-swipe="off" style={{ ...size, ...(bar && { '--spot-bar': `${bar}px` }) } as CSSProperties}
        onTransitionRun={(e) => { if (back && e.target === e.currentTarget && e.propertyName === 'translate' && !standsUp(e.currentTarget)) end() }}>
        <PillBody says={says} gone={gone} told={told}>{last.current(twin ? -1 : undefined)}</PillBody>
      </div>
    )
    return host ? createPortal(pill, host, key) : pill
  })}</>
}

/** Its place in what a route shows. */
const spotOf = (route: string | null): Spot => {
  const type = !route || route.startsWith('x:') ? undefined : store.channel(route)?.type
  return type === undefined || [2, 4, 15].includes(type) ? 'foot' : 'head'
}
/** Two chats have it in the same place, and `copy` is one of them, not a page that lay over it. */
const sameSpot = (copy: HTMLElement, a: string | null, b: string | null) => !('page' in copy.dataset) && spotOf(a) === spotOf(b)

// The list of members, left open on a computer, stands there again after a start, where it has a column of its own.
const MEMBERS_KEY = 'membersList'
const membersStood = () => isDesktop() && window.innerWidth > 1100 && localStorage.getItem(MEMBERS_KEY) === 'on'

// Services narrowed to what is open: a thread, a bot's direct messages (that bot), or a page that
// belongs to an agent (its extension says which). Anything else: no narrowing.
const NO_AGENT = () => null
function ServicesForView({ page, channel, ...props }: { page?: ClientExtension; channel?: Channel } & Omit<Parameters<typeof ServicesPanel>[0], 'scope'>) {
  const pageAgent = (page?.useAgent ?? NO_AGENT)()
  // A machine's direct messages belong to its agent.
  const agent = page ? pageAgent : channel && isDm(channel) ? (channel.machine ?? null) : null
  const talks = useStore(() => agentTalks(channel))
  const scope: ServicesScope | undefined = !page && channel && talks ? { thread: channel.id } : agent ? { agent } : undefined
  return <ServicesPanel {...props} scope={scope} />
}

// Reset the active navigation before mounting another viewer's controls. A
// permission refresh alone is not a different viewer. Never inherit the old
// URL merely because the new server happens to have the same channel ID.
const Navigation = memo(function Navigation() {
  const viewer = useStore(d => navigationViewer(d.state))
  const [active, setActive] = useState(viewer)
  const kept = useStore(d => d.keptAt !== undefined)
  // The address this page was opened with, for as long as only what the device kept has said who he is here. It is meant
  // for whoever the hub says he is: not an address of the viewer before.
  const opened = useRef(kept ? location.hash : null)
  useLayoutEffect(() => {
    if (active !== viewer) {
      selection.clear()
      // Whole again, as a link to a message, a request or a page of Settings is used up by the page it opened.
      if (opened.current !== null && entries.at === entries.first) history.replaceState(history.state, '', opened.current)
      else history.replaceState(null, '', '#/channels')
      setActive(viewer)
    }
    if (!kept) opened.current = null
  }, [active, viewer, kept])
  return active === viewer ? <Main key={viewer} /> : null
})

// Lists a message is opened from that come back on Back (Main, leftList).
const RETURNING = new Set(['search', 'inbox', 'pins', 'mentions', 'channel', 'threads', 'links', 'asked', 'agents'])
type PanelState = (({ kind: 'search'; q?: string; channelId?: string; everywhere?: boolean } | { kind: 'pins' | 'links' | 'asked' | 'threads' | 'members' | 'split' | 'mentions' | 'channel'; channelId: string; modal?: boolean } | { kind: 'workspace'; channelId: string; /** Its address is left (Back, its X): it goes on its way out, and tells when it has. */ leaves?: true; /** Opened anew while the one before was still on that way. */ anew?: number } | { kind: 'inbox'; start?: InboxStart; opened?: number } | DashboardView) & { /** The chat whose page it was opened from: that page stays under it, and is there again as it closes. */ from?: string }) | null
// What a chat's page opens over itself. On an iPad Search alone: there the others are a card or a popover over the whole app.
const OVER_PAGE = new Set(['search', 'threads', 'links', 'asked', 'agents', 'machines'])
const staysUnder = (kind: string) => kind === 'search' || (isPhone() && OVER_PAGE.has(kind))
type LeftList = { panel: NonNullable<PanelState>; route: string | null; to: string; entry: number; same: boolean; /** It lay over a phone's list of channels. */ listed: boolean; /** A phone's page, and how it was left. */ page: boolean; copy?: HTMLElement; /** Whose rows it had. */ chats?: string[] }
function DeleteNotices() {
  const notices = useDeletes().filter(e => e.state === 'waiting' && !e.rows)
  if (!notices.length) return null
  return createPortal(<div className="said-head delete-notices">
    {notices.map(e => <div key={e.id} className="snackbar" role="status">
      <span>Deleting a message in {inSentence(store.channel(e.channel)?.name || 'another chat')}.</span>
      <button className="link-button" onClick={() => undoDelete(e.id)}>Undo</button>
    </div>)}
  </div>, document.body)
}

function Main() {
  drawn('app')
  moveStep('app')
  useInsertionEffect(() => moveStep('dom'))
  // Without the threads' counts, which move with every message: what shows one reads it itself.
  const state = useStore((d) => d.state, sameShown)
  const opened = useStore((d) => d.opened), unanswered = useStore((d) => d.unanswered)
  const [current, setCurrent] = useRoute()
  // A phone opens on the list; on a hub with nothing in it but Home #general, on that: a list of one row says nothing.
  const [drawer, setDrawer] = useState(() => (location.hash === '#/channels' || (!location.hash && !oneChat(store.data.state))) && isPhone())
  // Phones: the pane that is covered (the chat under the list, or the list under a chat) is hidden
  // from VoiceOver, which read and tapped it through the one in front. aria-hidden, not inert: inert
  // has the whole pane styled and laid out again as it changes (the list of 880 threads: 40 to 50
  // ms more layout on each open and Back at 4x), and a finger cannot reach a covered pane anyway.
  // Written on the elements after every render (a chat is new on each channel), only where it changes.
  const phone = useMediaQuery(PHONE)
  const room = useRoom()
  useLayoutEffect(() => {
    let keyboard = false
    for (const el of document.querySelectorAll<HTMLElement>('.app > .sidebar, .app > section')) {
      const covered = phone && (el.classList.contains('sidebar') ? !drawer : drawer)
      if (el.hasAttribute('data-covered') !== covered) {
        if (covered) {
          // A focused descendant can keep the outgoing pane exposed to
          // assistive technology. Transfer keyboard navigation, not a tap.
          const active = document.activeElement
          if (active instanceof HTMLElement && el.contains(active)) {
            keyboard = byKey() && active.matches('button')
            active.blur()
          }
        }
        cover(el, covered)
      }
    }
    if (keyboard && document.activeElement === document.body) {
      const target = drawer ? '.app > .sidebar .channel.active' : '.app > .chat > :is(.chat-header, .panel-head) .menu'
      document.querySelector<HTMLElement>(target)?.focus({ preventScroll: true })
    }
  })
  // On phones, arriving at a channel or a page from outside the list (a notification, a link, Settings, Back)
  // shows it rather than leaving the list over it.
  useEffect(() => {
    const onHash = () => {
      if (isPhone() && /^#\/([cx]\/|inbox$)/.test(location.hash)) {
        // A link to a message in the current chat skips beforeRoute.
        opening.current++
        navTurn(0)
        setDrawer(false)
      }
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const [modal, setModal] = useState<OpenModal | null>(null)
  const [linkSheet, setLinkSheet] = useState<SheetSpec | null>(null)
  const [roleSheet, setRoleSheet] = useState<{ id: string; channelId: string; at: SheetAt } | null>(null)
  const settingsViewer = store.settingsViewer()
  useEffect(() => {
    setLinkSheet(null)
    setRoleSheet(null)
  }, [settingsViewer])
  useColumnKeys()
  // The header's back/list button: the drawer on phones, unfolds the channel list on desktop.
  const showChannels = () => (isPhone() ? backRef.current() : toggleColumn('side', false))
  const showList = () => { if (isPhone()) setDrawer(true) }
  const viewer = navigationViewer(state)
  const guildKey = `guild:${viewer}`, lastKey = `lastByGuild:${viewer}`
  lastChat.current = () => {
    const id = (JSON.parse(localStorage.getItem(lastKey) ?? '{}') as Record<string, string>)[localStorage.getItem(guildKey) ?? '']
    return id && store.channel(id) ? id : null
  }
  const [guildPick, setGuildPick] = useState(() => localStorage.getItem(guildKey) ?? '')
  // Each server's last chat as this start found it: with no address the app opens where it was closed, as Discord
  // does. Read once, so the first entry stays that chat when Back returns to it.
  const closedAt = useMemo(() => JSON.parse(localStorage.getItem(lastKey) ?? '{}') as Record<string, string>, [lastKey])
  // Opening a channel moves the sidebar to its server and remembers it as that server's last.
  // A page (#/x/<id>) is in no server: the sidebar stays where it is.
  // An unlisted destination has no known server until its lookup succeeds.
  const destination = current ? store.channel(current) : undefined
  const openGuild = destination && (destination.guild_id ?? state?.guild.id)
  const linkOnly = Boolean(current && destination && opened[current] === destination)
  useEffect(() => {
    if (!openGuild || !current || current === 'inbox') return
    // Said only where it is another: React draws once more for a word that says the same.
    if (guildPick !== openGuild) setGuildPick(openGuild)
    localStorage.setItem(guildKey, openGuild)
    // Link-only chats do not replace the last selectable row on the rail.
    // Nor does a chat opened from a rail entry's column: it was opened as that entry's place, not the server's.
    if (linkOnly || railWanted) return
    localStorage.setItem(lastKey, JSON.stringify({ ...JSON.parse(localStorage.getItem(lastKey) ?? '{}'), [openGuild]: current }))
  }, [current, openGuild, linkOnly])
  // A server removed from the hub: if it was the one picked, or a chat of it is open, the home
  // server takes its place (its last chat, as from the rail).
  const goneGuild = useStore((d) => d.goneGuild)
  const pickGuildRef = useRef<((id: string) => void) | null>(null)
  useEffect(() => {
    const home = store.data.state?.guild.id
    if (!goneGuild || !home) return
    if (guildPick === goneGuild.id || (current && goneGuild.channels.includes(current))) pickGuildRef.current?.(home)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per removal
  }, [goneGuild])
  // The hub owner's rail entry that is picked: from opening its page until a channel it does not own.
  const owner = state?.hub_owner === true
  const railFor = (id: string | null) => (owner && id ? extensions.find((e) => e.rail && (id === `x:${e.id}` || (railPick === e.id && e.rail.owns?.(id))))?.id ?? null : null)
  const [railPick, setRailPick] = useState<string | null>(null)
  // What is picked on a phone shows its list without opening anything: while the chat that was open then (`at`) stays the open
  // one, the column is the picked one's, a rail entry's (`entry`) or a server's (null).
  const [railHeld, setRailHeld] = useState<{ at: string | null; entry: string | null } | null>(null)
  const railWanted = railHeld?.at === current ? railHeld.entry : railFor(current)
  if (railWanted !== railPick) setRailPick(railWanted)
  // Over once another chat is the open one, also when Back brings the first again.
  // Asked only where there is something to let go: a wish for what stands has React draw the page once more.
  useEffect(() => { if (railHeld && railHeld.at !== current) setRailHeld(null) }, [current])
  // Phones: every way the list comes and goes (a row, Back, a link, a notification) pushes or pops.
  const shown = useRef(drawer)
  useLayoutEffect(() => {
    // On the list again, a page left for a chat is no longer the step before.
    if (drawer && (!panel || panel.kind === 'workspace')) {
      const l = leftList.current
      leftList.current = null
      // A sheet lay over that list (Agents): it comes up again.
      if (l?.listed && !l.page && l.to === current && shown.current !== drawer) reopenList(l)
    }
    if (shown.current === drawer) return
    shown.current = drawer
    if (isPhone()) navSlide(drawer ? 0 : 1, drawer ? 1 : 0)
  }, [drawer])
  // Phones: from one chat straight to another (a thread from its channel, a session from
  // Agents or the Inbox, a notification, a link) the new one pushes over the old, and Back pops
  // back to it; with nothing left on the stack Back shows the list (chat-stack.ts).
  const route = useRef(current)
  const listed = useRef(drawer)
  const opening = useRef(0)
  // The chat a press waits for (whenReady): the list marks it from the press on, as it does the open one.
  const [awaited, setAwaited] = useState<{ id: string; turn: number } | null>(null)
  useLayoutEffect(() => () => { opening.current++ }, [])
  const popping = useRef<{ to: string; over?: HTMLElement; under?: HTMLElement } | null>(null)
  const leaving = useRef<LeftList | null>(null)
  /** Of one that is still on its way out. */
  const going = useRef<LeftList | null>(null)
  const leftList = useRef<LeftList | null>(null)
  const reopenList = (l: LeftList) => {
    leftList.current = null
    setPanel(l.panel.kind === 'inbox' ? { ...l.panel, start: undefined, opened: Date.now() } : l.panel)
    // It lay over the list of channels: closed, he is there again and not in the chat beneath.
    if (l.listed) whenStill(() => { if (panelNow.current) openUnseen() })
  }
  const panelNow = useRef<PanelState>(null)
  const openUnseen = () => {
    shown.current = true
    setDrawer(true)
  }
  // The phone's own Back (the chat stack): after a jump that stayed in the chat the list lay over, Back
  // there brings the list back first; Back to that chat from another brings it back as the chat comes.
  // A page he opened from the list of channels comes back before that list does.
  const nextList = () => {
    const l = leftList.current
    return l?.to === current && (l.same || (l.listed && l.page && !chatStack.size())) ? l : null
  }
  // A page stands there at once, and the chat goes off it to the right, as on any other Back. `under`: a finger has
  // moved the chat already, over the page's copy.
  const listHere = (under?: HTMLElement): boolean => {
    const l = nextList()
    if (!l) return false
    if (!l.page) {
      reopenList(l)
      return true
    }
    const chat = document.querySelector<HTMLElement>('.app > .chat')
    const over = !under && chat && motion() !== 'auto' ? ghost(chat) : undefined
    if (over) show(over, 60)
    pageStands(() => flushSync(() => {
      reopenList(l)
      if (l.listed) openUnseen()
    }))
    if (over) navSlide(0, 1, () => over.remove(), over)
    return true
  }
  const returnTo = useRef<string | null>(null)
  const listThere = (to: string | null) => { returnTo.current = to && leftList.current?.route === to ? to : null }
  useLayoutEffect(() => {
    const l = leftList.current
    if (!returnTo.current || returnTo.current !== current || !l) return
    returnTo.current = null
    reopenList(l)
  }, [current])
  const coming = useRef<HTMLElement | null>(null)
  // A page over the whole window (Search, Notifications) that closes for another chat: the address follows a moment
  // later, and without this the chat under the page was drawn in between. Its copy stands until the chat comes, and
  // lies beneath as that slides in. So it does over the list, whose own chat he is taken to: it slides in at once.
  const covered = useRef<{ copy: HTMLElement; to: string } | null>(null)
  const uncover = () => {
    covered.current?.copy.remove()
    covered.current = null
  }
  const toForm = (form: OpenForm) => { leaveList(form.thread_id); setPanel(null); setDrawer(false); openForm(form) }
  /** Called before the address is changed: that can draw the new chat at once. */
  const closeFor = (to: string) => {
    uncover()
    const over = pageOverAll(), here = to === current && !drawer
    // For something in the chat it lay over, it goes off that as it does on Back.
    if (here && motion() !== 'auto') {
      if (over) {
        const copy = ghost(over)
        show(copy, 60)
        pageGoes(copy, over)
      } else {
        going.current = leaving.current
        if (drawerGoes()) return
      }
    } else if (over && !here) {
      covered.current = { copy: leaving.current?.copy ?? ghost(over), to }
      show(covered.current.copy, to === current ? 30 : 60)
      // An address that is refused brings no chat: never left standing over the app.
      const copy = covered.current.copy
      window.setTimeout(() => { if (covered.current?.copy === copy) uncover() }, 1000)
    }
    setPanel(null)
  }
  useEffect(() => uncover, [])
  useLayoutEffect(() => { chatStack.bind(viewer) }, [viewer])
  useLayoutEffect(() => { visitedRoutes.clear() }, [viewer])
  useLayoutEffect(() => {
    if (current && store.channel(current)) visitedRoutes.add(current)
  }, [current, state])
  // A route Back can still go to: a chat he can see, an extension's page he may open.
  const reachable = (id: string) => id.startsWith('x:')
    ? Boolean(pageAt(id, state?.hub_owner === true))
    : Boolean(store.channel(id))
  useLayoutEffect(() => {
    if (!state) return
    chatStack.retain(reachable)
  }, [state, opened, current])
  useEffect(() => {
    if (!location.hash) chatStack.clear()
    // The chat being left, copied before it goes, to lie beneath the one coming in.
    beforeRoute.current = (next, back, carried) => {
      // A link, notification or Back supersedes a pending cold row tap too.
      opening.current++
      coming.current?.remove()
      coming.current = null
      const chat = document.querySelector<HTMLElement>('.app > .chat')
      const cover = covered.current
      covered.current = null
      if (cover && (cover.to !== next || !isPhone() || motion() === 'auto')) cover.copy.remove()
      else if (cover) return void (show(coming.current = cover.copy, 30))
      if (!isPhone() || next === route.current || listed.current || popping.current || !chat) return
      const moves = !carried && motion() !== 'auto'
      // The browser's Back is the move of the app's own.
      if (back && next) {
        chatStack.backTo(next)
        const over = moves ? ghost(chat) : undefined
        if (over) show(over, 40)
        popping.current = { to: next, over }
        return
      }
      if (!moves) return
      coming.current = ghost(chat)
      show(coming.current, 30)
    }
    return () => void (beforeRoute.current = null)
  }, [])
  useLayoutEffect(() => {
    const from = route.current
    const wasListed = listed.current
    // The list shown counts until the next chat: a row tapped closes the list a render before
    // its chat comes; the list swiped away back to the same chat says so itself (closeDrawer).
    if (from === current) {
      if (drawer) listed.current = true
      else if (covered.current?.to === current) whenStill(uncover)
      return
    }
    route.current = current
    listed.current = drawer
    const pop = popping.current
    const left = coming.current
    popping.current = coming.current = null
    const page = document.querySelector<HTMLElement>('.app > .chat')
    if (pop?.to === current) {
      // Back: the chat leaves to the right over the one before, which comes up from beneath.
      pop.under?.remove()
      if (pop.over && page) navSlide(0, 1, () => pop.over!.remove(), pop.over, undefined, 0, sameSpot(pop.over, from, current))
      else pop.over?.remove()
      return
    }
    if (!isPhone() || wasListed || !from || !current) {
      // From the list with a page over it: the chat is on its way already, over the page's copy.
      if (left) whenStill(() => left.remove())
      return chatStack.clear()
    }
    // A chat taken away (closed to its channel) is not kept to go back to.
    chatStack.moved(from, current)
    if (!reachable(from)) chatStack.retain(reachable)
    if (!left || !page) return void left?.remove()
    navSlide(1, 0, () => {
      left.remove()
      // Kept for a swipe back to show beneath.
      if (chatStack.top() === from) snapshots.set(from, left, from)
    }, page, undefined, 0, sameSpot(left, from, current))
  }, [current, drawer])
  // A press on whatever opens a chat (a row of the list, a panel's row, a thread's card, a link in a
  // message) asks for its messages and jobs, so the chat is ready to be shown or to slide in when the press ends (item 40).
  // A chat already loaded asks for nothing (store.loadMessages).
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (e.button) return
      const row = (e.target as Element | null)?.closest?.<HTMLElement>('[data-nav]:not([data-voice-channel]), [data-opens], a[href*="#/c/"]')
      const id = row?.dataset['nav'] ?? row?.dataset['opens'] ?? (row instanceof HTMLAnchorElement && row.origin === location.origin ? /^#\/c\/(\d+)/.exec(row.hash)?.[1] : undefined)
      if (!id || !/^\d+$/.test(id) || !store.channel(id)) return
      void store.loadMessages(id).catch(() => {})
      readJobsAhead(id)
    }
    document.addEventListener('pointerdown', down, { capture: true, passive: true })
    return () => document.removeEventListener('pointerdown', down, { capture: true })
  }, [])
  // The list before him (a phone's lies under the chat) or a chat he has just opened: the unread ones next to it.
  useEffect(() => (current && /^\d+$/.test(current) ? readNearest(current) : undefined), [current, drawer])
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-chat-stacked', !drawer && chatStack.size() > 0)
  }, [current, drawer, state, opened])
  // A phone's Workspace lies over its chat alone: as the list comes it goes down with the chat. A slide back to the chat
  // brings it again; a row pressed in the list opens the chat alone, as its address says.
  // `turn`: each time it comes it is a new one, or one still on its way out would close itself for good.
  const [sheetUnder, setSheetUnder] = useState<{ at: 'goes' | 'gone' | null; turn: number }>({ at: drawer ? 'gone' : null, turn: 0 })
  const listIn = useRef(drawer)
  const sheetWithChat = useCallback(() => setSheetUnder((was) => (listIn.current && isPhone() ? (was.at ? was : { ...was, at: 'goes' }) : was.at ? { at: null, turn: was.turn + 1 } : was)), [])
  useLayoutEffect(() => {
    listIn.current = drawer
    // With no Workspace open nothing on the screen hangs on it, and the chat that slides in is not drawn again for it.
    if (panel?.kind !== 'workspace') return whenStill(sheetWithChat)
    sheetWithChat()
  }, [drawer, sheetWithChat])
  const back = () => {
    opening.current++
    if (listHere()) return
    let to = chatStack.pop()
    while (to && to === current) to = chatStack.pop()
    listThere(to)
    // Back to the list: the slide sets off at once with the page as it is, and the list is said
    // open once it is over (navSlide's then), so its first frame is not held up by the redraw.
    if (!to) {
      if (isPhone() && motion() !== 'auto' && !navSliding() && document.querySelector('.app > .chat')) {
        navSlide(0, 1, undefined, undefined, () => setDrawer(true))
        // It sets off with the slide. A row pressed meanwhile turns that back, and the list was never there.
        if (panelNow.current?.kind === 'workspace') {
          setSheetUnder((was) => (was.at ? was : { ...was, at: 'goes' }))
          whenStill(sheetWithChat)
        }
        return
      }
      return setDrawer(true)
    }
    const chat = document.querySelector<HTMLElement>('.app > .chat')
    const over = chat && motion() !== 'auto' ? ghost(chat) : undefined
    if (over) show(over, 40)
    popping.current = { to, over }
    navigate(to)
  }
  const backRef = useRef(back)
  backRef.current = back
  const openDrawer = useCallback(() => backRef.current(), [])
  // A finger's: the connection's pill it was copied with is not in sight there (nav-slide.ts say).
  const beneath = (copy: HTMLElement) => {
    copy.dataset['stack'] = ''
    show(copy, 30)
    return copy
  }
  const stacked = useRef<Stacked | null>(null)
  stacked.current = {
    under: () => {
      const l = nextList()
      if (l) {
        if (!l.page) return null
        return beneath(pageCopy.get('page') ?? ghost(null))
      }
      const top = chatStack.top()
      if (!top || top === current) return null
      return beneath(snapshots.get(top) ?? ghost(null))
    },
    alike: (under) => sameSpot(under, chatStack.top(), current),
    back: (under) => {
      if (listHere(under)) {
        under.remove()
        return true
      }
      let to = chatStack.pop()
      while (to && to === current) to = chatStack.pop()
      listThere(to)
      if (!to) {
        under.remove()
        return setDrawer(true)
      }
      popping.current = { to, under }
      navigate(to)
    },
  }
  usePhoneSwipes(!linkSheet && !modal, drawer, openDrawer, stacked)
  const closeDrawer = useCallback(() => {
    opening.current++
    listed.current = false
    setDrawer(false)
  }, [])
  useListSwipe(drawer && !linkSheet && !modal, closeDrawer)
  // Scheduled is a popover now, not a docked column. Restore it on a desktop reload in
  // this tab only: a new window must never open covered by another window’s popover.
  const [asked, askPanel] = useState<PanelState>(() => (!isPhone() && scheduledStood() ? { kind: 'agents', tab: 'scheduled' } : null))
  // It waits for the chat the app opens, with an address or without one.
  const membersWait = useRef(membersStood())
  useLayoutEffect(() => {
    const here = searchHere.current
    if (!membersWait.current || !here) return
    membersWait.current = false
    askPanel((p) => p ?? { kind: 'members', channelId: here })
  })
  // To a guest there is only the chat, its page and a thread beside it.
  const panel = isGuest(store.data.state) && asked && asked.kind !== 'channel' && asked.kind !== 'split' ? null : asked
  const setPanel = useCallback((next: PanelState | ((p: PanelState) => PanelState)) => askPanel((p) => {
    const to = typeof next === 'function' ? next(p) : next
    const from = p?.kind === 'channel' ? p.channelId : p?.from
    return to && from && to !== p && staysUnder(to.kind) ? { ...to, from } : to
  }), [])
  const closeOver = () => setPanel((p) => (p?.from ? { kind: 'channel', channelId: p.from } : null))
  // The chat whose own page is open: alone, or under what was opened from it.
  const pageOf = panel?.kind === 'channel' ? panel.channelId : panel?.from
  const showDashboard = useCallback((view: DashboardView) => setPanel(p => p?.kind === view.kind ? null : view), [])
  const scheduledOpen = panel?.kind === 'agents' && panel.tab === 'scheduled' && !panel.scheduledChannelId
  useEffect(() => {
    if (isPhone()) return
    if (scheduledOpen) sessionStorage.setItem(SCHEDULED_KEY, 'on')
    else sessionStorage.removeItem(SCHEDULED_KEY)
  }, [scheduledOpen])
  const membersOpen = panel?.kind === 'members'
  useEffect(() => {
    if (!isDesktop() || membersWait.current) return
    if (membersOpen) localStorage.setItem(MEMBERS_KEY, 'on')
    else localStorage.removeItem(MEMBERS_KEY)
  }, [membersOpen])
  // A channel's own page is about the chat that is open: it goes when another one opens.
  useEffect(() => { if (asked) askPanel((p) => (p?.kind === 'channel' && p.channelId !== current ? null : p?.from && p.from !== current ? { ...p, from: undefined } : p)) }, [current])
  // The phone sheet restores its trigger itself. The full tablet page has
  // no sheet, so give an explicit Back its original title, without scrolling.
  const returnTitle = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const title = returnTitle.current
    returnTitle.current = null
    if (!panel && title?.isConnected && document.activeElement === document.body) title.focus({ preventScroll: true })
  }, [panel])
  // Threads, Pinned and Inbox float over the layout as popouts on a desktop (Panels.tsx): the
  // columns of a wide screen stay where they are under them.
  // The Workspace floats too, over the chat (WorkspacePopover.tsx).
  const docked = panel && panel.kind !== 'threads' && panel.kind !== 'pins' && panel.kind !== 'inbox' && panel.kind !== 'agents' && panel.kind !== 'machines' && panel.kind !== 'workspace' ? panel : null
  // Phones: the keyboard goes down with the view it was for (Back to the list, another chat, a
  // swipe, a panel or a sheet); once the move is over, any field it left off screen too (one in a
  // view still sliding in is let be until then).
  useLayoutEffect(() => {
    dropKeyboard()
    // A new field may already have focus in a sheet still sliding in when
    // this older view settles. Only check the field the view left behind.
    const field = document.activeElement
    const id = window.setTimeout(() => {
      if (document.activeElement === field) dropKeyboard('settled')
    }, 450)
    return () => window.clearTimeout(id)
  }, [current, drawer, panel, modal, linkSheet])
  const account = state?.me.id
  useEffect(() => {
    if (!account) return
    const follow = () => {
      const id = boardForLocation(account)
      setPanel(p => {
        const was = p?.kind === 'workspace' ? p : null
        if (!id || !store.channel(id)) return was && !was.leaves ? { ...was, leaves: true } : p
        return was?.channelId !== id ? { kind: 'workspace', channelId: id } : was.leaves ? { kind: 'workspace', channelId: id, anew: (was.anew ?? 0) + 1 } : was
      })
    }
    follow(); window.addEventListener('hashchange', follow)
    return () => window.removeEventListener('hashchange', follow)
  }, [account])
  const currentRef = useRef(current)
  currentRef.current = current
  // "Open in Workspace" on a file in a chat: the Workspace of the chat it is in, at that file.
  useEffect(() => {
    if (!account) return
    const openAt = (e: Event) => {
      const { attachment, thread: named, item } = (e as CustomEvent<{ attachment?: string; thread?: string; item?: string }>).detail
      // Something an agent published, from its card in the chat.
      if (named && item !== undefined) return setBoardLocation(account, named, true, true, item)
      if (!attachment) return
      const has = (id: string) => store.data.messages[id]?.list.some((m) => m.attachments.some((a) => a.id === attachment))
      const thread = current && has(current) ? current : Object.keys(store.data.messages).find(has)
      if (!thread) return
      if (thread !== current) setCurrent(thread)
      setBoardLocation(account, thread, true, true, `a:${attachment}`)
    }
    window.addEventListener(WORKSPACE_OPEN, openAt)
    return () => window.removeEventListener(WORKSPACE_OPEN, openAt)
  }, [account, current, setCurrent])
  // An open Workspace has been seen: its button's mark for the agent's request goes.
  const workspaceOpen = panel?.kind === 'workspace' && !panel.leaves ? panel.channelId : null
  const workspaceGone = useCallback(() => setPanel(p => p?.kind === 'workspace' && p.leaves ? null : p), [])
  // Another chat came with the same step: the Workspace went with the one it was of.
  useLayoutEffect(() => {
    if (panel?.kind === 'workspace' && panel.leaves && (panel.channelId !== current || sheetUnder.at === 'gone')) workspaceGone()
  }, [panel, current, sheetUnder, workspaceGone])
  useEffect(() => {
    if (workspaceOpen) clearAsked(workspaceOpen)
  }, [workspaceOpen])
  // Channel panels follow the open channel, and close on pages that aren't channels.
  useEffect(() => {
    if (asked) setPanel((p) => {
      if (!p || !('channelId' in p) || p.kind === 'threads' || p.kind === 'workspace' || p.kind === 'search') return p
      if (!current || current === 'inbox') return null
      return p.kind === 'split' ? (p.channelId === current ? null : p) : { ...p, channelId: current }
    })
  }, [current])
  useEffect(() => keyboardBack(editMessage), [])
  // A chat gone to by a key (the switcher, Alt and an arrow, Back) has the keyboard in its box, as in Discord, when nothing else
  // has it. So has it once what a key closed (a panel, Settings) was opened with nothing in use.
  useEffect(() => {
    let here = true
    const give = () => {
      if (!current || !keyLast() || isPhone()) return
      afterPress(() => requestAnimationFrame(() => {
        const box = here && keyLast() && document.activeElement === document.body && !layerOpen() && messageBox()
        if (box && !box.disabled) lendBox(box)
      }))
    }
    give()
    const free = watchLayers(give)
    return () => { here = false; free() }
  }, [current])
  // Create Thread: a message in the channel starts one, so open the channel at its message box.
  const starting = useRef<{ to: string; from: string | null } | null>(null)
  const startThread = (channelId: string) => {
    starting.current = { to: channelId, from: current }
    setCurrent(channelId)
    setDrawer(false)
    setPanel(null)
  }
  // The route changes once the panel's own step back has landed: the box is the one drawn with it.
  useLayoutEffect(() => {
    const start = starting.current
    if (!start || panel || (current === start.from && current !== start.to)) return
    starting.current = null
    const box = current === start.to ? messageBox() : null
    if (box) focusBox(box)
  })
  const togglePanel = (next: { kind: 'pins' | 'links' | 'threads' | 'members' | 'workspace'; channelId: string }) => setPanel((p) => (p?.kind === next.kind && 'channelId' in p && p.channelId === next.channelId ? null : next))
  sessionActions.links = (channelId) => setPanel({ kind: 'links', channelId })
  sessionActions.asked = (channelId) => setPanel({ kind: 'asked', channelId })
  sessionActions.threads = (channelId) => setPanel({ kind: 'threads', channelId })
  // A phone's member list is a drawer over the chat (PanelDrawer), as Discord's; the swipe from
  // the chat's edge (usePhoneSwipes) still pulls it in from the side.
  const members = (channelId: string) => (isPhone() ? setPanel({ kind: 'members', channelId, modal: true }) : togglePanel({ kind: 'members', channelId }))
  sessionActions.members = (channelId) => (isPhone() ? members(channelId) : setPanel({ kind: 'members', channelId }))
  sessionActions.channelPage = (channelId) => setPanel({ kind: 'channel', channelId })
  // Phones, from the list or a thread's card: a chat with no messages here yet slides in once they are (or after
  // OPEN_WAIT_MS), not as an empty skeleton they then land on mid-slide or after it.
  // The finger down on the row has
  // asked for them already. A later tap wins.
  const whenReady = (id: string, go: () => void) => {
    const turn = ++opening.current
    if (isPhone() && id !== current && /^\d+$/.test(id) && !store.data.messages[id]?.list.length) {
      // The selected row can disappear before its page is ready. An
      // unrelated deletion elsewhere should not cancel this tap.
      const viewer = store.data.viewerVersion, known = store.channel(id)
      askChat(id)
      setAwaited({ id, turn })
      void store.messagesReady(id, OPEN_WAIT_MS).then(() => {
        setAwaited((c) => (c?.turn === turn ? null : c))
        if (turn === opening.current && viewer === store.data.viewerVersion && (!known || store.channel(id))) go()
        else chatGone(id)
      })
      return
    }
    go()
  }
  // A thread opened from its channel sits beside it on desktop (Discord's split view).
  sessionActions.openThread = (id) => {
    if (isPhone() || current === id) whenReady(id, () => { setCurrent(id); if (isPhone()) setDrawer(false) })
    else {
      if (panel?.kind !== 'split' || panel.channelId !== id) askChat(id)
      setPanel({ kind: 'split', channelId: id })
    }
  }
  // A computer's column beside the chat stays.
  sessionActions.leaveFor = (id) => {
    if (panel && (isPhone() || panelCoversChat() || panel.kind === 'agents' || panel.kind === 'machines')) closeFor(id)
  }
  sessionActions.services = () => setPanel({ kind: 'machines', tab: 'services' })
  sessionActions.inbox = () => setPanel((p) => (p?.kind === 'inbox' ? null : { kind: 'inbox' }))
  sessionActions.search = (channelId, q) => setPanel({ kind: 'search', ...(channelId && { channelId }), ...(q && { q }) })
  sessionActions.mentions = channelId => setPanel({ kind: 'mentions', channelId })
  // A request link (#/requests/<id>, from an agent or the CLI) opens the Inbox where it waits, For you,
  // and #/inbox opens Mentions: a link names its tab, whatever tab the Inbox was left on.
  useEffect(() => {
    const onHash = (followed: boolean) => {
      const mentions = location.hash === '#/inbox'
      const page = /^#\/settings\/(secrets|backup|health|add-device)$/.exec(location.hash)?.[1]
      if (!mentions && !page && !/^#\/requests\/[0-9a-f]{12}$/.test(location.hash)) return
      const back = current?.startsWith('x:') ? `#/x/${current.slice(2)}` : current ? `#/c/${current}` : '#'
      history.replaceState(history.state, '', back)
      // A link followed in the app added an entry: not a Back step of its own (layers.ts).
      if (followed) linkEntry()
      if (page) return sessionActions.settings?.(page)
      setPanel({ kind: 'inbox', start: mentions ? 'mentions' : 'you', opened: Date.now() })
    }
    onHash(false)
    const followed = () => onHash(true)
    window.addEventListener('hashchange', followed)
    return () => window.removeEventListener('hashchange', followed)
  }, [current])
  sessionActions.scheduled = scheduledChannelId => setPanel({ kind: 'agents', tab: 'scheduled', scheduledChannelId })
  const [jumpTo, setJumpTo] = useState<{ channelId: string; messageId: string; nonce: number; link?: boolean } | null>(null)
  // A message link (#/c/<channel>/<message>) opens the channel and jumps to the message.
  useEffect(() => {
    const onHash = (followed: boolean) => {
      const m = /^#\/c\/(\d+)\/(\d+)/.exec(location.hash)
      if (!m) return
      setJumpTo({ channelId: m[1]!, messageId: m[2]!, nonce: Date.now(), link: true })
      history.replaceState(history.state, '', `#/c/${m[1]}`)
      // To a message of the chat he is in: the entry under it shows the same chat, so it is no Back step (layers.ts).
      if (followed && entries.at > entries.first && entryRoutes.get(entries.at - 1) === m[1]) linkEntry()
    }
    onHash(false)
    const followed = () => onHash(true)
    window.addEventListener('hashchange', followed)
    return () => window.removeEventListener('hashchange', followed)
  }, [])
  const [switcher, setSwitcher] = useState<'switcher' | 'shortcuts' | null>(null)
  sessionActions.shortcuts = () => setSwitcher('shortcuts')
  // Opened by the service worker after another app shared to Vocorum (Web Share Target).
  const [shared, setShared] = useState<Shared | null>(null)
  useEffect(() => {
    if (!state?.me.id) return
    let request = 0
    const lost = () => store.fail("That share didn't arrive. Please share it again.")
    const onHash = (boot?: unknown) => {
      const read = ++request
      const at = location.hash
      if (at === '#/share' || at === '#/share-again') history.replaceState(null, '', location.pathname + location.search)
      // The hub's answer when a share arrived without the service worker: nothing was kept.
      if (at === '#/share-again') lost()
      // A share kept on this device is offered until it is sent or cancelled: again on boot,
      // after a reload or a relaunch with the dialog open.
      else if (at === '#/share' || boot === true) void readShare().then((s) => { if (read === request) setShared(s) }).catch(() => { if (read === request && at === '#/share') lost() })
    }
    onHash(true)
    window.addEventListener('hashchange', onHash)
    return () => { request++; window.removeEventListener('hashchange', onHash) }
  }, [state?.me.id, state?.guild.id])
  const endShare = (left?: Shared) => {
    setShared((now) => now === shared ? null : now)
    if (shared) void quietly(() => discardShare(shared))
    if (left) store.notice('Share discarded', { label: 'Undo', run: () => {
      if (left.owner !== inputOwner(store.data.state!)) return
      void quietly(() => keepShare(left))
      setShared((now) => now ?? left)
    } })
  }
  // A chat no list shows (a test fixture) is not a recent visit either: it opens by its link alone.
  const routeListed = Boolean(current && state && (byId(state.channels, current) || byId(state.threads, current)))
  useEffect(() => {
    if (current && current !== 'inbox' && routeListed) rememberVisit(current)
  }, [current, routeListed])
  // A link to a chat no list shows opens it by id rather than another channel.
  const lookupAccess = useStore(d => (routeListed ? undefined : d.accessVersion))
  useLayoutEffect(() => {
    if (!panel || !('channelId' in panel) || !panel.channelId || panel.kind === 'workspace') return
    if (!store.channel(panel.channelId)) setPanel(null)
  }, [panel, state, opened])
  // The open chat the hub took away closes to where the store says (its parent channel), in
  // place of its entry, so Back does not return to it. Before the lookup below can ask for it.
  // Opened from that channel, its entry is the one before: Back steps onto it, so the window does
  // not keep two of the channel's in a row, whose first Back did nothing (the withdrawn entry left
  // after it is stepped over going forward). Otherwise the entry becomes the channel's, still
  // counted as this window's (history.state kept; location.replace dropped it).
  const takenAway = useStore(d => d.withdrawn)
  useLayoutEffect(() => {
    const to = current && takenAway?.[current]
    if (!to || !store.channel(to) || /^#\/c\/(\d+)/.exec(location.hash)?.[1] !== current) return
    notPressed()
    if (entries.at > entries.first && entryRoutes.get(entries.at - 1) === to) return history.back()
    becomes(to)
    window.dispatchEvent(new Event('hashchange'))
  }, [takenAway])
  // Not while the lists are the ones this device kept: only the hub can say that a chat is not there.
  const kept = useStore((d) => d.keptAt !== undefined)
  useEffect(() => {
    if (current && /^\d+$/.test(current) && state && !kept && !routeListed && !takenAway?.[current] && !(isGuest(state) && takenAway && current in takenAway)) void store.openById(current)
  }, [current, Boolean(state), kept, routeListed, lookupAccess])
  // Discord's navigation keys. Alt+arrows walk the sidebar rows in the order shown.
  useEffect(() => {
    // From the URL, not React state: the route updates a task after the hash changes.
    const routeNow = () => {
      const id = /^#\/c\/(\d+)/.exec(location.hash)?.[1]
      return id && store.channel(id) ? id : null
    }
    const typing = (e: KeyboardEvent) => editable(e.target) && !lentBox(e.target)
    // Numbers and arrows use the same rail order. Home, when present, is first.
    // Unread conversation links and global page buttons are not server stops.
    // A server in a closed folder is one all the same, as on Discord.
    const railStops = () => [...(store.data.state?.private_channels ? [DM_GUILD] : []), ...store.guilds().map((g) => g.id)]
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const mod = modOf(e)
      if (!mod && (e.metaKey || e.ctrlKey)) return
      if (mod && !e.shiftKey && !e.altKey && keyOf(e) === 'k') {
        e.preventDefault()
        if (!e.repeat) setSwitcher((s) => (s === 'switcher' ? null : 'switcher'))
      } else if (mod && keyOf(e) === '/') {
        e.preventDefault()
        if (!e.repeat) setSwitcher((s) => (s === 'shortcuts' ? null : 'shortcuts'))
      } else if (mod && !e.altKey && keyOf(e) === (e.shiftKey ? 'u' : 'e')) {
        const button = messageBox()?.closest('.composer')?.querySelector<HTMLElement>(e.shiftKey ? '.attach' : '.emoji-button')
        if (!button) return
        e.preventDefault()
        if (e.repeat) return
        // A second press can close its own picker, but cannot operate a composer under a dialog.
        if (!layerOpen() || (button.getAttribute('aria-expanded') === 'true' && !button.closest('[inert], [aria-hidden="true"]'))) button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: e.shiftKey }))
      } else if (layerOpen()) {
        return
      } else if (mod && !e.altKey && !e.shiftKey && digitOf(e) && !isPhone() && !inShell(e.target) && !e.isComposing && e.keyCode !== 229) {
        const target = railStops()[Number(digitOf(e)) - 1]
        if (target) {
          e.preventDefault()
          pickGuildRef.current?.(target)
        }
      } else if (mod && e.altKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const items = railStops()
        const at = items.indexOf(document.querySelector<HTMLElement>('.rail')?.dataset['open'] ?? '')
        const next = items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]
        if (next) {
          e.preventDefault()
          pickGuildRef.current?.(next)
        }
      } else if (mod && !e.shiftKey && !e.altKey && (keyOf(e) === '[' || keyOf(e) === ']')) {
        e.preventDefault()
        if (keyOf(e) === '[') history.back()
        else history.forward()
      } else if (mod && !e.shiftKey && !e.altKey && keyOf(e) === 'i' && !typing(e)) {
        e.preventDefault()
        if (!e.repeat) setPanel((p) => (p?.kind === 'inbox' ? null : { kind: 'inbox' }))
      } else if (mod && !e.shiftKey && !e.altKey && (keyOf(e) === 'p' || (keyOf(e) === 'u' && !typing(e)))) {
        // Ctrl+P pins, Ctrl+U members (in the message box Ctrl+U stays underline).
        const id = routeNow()
        if (!id) return
        e.preventDefault()
        const kind = keyOf(e) === 'p' ? 'pins' : 'members'
        if (!e.repeat) setPanel((p) => (p?.kind === kind && p.channelId === id ? null : { kind, channelId: id }))
      } else if (!mod && !e.altKey && writes(e) && e.key !== ' ' && !typing(e) && !(e.target as HTMLElement).closest?.('.message')) {
        // Typing anywhere goes to the message box, as in Discord (a paste too: message-box.ts).
        const box = messageBox()
        if (box) focusBox(box)
      } else if (e.key === 'Tab' && !mod && !e.shiftKey && !e.altKey && e.target === document.body) {
        const box = resumeBox()
        if (box) {
          e.preventDefault()
          focusBox(box)
        }
      } else if (e.key === 'PageUp' && e.shiftKey && !mod && !e.altKey && e.target instanceof Element) {
        const target = e.target === document.body ? messageBox() : e.target
        if (typing(e) && !target?.matches('.composer textarea')) return
        const jump = target?.closest('.chat')?.querySelector<HTMLButtonElement>('.new-bar-jump')
        if (jump) {
          e.preventDefault()
          if (!e.repeat) jump.click()
        }
      } else if (e.altKey && (!mod || e.shiftKey) && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const stops = new Set<string>()
        const current = routeNow()
        const rows = [...document.querySelectorAll<HTMLElement>('.sidebar [data-nav]')].filter((r) => {
          const id = r.dataset['nav']!
          if (stops.has(id)) return false
          // A mention can still have a badge in a muted channel without an unread pip.
          if (e.shiftKey && id !== current && (mod ? !store.data.mentions[id] : !r.classList.contains('unread'))) return false
          stops.add(id)
          return true
        })
        const at = rows.findIndex((r) => r.dataset['nav'] === current)
        const next = rows[at < 0 ? (e.key === 'ArrowDown' ? 0 : rows.length - 1) : at + (e.key === 'ArrowDown' ? 1 : -1)]
        if (next?.dataset['nav']) {
          e.preventDefault()
          setCurrent(next.dataset['nav'])
          next.scrollIntoView({ block: 'nearest' })
        }
      } else if (e.key === 'Escape' && !e.defaultPrevented && !mod && !e.altKey && (!typing(e) || (e.target as HTMLTextAreaElement).value === '')) {
        // Nothing was open to take it: an open layer or side panel has Escape before this (layers.ts).
        const id = routeNow()
        if (!id) return
        if (e.shiftKey) {
          const guildId = store.channel(id)?.guild_id ?? store.data.state?.guild.id
          store.readAll([...(store.data.state?.channels ?? []), ...(store.data.state?.threads ?? [])].filter((c) => (c.guild_id ?? store.data.state?.guild.id) === guildId).map((c) => c.id))
        } else store.markSeen(id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setCurrent])
  // Ctrl+F: search this channel (its in: chip); Ctrl+Shift+F: every server; Ctrl+,: Settings;
  // Ctrl+Shift+M and Ctrl+Shift+D: mute and deafen, as the bar's buttons (Discord's keys).
  const startedOn = useRef<string | null>(null)
  const searchHere = useRef<string | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!modOf(e) || e.altKey) return
      // In a shell Ctrl+F goes forward one letter.
      if (e.ctrlKey && !e.shiftKey && inShell(e.target)) return
      if (keyOf(e) === 'f') {
        // Without a search of ours the browser's own finds what is on the page.
        if (isGuest(store.data.state)) return
        e.preventDefault()
        const everywhere = e.shiftKey
        pastMenus(() => {
          const field = document.querySelector<HTMLInputElement>('.search-panel:not([data-leaves]) .search-page-field input')
          if (field) {
            field.focus({ preventScroll: true })
            field.select()
            if (!everywhere) return
          }
          setPanel(everywhere ? { kind: 'search', everywhere, q: field?.value } : { kind: 'search', ...(searchHere.current && { channelId: searchHere.current }) })
        })
      } else if (keyOf(e) === ',' && !e.shiftKey) {
        e.preventDefault()
        pastMenus(() => sessionActions.settings?.())
      } else if (e.shiftKey && !isPhone() && (keyOf(e) === 'm' || keyOf(e) === 'd')) {
        e.preventDefault()
        if (!e.repeat) (keyOf(e) === 'm' ? toggleMute : toggleDeaf)()
      }
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [])

  useEffect(() => {
    store.openLine()
    windowStands()
    return () => store.closeLine()
  }, [])
  useFocusReporting(current && current !== 'inbox' ? current : null)
  // A chat opened from outside the list. The chat a phone keeps under its list is already the
  // route, so no hashchange comes to close the list over it.
  const reveal = (channelId: string) => {
    // A panel that covers the message goes as he jumps to it, so the message is what he sees: by its
    // form (Panels.tsx panelCoversChat), any panel on a phone, and on an iPad a whole page or a form
    // sheet. (Said here, not left to the sheet's Back entry noticing the page change under it.) A
    // computer's column beside the chat, and an iPad's popover, stay where they are.
    if (isPhone() || panelCoversChat()) closeFor(channelId)
    if (drawer && channelId === current) askChat(channelId)
    setCurrent(channelId)
    setDrawer(false)
  }
  useAlertsOver(current && current !== 'inbox' ? current : null)
  useNotificationClicks((channelId, messageId) => (messageId ? jump(channelId, messageId) : reveal(channelId)))
  // A list he opened a message from (Search, the Inbox and a phone's Notifications, Bookmarks, Pins,
  // Mentions) and that closed for it comes back on Back, where he was (list-place.ts), as Discord's lists
  // do: kept with the chat it lay over and that chat's entry. A jump that stays in that chat adds an entry
  // of its own, so Back has a step to take. Only the last such list; another list opened drops it.
  useLayoutEffect(() => {
    panelNow.current = panel
    const l = leaving.current ?? going.current
    leaving.current = going.current = null
    // A form he opened from one stands in its thread's Workspace, which is no list itself.
    if (panel && !(panel.kind === 'workspace' && panel.channelId === (l ?? leftList.current)?.to)) {
      if (leftList.current && panel !== leftList.current.panel) leftList.current = null
      return
    }
    if (!l) return
    leftList.current = l
    if (l.copy) pageCopy.set('page', l.copy, l.chats)
    else pageCopy.drop('page')
    // The Workspace has an entry of its own.
    if (l.same && !panel) writeEntry(() => ({ push: true, url: location.hash, state: {} }), stampEntry)
  }, [panel])
  useEffect(() => { leaving.current = null })
  useEffect(() => {
    // Back through history onto the entry the list was left from, once it has landed there.
    // Where that entry has the Workspace open, this comes: two pages at once left the chat half to the side.
    const onPop = () => afterLanding(() => {
      if (isPhone() && boardForLocation('')) return
      const l = leftList.current
      if (l && history.state?.vocorumRoute === l.entry && routeNow() === l.route && !(history.state?.layers ?? []).length) reopenList(l)
    })
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // Every Markdown block reads its text again when this context changes, so it must change
  // only when a name it resolves can. `state` itself is replaced by every presence update;
  // the lookups read it live.
  const names = useStore((d) => nameVersion(d.state))
  const users = useStore((d) => d.state?.users)
  const aliases = useStore((d) => d.state?.user_aliases)
  const roles = useStore((d) => d.state?.roles)
  const sessionThreads = useStore((d) => d.state?.sessionThreads)
  // The time format chosen in Appearance, the day and the time zone: every row's time and stamps are written again with them.
  const times = useTimes()
  const ctx: MarkdownContext = useMemo(
    () => {
      const live = () => store.data.state
      return {
        userName: nameOfUser,
        channelName: nameOfChannel,
        openUser: (raw, at) => {
          const s = live()
          const user = s?.users.find((u) => u.id === (s.user_aliases?.[raw] ?? raw))
          if (!user || !at) return false
          // A machine's bot carries the name the chat it was mentioned in shows for it.
          const here = currentRef.current ? store.channel(currentRef.current) : undefined
          setLinkSheet(profileSheet({ user, machine: writerMachine(user, machineOf(s, here)) }, beside(at, 'right'), here?.id ?? null))
          return true
        },
        userMenu: (raw, at, el) => {
          const s = live()
          const user = s?.users.find((u) => u.id === (s.user_aliases?.[raw] ?? raw))
          if (!user) return
          const here = currentRef.current ? store.channel(currentRef.current) : undefined
          setLinkSheet(userMenu({ user, machine: writerMachine(user, machineOf(s, here)) }, at, beside(el, 'right'), here?.id ?? null, setLinkSheet))
        },
        openChannel: (id) => setCurrent(id),
        openMessage: (channelId, messageId) => {
          setJumpTo({ channelId, messageId, nonce: Date.now() })
          setCurrent(channelId)
        },
        openRole: (id, at) => {
          const channelId = currentRef.current
          if (channelId) setRoleSheet({ id, channelId, at: beside(at, 'right') })
        },
        // Of a server's own pages there are its channels and its roles, for who may change them.
        serverPage: (page) => {
          const s = live(), id = s && currentGuild(s).id
          const section = page !== 'customize' || !id ? null : can(P.MANAGE_CHANNELS, null, id) ? 'channels' : can(P.MANAGE_ROLES, null, id) ? 'roles' : null
          return section && (() => sessionActions.settings?.(section))
        },
        placeIcon: (id) => { const s = live(), channel = s && byId(s.channels, id); return s && byId(s.threads, id) ? 'thread' : channel ? kindIcon(channel) : 'hash' },
        role: roleById,
        sessionThread: (sessionId) => live()?.sessionThreads?.[sessionId] ?? null,
        selectOptions: (type, channelTypes, channelId) => {
          const state = live()
          if (!state) return []
          // Only what belongs where the menu is: the hub hands a bot nothing of another server.
          const here = channelId ? store.channel(channelId) : undefined
          const users = peopleIn(state, here).map((u) => ({ label: u.global_name ?? u.username, value: u.id, description: u.bot ? 'App' : `@${u.username}` }))
          const roles = rolesIn(state, here).map((r) => ({ label: `@${r.name}`, value: r.id, description: 'Role' }))
          if (type === 5) return users
          if (type === 6) return roles
          if (type === 7) return [...users, ...roles]
          const wanted = channelTypes?.length ? new Set(channelTypes) : new Set([0, 2, 5, 10, 11, 12, 13, 15, 16])
          return allChats(state)
            .filter((c) => wanted.has(c.type) && !c.thread_metadata?.archived && sameGuild(state, here, c))
            .map((c) => ({ label: `${c.type >= 10 && c.type <= 12 ? '' : '#'}${plain(nameOfChannel(c.id) ?? '')}`, value: c.id, description: (c.parent_id && nameOfChannel(c.parent_id)) || undefined }))
        },
        linkMenu: ({ url, channelId, label }, at) =>
          setLinkSheet({
            at,
            title: channelId ? plain(live()?.threads.find((c) => c.id === channelId)?.name ?? live()?.channels.find((c) => c.id === channelId)?.name ?? 'Link') : 'Link',
            subtitle: label ?? url,
            groups: [
              [
                ...(channelId ? [{ label: 'Go to Channel', icon: live()?.threads.some((c) => c.id === channelId) ? 'thread' as const : 'hash' as const, run: () => setCurrent(channelId) }] : []),
                { label: W.openLink, icon: 'external' as const, run: () => void openOutside(url) },
                { label: W.copyLink, icon: 'copy' as const, run: () => void copyText(url) },
                ...('share' in navigator ? [{ label: 'Share Link', icon: 'share' as const, run: () => void navigator.share({ url }).catch(() => {}) }] : []),
              ],
            ],
          }),
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the values are read live; these say when a name or what times hang on changed
    [names, users, aliases, roles, sessionThreads, setCurrent, times],
  )

  if (!state)
    return <Splash />
  const page = pageAt(current, state.hub_owner === true)
  const leaveList = (channelId: string) => {
    if (panel && RETURNING.has(panel.kind)) {
      const page = isPhone() ? pageOverAll() : undefined
      leaving.current = { panel, route: current, to: channelId, entry: entries.at, same: channelId === current, listed: isPhone() && drawer, page: Boolean(page), copy: page && ghost(page), chats: page && chatsIn(page, 'channelId' in panel ? panel.channelId : undefined) }
    }
  }
  // A thread picked in a channel's Threads. A computer's popout is no place to come back to.
  const openThread = (id: string) => whenReady(id, () => {
    if (isPhone() || panelCoversChat()) leaveList(id)
    closeFor(id)
    setCurrent(id)
    setDrawer(false)
  })
  // One picked in Linked sessions: a list over the chat goes for it as Threads does; a computer's column stays beside it.
  const openLinked = (id: string) => (isPhone() || panelCoversChat() ? openThread(id) : (setCurrent(id), setDrawer(false)))
  const jump = (channelId: string, messageId: string) => {
    leaveList(channelId)
    setJumpTo({ channelId, messageId, nonce: Date.now() })
    reveal(channelId)
  }
  const fromInbox = (channelId: string, messageId: string) => { jump(channelId, messageId); setPanel(null) }
  const fromAgents = (channelId: string, messageId: string) => { closeFor(channelId); jump(channelId, messageId) }
  const wanted = current ?? (/^#?\/?$/.test(location.hash) ? closedAt[guildPick] : undefined)
  const routed = wanted && (byId(state.channels, wanted) ?? byId(state.threads, wanted) ?? opened[wanted])
  // An alert pressed as the app starts names a message this device has not kept: the hub is asked for it once it is
  // there, not refused it meanwhile.
  const jumpNow = kept && jumpTo?.link && !store.data.messages[jumpTo.channelId]?.list.some((m) => m.id === jumpTo.messageId) ? null : jumpTo
  // Direct messages picked with none open: their own empty page, not some server's channel.
  const unresolved = Boolean(current && /^\d+$/.test(current) && !routed)
  // Shared until now. Asking again would not bring it back.
  const unshared = Boolean(unresolved && isGuest(state) && takenAway && current! in takenAway)
  const dmHome = !page && guildPick === DM_GUILD && !routed && !unresolved
  // A link to a chat no list has: nothing in its place until the hub says what it is.
  const asking = unresolved && !unshared && current && current.length <= 20 && opened[current] === undefined
  const guildIds = [...store.guilds().map((g) => g.id), ...(state.private_channels ? [DM_GUILD] : [])]
  // An empty server must not inherit another server's chat or search target.
  const chooseChannel = !current && location.hash === '#/channels'
  const inPick = (c: Channel) => !guildIds.includes(guildPick) || (c.guild_id ?? state.guild.id) === guildPick
  // Opened with no chat in the address, the one it began with stays: a word or a share elsewhere does not turn the page he reads.
  const began = startedOn.current ? [...state.channels, ...state.threads].find((c) => c.id === startedOn.current && inPick(c)) : undefined
  const channel = page || dmHome || unresolved || chooseChannel ? undefined : routed || began || firstChat(state, inPick)
  startedOn.current = routed ? null : channel?.id ?? null
  searchHere.current = channel?.id ?? null
  // The server shown in the sidebar: the open channel's, else the one picked last.
  const activeGuild = guildIds.includes(guildPick) ? guildPick : channel?.guild_id && guildIds.includes(channel.guild_id) ? channel.guild_id : state.guild.id
  // Reads the hub's live lists: the sidebar can keep an earlier copy of this callback.
  const pickGuild = (id: string) => {
    // A slow channel request from the previous server no longer owns navigation.
    ++opening.current
    const state = store.data.state!
    setGuildPick(id)
    localStorage.setItem(guildKey, id)
    setRailHeld({ at: current, entry: null })
    if (isPhone()) return
    const last = JSON.parse(localStorage.getItem(lastKey) ?? '{}')[id] as string | undefined
    const belongs = (c: Channel) => (c.guild_id ?? state.guild.id) === id
    const available = (c: Channel) => !isDm(c) || !dmClosed(c.id, store.data.closedDms, store.lasts)
    const target = [...state.channels, ...state.threads].find((c) => c.id === last && belongs(c) && available(c)) ?? (id === DM_GUILD ? newest(state.channels.filter(c => isDm(c) && available(c))) : firstChat(state, belongs))
    // The server's own press: also a chat a rail entry owns is the server's now.
    if (target) {
      setRailHeld({ at: target.id, entry: null })
      setCurrent(target.id)
    }
    // No conversations yet: leave the open channel for the direct messages' own page.
    else if (id === DM_GUILD) goTo('#/dms')
    else {
      goTo('#/')
      takeRoute.current?.()
    }
  }
  pickGuildRef.current = pickGuild
  // A rail entry is picked as a server is: on a phone its list comes, and a row of that opens its page.
  const pickEntry = (id: string) => {
    if (!isPhone() || !extensions.find((e) => e.id === id)?.rail?.Column) return open(`x:${id}`)
    ++opening.current
    setRailHeld({ at: current, entry: id })
  }
  const open = (id: string) => {
    if (drawer) return whenReady(id, () => openNow(id))
    opening.current++
    openNow(id)
  }
  const openNow = (id: string) => {
    // The chat already open, from the list: no route change follows to say the list was left.
    if (id === current) {
      listed.current = false
      if (drawer) askChat(id)
    }
    // Tapped on the list while it was still sliding in: a chat opened from the list, as any row is.
    if (navTurn(0)) listed.current = true
    setModal(null)
    setRailHeld(null)
    setCurrent(id)
    setDrawer(false)
  }
  const chatId = channel && ![2, 4, 15].includes(channel.type) ? channel.id : null

  useLeftShells()
  useNamedFaces()

  // Where you are, for the desktop app's title bar and the browser tab (Discord's "#general | Server").
  // A chat opened from a rail entry's own column is still that entry's place, not its server's.
  const placeEntry = page ?? (railPick ? extensions.find((e) => e.id === railPick) : undefined)
  const placeName = placeEntry ? (placeEntry.title ?? placeEntry.id) : activeGuild === DM_GUILD ? 'Direct Messages' : (store.guilds().find((g) => g.id === activeGuild)?.name ?? state.guild.name)
  const here = page || !channel ? null : isDm(channel) ? `@${dmName(channel, state.me.id)}` : THREAD_TYPES.has(channel.type) ? plain(channel.name ?? '') : `#${channel.name ?? ''}`
  const selectedRole = roleSheet && channel?.id === roleSheet.channelId && here ? rolesIn(state, channel).find(r => r.id === roleSheet.id) : null
  if (roleSheet && !selectedRole) setRoleSheet(null)
  const holders = selectedRole && channel ? new Set(state.members?.[channel.guild_id ?? state.guild.id]?.filter(m => m.roles.includes(selectedRole.id)).map(m => m.user_id)) : null
  const placeGuild = placeEntry || activeGuild === DM_GUILD ? null : (store.guilds().find((g) => g.id === activeGuild) ?? null)
  const placeMark: PlaceMark | null = placeEntry ? null : activeGuild === DM_GUILD ? { glyph: 'chat' } : { image: guildPicture(placeGuild), initials: initials(placeName) }
  const placeKey = JSON.stringify(placeMark)
  const hubName = useHubName()
  useEffect(() => setPlace({ text: placeName, mark: placeMark }), [placeName, placeKey])
  const title = here && activeGuild !== DM_GUILD ? `${here} | ${placeName}` : here ?? placeName
  useEffect(() => () => setPlace(null), [])
  // Pressed in a list: its chat is here now, and the form stands over it.
  const leftForm = useLeftForm(chatId ?? undefined)
  useEffect(() => { if (leftForm) (setModal(leftForm), leaveForm(null)) }, [leftForm])
  // On a phone under the list he is at the list.
  usePlaceAloud(drawer ? null : chatId, drawer ? 'Channels' : here ?? placeName, placeName)

  return (
    <div className="app" ref={columnSlides}>
      <WaitingCount title={hubName ? `${title} | ${hubName}` : title} />
      <OfflineNotice chat={chatId && !page ? 'head' : 'foot'} listed={drawer} phone={phone} />
      <Notices />
      <MediaExport />
      {/* Discord's first Tab stop: straight to the conversation. */}
      <button className="skip-link" onClick={() => (messageBox() ?? document.querySelector<HTMLElement>('.messages'))?.focus()}>
        Skip to the conversation
      </button>
      <Tooltips />
      <WalkHost open={open} list={showList} chat={chatId} />
      <WhenHost />
      <RenameHost />
      <SignInHost />
      <BulkModelHost />
      <OpenDashboard.Provider value={showDashboard}>
        <Profiler id="sidebar" onRender={rendered}>
          <Sidebar state={state} current={page ? current : (channel?.id ?? null)} coming={awaited?.turn === opening.current ? awaited.id : undefined} open={drawer} onOpen={open} ctx={ctx} guild={activeGuild} onGuild={pickGuild} onEntry={pickEntry} onSwitch={() => setSwitcher('switcher')} onThreads={(channelId) => setPanel({ kind: 'threads', channelId, modal: true })} railPick={railPick} />
        </Profiler>
      </OpenDashboard.Provider>
      {page?.Page ? (
        <page.Page key={`x${page.id}`} onMenu={showChannels} onOpen={open} />
      ) : channel && (channel.type === 2 || (phone && isDm(channel) && room === channel.id)) ? (
        <VoiceView
          key={`v${channel.id}`}
          channel={channel}
          state={state}
          onMenu={showChannels}
          // The room's own chat: the same Chat as everywhere, without a second header.
          chat={(onClose) => (
            <Chat
              key={`vc${channel.id}`}
              channel={channel}
              state={state}
              ctx={ctx}
              onMenu={() => {}}
              onModal={(m) => setModal(m)}
              jumpTo={jumpNow?.channelId === channel.id ? jumpNow : null}
              onJumpStarted={(request) => setJumpTo((pending) => pending === request ? null : pending)}
              split={{ onClose, headless: true }}
              onSearch={() => setPanel({ kind: 'search' })}
              onPins={() => setPanel({ kind: 'pins', channelId: channel.id })}
              onLinks={() => setPanel({ kind: 'links', channelId: channel.id })}
              onThreads={() => setPanel({ kind: 'threads', channelId: channel.id })}
              onMembers={() => setPanel({ kind: 'members', channelId: channel.id })}
            />
          )}
        />
      ) : channel && channel.type === 15 ? (
        <Forum key={`f${channel.id}`} channel={channel} state={state} onMenu={showChannels} onOpen={open} onSearch={() => setPanel({ kind: 'search', ...(!isDesktop() && { channelId: channel.id }) })} />
      ) : channel && !(channel.type === 4) ? (
        <Chat
          // Every sibling here has its own key prefix: a panel keyed by the same id as the
          // chat makes React leave the old chat on screen when the channel changes.
          key={`c${channel.id}`}
          channel={channel}
          state={state}
          ctx={ctx}
          onMenu={showChannels}
          onModal={(m) => setModal(m)}
          jumpTo={jumpNow?.channelId === channel.id ? jumpNow : null}
          onJumpStarted={(request) => setJumpTo((pending) => pending === request ? null : pending)}
          onSearch={() => setPanel({ kind: 'search', ...((!isDesktop() || isDm(channel)) && { channelId: channel.id }) })}
          open={panel && !(panel.kind === 'threads' && panel.modal) && (!('channelId' in panel) || panel.channelId === channel.id || panel.kind === 'threads') ? panel.kind : null}
          onPins={() => togglePanel({ kind: 'pins', channelId: channel.id })}
          onLinks={() => togglePanel({ kind: 'links', channelId: channel.id })}
          onThreads={() => togglePanel({ kind: 'threads', channelId: channel.parent_id && state.threads.some((t) => t.id === channel.id) ? channel.parent_id : channel.id })}
          onMembers={() => members(channel.id)}
          onWorkspace={() => { const open = workspaceOpen === channel.id; setBoardLocation(state.me.id, channel.id, !open) }}
        />
      ) : (
        <section className="chat no-channel" role="main">
          <ChannelsButton onMenu={showChannels} />
          {chooseChannel ? <Empty icon="hash" title="Choose a channel" /> : unshared ? <Empty icon="hash" title="This is no longer shared with you" /> : unresolved && current ? (
            asking ? (unanswered === current ? <NotLoaded reads={() => store.openById(current, true)} meanwhile={<PageWaits label="Loading" />}>Couldn't load this conversation.</NotLoaded> : <PageWaits label="Loading" />) : <Empty icon="hash" title="Channel unavailable">
              Check the link or your access.{' '}
              {current.length <= 20 && <button className="link-button" onClick={() => void store.openById(current, true)}>Try again</button>}
            </Empty>
          ) : dmHome ? (
            <NoConversation state={state} onNew={(at) => setLinkSheet(newDmSheet(state, at, open))} />
          ) : can(P.MANAGE_GUILD, null, activeGuild) ? (
            <Welcome name={state.guilds?.find((g) => g.id === activeGuild)?.name ?? state.guild.name} />
          ) : isGuest(state) ? (
            <Empty icon="hash" title="Nothing shared yet">What is shared with you shows here.</Empty>
          ) : (
            <Empty icon="hash" title="No channels yet">Channels shared with you show here.</Empty>
          )}
        </section>
      )}
      {linkSheet && <Sheet spec={linkSheet} onClose={() => setLinkSheet(null)} />}
      {selectedRole && roleSheet && holders && channel && <Sheet opening={roleSheet} onClose={() => setRoleSheet(null)} spec={{
        title: `@${selectedRole.name}`, at: roleSheet.at,
        groups: [holders.size ? peopleIn(state, channel).filter(u => holders.has(u.id)).map(user => ({
          label: user.global_name ?? user.username,
          run: () => setLinkSheet(profileSheet({ user }, roleSheet.at, roleSheet.channelId)),
        })) : [{ label: 'No members', disabled: true, run: () => {} }]],
      }} />}
      <ShellMark place="page" current={current} onOpen={open} />
      <CallPill state={state} current={channel?.id ?? null} listed={drawer} onOpen={open} />
      <TalkCall state={state} onOpen={open} />
      <IncomingCalls state={state} onOpen={open} />
      <LogOutHost />
      <DockDialogs onOpen={open} />
      <DockAsks />
      <PairLinkHost />
      <NameNewHub />
      <YourName />
      <OtherCallHost />
      <ShareHost />
      <ConnectHost />
      <PersonHost />
      <DeleteNotices />
      <OpenHereNotice />
      <ConfirmHereNotice />
      <Notice state={state} current={current} onOpen={(channelId, messageId) => jump(channelId, messageId)} />
      {pageOf && (() => {
        const page = (
        <ChannelPage
          key={`cp${pageOf}`}
          channelId={pageOf}
          ctx={ctx}
          onClose={() => {
            if (!isPhone() && current === pageOf) returnTitle.current = document.querySelector('.app > .chat .chat-header .chat-title')
            setPanel(null)
          }}
          // On a phone the jump sends it on its way (closeFor).
          onJump={(c, m) => { jump(c, m); if (!isPhone()) setPanel(null) }}
          onOpen={(id) => { closeFor(id); setCurrent(id); setDrawer(false) }}
          onOpenThread={openThread}
          onCreate={() => startThread(pageOf)}
          onSearch={() => setPanel({ kind: 'search', channelId: pageOf })}
        />
        )
        // A phone: the page is a drawer over the chat, as Discord's; an iPad keeps the whole screen.
        return isPhone() ? <PanelDrawer key={`cpd${pageOf}`} place={`cpd${pageOf}`} under={panel?.kind !== 'channel'} title={plain(store.channel(pageOf)?.name ?? 'Channel')} onClose={() => setPanel(null)}>{page}</PanelDrawer> : page
      })()}
      {panel?.kind === 'links' && <OverPage.Provider value={isPhone() && Boolean(panel.from)}><LinksPanel key={`l${panel.channelId}`} channelId={panel.channelId} onClose={closeOver} onOpen={openLinked} onJump={jump} /></OverPage.Provider>}
      {panel?.kind === 'asked' && <OverPage.Provider value={isPhone() && Boolean(panel.from)}><AskedPanel key={`q${panel.channelId}`} thread={panel.channelId} onClose={closeOver} onJump={jump} /></OverPage.Provider>}
      {panel?.kind === 'split' && channel && (() => {
        const thread = state.threads.find((t) => t.id === panel.channelId)
        if (!thread || thread.id === channel.id) return null
        return (
          <aside className="side-panel split-panel" data-column="" role="complementary" aria-label="Thread">
            <ThreadDivider />
            <Chat
              key={`split-${thread.id}`}
              channel={thread}
              state={state}
              ctx={ctx}
              onMenu={() => {}}
              onModal={(m) => setModal(m)}
              jumpTo={null}
              split={{ onClose: () => setPanel(null) }}
              onSearch={() => setPanel({ kind: 'search' })}
              onPins={() => setPanel({ kind: 'pins', channelId: thread.id })}
              onLinks={() => setPanel({ kind: 'links', channelId: thread.id })}
              onThreads={() => setPanel({ kind: 'threads', channelId: channel.id })}
              onMembers={() => setPanel({ kind: 'members', channelId: thread.id })}
            />
          </aside>
        )
      })()}
      {panel?.kind === 'inbox' && <InboxPanel start={panel.start} opened={panel.opened} guildId={placeGuild?.id} onClose={() => setPanel(null)} onJump={fromInbox} onOpen={(id, at) => { if (at) return fromInbox(id, at); closeFor(id); setCurrent(id); setDrawer(false) }} onForm={toForm} />}
      {(panel?.kind === 'agents' || panel?.kind === 'machines') && (
        <DashboardPanel key={panel.kind} view={panel} show={setPanel} onClose={closeOver}
          onOpen={(id, at) => { if (at) return fromAgents(id, at); leaveList(id); closeFor(id); open(id) }} onForm={toForm} onJump={fromAgents}
          services={<ServicesForView key={page ? `x${page.id}` : 'chat'} page={page} channel={channel} onClose={() => setPanel(null)} onOpen={id => { closeFor(id); open(id) }} />} />
      )}
      {panel?.kind === 'mentions' && store.channel(panel.channelId) && can(P.READ_MESSAGE_HISTORY, panel.channelId) && <ChatMentions key={panel.channelId} channelId={panel.channelId} onClose={() => setPanel(null)} onJump={jump}/>}
      {panel?.kind === 'threads' && <ThreadsPanel key={`t${panel.channelId}${panel.modal ? 'm' : ''}`} modal={panel.modal} channelId={panel.channelId} onClose={closeOver} onOpen={openThread} onCreate={() => startThread(panel.channelId)} />}
      {panel?.kind === 'workspace' && channel?.id === panel.channelId && sheetUnder.at !== 'gone' && <WorkspacePopover key={`w${panel.channelId}.${panel.anew ?? 0}.${sheetUnder.turn}`} channelId={panel.channelId} ctx={ctx} leaves={panel.leaves || sheetUnder.at === 'goes'} onGone={() => { workspaceGone(); setSheetUnder((was) => (was.at ? { ...was, at: 'gone' } : was)) }} onClose={() => { setBoardLocation(state.me.id, panel.channelId, false) }} onJump={jump} />}
      {panel?.kind === 'search' && <OverPage.Provider value={isPhone() && Boolean(panel.from)}><SearchPanel key={`search:${state.bot.id}:${state.me.id}`} initial={panel.q} scope={{ guildId: panel.everywhere ? null : activeGuild, channelId: panel.channelId ?? null }} onClose={closeOver} onJump={jump} onOpen={(id) => (closeFor(id), open(id))} /></OverPage.Provider>}
      {panel?.kind === 'members' && (panel.modal && isPhone()
        ? <PanelDrawer key={`md${panel.channelId}`} place={`md${panel.channelId}`} title="Members" onClose={() => setPanel(null)}><MembersPanel channelId={panel.channelId} onClose={() => setPanel(null)} /></PanelDrawer>
        : <MembersPanel key={`m${panel.channelId}`} channelId={panel.channelId} onClose={() => setPanel(null)} />)}
      {panel?.kind === 'pins' && <PinsPanel key={`p${panel.channelId}`} channelId={panel.channelId} ctx={ctx} onClose={() => setPanel(null)} onJump={(c, m) => { jump(c, m); setPanel(null) }} />}
      {switcher === 'switcher' && <QuickSwitcher current={channel?.id ?? null} onOpen={open} onGuild={pickGuild} onClose={() => setSwitcher(null)} />}
      {/* Its close lands after its exit: by then Ctrl+K may have put the switcher in its place. */}
      {switcher === 'shortcuts' && <ShortcutSheet onClose={() => setSwitcher((s) => (s === 'shortcuts' ? null : s))} />}
      {shared && shared.owner === inputOwner(state) && <ShareDialog key={shared.id} shared={shared} onClose={endShare} onSent={(id) => { endShare(); open(id) }} />}
      {modal && modal.channelId === channel?.id && (
        <ModalDialog
          modal={modal}
          ctx={ctx}
          onClose={() => setModal(null)}
          onAgain={() => setModal(modal)}
          onResult={(result) => {
            if (result.type === 9 && result.data) setModal({ channelId: modal.channelId, messageId: modal.messageId, data: result.data })
          }}
        />
      )}
    </div>
  )
}

/** The hub knows this device or this person no more: he was signed out from elsewhere (401, as the app's shell says it),
 *  or removed from the hub. Any other refusal can pass, and takes nothing from him. */
const removed = (e: unknown) => e instanceof ApiError && e.reason === 'not-a-member'
const turnedAway = (e: unknown) => removed(e) || (e instanceof ApiError && e.status === 401)
// So long the hub has to itself as the app starts: where it answers by then, what the device kept is not drawn first.
const KEPT_AFTER_MS = 150
const OUT_MS = 15_000
/** What answers holds another certificate than the one this app was paired with (the app checks it): the hub moved to
 *  another address or was set up anew, or it is not his hub. Waiting ends neither. Apps up to 0.2.98 say it in words only. */
const strange = (e: unknown) => e instanceof ApiError && (e.reason === 'certificate' || /certificate has changed since this app/.test(e.message))
// A bare 401 can be a refusal that passes: it counts, and takes the kept chats, once it is said again so long after the first.
const AGAIN_MS = 10_000
// One that has not answered by then has its card.
const CARD_MS = 3000

export function App() {
  const [phase, setPhase] = useState<'loading' | 'login' | 'ready' | 'error'>('loading')
  useLayoutEffect(() => { if (phase !== 'loading') isBack() }, [phase])
  // Signed in but in no server (never added, or removed from the last one): nothing to
  // open, and nothing wrong to retry.
  const noServer = useStore((d) => d.state !== null && !d.state.guild)
  const guest = useStore((d) => isGuest(d.state))
  // The time he takes to sign in is none of the app's start.
  useEffect(() => { if (phase === 'login' || noServer) forgetStart() }, [phase, noServer])
  // Main publishes the inbox total. These two confirmed screens have no Main.
  // A slow or unreachable hub tells us nothing about the last count.
  useAppBadge(phase === 'login' || (phase === 'ready' && noServer) ? 0 : null)
  const [error, setError] = useState('')
  // The hub is not the trouble: the system keeps the app's sign-in key back.
  const [keyKept, setKeyKept] = useState<KeyKept | null>(null)
  // Nor is it with a certificate this app does not know: he adds the device again, or finds out what answers.
  const [newCert, setNewCert] = useState(false)
  // The hub's first answer can take long (a phone off home Wi-Fi, a dead kept connection, a hub
  // restarting): the first check is not waited on behind the splash for more than 3 s, and checks
  // never pile up behind one that still waits.
  const [slow, setSlow] = useState(false)
  const checking = useRef<Promise<void> | null>(null)
  // He left the card to add this device again: no answer or refusal of the hub takes the page he types in away.
  const adding = useRef(false)
  // Since when the hub refuses this device in a way that can pass (AGAIN_MS).
  const refusedSince = useRef<number>(undefined)
  // A try is out (the first, at launch, too): the card's ring turns instead of counting.
  const [trying, setTrying] = useState(true)
  // Open on what this device kept (kept-start.ts) until the hub answers, which is asked for all the while.
  const kept = useStore((d) => d.keptAt !== undefined)
  // The hub's own state on its way, and whether the hub or this device's key said no before what was kept was read.
  const coming = useRef<Promise<unknown>>(undefined), refused = useRef(false)
  const openKept = () => store.openKept(coming.current).then((open) => {
    if (open && !refused.current) setPhase((now) => (now === 'loading' || now === 'error' ? 'ready' : now))
    return open
  }, () => false)
  // True once he is in. `seen`: he has just signed in, and what comes next waits until he has seen that. A hub slow to
  // answer then has its card, as at a start.
  const check = async (seen?: Promise<unknown>) => {
    const late = seen && window.setTimeout(() => { setPhase((now) => (now === 'login' ? 'loading' : now)); setSlow(true) }, CARD_MS)
    // One that is out asked before he had.
    if (seen) await checking.current
    if (checking.current || adding.current || loggingOut()) return window.clearTimeout(late)
    let over = () => {}
    checking.current = new Promise((done) => { over = done })
    const began = performance.now()
    setTrying(true)
    try {
      // The state is asked for with the sign-in check, not after its answer: nothing in the request
      // depends on it, and the hub refuses a device that is not signed in (so nothing of the hub's
      // reaches a signed-out one; the check then says which screen to show).
      if (!store.data.state) store.openLine(true)
      let state = coming.current = store.loadState()
      state.catch(() => {})
      refused.current = false
      // So is the chat in the address: his place in it would wait a whole answer more.
      const chat = /^#\/c\/(\d+)$/.exec(location.hash)?.[1]
      if (chat) store.askFirst(chat, state)
      let away: unknown = null
      const ask = () => api.status().catch((e) => { away = e; if (turnedAway(e)) return { signedIn: false, device: null, open: false, local: false }; throw e })
      let status: Awaited<ReturnType<typeof api.status>> = await ask()
      if (!status.signedIn && status.open) {
        await api.openSignIn()
        status = await ask()
        // Signed in only now: the state asked before was refused.
        state = coming.current = store.loadState()
        state.catch(() => {})
      }
      if (adding.current || loggingOut()) return
      if (!status.signedIn) {
        // A revoked device keeps none of the person's chats.
        // Removed from the hub, it keeps nothing of his at all: he will not send what waits here.
        const gone = removed(away) || (status.reason === 'not-a-member' && (Boolean(store.data.state) || await store.hasKept()))
        // What this device kept does not say that he was in: one that can pass leaves him on it, and the next try asks again.
        const kept = store.data.keptAt !== undefined, now = performance.now()
        const sure = !away || gone || (Boolean(store.data.state) && !kept) || now - (refusedSince.current ?? now) >= AGAIN_MS
        refusedSince.current = away ? refusedSince.current ?? now : undefined
        if (kept && !sure) return
        const cleared = gone ? clearDevice() : sure ? forgetMessages() : undefined
        if (gone) setWhyOut('You no longer have access here.')
        else if (away || store.data.state) setWhyOut('This device was signed out.')
        refused.current = true
        if (!store.data.state) {
          store.closeLine()
          return setPhase('login')
        }
        // Nor are they left on the screen.
        await cleared
        return location.reload()
      }
      signedIn.local = Boolean(status.local)
      refusedSince.current = undefined
      setWhyOut(null)
      await state
      await seen
      // Not before he is let in: the card is there until then, and would say something else.
      setNewCert(false)
      setPhase('ready')
      return true
    } catch (e) {
      if (adding.current || loggingOut()) return
      const key = e instanceof ApiError && isKeyKept(e.reason) ? e.reason : null
      // Only while the hub is away: one that answers and refuses says so, over what was kept too. And a key that is
      // kept back is his to free: the card says so, which what was kept would hide.
      if (!key && !strange(e) && hubAway(e) && (store.data.keptAt !== undefined || await openKept())) return
      if (hubAway(e)) unanswered(e instanceof ApiError ? e.why : null, performance.now() - began)
      refused.current = true
      if (!store.data.state) store.closeLine()
      setError(failureText(e))
      setKeyKept(key)
      setNewCert(strange(e))
      setPhase('error')
    } finally {
      window.clearTimeout(late)
      checking.current = null
      over()
      setTrying(false)
    }
  }
  useEffect(() => void check(), [])
  useEffect(() => {
    if (phase !== 'loading') return setSlow(false)
    let over = false
    // What this device kept is there at once, and what is new lands on it as on a return. The card comes after 3 s where it
    // kept nothing.
    let timer = window.setTimeout(() => void openKept().then((open) => {
      if (!open && !over) timer = window.setTimeout(() => setSlow(true), CARD_MS - KEPT_AFTER_MS)
    }), KEPT_AFTER_MS)
    return () => { over = true; window.clearTimeout(timer) }
  }, [phase])
  // The hub ends the line of a device it lets in no more, and to the page that looks like a hub out of reach. So while
  // the line is down it is asked whether he is still signed in: if not, his chats do not stay on the screen.
  const down = useStore((d) => Boolean(d.eventsClosed) && !d.online)
  useEffect(() => {
    if (phase !== 'ready' || kept || !down) return
    let timer: number | undefined, over = false
    let before = false
    const ask = async () => {
      const [out, sure] = await api.status().then((s) => [!s.signedIn, true], (e) => [turnedAway(e) || strange(e), removed(e)])
      if (over) return
      if (out && (sure || before)) await check()
      before = out!
      if (!over) timer = window.setTimeout(ask, out && !sure ? AGAIN_MS : OUT_MS)
    }
    void ask()
    return () => { over = true; window.clearTimeout(timer) }
  }, [phase, kept, down])
  // The app's shell says 401 for every refusal, also for one that passes (Tailscale did not know the device for a moment):
  // then he is let in again without a press.
  useEffect(() => {
    if (phase !== 'login' || !native || !whyOut()) return
    const soon = window.setTimeout(() => void check(), AGAIN_MS), timer = window.setInterval(() => void check(), 60_000)
    return () => { window.clearTimeout(soon); window.clearInterval(timer) }
  }, [phase])
  // The network came back or changed (the app renewed its connections): ask again at once.
  useEffect(() => {
    if (phase !== 'error' && phase !== 'loading' && !kept) return
    const again = () => void check()
    window.addEventListener('vocorum:hub-fresh', again)
    window.addEventListener('vocorum:line-heard', again)
    window.addEventListener('online', again)
    return () => {
      window.removeEventListener('vocorum:hub-fresh', again)
      window.removeEventListener('vocorum:line-heard', again)
      window.removeEventListener('online', again)
    }
  }, [phase, kept])
  // A hub that is restarting or out of reach: try again on its own every few seconds, counted
  // from the try that failed. The card's ring shows the same clock (retry.ts).
  const left = useRetry((phase === 'error' || kept) && !trying, () => void check())
  // Without a server nothing of the app is up that listens. Taken into one, or shared with again, he is let in by itself;
  // signed out meanwhile, he is told so.
  useEffect(() => {
    if (!noServer || phase !== 'ready' || kept) return
    let timer: number | undefined
    const look = () => {
      window.clearTimeout(timer)
      // One that is on its way may have asked before this.
      if (checking.current) timer = window.setTimeout(look, 300)
      else void check()
    }
    store.closeLine()
    const close = connectEvents((t) => { if (t === 'ACCESS_CHANGED' || t === 'GUILD_CREATE') look() }, () => {}, (online) => { if (!online) look() })
    return () => { window.clearTimeout(timer); close() }
  }, [noServer, phase, kept])
  // The card: the hub did not answer, or has not yet for 3 s. When it answers, the card stays one
  // moment over what comes next (the app, or sign-in), its line closing, and fades into it. So does sign-in over the app.
  const unreachable = phase === 'error' || (phase === 'loading' && slow), signingIn = phase === 'login'
  const [was, setWas] = useState({ unreachable, signingIn })
  const [back, setBack] = useState(false), [entered, setEntered] = useState(false)
  if (was.unreachable !== unreachable || was.signingIn !== signingIn) {
    setWas({ unreachable, signingIn })
    // He left it to add the device again: nothing is connected.
    if (was.unreachable !== unreachable) setBack(!unreachable && !(newCert && signingIn))
    if (was.signingIn !== signingIn) setEntered(was.signingIn && phase === 'ready')
  }
  const locked = keyKept ? keyKeptWords(keyKept, appPlatform()) : phase === 'error' ? accountRefused(error) : null
  // The press has the app ask the system for its key at once; the tries by the clock wait for its minute.
  const press = () => void (keyKept ? signInApp().catch(() => {}) : Promise.resolve()).then(() => check())
  const card = (unreachable || back) && (
    <HubUnreachable
      state={!unreachable ? 'back' : trying ? 'trying' : 'waiting'}
      left={left}
      whole={RETRY_MS / 1000}
      wears={keyKept ? 'key' : locked ? 'warn' : undefined}
      hub={newCert ? 'warn' : undefined}
      title={newCert ? NEW_CERTIFICATE.title : locked?.title}
      note={newCert ? NEW_CERTIFICATE.note : locked ? locked.note : phase !== 'error' || /can't reach the hub/i.test(error) ? undefined : error}
      onTry={press}
      onAdd={newCert ? () => { adding.current = true; setPhase('login') } : undefined}
      onGone={() => setBack(false)}
    />
  )
  // What stands over what comes next keeps its place in here: it goes on from where it is.
  return (
    <>
      {phase === 'loading' && !slow && <Splash />}
      {phase === 'ready' && (noServer ? (
        <>
          <First state="joined" role="status">
            {guest ? (
              <Head title="Nothing shared now"><p>What is shared with you shows here by itself.</p></Head>
            ) : (
              <Head title="No servers yet"><p>Ask the person who runs the hub to add you.</p></Head>
            )}
            <div className="first-choices">
              <button className="button success wide" onClick={() => void check()}>
                Check again
              </button>
              <Rows>
                {!guest && <Row icon="handset" onClick={() => sessionActions.settings?.('add-device')}>Add a device</Row>}
                <OtherHubs />
                <Row icon="signout" red onClick={() => void signOut()}>Log Out</Row>
              </Rows>
            </div>
          </First>
          <SettingsHost />
        </>
      ) : <Navigation />)}
      {signingIn && <Notices />}
      {(signingIn || entered) && (
        <Login
          again={newCert}
          onBack={newCert ? () => location.reload() : undefined}
          onDone={newCert ? (seen) => Promise.allSettled([forgetMessages(), seen]).then(() => { location.reload(); return true }) : check}
          gone={entered}
          onGone={() => setEntered(false)}
        />
      )}
      {card}
    </>
  )
}
