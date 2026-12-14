import { ALL_MARKS, markBit, MarkHalo, ThreadFilter, useThreadFilter } from './ThreadFilter.tsx'
// App shell: passkey gate, channel list with sessions hung under projects,
// message pane. On phones the list is a full screen and a thread pushes over it.

import { memo, Fragment, Profiler, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ago } from './SettingsKit.tsx'
import { elapsedRun } from './run-clock.ts'
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { api, connectEvents, signedIn, type Channel, type Guild, type HubState, type LinkKind, type PresenceStatus, type SessionSummary, type User } from './api.ts'
import { STOP_WAIT_MS, whenHubAnswers } from './hub-away.ts'
import { CustomStatusModal, liveCustom, ownStatus, STATUS_TEXT, StatusItems } from './Status.tsx'
import { Avatar, DmAvatar, machineIcon } from './Avatar.tsx'
import { Chat } from './Chat.tsx'
import { Overview } from './Overview.tsx'
import { useScrollAnchor } from './scroll-anchor.ts'
import { extensions, type ClientExtension, type RailEntry } from './extensions.tsx'
import { SettingsHost } from './Settings.tsx'
import { can, canInvite, channelIcon, isPrivate, P } from './perms.ts'
import { FirstSteps } from './FirstSteps.tsx'
import { ChatMentions, Empty, Inbox, InboxPanel, ScheduledPanel, LinksPanel, MembersPanel, PinsPanel, ServicesPanel, ThreadsPanel, panelShut, type ServicesScope } from './Panels.tsx'
import { ChannelPage } from './ChannelPage.tsx'
import { below, beside, Sheet, sessionActions, usePress, type SheetAction, type SheetAt, type SheetSpec } from './Sheet.tsx'
import type { MarkdownContext } from './markdown.tsx'
import { ModalDialog, type OpenModal } from './Modal.tsx'
import { peopleIn, rolesIn, sameGuild } from './scope.ts'
import { signOut } from './signout.ts'
import { forgetMessages } from './message-cache.ts'
import { byId, DM_GUILD, dmName, dmUser, isDm, machineNamed, machineOf, nameVersion, snowflakeGt, store, THREAD_TYPES, machineName, sameValues, useLasts, useMachineName, usePresence, usePresences, useSession, useStore, mentionTotal, sessionCounts, userById } from './store.ts'
import { alertActions, bellSheet, effective, threadActions, useFocusReporting, useNotificationClicks } from './notify.ts'
import { native, shareOrigin } from './native.ts'
import { setPlace, useAlertsTarget, type PlaceMark } from './TitleBar.tsx'
import { HubUnreachable } from './HubUnreachable.tsx'
import { RETRY_MS, useRetry } from './retry.ts'
import { NativeLogin } from './NativeLogin.tsx'
import { HubUpdateBadge } from './HubUpdate.tsx'
import { deviceName, loginError } from './login.ts'
import { explain, Tooltips } from './Tooltip.tsx'
import { ThreadCard, useThreadCard } from './ThreadCard.tsx'
import { BulkModelHost, modelActions } from './ModelMenus.tsx'
import { BulkBar, bulkSheet } from './BulkBar.tsx'
import { pickClick, selection, useSelection } from './bulk.ts'
import './thread-bulk.ts'
import { WhenHost } from './When.tsx'
import { RenameHost, renameThread } from './RenameThread.tsx'
import { WorkspacePopover } from './WorkspacePopover.tsx'
import { BOARD_AUTO_OPEN, WORKSPACE_OPEN, boardForLocation, holdBoardShut, setBoardLocation } from './board-route.ts'
import { clearAsked, markAsked } from './board-asks.ts'
import { profileSheet, selfSheet } from './Profile.tsx'
import { QuickSwitcher, rememberVisit, ShortcutSheet } from './Switcher.tsx'
import { CreateChannelDialog } from './CreateChannel.tsx'
import { wasTitle } from './thread-names.ts'
import { discardShare, readShare, ShareDialog, type Shared } from './Share.tsx'
import { PHONE, dropKeyboard, isPhone, useDesktop, useMediaQuery } from './viewport.ts'
import { navScrollTo, navScrolls, onNavRest } from './nav-scroll.ts'
import { chatStack, ghost, show, snapshots } from './chat-stack.ts'
import { fingerSpeed, navFrame, navTiming } from './nav-motion.ts'
import { LoadingMark } from './components.tsx'
import { initColumns, keys, startResize, toggleColumn, useColumnKeys, useColumns, type ColumnId } from './columns.ts'

initColumns()
import { CountBadge } from './CountBadge.tsx'
import { Icon, type IconName } from './icons.tsx'
import { layerOpen, useLayer } from './layers.ts'
import { editable, focusBox, messageBox } from './message-box.ts'
import { E } from './emoji.tsx'
import { Forum } from './Forum.tsx'
import { Notice } from './Notice.tsx'
import { CallPill, VoicePeople, VoiceStrip, VoiceView } from './Voice.tsx'
import { plain, displayName, motion, topicText } from './text.ts'
import { indexThreads, isActiveThread, newestThreadFirst, recentUntil, snowflakeTime } from './thread-list.ts'
import { useLinkedList } from './linked-list.ts'
import { drawn, listen, rendered } from './perf.ts'
import { waitsToRetry } from './retrying.ts'
import { useRowState } from './working.ts'
import { askLogOut, LogOutHost } from './LogOut.tsx'
import { PairLinkHost } from './PairLinkNotice.tsx'
import { SearchPanel } from './SearchPage.tsx'
import { haptic, prepareHaptic } from './haptics.ts'
import { accentChoices, chosenAccent, saveAccent, savedAccent } from './accent.ts'
import { SelfCard } from './SelfCard.tsx'


// Themes live in themes.ts (/theme.js applies the saved one before the first paint).

// A pairing link (#pair=CODE) opens straight onto creating this device's passkey. The
// fragment is read once and cleared so the code never stays in the address bar or history.
const PAIR_CODE = (() => {
  const code = /^#pair=([A-Z0-9]{10})$/.exec(location.hash)?.[1] ?? null
  if (/^#pair=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search)
  return code
})()

function Login({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState(PAIR_CODE ?? '')
  const [pairing, setPairing] = useState(PAIR_CODE !== null)
  // Advanced: a name for this device instead of the one it gives itself (iPad (Safari)).
  const [named, setNamed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ on: 'signin' | 'pair'; text: string } | null>(null)
  const run = async (on: 'signin' | 'pair', fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      onDone()
    } catch (e) {
      setError({ on, text: loginError(e) })
    } finally {
      setBusy(false)
    }
  }
  if (native) return <NativeLogin onDone={onDone} />
  const pairError = error?.on === 'pair' ? error.text : null
  return (
    <div className="login">
      <div className="login-card">
        <div className="login-head">
          <h1>{pairing ? 'Pair this device' : 'Vocorum'}</h1>
          <p>{pairing ? 'Create a passkey on this device to finish.' : "Sign in with this device's passkey."}</p>
        </div>
        {!pairing && (
          <>
            <button
              className="button success wide"
              disabled={busy}
              onClick={() =>
                void run('signin', async () => {
                  const { challengeId, options } = await api.loginOptions()
                  await api.login(challengeId, await startAuthentication({ optionsJSON: options }))
                })
              }
            >
              Sign in with passkey
            </button>
            {error?.on === 'signin' && <p className="login-error" role="alert">{error.text}</p>}
            <div className="login-divider">
              <span>New device</span>
            </div>
          </>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void run('pair', async () => {
              const { challengeId, options } = await api.registerOptions(code, named?.trim() || deviceName())
              await api.register(challengeId, await startRegistration({ optionsJSON: options }))
            })
          }}
        >
          <label className={`login-label${pairError ? ' bad' : ''}`} htmlFor="pairing-code">
            Pairing code
            {pairError && <span role="alert"> · {pairError}</span>}
          </label>
          <input id="pairing-code" className="code-input" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} />
          {named !== null && (
            <>
              <label className="login-label" htmlFor="device-name">
                This device's name
              </label>
              <input id="device-name" className="code-input link" value={named} maxLength={64} placeholder={deviceName()} onChange={(e) => setNamed(e.target.value)} autoComplete="off" />
            </>
          )}
          <button className={`button wide${pairing ? ' success' : ''}`} disabled={busy || code.trim().length < 6} autoFocus={pairing}>
            {pairing ? 'Create passkey' : 'Pair this device'}
          </button>
        </form>
        {pairing ? (
          <button className="link-button login-help" onClick={() => setPairing(false)}>
            This device already has a passkey? Sign in
          </button>
        ) : (
          <>
            <p className="login-help">No code? On a device that is signed in, open Settings, Devices, Add a device.</p>
            {named === null && (
              <button className="link-button login-help" onClick={() => setNamed('')}>
                Advanced setup
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

// Markdown and keyboard listeners depend on this callback. Navigation does not
// capture the current route, so a background activity update need not replace it.
// A route asked for here is taken at once, in the same render as whatever the same tap changes
// (the list closing): the browser's hashchange comes a task later and then finds it taken. Taken
// from that event, a row tapped on a phone closed the list a render before its chat came, so the
// slide set off on the chat being left and the new one, drawn in its place, snapped in (Xipz,
// item 31). Back, links and the address bar still arrive by the event.
const takeRoute: { current: (() => void) | null } = { current: null }
// The longest a tapped chat waits for its first messages before it slides in anyway. On his iPhone
// a chat not in memory took about 400 ms from the hub (chat-open in Mac performance's push table,
// 9 Dec), and the finger down on the row has asked for it some 100 ms before the tap; a wait past
// this reads as the tap not taken.
const OPEN_WAIT_MS = 250
function navigate(next: string) {
  location.hash = next === 'overview' || next === 'inbox' ? `#/${next}` : next.startsWith('x:') ? `#/x/${next.slice(2)}` : `#/c/${next}`
  takeRoute.current?.()
}

// Runs as the route changes, before anything renders for the new one (the chat stack's copy).
const beforeRoute: { current: ((next: string | null) => void) | null } = { current: null }

function useRoute(): [string | null, (id: string) => void] {
  const read = () => (location.hash === '#/overview' ? 'overview' : location.hash === '#/inbox' ? 'inbox' : /^#\/x\/[\w-]+$/.test(location.hash) ? `x:${location.hash.slice(4)}` : (/^#\/c\/(\d+)/.exec(location.hash)?.[1] ?? null))
  const [id, setId] = useState(read)
  useEffect(() => {
    let taken = read()
    const onHash = () => {
      const next = read()
      if (next === taken) return
      taken = next
      beforeRoute.current?.(next)
      setId(next)
    }
    takeRoute.current = onHash
    window.addEventListener('hashchange', onHash)
    return () => {
      takeRoute.current = null
      window.removeEventListener('hashchange', onHash)
    }
  }, [])
  return [id, navigate]
}

// The thread tree: one continuous trunk from under the project to the last elbow.
function Tree({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      // A folded list under the last thread has no branch of its own.
      const end = el.lastElementChild as HTMLElement | null
      const last = end && !end.offsetHeight ? (end.previousElementSibling as HTMLElement | null) : end
      setHeight(last ? last.offsetTop + last.offsetHeight / 2 - 4 : 0)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  })
  return (
    <div className="tree">
      <i className="trunk" style={{ height }} />
      <div ref={ref}>{children}</div>
    </div>
  )
}

function UserPanel({ state }: { state: HubState }) {
  const [open, setOpen] = useState(false)
  const [customOpen, setCustomOpen] = useState(false)
  // Phones: his own profile as a sheet, as Discord's iPhone app opens it, in place of the menu.
  const [self, setSelf] = useState<SheetSpec | null>(null)
  const [accent, setAccent] = useState(savedAccent)
  const me = state.users.find((u) => u.id === state.me.id)
  const name = me?.global_name ?? me?.username ?? 'You'
  const status = ownStatus(state, usePresence(state.me.id))
  const custom = liveCustom(state.user_status?.custom_status)
  // A phone's bar has the form of Discord's You Bar (phone-list.css): there his name has its chevron.
  const phone = useMediaQuery(PHONE)
  // Drawn again when the custom status expires, whether or not the hub says so.
  const expires = custom?.expires_at
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!expires) return
    const timer = window.setTimeout(() => redraw((n) => n + 1), Math.min(expires - Date.now() + 1, 2 ** 31 - 1))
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
  // and does only that, as a menu does on iOS: the tap does not go on to what lies under it.
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || panel.current?.contains(e.target) || (e.target instanceof Element && e.target.closest('.modal-layer, .sheet-layer, [role=dialog]'))) return
      setOpen(false)
      const eat = (c: Event) => { c.preventDefault(); c.stopPropagation() }
      document.addEventListener('click', eat, { capture: true, once: true })
      window.setTimeout(() => document.removeEventListener('click', eat, true), 700)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [open])
  // A long press on himself, as Discord's You Bar: on his avatar, straight into Settings (NAV0200);
  // anywhere else on the bar, his status at once (NAV0197). A tap is as before.
  const statusPress = usePress((at) => {
    const face = trigger.current?.querySelector('.member-avatar')?.getBoundingClientRect()
    if (face && at.x >= face.left && at.x <= face.right && at.y >= face.top && at.y <= face.bottom) return void sessionActions.settings?.()
    setStatusSheet({
    title: 'Set Status',
    groups: [[
      ...(['online', 'idle', 'dnd', 'invisible'] as const).map((s) => ({ label: STATUS_TEXT[s], radio: true, checked: (state.user_status?.status ?? 'online') === s, run: () => void store.setUserStatus({ status: s }).catch(store.say) })),
    ], [{ label: liveCustom(state.user_status?.custom_status)?.text ?? 'Set Custom Status', icon: 'smile' as const, run: () => setCustomOpen(true) }]],
    })
  })
  const [statusSheet, setStatusSheet] = useState<SheetSpec | null>(null)
  const alertsTarget = useAlertsTarget()
  const alerts = !phone && alertsTarget
  const pick = (value: string) => {
    setAccent(value)
    saveAccent(value)
  }
  return (
    <div className="user-panel" ref={panel}>
      <button ref={trigger} className="user-panel-me" {...statusPress} onClick={() => {
        if (isPhone() && me) return setSelf(selfSheet(me, {
          onCustom: () => setCustomOpen(true),
          settings: () => sessionActions.settings?.(),
          addDevice: () => sessionActions.settings?.('devices'),
          signOut: signedIn.local ? undefined : () => void signOut(),
          accent: { value: savedAccent, pick },
        }))
        setOpen(!open)
        setAccent(savedAccent())
      }} aria-expanded={open} aria-label="Settings" title="Settings">
        <span className="member-avatar">
          <Avatar id={state.me.id} name={name} size="panel" version={me?.avatar} />
          <SystemLight status={status} />
        </span>
        <span className="user-panel-name">
          <span className="user-panel-line">
            <span>{name}</span>
            {phone && <Icon name="down" size={16} />}
            {/* Shown only while this page records how he uses the app (telemetry.ts marks the page's root). */}
            <i className="recording-mark" role="img" aria-label="Recording how you use the app" title="Recording how you use the app. Kept on your hub only; turn it off in Settings, Privacy." />
          </span>
          <small>{custom?.text ?? (status === 'online' ? state.device.name : STATUS_TEXT[status])}</small>
        </span>
      </button>
      {statusSheet && createPortal(<Sheet spec={statusSheet} onClose={() => setStatusSheet(null)} />, document.body)}
      {alerts ? createPortal(<><HubUpdateBadge /><InboxButton desktop /></>, alerts) : <InboxButton />}
      <ScheduledButton />
      <ServicesButton />
      {!alerts && <HubUpdateBadge />}
      {open && (
        <SelfCard name={name} device={state.device.name} handle={me?.username} status={STATUS_TEXT[status]} mark={status} custom={custom?.text}
          face={<><Avatar id={state.me.id} name={name} size="panel" version={me?.avatar} /><SystemLight status={status} /></>}
          presence={<StatusItems state={state} onDone={close} onCustom={() => setCustomOpen(true)} />}
          colours={accentChoices(accent).map((c) => (
            <button key={c.id} className={`menu-item${chosenAccent(accent) === c.id ? ' on' : ''}`} onClick={() => pick(c.value)}>
              <i className="swatch" style={{ background: c.hex }} /> {c.name}
            </button>
          ))}>
          <button className="menu-item" onClick={() => (close(), sessionActions.settings?.())}>
            <Icon name="gear" size={20} /> User Settings
          </button>
          <button className="menu-item" onClick={() => (close(), sessionActions.settings?.('devices'))}>
            <Icon name="phone" size={20} /> Add a device
          </button>
          {!signedIn.local && (
            <button className="menu-item red" onClick={() => (close(), askLogOut())}>
              <Icon name="signout" size={20} /> Log Out
            </button>
          )}
        </SelfCard>
      )}
      {self && <Sheet spec={self} onClose={() => setSelf(null)} />}
      {customOpen && <CustomStatusModal state={state} onClose={() => setCustomOpen(false)} />}
      <SettingsHost />
    </div>
  )
}

const NO_MACHINES: never[] = []
const NO_STATES: Record<string, SessionSummary['state']> = {}

// The system light is connectivity: green when this device reaches the hub and every
// machine is up, amber when a machine is offline, red when the hub can't be reached.
// Services show on their own button. Hover or focus shows the detail.
function SystemLight({ status }: { status: PresenceStatus }) {
  const online = useStore((d) => d.online)
  // Machine and service health are the hub owner's; others see the hub and this device.
  const machines = useStore((d) => (d.state?.hub_owner === false ? NO_MACHINES : d.machines))
  const push = useStore((d) => d.state?.notifications?.push_subscribed)
  const icons = useStore((d) => d.state?.machine_icons)
  const named = useMachineName()
  // Connectivity only: the hub and the machines. Services have their own button.
  const down = machines.filter((m) => m.online === false)
  const level = !online ? 'red' : down.length ? 'amber' : 'green'
  const headline = !online ? 'Can’t reach the hub, retrying' : down.length ? `${down.map((m) => named(m.name)).join(', ')} offline` : 'Connected'
  return (
    <span className={`system-light ${level} ${status}`} tabIndex={0} role="status" aria-label={level === 'green' ? `${headline}, ${STATUS_TEXT[status]}` : headline}>
      <i />
      <span className="system-pop" role="tooltip">
        <b>{headline}</b>
        <span className="sys-row">
          <i className={online ? 'ok' : 'bad'} />
          Hub {online ? 'connected' : 'disconnected'}
        </span>
        {machines.map((m) => (
          <span key={m.name} className="sys-row">
            <i className={m.online === false ? 'bad' : m.online ? 'ok' : 'idle'} />
            {machineIcon(icons, m.name, 'avatar') && <img className="sys-icon" src={machineIcon(icons, m.name, 'avatar')!} alt="" />}
            {named(m.name)} {m.online === false ? 'offline' : m.online ? 'online' : 'unknown'}
            {m.running + m.waiting > 0 && <span className="num muted"> · {m.running} running, {m.waiting} waiting</span>}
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

// Everything waiting on you across every server, as one count.
function useInboxCount() {
  const mentions = useStore((d) => mentionTotal(d.mentions))
  const waiting = useStore((d) => { const c = sessionCounts(d.sessions); return c.waiting + c.failed })
  const requests = useStore((d) => d.requests.filter((r) => r.status === 'pending' && r.expires_at > Date.now()).length)
  const due = useStore((d) => (d.reminders ?? []).filter((r) => r.due).length)
  const more = extensions.reduce((sum, e) => sum + (e.useInboxCount?.() ?? 0), 0)
  return mentions + waiting + requests + due + more
}

// The same count on the installed app's icon, where the platform has app badges.
function useAppBadge() {
  const count = useInboxCount()
  useEffect(() => {
    if (!('setAppBadge' in navigator)) return
    void (count ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => {})
  }, [count])
}

// The three marks of the user panel say what their counts count, the same three ways: a mouse's
// hover and a keyboard's focus (Tooltips reads the title), and a hold on a touch screen (explain).
function PanelMark({ kind, label, icon, onOpen, children }: { kind: string; label: string; icon: IconName; onOpen: () => void; children?: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null)
  const held = usePress(() => explain(button.current))
  return (
    <button ref={button} className={`icon-button ${kind}-button`} {...held} onClick={onOpen} aria-label={label} title={label}>
      <Icon name={icon} />
      {children}
    </button>
  )
}

// The inbox bell: everything waiting on him.
function InboxButton({ desktop = false }: { desktop?: boolean }) {
  const count = useInboxCount()
  if (desktop) return (
    <button className="icon-button inbox-button" title="Inbox" aria-label={count ? `Inbox: ${count} waiting for you` : 'Inbox'} onClick={() => sessionActions.inbox?.()}>
      <Icon name="inbox" size={20} />
      <CountBadge count={count} />
    </button>
  )
  return (
    <PanelMark kind="inbox" icon="bell" label={count ? `Inbox: ${count} waiting for you` : 'Inbox'} onOpen={() => sessionActions.inbox?.()}>
      <CountBadge count={count} />
    </PanelMark>
  )
}

// Everything planned on every server and machine (messages, reminders, routines): the bell's
// control, with the quiet count, opening the Scheduled drawer.
function ScheduledButton() {
  const planned = useStore((d) => d.scheduled.filter((s) => s.status === 'pending').length + (d.reminders ?? []).filter((r) => !r.due).length + d.routines.reduce((n, m) => n + m.routines.length, 0))
  return (
    <PanelMark kind="scheduled" icon="clock" label={planned ? `Scheduled: ${planned} planned` : 'Scheduled'} onOpen={() => sessionActions.scheduled?.()}>
      <CountBadge count={planned} quiet />
    </PanelMark>
  )
}

// Services on the hub machine: the bell's control. A red count on its top-right corner for what
// needs attention (failed or restarting), a grey (quiet) one on its bottom-right for what is
// healthy (running, or a timer waiting for its time); each hidden at 0.
function ServicesButton() {
  const services = useStore((d) => d.services)
  if (!services?.length) return null
  const failed = services.filter((s) => s.status === 'failed' || s.status === 'restarting').length
  const healthy = services.filter((s) => s.status === 'running' || s.status === 'waiting').length
  const label = ['Services', [failed && `${failed} failed`, healthy && `${healthy} healthy`].filter(Boolean).join(', ')].filter(Boolean).join(': ')
  return (
    <PanelMark kind="services" icon="server" label={label} onOpen={() => sessionActions.services?.()}>
      <CountBadge count={failed} />
      <CountBadge count={healthy} quiet />
    </PanelMark>
  )
}

// What a finger moves gets a layer of its own for as long as it is moved: the compositor then only
// slides what is already drawn. Without one, each move of the finger has the whole chat (or the
// list) drawn again before it can be shown where it now is, which is what made a swipe stutter
// where a tap on Back, which the compositor runs by itself, did not.
const LIFTED = 'transform, filter'
const lift = (...els: Array<HTMLElement | null | undefined>) => { for (const el of els) if (el && el.style.willChange !== LIFTED) el.style.willChange = LIFTED }
const lower = (...els: Array<HTMLElement | null | undefined>) => { for (const el of els) if (el) el.style.willChange = '' }
// The --nav token in ms (the build may write it in seconds).
const navMs = () => {
  const token = getComputedStyle(document.documentElement).getPropertyValue('--nav').trim()
  return (parseFloat(token) || 0) * (token.endsWith('ms') ? 1 : 1000)
}
let navRun: { to: number; from: number; anims: Animation[]; end?: () => void; held?: boolean; release?: () => void; then?: () => void } | null = null
// Where a running slide is now; it stops there and hands its place back.
function navStop(): number | null {
  const run = navRun
  if (!run) return null
  navRun = null
  const eased = run.anims[0]?.effect?.getComputedTiming().progress
  run.release?.()
  run.end?.()
  for (const a of run.anims) a.cancel()
  delete document.documentElement.dataset['stack']
  return run.from + (run.to - run.from) * (eased ?? 1)
}
// `end` runs when the slide finishes or is cut short by another one. `pair` moves another two
// the same way: a chat over the one before it (chat-stack.ts).
// `then`: what the slide shows is only said once it is over (the end of a swipe). Said at the
// start, the page drew the list or the chat again while the slide was setting off, the slide's
// first frame came after that and was most of the way there: on the iPhone a let-go moved
// 150 to 250 pt in one frame. The slide holds its last frame until the page has caught up
// (the next slide asked for to the same place lets it go, or a second passes).
function navSlide(from: number, to: number, end?: () => void, pair?: { top: HTMLElement; under: HTMLElement }, then?: () => void, velocity = 0) {
  if (navRun?.to === to && !end) {
    if (navRun.held) navStop()
    return
  }
  from = navStop() ?? from
  const root = document.documentElement
  const list = pair?.under ?? document.querySelector<HTMLElement>('.sidebar')
  const page = pair?.top ?? document.querySelector<HTMLElement>('.app > .chat')
  const style = getComputedStyle(root)
  // The end of a swipe has less of the way to go and takes less time, never under half, and sets
  // off at the finger's speed (navTiming).
  const { duration: ms, easing } = navTiming(navMs(), getComputedStyle(root).getPropertyValue('--nav-ease').trim() || 'ease-out', from, to, velocity)
  if (!list || !page || !(ms > 0) || from === to) {
    end?.()
    return void then?.()
  }
  const timing = { duration: ms, easing, fill: 'both' as const }
  const [a, b] = [navFrame(from), navFrame(to)]
  const run: NonNullable<typeof navRun> = { from, to, end, then, anims: [list.animate([a.list, b.list], timing), page.animate([a.page, b.page], timing)] }
  // Taken over from a finger: it runs from the let-go, not from its first frame drawn, which would
  // hold the chat still for a frame where the finger left it before it set off (item 40b).
  if (velocity) for (const x of run.anims) x.startTime = document.timeline.currentTime
  // What the hub sends meanwhile is told to the page once the slide is over (store.hold).
  run.release = store.hold()
  navRun = run
  root.dataset['stack'] = ''
  void Promise.all(run.anims.map((x) => x.finished)).then(() => {
    if (navRun !== run) return
    if (!run.then) return void navStop()
    run.held = true
    run.release?.()
    run.then()
    window.setTimeout(() => navRun === run && navStop(), 1000)
  }, () => {})
}

// A slide that says where it went only once it is over (`then`: Back, or a let-go swipe, to the
// list) overtaken by a choice made meanwhile: a row tapped while the list was still sliding in.
// Its word is dropped and it turns back to the chat from where it is. Without this the list was
// said open as the slide ended, over the chat just tapped, which then never showed.
export function navTurn(to: number): boolean {
  const run = navRun
  if (!run?.then || run.held) return false
  run.then = undefined
  if (run.to !== to) navSlide(run.from, to)
  return true
}

// Phones, on the list: swipe left to bring the conversation behind it back in from the right,
// as Discord's app does; it follows the finger and settles on the navigation curve.
function useListSwipe(enabled: boolean, onClose: () => void) {
  useEffect(() => {
    if (!enabled || !isPhone()) return
    let start: { x: number; y: number } | null = null
    let dx = 0
    let on = false
    let base = 0
    const fling = fingerSpeed()
    let past = false
    const root = document.documentElement
    const parts = () => [document.querySelector<HTMLElement>('.sidebar.open'), document.querySelector<HTMLElement>('.app > .chat')] as const
    const sideways = (el: Element | null) => {
      for (; el && el !== document.body; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true
      return false
    }
    const down = (e: TouchEvent) => {
      const t = e.target instanceof Element ? e.target : null
      start = e.touches.length === 1 && t?.closest('.sidebar.open') && !t.closest('input, textarea, .sheet-layer, .overlay, [data-swipe="off"]') && !sideways(t) && parts()[1] ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY } : null
      dx = 0
      past = false
      on = false
      fling.start(start?.x ?? 0, e.timeStamp)
    }
    const move = (e: TouchEvent) => {
      if (!start) return
      const cx = e.touches[0]!.clientX
      const x = cx - start.x
      const y = e.touches[0]!.clientY - start.y
      fling.add(cx, e.timeStamp)
      if (!on) {
        if (Math.abs(y) > 10 && Math.abs(y) > Math.abs(x)) return void (start = null)
        if (Math.abs(x) < 12 || Math.abs(x) < Math.abs(y) * 1.5) return
        if (x > 0) return void (start = null)
        on = true
        // The tap as the swipe passes its point: the engine is woken now that this is a swipe,
        // not at every finger down (a tap, a scroll and a long press are not one).
        prepareHaptic('light')
        base = (1 - (navStop() ?? 1)) * window.innerWidth
      }
      dx = Math.min(-1, x - base)
      e.preventDefault()
      // A light tap as the finger passes the point where letting go would go through, either way.
      const passed = -dx > window.innerWidth / 2
      if (passed !== past) { past = passed; haptic('light') }
      if (motion() === 'auto') return
      const [list, chat] = parts()
      if (!list || !chat) return
      const p = Math.max(0, 1 + dx / window.innerWidth)
      root.dataset['stack'] = ''
      lift(list, chat)
      list.style.transform = navFrame(p).list.transform
      list.style.filter = navFrame(p).list.filter
      chat.style.transform = navFrame(p).page.transform
    }
    const up = (e: TouchEvent) => {
      if (!start || !on) return void (start = null)
      start = null
      const speed = fling.at(e.timeStamp)
      const done = -dx > window.innerWidth * 0.3 || speed < -0.5
      const [list, chat] = parts()
      const clear = () => {
        for (const el of [list, chat]) if (el) el.style.transform = el.style.filter = ''
        lower(list, chat)
        delete root.dataset['stack']
      }
      if (motion() === 'auto') return void (done && onClose())
      navSlide(Math.max(0, 1 + dx / window.innerWidth), done ? 0 : 1, clear, undefined, done ? onClose : undefined, speed / window.innerWidth)
    }
    const offDown = listen(document, 'touchstart', down, { passive: true })
    const offMove = listen(document, 'touchmove', move, { passive: false })
    const offUp = listen(document, 'touchend', up)
    document.addEventListener('touchcancel', up)
    return () => {
      offDown()
      offMove()
      offUp()
      document.removeEventListener('touchcancel', up)
    }
  }, [enabled, onClose])
}

// Phones: swipe right on a thread to pull the session list back over it, like iOS back; swipe
// left to pull the member list in from the right as Discord's app does, and right on it to put it away.
// A panel with Back (Search, Pinned, ...) follows a swipe right off to the right, as iOS back does.
// With the list open (`listed`) only a panel over it takes a swipe.
// `stacked`: with chats on the stack (chat-stack.ts) the one before shows beneath instead of the
// list, and letting go past the mark goes back to it.
type Stacked = { under: () => HTMLElement | null; back: (under: HTMLElement) => void }
function usePhoneSwipes(enabled: boolean, listed: boolean, onOpen: () => void, pull: { current: ((open: boolean) => void) | null }, stacked: { current: Stacked | null }) {
  useEffect(() => {
    if (!enabled || !isPhone()) return
    let start: { x: number; y: number; t: number } | null = null
    let mode: 'back' | 'members' | 'close' | 'panel' | null = null
    let side: HTMLElement | null = null
    let behind: HTMLElement | null = null
    // Where a push still on its way in had got to when the finger took it over.
    let base = 0
    let dx = 0
    let still = false
    const fling = fingerSpeed()
    let past = false
    const root = document.documentElement
    const nav = () => document.querySelector<HTMLElement>('.sidebar')
    const page = () => document.querySelector<HTMLElement>('main > .chat, .app > .chat, section.chat')
    // Anything that scrolls sideways keeps the gesture: code blocks, tables, rails (not the
    // sideways scroller of the list and the chat, nav-scroll.ts).
    const scrolls = (el: Element | null) => {
      for (; el && el !== document.body && !el.matches('.app'); el = el.parentElement) if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true
      return false
    }
    const skip = (el: EventTarget | null) => !(el instanceof Element) || Boolean(el.closest('.codeblock, pre, .sheet-layer, .overlay, .settings-layer, .lightbox, input, textarea, video, audio, .composer, [data-swipe="off"]')) || scrolls(el)
    const panel = (el: EventTarget | null) => (el instanceof Element ? el.closest('.side-panel') : null)
    // Where the member list and the chat beneath it are, written on the two themselves: a
    // variable on the root is inherited, so every element of the page was styled again on each
    // move of the finger. The list is not there yet on the first move (17-links-new-divider.css
    // keeps it off screen until it is placed).
    const setPull = (open: number | null) => {
      const list = document.querySelector<HTMLElement>('.app > .members-panel')
      const chat = document.querySelector<HTMLElement>('.app > .chat')
      if (open === null) lower(list, chat)
      else lift(list, chat)
      if (list) list.style.transform = open === null ? '' : `translateX(${Math.round((1 - open) * window.innerWidth)}px)`
      if (chat) {
        chat.style.transform = open === null ? '' : `translateX(${open * -30}%)`
        chat.style.filter = open === null ? '' : `brightness(${1 - 0.45 * open})`
      }
    }
    // Beneath a panel: the chat, or the list when it is open.
    const under = () => document.querySelector<HTMLElement>('.sidebar.open') ?? page()
    const down = (e: TouchEvent) => {
      const at = panel(e.target)
      const pushed = at?.matches('.side-panel:not(.members-panel, .with-action, .popout)') && panelShut.has(at)
      if (e.touches.length !== 1 || skip(e.target) || (at && !at.matches('.members-panel') && !pushed) || (listed && !pushed)) return void (start = null)
      past = false
      start = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, t: Date.now() }
      fling.start(start.x, e.timeStamp)
      side = at instanceof HTMLElement ? at : null
      mode = pushed ? 'panel' : side ? 'close' : null
      dx = 0
    }
    const move = (e: TouchEvent) => {
      if (!start) return
      const cx = e.touches[0]!.clientX
      const x = cx - start.x
      const y = e.touches[0]!.clientY - start.y
      fling.add(cx, e.timeStamp)
      if (!mode || ((mode === 'close' || mode === 'panel') && !dx)) {
        if (Math.abs(y) > 10 && Math.abs(y) > Math.abs(x)) return void (start = null)
        if (Math.abs(x) < 12 || Math.abs(x) < Math.abs(y) * 1.5) return
        if (mode === 'close' || mode === 'panel' ? x < 0 : x < 0 && !pull.current) return void (start = null)
        // With the sideways scroller free, a swipe right on the chat is its own scroll (nav-scroll.ts).
        if (!mode && x > 0 && navScrolls() && !root.hasAttribute('data-nav-held')) return void (start = null)
        mode ??= x > 0 ? 'back' : 'members'
        // The tap as the swipe passes its point is played mid-flight: the engine is woken now that
        // this is a swipe (back, the members, a panel or the list closing), as a sheet's drag does.
        prepareHaptic('light')
        still = motion() === 'auto'
        // A push still on its way in: the finger takes it from here.
        base = mode === 'back' ? (navStop() ?? 0) * window.innerWidth : 0
        behind = mode === 'back' && !still ? (stacked.current?.under() ?? null) : null
        if ((mode === 'members' || mode === 'close') && !still) {
          root.dataset['pull'] = ''
          setPull(mode === 'close' ? 1 : 0)
          if (mode === 'members') pull.current!(true)
        }
      }
      dx = mode === 'members' ? Math.min(-1, x) : Math.max(1, x + base)
      e.preventDefault()
      // A light tap as the finger passes the point where letting go would go through, either way.
      const passed = Math.abs(dx) > window.innerWidth / 2
      if (passed !== past) { past = passed; haptic('light') }
      if (still) return
      if (mode === 'panel') {
        const below = under()
        lift(side, below)
        side!.style.transition = 'none'
        side!.style.transform = `translateX(${dx}px)`
        side!.style.boxShadow = '-12px 0 32px rgb(0 0 0 / 0.6)'
        if (below) {
          below.style.transition = 'none'
          below.style.transform = navFrame(Math.min(1, dx / window.innerWidth)).list.transform
          below.style.filter = navFrame(Math.min(1, dx / window.innerWidth)).list.filter
        }
        return
      }
      if (mode !== 'back') return setPull(mode === 'close' ? Math.max(0, 1 - dx / window.innerWidth) : Math.min(1, -dx / window.innerWidth))
      const el = behind ?? nav()
      const top = page()
      if (el && top) {
        // iOS back: the thread slides off to the right, the list (or the chat before) comes up from underneath.
        lift(el, top)
        el.style.transition = top.style.transition = 'none'
        el.style.zIndex = '0'
        el.style.transform = navFrame(dx / window.innerWidth).list.transform
        el.style.filter = navFrame(Math.min(1, dx / window.innerWidth)).list.filter
        top.style.transform = `translateX(${dx}px)`
        top.classList.add('swiping')
      }
    }
    const up = (e: TouchEvent) => {
      const was = mode
      const speed = fling.at(e.timeStamp)
      mode = null
      start = null
      if (!was || !dx) return
      if (was === 'panel') {
        const done = dx > window.innerWidth * 0.3 || speed > 0.5
        const el = side!
        const shut = panelShut.get(el)
        if (still) return void (done && shut?.())
        // The rest of the way on the navigation curve, from where the finger let go.
        const p = Math.min(1, dx / window.innerWidth)
        const to = done ? 1 : 0
        const timing = { ...navTiming(navMs(), getComputedStyle(root).getPropertyValue('--nav-ease').trim() || 'ease-out', p, to, speed / window.innerWidth), fill: 'forwards' as const }
        const below = under()
        const moves = [el.animate([{ transform: `translateX(${p * 100}%)` }, { transform: `translateX(${to * 100}%)` }], timing)]
        if (below) moves.push(below.animate([navFrame(p).list, navFrame(to).list], timing))
        void Promise.all(moves.map((m) => m.finished)).then(() => {
          // A shut panel stays off screen until it is gone; one let back keeps its place.
          if (done) shut?.()
          for (const x of done ? [below] : [el, below]) if (x) x.style.transition = x.style.transform = x.style.filter = x.style.boxShadow = x.style.willChange = ''
          for (const m of done ? moves.slice(1) : moves) m.cancel()
        }, () => {})
        return
      }
      if (was === 'members' || was === 'close') {
        // The list settles open past half its width or on a fling, as Discord's.
        const open = was === 'members' ? -dx > window.innerWidth / 2 || speed < -0.5 : !(dx > window.innerWidth / 2 || speed > 0.5)
        if (still) return void (open !== (was === 'close') && pull.current?.(open))
        root.dataset['pull'] = 'settle'
        const settle = () => {
          setPull(open ? 1 : 0)
          window.setTimeout(() => {
            delete root.dataset['pull']
            setPull(null)
            if (!open) pull.current?.(false)
          }, navMs() + 20)
        }
        // A fling can be over before the list it opens has been drawn: it comes in from off
        // screen once it has.
        if (was === 'members' && !document.querySelector('.app > .members-panel')) requestAnimationFrame(() => requestAnimationFrame(settle))
        else settle()
        return
      }
      const done = dx > window.innerWidth * 0.3 || speed > 0.5
      if (still) return done ? onOpen() : undefined
      const el = behind ?? nav()
      const top = page()
      const prior = behind
      behind = null
      if (el && top) {
        const clear = () => {
          el.style.zIndex = el.style.transform = el.style.filter = top.style.transform = top.style.transition = el.style.transition = ''
          lower(el, top)
          top.classList.remove('swiping')
        }
        // From where the finger let go, on the same curve as a tap on Back. The chat before
        // takes over once this one is off screen.
        if (prior) return navSlide(Math.min(1, dx / window.innerWidth), done ? 1 : 0, () => {
          if (done) {
            // Held where the slide ended until the chat before replaces both.
            top.style.transform = 'translateX(100%)'
            prior.style.transform = prior.style.filter = ''
            lower(prior)
            return stacked.current?.back(prior)
          }
          clear()
          prior.remove()
        }, { top, under: prior }, undefined, speed / window.innerWidth)
        navSlide(Math.min(1, dx / window.innerWidth), done ? 1 : 0, clear, undefined, done ? onOpen : undefined, speed / window.innerWidth)
      }
    }
    const offDown = listen(document, 'touchstart', down, { passive: true })
    const offMove = listen(document, 'touchmove', move, { passive: false })
    const offUp = listen(document, 'touchend', up)
    document.addEventListener('touchcancel', up)
    return () => {
      offDown()
      offMove()
      offUp()
      document.removeEventListener('touchcancel', up)
    }
  }, [enabled, listed, onOpen, pull])
}

function WorkingAge({ session }: { session: SessionSummary }) {
  const [, tick] = useState(0)
  // Wake just this label at its next displayed minute or hour, even in a quiet thread.
  useEffect(() => {
    let timer = 0
    const schedule = () => {
      const age = elapsedRun(session)
      if (age === null) return
      const unit = age < 3_600_000 ? 60_000 : 3_600_000
      timer = window.setTimeout(() => { tick((n) => n + 1); schedule() }, Math.ceil(unit - age % unit))
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [session])
  const age = elapsedRun(session)
  if (age === null || age < 60_000) return null
  return <span className="meta">{age < 3_600_000 ? `${Math.floor(age / 60_000)}m` : `${Math.floor(age / 3_600_000)}h`}</span>
}

// One mark at the edge. Activity picks its colour; unread picks the title weight.
function threadMark(state: SessionSummary['state'] | undefined, unread: boolean, retrying = false) {
  const activity = state === 'busy' || state === 'waiting' || state === 'failed' ? state : undefined
  const description = [activity && (retrying ? 'waiting to retry' : STATE_LABEL[activity]), unread && 'Unread messages'].filter(Boolean).join(', ')
  return { 'data-thread-row': '', 'data-thread-activity': activity, 'aria-description': description || undefined }
}

// Memoised: a message anywhere replaces the workspace state and redraws the sidebar, and
// each row should redraw only when its own thread, session, unread or mention count does.
const ThreadRow = memo(function ThreadRow({ thread, title, current, unread, muted, favourite, mentions, onOpen, onSheet }: { thread: Channel; title: string; current: boolean; unread: boolean; muted: boolean; favourite: boolean; mentions: number; onOpen: (id: string) => void; onSheet: (spec: SheetSpec) => void }) {
  // Its own session: one changes with every message of its agent, and only this row shows it.
  const session = useSession(thread.id)
  // Working as the chat says it (working.ts): the run, its live steps or the agent typing. The
  // summary's own busy also covers a message still unanswered, which is not an agent at work.
  const state = useRowState(thread.id, session?.state)
  const retrying = waitsToRetry(session)
  const mark = threadMark(state, unread, retrying)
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
    const [alerts, membership] = store.data.state ? threadActions(store.data.state, thread, at, onSheet, (text) => store.notice(text)) : []
    const models = modelActions(thread.id, session?.model, (spec) => onSheet({ ...spec, at }))
    onSheet({
      at,
      title,
      subtitle: [session?.project, session?.machine && machineName(session.machine), state && state !== 'idle' ? (retrying ? 'waiting to retry' : STATE_LABEL[state]) : null].filter(Boolean).join(' · '),
      badge: <i className={`st ${state ?? 'idle'}`} />,
      groups: [
        // A finger has no Ctrl or Shift: Select starts picking, then taps add and remove.
        window.matchMedia('(pointer: coarse)').matches ? [{ label: 'Select', icon: 'todo', run: () => selection.start('threads', thread.id) }] : [],
        [{ label: 'Mark as read', icon: 'eye', run: () => store.markSeen(thread.id) }],
        [{ label: favourite ? 'Remove from Favorites' : 'Add to Favorites', icon: 'star', run: () => void store.toggleFavourite(thread.id).catch(store.say) }],
        models,
        [store.isOutput(thread) ? { label: 'Show as conversation', icon: 'chat', run: () => void store.setOutput(thread, false) } : { label: 'Show as output feed', icon: 'feed', run: () => void store.setOutput(thread, true) }],
        alerts ?? [],
        [
          ...(manage ? [{ label: 'Rename', icon: 'pencil' as const, run: () => renameThread(thread.id, title) }] : []),
          { label: 'Copy link', icon: 'link', run: () => void navigator.clipboard?.writeText(`${shareOrigin()}/#/c/${thread.id}`) },
          { label: 'Edit thread', icon: 'gear', run: () => sessionActions.channelSettings?.(thread.id) },
          { label: 'Copy ID', icon: 'hash', run: () => void navigator.clipboard?.writeText(thread.id) },
          ...(manage ? [{ label: thread.thread_metadata?.archived ? 'Unarchive' : 'Archive', icon: (thread.thread_metadata?.archived ? 'unarchive' : 'archive') as 'archive', run: () => void whenHubAnswers(() => api.patchThread(thread.id, { archived: !thread.thread_metadata?.archived }), thread.thread_metadata?.archived ? 'The thread was not unarchived.' : 'The thread was not archived.').catch(store.say) }] : []),
        ],
        membership ?? [],
        state === 'busy' && store.commandsFor(thread.id).some((c) => c.name === 'abort') ? [{ label: 'Stop the run', icon: 'stop', red: true, run: () => void whenHubAnswers(() => api.command(thread.id, 'abort', []), 'The run did not stop.', STOP_WAIT_MS).catch(store.say) }] : [],
      ],
    })
  })
  return (
    <button data-nav={thread.id} {...mark} aria-selected={picked.kind === 'threads' ? isPicked : undefined} aria-current={current ? 'page' : undefined} className={`channel${current ? ' active' : ''}${unread ? ' unread' : ''}${muted ? ' muted' : ''}${thread.thread_metadata?.archived ? ' dim' : ''}${role ? ' has-role' : ''}${isPicked ? ' picked' : ''}`} onClick={(e) => {
      // Ctrl or Cmd adds or removes it, Shift adds the rows from the last picked (bulk.ts).
      const list = e.currentTarget.closest('.channel-list')
      const order = () => [...(list?.querySelectorAll<HTMLElement>('[data-thread-row][data-nav]') ?? [])].map((el) => el.dataset['nav']!)
      if (pickClick('threads', thread.id, e, order, list?.querySelector<HTMLElement>('[data-thread-row][aria-current=page]')?.dataset['nav'])) return e.preventDefault()
      selection.clear()
      onOpen(thread.id)
    }} {...press} {...card.hover}>
      {state === 'busy' && <MarkHalo/>}
      <span className="channel-name"><E>{title}</E></span>
      {thread.lifecycle === 'routine' && <span className="channel-routine" role="img" aria-label="Routine" title="Routine: started on a schedule"><Icon name="repeat" size={14} /></span>}
      {state === 'busy' && session?.runStartedAt != null && <WorkingAge session={session} />}
      {mentions > 0 && <span className="badge num" aria-label={`${mentions} mentions`}>{mentions}</span>}
      {role && <span className="channel-role">{role}</span>}
      {card.at && <ThreadCard at={card.at} out={card.out} title={title} role={role} was={was} session={session} state={state} />}
    </button>
  )
})

const LINK_LABEL: Record<LinkKind, string> = { liaison: 'liaison', parent: 'started this', spawned: 'started here', mentions: 'mentioned here', mentioned: 'mentions this' }
const LINKED_ROWS = 4
const SHORT_KIND: Record<LinkKind, string> = { liaison: 'liaison', parent: 'parent', spawned: 'child', mentions: '', mentioned: '' }
type SessionState = SessionSummary['state'] | undefined

// What a folded list hides that needs you: a session waiting for you comes before one that failed.
const needsYou = (states: SessionState[]) => (states.includes('waiting') ? 'waiting' : states.includes('failed') ? 'failed' : undefined)

// A mouse pointer resting on a trigger opens a popout beside it, and leaving both closes it.
// A finger has no peek: its tap is the click.
function usePeek(enabled: boolean, anchor: () => Element | null | undefined) {
  const [at, setAt] = useState<DOMRect | null>(null)
  const timer = useRef(0)
  const close = useCallback(() => {
    clearTimeout(timer.current)
    setAt(null)
  }, [])
  const enter = (e: React.PointerEvent) => {
    if (!enabled || e.pointerType !== 'mouse') return
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setAt(anchor()?.getBoundingClientRect() ?? null), at ? 0 : 350)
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
  useLayer(Boolean(at), close, { late: true })
  return { at, close, hover: { onPointerEnter: enter, onPointerLeave: leave } }
}

// The open thread's linked sessions: a quick hop between liaising agents. They stay folded
// behind a count on the thread's row, so opening a thread moves no row. The count unfolds them
// under the row, and a resting pointer peeks at them in a popout. With "Always shown" in
// Settings they unfold with the thread and there is no count.
function LinkedRows({ threadId, title, unread, onOpen, mask }: { mask:number; threadId: string; title: (t: Channel) => string; unread: (t: Channel) => boolean; onOpen: (id: string) => void }) {
  const always = useLinkedList() === 'shown'
  const links = useStore((d) => d.linked[threadId])
  // The hub counts a thread's links before they are fetched: the count is there with the thread.
  const known = useStore((d) => d.links[threadId] ?? 0)
  const threads = useStore((d) => d.state?.threads)
  const states = useStore((d) => Object.fromEntries((d.linked[threadId] ?? []).map((l) => [l.id, d.sessions[l.id]?.state])), sameValues)
  const [unfolded, setUnfolded] = useState(false)
  // The rows stay drawn while the list folds away over them.
  const [leaving, setLeaving] = useState(false)
  const folding = useRef(0)
  const box = useRef<HTMLDivElement>(null)
  const chip = useRef<HTMLButtonElement>(null)
  const rowsId = useId()
  useEffect(() => {
    void store.loadLinks(threadId).catch(() => {})
  }, [threadId])
  useEffect(() => () => clearTimeout(folding.current), [])
  const eligible = !links ? [] : mask === ALL_MARKS ? links : links.filter(l => { const t = threads?.find(x => x.id === l.id); return t && (mask & markBit(states[t.id],unread(t))) })
  const count = links ? eligible.length : mask === ALL_MARKS ? known : 0
  const counted = count > 0 && !always
  const peek = usePeek(counted && !unfolded, () => box.current?.previousElementSibling)
  // A button cannot sit inside the row, itself a button. The count is laid over a slot the row
  // keeps for it: after the name, before the run clock and the mention badge.
  useLayoutEffect(() => {
    const row = box.current?.previousElementSibling
    const name = row?.querySelector<HTMLElement>('.channel-name')
    if (!counted || !chip.current || !(row instanceof HTMLElement) || !name) return
    const place = () => {
      if (!box.current || !chip.current) return
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0
      name.style.marginRight = `${chip.current.offsetWidth + gap}px`
      const from = box.current.getBoundingClientRect(), line = row.getBoundingClientRect()
      chip.current.style.left = `${name.getBoundingClientRect().right + gap - from.left}px`
      chip.current.style.top = `${line.top + (line.height - chip.current.offsetHeight) / 2 - from.top}px`
    }
    place()
    const observer = new ResizeObserver(place)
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
    clearTimeout(folding.current)
    // Reduced motion leaves no time to fold over.
    const time = parseFloat(getComputedStyle(box.current!).transitionDuration) * 1000 || 0
    setLeaving(unfolded && time > 0)
    if (unfolded && time > 0) folding.current = window.setTimeout(() => setLeaving(false), time)
    setUnfolded(!unfolded)
  }
  const tally = (state: SessionState, text: string) => {
    const n = hidden.filter((s) => s === state).length
    return n ? `, ${n} ${text}` : ''
  }
  return (
    <div ref={box} className="linked-fold" data-open={open || undefined}>
      {counted && (
        <button ref={chip} type="button" className="link-chip" data-needs={needs} aria-expanded={unfolded} aria-controls={rowsId} aria-label={`${count} linked ${count === 1 ? 'session' : 'sessions'}${tally('waiting', STATE_LABEL['waiting']!)}${tally('failed', STATE_LABEL['failed']!)}`} onClick={toggle} {...peek.hover}>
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
              return <LinkedRow key={link.id} link={link} name={thread ? title(thread) : 'A thread not on this hub'} unread={Boolean(thread && unread(thread))} summary={states[link.id]} onOpen={onOpen} />
            })}
            {rest.length > 0 && (
              <button className="channel linked-row more-links" onClick={() => sessionActions.links?.(threadId)}>
                <span className="channel-name">{rest.length} more linked</span>
              </button>
            )}
          </div>
        )}
      </div>
      {peek.at &&
        createPortal(
          <div className="threads-popout linked-peek" role="dialog" aria-label="Linked sessions" style={{ left: (box.current?.closest('.sidebar')?.getBoundingClientRect().right ?? peek.at.right) + 8, top: Math.max(8, Math.min(peek.at.top - 8, window.innerHeight - 104 - shown.length * 34)) }} {...peek.hover}>
            <div className="threads-popout-title">Linked sessions</div>
            {shown.map((link) => {
              const thread = threads?.find((t) => t.id === link.id)
              const state = states[link.id]
              const quiet = !state || state === 'idle' || state === 'done'
              return (
                <button key={link.id} className="threads-popout-row" onClick={() => { peek.close(); onOpen(link.id) }} title={[LINK_LABEL[link.kind], !quiet && STATE_LABEL[state]].filter(Boolean).join('\n')}>
                  <Icon name="link" size={16} />
                  <span className="threads-popout-name"><E>{thread ? title(thread) : 'A thread not on this hub'}</E></span>
                  {quiet ? <span className="threads-popout-age">{SHORT_KIND[link.kind]}</span> : <i className={`st ${state}`} aria-label={STATE_LABEL[state]} />}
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
function LinkedRow({ link, name, unread, summary, onOpen }: { link: { id: string; kind: LinkKind }; name: string; unread: boolean; summary: SessionState; onOpen: (id: string) => void }) {
  const state = useRowState(link.id, summary)
  const mark = threadMark(state, unread)
  return (
    <button {...mark} className={`channel linked-row${unread ? ' unread' : ''}`} onClick={() => onOpen(link.id)} title={[LINK_LABEL[link.kind], mark['aria-description']].filter(Boolean).join('\n')}>
      {state === 'busy' && <MarkHalo/>}
      <Icon name="link" size={14} />
      <span className="channel-name"><E>{name}</E></span>
      {(!state || state === 'idle' || state === 'done') && <span className="meta">{SHORT_KIND[link.kind]}</span>}
    </button>
  )
}

// A button that also opens a menu on right click or a long press.
function PressButton({ onPress, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { onPress: (at: { x: number; y: number }) => void }) {
  return <button {...usePress(onPress)} {...props} />
}

const STATE_LABEL: Record<string, string> = { waiting: 'waiting for you', failed: 'failed', busy: 'working', done: 'done', idle: 'idle' }


// The server's picture (or its initials) at the head of a sheet about one of its channels, as Discord's.
function GuildBadge({ channel }: { channel: Channel }) {
  const guild = store.guilds().find((g) => g.id === (channel.guild_id ?? store.data.state?.guild.id))
  if (!guild) return null
  return <span className={`rail-guild sheet-guild${guild.icon ? ' has-icon' : ''}`} data-long={(!guild.icon && [...initials(guild.name)].length > 2) || undefined}>{guild.icon ? <img src={`/client/guild-icons/${guild.id}?v=${guild.icon}`} alt="" /> : initials(guild.name)}</span>
}

// A channel row's glyph sizes, so each draws as tall as the # beside it.
const LIST_GLYPH: Partial<Record<IconName, number>> = { threads: 16, megaphone: 18, 'megaphone-lock': 18 }

function ProjectRow({ channel, current, unread, muted, threads, mentions, favourite, drag, onOpen, onSheet }: { channel: Channel; current: boolean; unread: boolean; muted: boolean; threads: Channel[]; mentions: number; favourite: boolean; drag?: React.HTMLAttributes<HTMLElement>; onOpen: (id: string) => void; onSheet: (spec: SheetSpec) => void }) {
  const press = usePress((at) =>
    onSheet({
      at,
      title: `#${channel.name}`,
      subtitle: topicText(channel.topic) || undefined,
      badge: <GuildBadge channel={channel} />,
      groups: [
        [{ label: 'Mark all as read', icon: 'eye', run: () => store.markAllSeen([channel.id, ...threads.map((t) => t.id)]) }],
        [{ label: favourite ? 'Remove from Favorites' : 'Add to Favorites', icon: 'star', run: () => void store.toggleFavourite(channel.id).catch(store.say) }],
        store.data.state ? alertActions(store.data.state, channel, at, onSheet, (text) => store.notice(text)) : [],
        [store.isOutput(channel) ? { label: 'Show as conversation', icon: 'chat', run: () => void store.setOutput(channel, false) } : { label: 'Show as output feed', icon: 'feed', run: () => void store.setOutput(channel, true) }],
        // Its threads, as Discord's sheet ends (not for a voice channel, which has none).
        channel.type === 2 ? [] : [{ label: 'Threads', icon: 'threads', run: () => { onOpen(channel.id); sessionActions.threads?.(channel.id) } }],
        [{ label: 'Edit channel', icon: 'gear', run: () => sessionActions.channelSettings?.(channel.id) }],
        [
          { label: 'Copy link', icon: 'link', run: () => void navigator.clipboard?.writeText(`${shareOrigin()}/#/c/${channel.id}`) },
          { label: 'Copy ID', icon: 'hash', run: () => void navigator.clipboard?.writeText(channel.id) },
        ],
      ],
    }),
  )
  const locked = isPrivate(channel)
  const glyph = channelIcon(channel)
  return (
    <button data-nav={channel.id} data-private={locked || undefined} data-voice-channel={channel.type === 2 || undefined} className={`channel${current ? ' active' : ''}${unread ? ' unread' : ''}${muted ? ' muted' : ''}`} onClick={() => onOpen(channel.id)} {...press} {...drag}>
      {/* The plain # is the row's own text; the others are drawn at the size of their ink beside it. */}
      <span className="hash">{glyph === 'hash' ? '#' : glyph === 'hash-lock' ? <Icon name={glyph} className="hash-lock" /> : <Icon name={glyph} size={LIST_GLYPH[glyph] ?? 20} />}</span>
      <span className="channel-name"><E>{channel.name}</E></span>
      {mentions > 0 && <span className="badge num" aria-label={`${mentions} mentions`}>{mentions}</span>}
      {can(P.MANAGE_CHANNELS, channel) && <span
        className="row-gear"
        role="button"
        tabIndex={-1}
        aria-label="Edit channel"
        title="Edit channel"
        onClick={(e) => {
          e.stopPropagation()
          sessionActions.channelSettings?.(channel.id)
        }}
      >
        <Icon name="gear" size={16} />
      </span>}
    </button>
  )
}

// The draggable right edge of a column: invisible until hovered, a hairline while dragging.
function ColumnHandle({ id, label }: { id: ColumnId; label: string }) {
  const columns = useColumns()
  const collapsed = columns[id].collapsed
  return (
    <div
      className={`col-handle col-${id}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`${label}: drag to resize, double click to ${collapsed ? 'open' : 'fold'}`}
      title={`${collapsed ? 'Open' : 'Fold'} the ${label.toLowerCase()} (${keys(id === 'rail')}), or drag`}
      onPointerDown={(e) => startResize(id, e)}
      onDoubleClick={() => toggleColumn(id)}
    />
  )
}

function initials(name: string) {
  const words = name.replace(/[^\p{L}\p{N}&\s]/gu, ' ').split(/\s+/).filter(Boolean)
  // Discord's rule: the first letter of each word, so one word gives one letter.
  return (words.length ? words.slice(0, 3).map((w) => [...w][0]) : ['?']).join('').toUpperCase()
}

// Servers down the left, like Discord: initials, a white pip for unread, red for mentions.
// A server in the rail: a tap opens it; a long press (a phone) or a right click asks for its menu.
function RailServer({ onPress, ...rest }: React.ComponentProps<'button'> & { onPress: (el: HTMLElement, at: { x: number; y: number }) => void }) {
  const self = useRef<HTMLButtonElement>(null)
  const press = usePress((at) => self.current && onPress(self.current, at))
  return <button ref={self} {...rest} {...press} />
}

function GuildRail({ guilds, current, route, scheduled, railPick, onGuild, onOpen, onPress }: { guilds: Guild[]; current: string; route: string | null; scheduled: boolean; railPick: string | null; onGuild: (id: string) => void; onOpen: (id: string) => void; onPress: (id: string, el: HTMLElement, at: { x: number; y: number }) => void }) {
  const state = useStore((d) => d.state)!
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  const mentions = useStore((d) => d.mentions)
  const all = [...state.channels, ...state.threads]
  // A rail entry above the line is open: no server shows as the open one.
  const away = route === 'overview' || route === 'inbox' || scheduled || Boolean(railPick)
  const open = away ? null : current
  return (
    <div className="rail" role="navigation" aria-label="Servers">
      {state.private_channels && <DmRail current={open} onGuild={onGuild} />}
      <GlobalRail route={route} scheduled={scheduled} railPick={railPick} onOpen={onOpen} />
      <i className="rail-line" aria-hidden />
      {[...guilds.filter((g) => g.id !== state.admin_guild_id), ...guilds.filter((g) => g.id === state.admin_guild_id)].map((g) => {
        const admin = g.id === state.admin_guild_id
        const mine = all.filter((c) => (c.guild_id ?? state.guild.id) === g.id)
        const unread = g.id !== current && mine.some((c) => snowflakeGt(lasts[c.id], seen[c.id]) && !effective(state, c).mutedUntil)
        const count = mine.reduce((sum, c) => sum + (mentions[c.id] ?? 0), 0)
        return (
          <Fragment key={g.id}>
          {admin && <i className="rail-line" aria-hidden />}
          <RailServer onPress={(el, at) => onPress(g.id, el, at)} className={`rail-item${g.id === open ? ' active' : ''}${unread ? ' unread' : ''}${admin ? ' admin' : ''}`} onClick={() => onGuild(g.id)} title={admin ? `${g.name}: only you and your admin agent` : g.name} aria-label={`${g.name}${count ? `, ${count} mentions` : ''}`} aria-current={g.id === open}>
            <i className="rail-pip"><i /></i>
            <span className={`rail-guild${g.icon ? ' has-icon' : ''}`} data-long={(!g.icon && [...initials(g.name)].length > 2) || undefined}>{g.icon ? <img src={`/client/guild-icons/${g.id}?v=${g.icon}`} alt="" /> : initials(g.name)}</span>
            <CountBadge count={count} className="rail-badge" />
          </RailServer>
          </Fragment>
        )
      })}
    </div>
  )
}

// Discord's Home button and, under it, a direct message with unread messages as its
// person's avatar with the count; a line parts them from the global entries.
function DmRail({ current, onGuild }: { current: string | null; onGuild: (id: string) => void }) {
  const state = useStore((d) => d.state)!
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  const mentions = useStore((d) => d.mentions)
  const dms = state.channels.filter(isDm)
  const unread = dms.filter((c) => snowflakeGt(lasts[c.id], seen[c.id]))
  const home = current === DM_GUILD
  return (
    <>
      <button className={`rail-item${home ? ' active' : ''}${!home && unread.length ? ' unread' : ''}`} onClick={() => onGuild(DM_GUILD)} title="Direct messages" aria-label="Direct messages" aria-current={home}>
        <i className="rail-pip"><i /></i>
        <span className="rail-guild rail-home">
          <Icon name="chat" size={22} />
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

// Overview and Mentions cover every server, so they sit on the rail under the direct messages,
// as icons like a server's, and not in one server's channel list, between two lines. Scheduled,
// which asks nothing of him, is a button in the user panel beside Services. An edition's own entry (the hub owner's only) comes last, above the second.
function GlobalRail({ route, scheduled, railPick, onOpen }: { route: string | null; scheduled: boolean; railPick: string | null; onOpen: (id: string) => void }) {
  const waiting = useStore((d) => sessionCounts(d.sessions).waiting)
  const mentions = useStore((d) => mentionTotal(d.mentions))
  const owner = useStore((d) => d.state?.hub_owner === true)
  return (
    <>
      <RailEntryButton label="Dashboard" tell={waiting ? `${waiting} need you` : ''} active={route === 'overview' && !scheduled} count={waiting} onClick={() => onOpen('overview')}>
        <Icon name="eye" size={22} />
      </RailEntryButton>
      <RailEntryButton label="Mentions" tell={mentions ? `${mentions} ${mentions === 1 ? 'mention' : 'mentions'}` : ''} active={route === 'inbox' && !scheduled} count={mentions} onClick={() => onOpen('inbox')}>
        <Icon name="at" size={22} />
      </RailEntryButton>
      {owner && extensions.map((e) => e.rail && <ExtensionRail key={e.id} useEntry={e.rail.useEntry} active={railPick === e.id && !scheduled} onClick={() => onOpen(`x:${e.id}`)} />)}
    </>
  )
}

function ExtensionRail({ useEntry, active, onClick }: { useEntry: () => RailEntry | null; active: boolean; onClick: () => void }) {
  const entry = useEntry()
  if (!entry) return null
  const count = entry.working ? 0 : (entry.count ?? 0)
  const tell = [entry.status ?? (entry.presence === 'down' ? 'down' : entry.presence === 'call' ? 'in a call' : ''), entry.working ? 'working' : '', count ? `${count} need you` : ''].filter(Boolean).join(', ')
  return (
    <RailEntryButton label={entry.label} tell={tell} active={active} count={count} presence={entry.presence} face onClick={onClick}>
      <img src={entry.image} alt="" />
    </RailEntryButton>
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

// A thread's age in Discord's words: "9m ago", "8h ago", "1d ago".
function briefAgo(at: number | string) {
  const m = Math.floor((Date.now() - new Date(at).getTime()) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 60 * 24 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / (60 * 24))}d ago`
}

// A thread's row in the popout carries the picture of who started it, as Discord's; the thread
// glyph when the hub doesn't know them.
function ThreadStarter({ thread }: { thread: Channel }) {
  const owner = useStore((d) => (thread.owner_id && d.state ? userById(d.state.users, thread.owner_id) : undefined))
  const machine = useStore((d) => machineOf(d.state, thread))
  if (!owner) return <Icon name="thread" size={16} />
  return <Avatar id={owner.id} name={owner.global_name ?? owner.username} size="inline" version={owner.avatar} machine={owner.bot ? machine : null} />
}

// Hovering "N older", or a text channel with active threads, previews those threads, as
// Discord's "More Active Threads" popout does, with See All opening the channel's threads.
// Pointer devices only; Escape, a scroll or a press closes it. `limit`: Discord's popout lists three.
function OlderThreads({ threads, lasts, title = 'More Threads', limit = 8, onOpen, onSeeAll, children }: { threads: Channel[]; lasts: Record<string, string>; title?: string; limit?: number; onOpen: (id: string) => void; onSeeAll?: () => void; children: ReactNode }) {
  const [at, setAt] = useState<DOMRect | null>(null)
  const timer = useRef(0)
  const wrap = useRef<HTMLDivElement>(null)
  const close = useCallback(() => {
    clearTimeout(timer.current)
    setAt(null)
  }, [])
  useLayer(Boolean(at), close, { late: true })
  useEffect(() => {
    if (!at) return
    const scrolled = (e: Event) => e.target instanceof Node && wrap.current && e.target.contains(wrap.current) && close()
    const offScrolled = listen(window, 'scroll', scrolled, true)
    return () => offScrolled()
  }, [at, close])
  const pop = useRef<HTMLDivElement>(null)
  // Only the pointer on the row or on the popout itself: React also reports an enter when the
  // popout goes from under the pointer, which would bring it straight back.
  const enter = (e: React.MouseEvent) => {
    const on = e.target as Node
    if (!wrap.current?.contains(on) && !pop.current?.contains(on)) return
    if (!threads.length || !window.matchMedia('(hover: hover)').matches) return
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setAt(wrap.current!.getBoundingClientRect()), at ? 0 : 300)
  }
  const leave = () => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setAt(null), 150)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  const list = threads.slice(0, limit)
  // Level with the row, beside the list; never past the window's foot, whatever its rows come to.
  useLayoutEffect(() => {
    if (!at || !pop.current) return
    pop.current.style.top = `${Math.max(8, Math.min(at.top, window.innerHeight - 8 - pop.current.offsetHeight))}px`
  }, [at, list.length])
  return (
    <div ref={wrap} onMouseEnter={enter} onMouseLeave={leave} onPointerDown={(e) => wrap.current?.contains(e.target as Node) && close()}>
      {children}
      {at &&
        createPortal(
          <div ref={pop} className="threads-popout" role="dialog" aria-label={title} style={{ left: (wrap.current?.closest('.sidebar')?.getBoundingClientRect().right ?? at.right) + 8, top: at.top }} onMouseEnter={enter} onMouseLeave={leave}>
            <div className="threads-popout-title">{title}</div>
            {list.map((t) => (
              <button key={t.id} className="threads-popout-row" onClick={() => { close(); onOpen(t.id) }}>
                <ThreadStarter thread={t} />
                <span className="threads-popout-name">{plain(t.name ?? '')}</span>
                <span className="threads-popout-dot" aria-hidden="true">•</span>
                <span className="threads-popout-age num">{briefAgo(snowflakeTime(lasts[t.id] ?? t.id))}</span>
              </button>
            ))}
            {onSeeAll && (
              <button className="threads-popout-row threads-popout-all" onClick={() => {
                close()
                // Focus goes back to the row when what See all opens is closed.
                wrap.current?.querySelector<HTMLElement>('.channel')?.focus({ preventScroll: true })
                onSeeAll()
              }}>
                <Icon name="threadCrumb" size={16} />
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
  const states = useStore((d) => Object.fromEntries(threads.map((t) => [t.id, d.sessions[t.id]?.state])), sameValues)
  const all = Object.values(states)
  const needs = all.includes('waiting') ? 'waiting' : all.includes('failed') ? 'failed' : undefined
  const fresh = threads.filter(unread).length
  const tell = [needs && `${all.filter((x) => x === needs).length} ${STATE_LABEL[needs]}`, fresh && `${fresh} unread`, mentions && `${mentions} ${mentions === 1 ? 'mention' : 'mentions'}`].filter(Boolean).join(', ')
  return (
    <button className={`channel older${fresh ? ' unread' : ''}`} data-thread-row="" data-thread-activity={needs} onClick={onClick} aria-label={`${threads.length} older ${threads.length === 1 ? 'thread' : 'threads'}${where ? ` in #${where}` : ''}${tell ? `: ${tell}` : ''}`}>
      <span className="channel-name">{`${threads.length} older`}</span>
      {mentions > 0 && <span className="badge num">{mentions}</span>}
    </button>
  )
}

// Discord's "NEW MENTIONS" (top, red) and "NEW UNREADS" (bottom) pills: shown while a
// mentioned or unread row is scrolled out of the channel list; a click brings it into view.
// Memoised: its layout effect measures the list, and running that on every sidebar redraw
// forced a layout of every row for each message anywhere.
const ListPills = memo(function ListPills({ list, edge }: { list: React.RefObject<HTMLDivElement | null>; edge: 'top' | 'bottom' }) {
  const [kind, setKind] = useState<'mentions' | 'unreads' | null>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  const pillRef = useRef<HTMLButtonElement>(null)
  const floorRef = useRef(0)
  const rightRef = useRef(0)
  // The pill hangs from a zero-height dock that sits sticky inside the list's padding. Where it
  // stands over the user panel is the stylesheet's (its gap, its sides); this only tells it, after
  // every layout, how far above the dock the panel's top lies and where the panel ends.
  const place = () => {
    if (edge !== 'bottom' || !pillRef.current || !dockRef.current) return
    dockRef.current.style.setProperty('--pill-lift', `${dockRef.current.getBoundingClientRect().top - floorRef.current}px`)
    dockRef.current.style.setProperty('--pill-right', `${rightRef.current}px`)
  }
  const placeRef = useRef(place)
  placeRef.current = place
  // The top pill stands in a band of its own over the list (the list starts under it, so it covers
  // no row). The band takes its height from the list's top: the list scrolls by as much, before the
  // paint, so no row moves when the pill comes or goes; those it hides lie above the list's new top.
  const bandRef = useRef(0)
  useLayoutEffect(() => {
    place()
    if (edge !== 'top' || !dockRef.current || !list.current) return
    const band = dockRef.current.offsetHeight
    if (band !== bandRef.current) list.current.scrollTop += band - bandRef.current
    bandRef.current = band
  })
  const target = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = list.current
    if (!el) return
    let frame = 0
    let dirty = true
    let mentionedRows: HTMLElement[] = [], unreadRows: HTMLElement[] = []
    const check = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (dirty) {
          dirty = false
          mentionedRows = Array.from(el.querySelectorAll<HTMLElement>('.channel:not(.overview-row) .badge'), b => b.closest<HTMLElement>('.channel')!)
          unreadRows = Array.from(el.querySelectorAll<HTMLElement>('.channel.unread:not(.overview-row)'))
        }
        const box = el.getBoundingClientRect()
        // The floating user panel covers the list's foot: what sits under it is out of view,
        // and the bottom pill sits 6px above it (Discord). During a call the voice strip
        // floats above the panel, so it is the strip the pill has to clear; while rows are
        // picked the selection's bar stands under the list, above both, and it is the bar.
        const panel = (document.querySelector('.side-main > .bulk-bar') ?? document.querySelector('.voice-strip') ?? document.querySelector('.user-panel'))?.getBoundingClientRect()
        const floor = panel && panel.top < box.bottom ? panel.top : box.bottom
        floorRef.current = panel ? panel.top : box.bottom
        rightRef.current = panel && dockRef.current ? dockRef.current.getBoundingClientRect().right - panel.right : 0
        // Rows occur in vertical order. Look up the nearest one past the edge without
        // measuring every channel on every scroll frame. Re-read membership on DOM changes.
        const nearest = (rows: HTMLElement[]) => {
          let lo = 0, hi = rows.length
          while (lo < hi) {
            const mid = (lo + hi) >>> 1, r = rows[mid]!.getBoundingClientRect()
            if (edge === 'top' ? r.bottom < box.top + 8 : r.top <= floor - 8) lo = mid + 1
            else hi = mid
          }
          return rows[edge === 'top' ? lo - 1 : lo]
        }
        const mention = nearest(mentionedRows)
        const unread = mention ? null : nearest(unreadRows)
        target.current = mention ?? unread ?? null
        setKind(mention ? 'mentions' : unread ? 'unreads' : null)
        placeRef.current()
      })
    }
    check()
    const offCheck = listen(el, 'scroll', check, { passive: true })
    const watch = new MutationObserver(() => { dirty = true; check() })
    watch.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
    window.addEventListener('resize', check)
    // The list shrinks when the voice strip appears and grows back when it goes.
    const sized = new ResizeObserver(check)
    sized.observe(el)
    return () => {
      cancelAnimationFrame(frame)
      offCheck()
      watch.disconnect()
      sized.disconnect()
      window.removeEventListener('resize', check)
    }
  }, [list, edge])
  return (
    <div ref={dockRef} className={`list-pill-dock ${edge}${kind ? ' shown' : ''}`}>
      {kind && (
        <button ref={pillRef} className={`list-pill ${kind}`} onClick={() => target.current?.scrollIntoView({ block: 'center', behavior: motion() })}>
          <span className="pill-words">{kind === 'mentions' ? 'New mentions' : 'New unreads'}</span>
          {/* A phone, as Discord's iPhone list: "NEW" and an arrow the way they lie (NAV0252). */}
          <span className="pill-short" aria-hidden="true">NEW <Icon name="down" size={12} className={edge === 'top' ? 'up' : undefined} /></span>
        </button>
      )}
    </div>
  )
})

// A message moves its channel's last message id (`lasts`) several times a minute. On its own
// that changes nothing the sidebar shows unless a row turns unread or an expired thread comes
// back into the list, so the sidebar skips the redraw otherwise. The same goes for a read mark
// that moves without changing whether its row is unread (the open chat reading each new
// message). Every other prop and part of the hub state must be the same object.
type SidebarProps = Parameters<typeof SidebarView>[0]
function sameSidebar(a: SidebarProps, b: SidebarProps) {
  if (a.current !== b.current || a.open !== b.open || a.ctx !== b.ctx || a.guild !== b.guild || a.scheduled !== b.scheduled || a.railPick !== b.railPick) return false
  if (b.guild === DM_GUILD) return a.state === b.state && a.seen === b.seen && a.lasts === b.lasts // the direct messages are ordered by their last message
  if ((a.seen !== b.seen || a.lasts !== b.lasts) && !sameMarks(a, b)) return false
  if (a.state === b.state) return true
  for (const key of Object.keys(b.state) as Array<keyof HubState>) if (key !== 'channels' && key !== 'threads' && a.state[key] !== b.state[key]) return false
  return sameRows(a.state.channels, b.state.channels) && sameRows(a.state.threads, b.state.threads)
}
// The marks a read position or a newest message decides: whether a row is unread, and whether a
// thread is recent; both decide whether it is in the list. Only the ids that moved are asked about.
function sameMarks(a: SidebarProps, b: SidebarProps) {
  const unread = (p: SidebarProps, id: string) => snowflakeGt(p.lasts[id], p.seen[id])
  if (a.seen !== b.seen) {
    for (const id in b.seen) if (b.seen[id] !== a.seen[id] && unread(a, id) !== unread(b, id)) return false
    for (const id in a.seen) if (!(id in b.seen)) return false
  }
  if (a.lasts !== b.lasts) {
    const now = Date.now()
    for (const id in b.lasts) {
      if (b.lasts[id] === a.lasts[id]) continue
      if (unread(a, id) !== unread(b, id)) return false
      const thread = byId(b.state.threads, id)
      if (thread && recentUntil(thread, a.lasts[id]) > now !== recentUntil(thread, b.lasts[id]) > now) return false
    }
    for (const id in a.lasts) if (!(id in b.lasts) && unread(a, id)) return false
  }
  return true
}
function sameRows(before: Channel[], after: Channel[]) {
  if (before === after) return true
  if (before.length !== after.length) return false
  for (let i = 0; i < after.length; i++) {
    const x = before[i]!, y = after[i]!
    if (x === y) continue
    if (x.id !== y.id) return false
    for (const key of Object.keys(y) as Array<keyof Channel>) if (key !== 'message_count' && x[key] !== y[key]) return false
  }
  return true
}
const SidebarMemo = memo(SidebarView, sameSidebar)
function Sidebar(props: Omit<SidebarProps, 'seen' | 'lasts'>) {
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  return <SidebarMemo {...props} seen={seen} lasts={lasts} />
}

function SidebarView({ state, seen, lasts, current, open, onOpen: openLatest, ctx, guild, onGuild, onThreads, scheduled = false, railPick = null }: { state: HubState; seen: Record<string, string>; lasts: Record<string, string>; current: string | null; open: boolean; onOpen: (id: string) => void; ctx: MarkdownContext; guild: string; onGuild: (id: string) => void; onThreads?: (channelId: string) => void; scheduled?: boolean; railPick?: string | null }) {
  // A phone and an iPad follow Discord's iOS list where it differs from its desktop one: the name's
  // chevron leads on, Invite stands beside Search, and a category has no "+" and no picture.
  const desktop = useDesktop()
  // One open handler for the life of the sidebar, so memoised rows keep their props equal.
  const latestOpen = useRef(openLatest)
  latestOpen.current = openLatest
  const onOpen = useCallback((id: string) => latestOpen.current(id), [])
  const listRef = useRef<HTMLDivElement>(null)
  // Threads rise and arrive by themselves: what he is looking at stays where it is.
  useScrollAnchor(listRef)
  drawn('sidebar')
  const online = useStore((d) => d.online)
  // Of a machine the list shows its name and whether it is up; its session counts change with every turn.
  const machines = useStore((d) => d.machines.map(({ name, online }) => ({ name, online })), (a, b) => a.length === b.length && a.every((m, i) => m.name === b[i]!.name && m.online === b[i]!.online))
  const favourites = useStore((d) => d.favourites)
  const mentionCounts = useStore((d) => d.mentions)
  const held = useStore((d) => d.held)
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  // Discord's Create Channel dialog, from the server menu.
  const [creating, setCreating] = useState<{ guildId: string; category: boolean; parent?: Channel } | null>(null)
  const [query, setQuery] = useState('')
  const [mask, changeMask] = useThreadFilter(state.me.id,guild)
  const filtering = mask !== ALL_MARKS
  // A session changes with every message of its agent, and each row reads its own. The list is
  // drawn again for a change of state only while a filter sorts by it.
  const states = useStore((d) => (filtering ? Object.fromEntries(Object.entries(d.sessions).map(([id, s]) => [id, s.state])) : NO_STATES), sameValues)
  const search = useRef<HTMLInputElement>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem('collapsed') ?? '{}'))
  const [showOlder, setShowOlder] = useState<Record<string, boolean>>({})
  // Merged into the record: it also holds Favorites and the other servers' categories.
  const fold = (patch: Record<string, boolean>) => {
    const next = { ...collapsed, ...patch }
    setCollapsed(next)
    localStorage.setItem('collapsed', JSON.stringify(next))
  }
  const toggle = (id: string) => fold({ [id]: !collapsed[id] })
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
  const q = query.trim().toLowerCase()
  const hit = (c: Channel) => !q || title(c).toLowerCase().includes(q)
  const guilds = store.guilds()
  // A rail entry's own column in the channel list's place, while it is picked.
  const column = railPick ? extensions.find((e) => e.id === railPick) : undefined
  const inGuild = (c: Channel) => (c.guild_id ?? state.guild.id) === guild
  const guildName = guilds.find((g) => g.id === guild)?.name ?? state.guild.name
  const categories = state.channels.filter((c) => c.type === 4 && inGuild(c)).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  // Kimaki can make its own voice channel before an import brings Discord's of the same
  // name: one row for the two, unless the later one is open or has people in it.
  const inCall = new Set((state.voice_states ?? []).map((v) => v.channel_id))
  const text = state.channels
    .filter((c) => (c.type === 0 || c.type === 2 || c.type === 5 || c.type === 15) && inGuild(c))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .filter((c, i, all) => c.type !== 2 || c.id === current || inCall.has(c.id) || !all.slice(0, i).some((o) => o.type === 2 && o.name === c.name && o.parent_id === c.parent_id))
  const groups: Array<{ category: Channel | null; channels: Channel[] }> = [
    { category: null, channels: text.filter((c) => !c.parent_id || !categories.some((cat) => cat.id === c.parent_id)) },
    ...categories.map((category) => ({ category, channels: text.filter((c) => c.parent_id === category.id) })),
  ]
  const [clock, tick] = useState(0)
  // The threads whose agent works or waits for him, as one string so the list redraws only when
  // that set changes, not for every step of a run.
  const activeIds = useStore((d) => Object.keys(d.sessions).filter((id) => isActiveThread(d.sessions[id])).sort().join(' '))
  // Under a channel, as Discord: the threads that are recent (read or not), active or unread (or
  // mention him), and the open one. The rest are behind "N older".
  const listedNow = useMemo(() => {
    const working = new Set(activeIds.split(' '))
    return indexThreads(state.threads, lasts, Date.now(), (t) => working.has(t.id) || unread(t) || (mentionCounts[t.id] ?? 0) > 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unread() reads these, and a recent thread's or a mute's end (the clock)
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
  const hold = useRef<{ ids: Set<string>; visible: Set<string>; opened: Set<string> } | null>(null)
  if (!holding || !sessionsRead) hold.current = null
  else hold.current ??= { ids: new Set(state.threads.map((t) => t.id)), visible: new Set(listedNow.visible), opened: new Set() }
  if (hold.current && current) hold.current.opened.add(current)
  const threadList = useMemo(() => {
    const kept = hold.current
    if (!kept) return { ...listedNow, opened: new Set<string>() }
    const byParent = new Map<string, Channel[]>()
    for (const [parent, list] of listedNow.byParent) byParent.set(parent, list.filter((t) => kept.ids.has(t.id) || t.id === current))
    return { byParent, visible: kept.visible, opened: kept.opened, nextExpiry: listedNow.nextExpiry }
  }, [listedNow, holding, sessionsRead, current])
  const holdHandlers = {
    onPointerEnter: (e: React.PointerEvent) => e.pointerType === 'mouse' && setHolding(true),
    onPointerLeave: (e: React.PointerEvent) => e.pointerType === 'mouse' && !e.currentTarget.querySelector(':focus-visible') && setHolding(false),
    // Keyboard focus walking the rows holds them too; a row focused by its click does not.
    onFocus: (e: React.FocusEvent) => (e.target as Element).matches(':focus-visible') && setHolding(true),
    onBlur: (e: React.FocusEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && !e.currentTarget.matches(':hover') && setHolding(false),
  }
  // The list redraws when a recent thread stops being recent and when a mute ends: one timer for the
  // soonest of them. Under a resting pointer the hold above keeps the rows until it leaves.
  const settings = state.notifications?.settings
  const nextChange = useMemo(() => Object.values(settings ?? {}).reduce((soonest, s) => (s.muted_until && s.muted_until > Date.now() ? Math.min(soonest, s.muted_until) : soonest), listedNow.nextExpiry), [settings, listedNow.nextExpiry, clock])
  useEffect(() => {
    if (!Number.isFinite(nextChange)) return
    const timer = window.setTimeout(() => tick((n) => n + 1), Math.max(1, Math.min(2_147_483_647, nextChange - Date.now())))
    return () => window.clearTimeout(timer)
  }, [nextChange, clock])
  // A machine that's down dims its category; the reason lives in the status light.
  const machineOf = (category: Channel) => {
    const machine = machineNamed(state, category.name ?? '')?.toLowerCase()
    return machines.find((x) => x.name.toLowerCase() === machine || x.name.toLowerCase() === (category.name ?? '').toLowerCase() || `kimaki ${x.name.toLowerCase()}` === (category.name ?? '').toLowerCase())
  }
  // A text channel with active threads previews them on hover, newest activity first.
  const active = (channel: Channel, threads: Channel[], node: ReactNode) => {
    const live = channel.type === 0 || channel.type === 5 ? threads.filter((t) => !t.thread_metadata?.archived) : []
    if (!live.length) return node
    const recent = [...live].sort((a, b) => (snowflakeGt(lasts[b.id] ?? b.id, lasts[a.id] ?? a.id) ? 1 : -1))
    return (
      <OlderThreads title="More Active Threads" limit={3} threads={recent} lasts={lasts} onOpen={onOpen} onSeeAll={onThreads ? () => onThreads(channel.id) : undefined}>
        {node}
      </OlderThreads>
    )
  }
  const row = (thread: Channel) => (
    <Fragment key={thread.id}>
      <ThreadRow thread={thread} title={title(thread)} current={thread.id === current} unread={unread(thread)} muted={muted(thread)} favourite={favourites.includes(thread.id)} mentions={thread.id === current && !(thread.id in held) ? 0 : (mentionCounts[thread.id] ?? 0)} onOpen={onOpen} onSheet={setSheet} />
      {thread.id === current && !q && <LinkedRows mask={mask} unread={unread} threadId={thread.id} title={title} onOpen={onOpen} />}
    </Fragment>
  )
  // Discord's Favorites category: this server's favourite channels and threads, in the order added.
  const favouriteRows = favourites.flatMap((id) => {
    const thread = state.threads.find((t) => t.id === id)
    if (thread) return inGuild(thread) && hit(thread) && passes(thread) ? [row(thread)] : []
    const channel = text.find((c) => c.id === id)
    if (!channel || (q && !hit(channel)) || filtering) return []
    return [<Fragment key={channel.id}>{active(channel, threadList.byParent.get(channel.id) ?? [], <ProjectRow channel={channel} current={channel.id === current} unread={unread(channel)} muted={muted(channel)} threads={threadList.byParent.get(channel.id) ?? []} mentions={channel.id === current && !(channel.id in held) ? 0 : (mentionCounts[channel.id] ?? 0)} favourite onOpen={onOpen} onSheet={setSheet} />)}</Fragment>]
  })
  // Favorites folds per server.
  const favouritesKey = `favourites:${guild}`
  const favouritesHidden = Boolean(collapsed[favouritesKey] && !q && !filtering)
  // Count the rows we actually offer. A thread in the snapshot may have been
  // left, muted or held out of the list while the pointer rests on it.
  let hasResults = favouriteRows.length > 0

  // Drag to reorder, as Discord, for people who can manage channels, with a mouse; not on phones.
  const mouse = useMediaQuery('(min-width: 768px) and (pointer: fine)')
  const arrange = mouse && !q && !filtering && can(P.MANAGE_CHANNELS, null, guild)
  const [drag, setDrag] = useState<{ id: string; category: boolean } | null>(null)
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null)
  const ended = () => (setDrag(null), setDrop(null))
  const source = (c: Channel): React.HTMLAttributes<HTMLElement> => arrange ? {
    draggable: true,
    onDragStart: (e) => {
      e.stopPropagation()
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('application/x-vocorum-channel', c.id)
      setDrag({ id: c.id, category: c.type === 4 })
    },
    onDragEnd: ended,
  } : {}
  const over = (e: React.DragEvent<HTMLElement>, id: string, box: Element, into = false) => {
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
    const moving = drag, target = drop && state.channels.find((c) => c.id === drop.id)
    const dragged = moving && state.channels.find((c) => c.id === moving.id)
    ended()
    if (!moving || !drop || !target || !dragged || target.id === dragged.id) return
    const parent = moving.category ? undefined : target.type === 4 ? target.id : parentOf(target)
    const list = moving.category
      ? categories.filter((c) => c.id !== dragged.id)
      : state.channels.filter((c) => c.id !== dragged.id && c.type !== 4 && !THREAD_TYPES.has(c.type) && !isDm(c) && inGuild(c) && parentOf(c) === parent).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    list.splice(target.type === 4 && !moving.category ? 0 : list.findIndex((c) => c.id === target.id) + (drop.after ? 1 : 0), 0, dragged)
    const moves = list.flatMap((c, position) => {
      const reparent = c.id === dragged.id && parent !== undefined && parentOf(c) !== parent
      return c.position !== position || reparent ? [{ id: c.id, position, ...(reparent ? { parent_id: parent } : {}) }] : []
    })
    if (moves.length) void api.reorderChannels(guild, moves).then(({ channels }) => channels.forEach((c) => store.apply('CHANNEL_UPDATE', c)), (err: Error) => store.notice(err.message))
  }
  const line = (id: string) => (drop?.id === id ? (drop.after ? ' drop-after' : ' drop-before') : '')
  // Picked threads that left the hub leave the selection.
  useEffect(() => selection.keep(new Set(state.threads.map((t) => t.id))), [state.threads])

  // A server's menu: from the list's title, and from its icon in the rail (a right click; on a
  // phone "More Options" of what a long press on the icon shows). Settings are the open server's,
  // so for another server it is opened first.
  const serverMenu = (gid: string, at: SheetAt, r: DOMRect): SheetSpec => {
    const within = (c: Channel) => (c.guild_id ?? state.guild.id) === gid
    const ids = [...state.channels, ...state.threads].filter(within).map((c) => c.id)
    const cats = state.channels.filter((c) => c.type === 4 && within(c))
    const muted = Boolean(state.notifications?.hide_muted?.includes(gid))
    const there = (run: () => void) => { if (gid !== guild) onGuild(gid); run() }
    return {
      at,
      plain: true,
      title: guilds.find((x) => x.id === gid)?.name ?? state.guild.name,
      groups: [
        [
          ...(canInvite(gid) ? [{ label: 'Invite people', icon: 'invite' as const, run: () => there(() => sessionActions.settings?.('members')) }] : []),
          ...(can(P.MANAGE_GUILD, null, gid) || can(P.MANAGE_CHANNELS, null, gid) || can(P.MANAGE_ROLES, null, gid) ? [{ label: 'Server settings', icon: 'gear' as const, run: () => there(() => sessionActions.settings?.('server')) }] : []),
          // As Discord's server menu, for people who can manage channels.
          ...(can(P.MANAGE_CHANNELS, null, gid) ? [{ label: 'Create channel', icon: 'plus' as const, run: () => setCreating({ guildId: gid, category: false }) }, { label: 'Create category', icon: 'menu' as const, run: () => setCreating({ guildId: gid, category: true }) }] : []),
        ],
        [
          { label: 'Notification settings', icon: 'bell', run: () => setSheet(bellSheet(state, { id: gid, type: -1 } as Channel, { x: r.left + 8, y: r.bottom + 8 }, (text) => store.notice(text), setSheet)), more: () => bellSheet(state, { id: gid, type: -1 } as Channel, { x: r.left + 8, y: r.bottom + 8 }, (text) => store.notice(text), setSheet) },
          { label: 'Privacy settings', icon: 'eye', run: () => there(() => sessionActions.settings?.('server-privacy')) },
          { label: 'Mark server as read', icon: 'check', run: () => store.markAllSeen(ids) },
        ],
        [
          { label: 'Collapse all categories', icon: 'down', run: () => fold(Object.fromEntries(cats.map((c) => [c.id, true]))) },
          { label: 'Copy server ID', icon: 'copy', run: () => void navigator.clipboard?.writeText(gid) },
        ],
        [{ label: 'Hide muted channels', icon: 'eyeOff', check: true, checked: muted, run: () => void store.setHideMuted(gid, !muted).catch(store.say) }],
      ],
    }
  }
  // A long press on a server's icon (a phone), as Discord's: its name over Mark As Read,
  // Notifications and More Options, beside the icon. A right click: the server's menu.
  const serverPress = (gid: string, el: HTMLElement, at: { x: number; y: number }) => {
    const r = el.getBoundingClientRect()
    if (!isPhone()) return setSheet(serverMenu(gid, at, r))
    const icon = beside(el.querySelector('.rail-guild') ?? el, 'right')
    const ids = [...state.channels, ...state.threads].filter((c) => (c.guild_id ?? state.guild.id) === gid).map((c) => c.id)
    setSheet({
      at: icon,
      popover: true,
      title: guilds.find((x) => x.id === gid)?.name ?? state.guild.name,
      groups: [[
        { label: 'Mark As Read', icon: 'check', run: () => store.markAllSeen(ids) },
        { label: 'Notifications', icon: 'bell', run: () => setSheet(bellSheet(state, { id: gid, type: -1 } as Channel, icon, (text) => store.notice(text), setSheet)) },
        { label: 'More Options', icon: 'gear', run: () => setSheet(serverMenu(gid, icon, r)) },
      ]],
    })
  }


  return (
    <nav className={`sidebar${open ? ' open' : ''}${guilds.length ? ' with-rail' : ''}`} aria-label="Channels">
      {guilds.length > 0 && <GuildRail guilds={guilds} current={guild} route={current} scheduled={scheduled} railPick={railPick} onGuild={onGuild} onOpen={onOpen} onPress={serverPress} />}
      {guilds.length > 0 && <ColumnHandle id="rail" label="Server list" />}
      <div className="side-main">
      {column?.rail?.Column ? (
        <column.rail.Column current={current} onOpen={onOpen} />
      ) : guild === DM_GUILD ? (
        <DmList state={state} current={current} onOpen={onOpen} />
      ) : (
      <>
      <div className="side-head">
        <button
          className="side-title"
          aria-haspopup="menu"
          onClick={(e) => setSheet(serverMenu(guild, below(e.currentTarget.querySelector('.side-title-pill') ?? e.currentTarget, 'start'), e.currentTarget.getBoundingClientRect()))}
        >
          <span className="side-title-pill">
            {guild === state.admin_guild_id && <Icon name="shield" size={16} className="admin-mark" />}
            <span>{guildName}</span>
            {/* Discord's iOS chevron leads on; a computer's opens a menu under the name. */}
            <Icon name={desktop ? 'down' : 'chevron'} size={desktop ? 16 : 14} />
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
          <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} placeholder="Search" aria-label="Search sessions" />
          {query && (
            <button className="icon-button" style={{ width: 24, height: 24 }} onClick={() => setQuery('')} aria-label="Clear search">
              <Icon name="close" size={16} />
            </button>
          )}
        </label>
          {/* Beside Search, as Discord's iOS list has it: Invite, for who may invite. */}
          {!desktop && canInvite(guild) && (
            <button className="icon-button side-tool field-box" onClick={() => sessionActions.settings?.('members')} aria-label="Invite people" title="Invite people">
              <Icon name="invite" size={20} />
            </button>
          )}
          {/* The thread filter, ours, takes the place Discord gives Events: there it is a square like Invite. */}
          <span className={desktop ? 'side-filter' : 'side-filter side-tool field-box'}><ThreadFilter key={guild} mask={mask} change={changeMask}/></span></div>
      </div>
      <ListPills list={listRef} edge="top" />
      <div className="channel-list" ref={listRef} {...holdHandlers}>
        {!q && extensions.map((e) => e.SidebarRow && <e.SidebarRow key={e.id} active={current === `x:${e.id}`} onOpen={() => onOpen(`x:${e.id}`)} />)}
        {!q && extensions.map(e => e.BeforeChannels && <e.BeforeChannels key={e.id} current={current} onOpen={onOpen} />)}
        {favouriteRows.length > 0 && (
          <div className="category">
            <h3 className="category-head">
              <button className={`category-name${favouritesHidden ? ' collapsed' : ''}`} onClick={() => toggle(favouritesKey)} aria-expanded={!favouritesHidden}>
                <Icon name="down" size={14} />
                Favorites
              </button>
            </h3>
            {!favouritesHidden && favouriteRows}
          </div>
        )}
        {groups.map(({ category, channels }) => {
          if (channels.length === 0 && !category) return null
          const hidden = Boolean(category && collapsed[category.id] && !q && !filtering)
          let anyKept = false
          const rows = channels.flatMap((channel) => {
            const threads = threadList.byParent.get(channel.id) ?? []
            const matching = threads.filter(t=>hit(t)&&passes(t)&&kept(t))
            anyKept ||= kept(channel) || matching.length > 0
            if (filtering && !matching.length) return []
            if (q && !hit(channel) && matching.length === 0) return []
            const shown = (t: Channel) => threadList.visible.has(t.id) || (filtering && markBit(states[t.id],unread(t)) !== 16)
            const listed = (t: Channel) => t.id === current || threadList.opened.has(t.id) || shown(t)
            const live = q ? matching : matching.filter(listed)
            const older = q ? [] : matching.filter((t) => !listed(t))
            // Unfolded, "Hide older" stays while any thread would hide without the open one counted.
            const foldable = q ? [] : matching.filter((t) => !shown(t))
            const visible = hidden ? live.filter((t) => t.id === current || unread(t)) : showOlder[channel.id] ? matching : live
            if (hidden && channel.id !== current && !unread(channel) && visible.length === 0) return []
            if (!kept(channel) && visible.length === 0) return []
            return [
              <div key={channel.id} className={drag && !drag.category ? `drop-target${line(channel.id)}` : undefined} onDragOver={drag && !drag.category ? (e) => over(e, channel.id, e.currentTarget.firstElementChild!) : undefined} onDrop={drag ? place : undefined}>
                {active(channel, threads, <ProjectRow channel={channel} current={channel.id === current} unread={unread(channel)} muted={muted(channel)} threads={threads} mentions={channel.id === current && !(channel.id in held) ? 0 : (mentionCounts[channel.id] ?? 0)} favourite={favourites.includes(channel.id)} drag={source(channel)} onOpen={onOpen} onSheet={setSheet} />)}
                {channel.type === 2 && <VoicePeople state={state} channel={channel} />}
                {(visible.length > 0 || (!hidden && older.length > 0)) && (
                  <Tree>
                    {visible.map(row)}
                    {/* Folded: "N older" with its hover preview. Unfolded: the threads, then
                        "Hide older" under them (no preview: they are all in view). */}
                    {!hidden && older.length > 0 && !showOlder[channel.id] && (
                      <OlderThreads threads={older} lasts={lasts} onOpen={onOpen} onSeeAll={onThreads ? () => onThreads(channel.id) : undefined}>
                        <OlderRow threads={older} where={channel.name ?? undefined} unread={unread} mentions={older.reduce((n, t) => n + (mentionCounts[t.id] ?? 0), 0)} onClick={() => setShowOlder({ ...showOlder, [channel.id]: true })} />
                      </OlderThreads>
                    )}
                    {!hidden && foldable.length > 0 && showOlder[channel.id] && (
                      <button className="channel older" onClick={() => setShowOlder({ ...showOlder, [channel.id]: false })}>
                        <span className="channel-name">Hide older</span>
                      </button>
                    )}
                  </Tree>
                )}
              </div>,
            ]
          })
          if (q || filtering ? rows.length === 0 : channels.length > 0 && !anyKept) return null
          if (rows.length) hasResults = true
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
                    setSheet({
                      at,
                      title: category.name ?? '',
                      groups: [
                        [{ label: 'Mark as read', icon: 'eye', run: () => store.markAllSeen(channels.flatMap((c) => [c.id, ...(threadList.byParent.get(c.id) ?? []).map((t) => t.id)])) }],
                        // As Discord's menu of a category: a new channel in it, for who may manage its channels.
                        ...(can(P.MANAGE_CHANNELS, category) ? [[{ label: 'Create Channel', icon: 'plus' as const, run: () => setCreating({ guildId: guild, category: false, parent: category }) }]] : []),
                        [
                          { label: hidden ? 'Expand category' : 'Collapse category', icon: 'down', run: () => toggle(category.id) },
                          { label: 'Collapse all categories', icon: 'down', run: () => fold(Object.fromEntries(categories.map((c) => [c.id, true]))) },
                        ],
                        alertActions(state, category, at, setSheet, (text) => store.notice(text)),
                        [{ label: 'Copy ID', icon: 'hash', run: () => void navigator.clipboard?.writeText(category.id) }],
                      ],
                    })
                  }
                  className={`category-name${hidden ? ' collapsed' : ''}${machineOf(category)?.online === false ? ' down' : ''}${drag && !drag.category ? line(category.id) : ''}`}
                  onClick={() => toggle(category.id)}
                  aria-expanded={!hidden}
                  title={machineOf(category)?.online === false ? `${category.name}: machine offline` : undefined}
                  onDragOver={drag && !drag.category ? (e) => over(e, category.id, e.currentTarget, true) : undefined}
                  {...source(category)}
                >
                  <Icon name="down" size={14} />
                  {desktop && machineIcon(state.machine_icons, machineOf(category)?.name ?? category.name?.replace(/^kimaki\s+/i, ''), 'guild_icon') && <img className="category-icon" src={machineIcon(state.machine_icons, machineOf(category)?.name ?? category.name?.replace(/^kimaki\s+/i, ''), 'guild_icon')!} alt="" />}
                  {category.name}
                </PressButton>
                </h3>
              )}
              {/* Discord's "+" on a category: a new channel in it, for who may manage its channels. A
                  phone's and an iPad's list has none, as Discord's there: it is in the category's own
                  menu (a long press) and in the server's. */}
              {category && !drag && desktop && can(P.MANAGE_CHANNELS, category) && (
                <button className="icon-button category-add" onClick={() => setCreating({ guildId: guild, category: false, parent: category })} aria-label="Create Channel" title="Create Channel">
                  <Icon name="plus" size={16} />
                </button>
              )}
              {rows}
            </div>
          )
        })}
        {!hasResults && (filtering ? (
          <div className="mark-empty" role="status">
            No matching threads. <button onClick={() => changeMask(ALL_MARKS)}>Show all statuses</button>
          </div>
        ) : q ? (
          <div role="status"><Empty icon="search" title="No matching channels or threads" /></div>
        ) : null)}
      </div>
        <ListPills list={listRef} edge="bottom" />
        <BulkBar kind="threads" onSheet={setSheet} />
      </>
      )}
      </div>
      <VoiceStrip state={state} onOpen={onOpen} />
      <UserPanel state={state} />
      <ColumnHandle id="side" label="Channel list" />
      {/* On the body: the sidebar is a containing block (contain: layout), so a backdrop left
          inside it would cover the list only and a click in the chat would not close the menu. */}
      {sheet && createPortal(<Sheet spec={sheet} onClose={() => setSheet(null)} />, document.body)}
      {creating && <CreateChannelDialog guildId={creating.guildId} category={creating.category} parent={creating.parent} onClose={() => setCreating(null)} />}
    </nav>
  )
}

// Direct messages in the channel list's place: a finder, then people, newest first, as
// Discord's DM list (avatar, name, status; bold when unread, a red count for new ones).
// A direct message in the list: a tap opens it; a long press (a phone) or a right click shows its
// menu, as Discord's: Profile, Favorite, Mark As Read, Mute Conversation and Close DM. Through the
// one press (usePress) and sheet every row in the app uses.
function DmRow({ channel, user, name, favourite, onSheet, ...rest }: React.ComponentProps<'button'> & { channel: Channel; user: User | undefined; name: string; favourite: boolean; onSheet: (spec: SheetSpec) => void }) {
  const press = usePress((at) => {
    const state = store.data.state
    if (!state) return
    const [mute] = alertActions(state, channel, at, onSheet, (text) => store.notice(text))
    onSheet({
      at,
      title: name,
      groups: [
        user && !channel.machine ? [{ label: 'Profile', icon: 'user', run: () => onSheet(profileSheet({ user }, at, channel.id)) }] : [],
        [
          { label: favourite ? 'Remove from Favorites' : 'Add to Favorites', icon: 'star', run: () => void store.toggleFavourite(channel.id).catch(store.say) },
          { label: 'Mark As Read', icon: 'eye', run: () => store.markSeen(channel.id) },
          ...(mute ? [mute] : []),
        ],
        [{ label: 'Close DM', icon: 'close', red: true, run: () => void store.setDmClosed(channel.id, true).catch(store.say) }],
      ].filter((g) => g.length > 0) as SheetAction[][],
    })
  })
  return <button {...rest} {...press} />
}

function DmList({ state, current, onOpen }: { state: HubState; current: string | null; onOpen: (id: string) => void }) {
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  const presences = usePresences()
  const mentions = useStore((d) => d.mentions)
  const held = useStore((d) => d.held)
  const machines = useStore((d) => d.machines)
  const favourites = useStore((d) => d.favourites)
  const closed = useStore((d) => d.closedDms)
  const [query, setQuery] = useState('')
  const [sheet, setSheet] = useState<SheetSpec | null>(null)
  const q = query.trim().toLowerCase()
  const me = state.me.id
  // A closed DM stays out of the list until a message newer than its closing, or until it is
  // opened again (then it is open: the closing is undone).
  const shut = (c: Channel) => closed[c.id] !== undefined && c.id !== current && snowflakeTime(lasts[c.id]) <= closed[c.id]!
  useEffect(() => { if (current && closed[current] !== undefined) void store.setDmClosed(current, false).catch(() => {}) }, [current, closed])
  const dms = state.channels
    .filter(isDm)
    .filter((c) => !shut(c))
    .map((c) => ({ c, user: dmUser(c, me), name: dmName(c, me) }))
    .filter(({ user, name }) => !q || `${name} ${user?.username ?? ''}`.toLowerCase().includes(q))
    // Favourites first, in the order they were added, as Discord's (NAV0285); then by the newest message.
    .sort((a, b) => {
      const fa = favourites.indexOf(a.c.id), fb = favourites.indexOf(b.c.id)
      if (fa >= 0 || fb >= 0) return fa < 0 ? 1 : fb < 0 ? -1 : fa - fb
      return snowflakeGt(lasts[a.c.id] ?? a.c.id, lasts[b.c.id] ?? b.c.id) ? -1 : 1
    })
  const start = (at: SheetAt) => setSheet(newDmSheet(state, at, onOpen))
  // A phone's page is "Messages", as Discord's; a desktop's list keeps its name.
  const phone = useMediaQuery(PHONE)
  return (
    <>
      <div className="side-head">
        <div className="side-title static">
          <span className="side-title-pill">
            <span>{phone ? 'Messages' : 'Direct messages'}</span>
          </span>
        </div>
        <label className="search">
          <Icon name="search" size={18} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} placeholder="Find a conversation" aria-label="Find a conversation" />
        </label>
      </div>
      <div className="channel-list dm-list">
        <div className="category">
          <div className="category-name static dm-head">
            Direct messages
            <button className="icon-button dm-new" onClick={(e) => start(below(e.currentTarget, 'end'))} aria-label="New message" title="New message">
              <Icon name="plus" size={16} />
            </button>
          </div>
          {dms.map(({ c, user, name }) => {
            const open = c.id === current && !(c.id in held)
            const unread = !open && snowflakeGt(lasts[c.id], seen[c.id])
            const count = open ? 0 : (mentions[c.id] ?? 0)
            const status = c.machine ? (machines.find((m) => m.name.toLowerCase() === c.machine!.toLowerCase())?.online === false ? 'offline' : 'online') : user ? (presences[user.id]?.status ?? 'offline') : 'offline'
            return (
              <DmRow key={c.id} channel={c} user={user} name={name} favourite={favourites.includes(c.id)} onSheet={setSheet} data-nav={c.id} className={`channel dm-row${c.id === current ? ' active' : ''}${unread ? ' unread' : ''}`} onClick={() => onOpen(c.id)}>
                <span className="dm-avatar">
                  <DmAvatar channel={c} size="panel" />
                  <i className={`presence ${status}`} />
                </span>
                <span className="channel-name"><E>{name}</E></span>
                {(c.machine || user?.bot) && <span className="bot-tag">BOT</span>}
                {count > 0 && <span className="badge num">{count > 99 ? '99+' : count}</span>}
              </DmRow>
            )
          })}
        </div>
        {dms.length === 0 &&
          (q ? (
            <Empty icon="search" title="No conversations match" />
          ) : (
            <div className="dm-empty">
              <Empty icon="chat" title="No direct messages yet">
                Talk to one person, away from the channels.
              </Empty>
              <button className="button success" onClick={(e) => start(below(e.currentTarget))}>
                New message
              </button>
            </div>
          ))}
      </div>
      {sheet && createPortal(<Sheet spec={sheet} onClose={() => setSheet(null)} />, document.body)}
    </>
  )
}

// Who to write to: the people you share a server with (agents work in project channels).
function newDmSheet(state: HubState, at: SheetAt, onOpen: (id: string) => void): SheetSpec {
  const people = state.users.filter((u) => u.id !== state.me.id && !u.bot).sort((a, b) => displayName(a).localeCompare(displayName(b)))
  const open = (to: { recipient_id: string } | { machine: string }) => void store.openDm(to).then((c) => onOpen(c.id)).catch(() => {})
  return {
    at,
    title: 'New message',
    groups: [
      people.length
        ? people.map((u) => ({ label: displayName(u), sub: `@${u.username}`, icon: 'at' as const, run: () => open({ recipient_id: u.id }) }))
        : [{ label: 'Invite people', sub: 'No one else is on this hub yet', icon: 'invite' as const, run: () => sessionActions.settings?.('members') }],
    ],
  }
}

// A new server: what to do first.
function Welcome({ name }: { name: string }) {
  return (
    <div className="welcome">
      <h1>
        Welcome to
        <br />
        {name}
      </h1>
      <p>Agents post here once a machine is connected. For the steps on a computer, paste the instructions to your AI agent there.</p>
      <FirstSteps />
    </div>
  )
}

// Lost the hub for more than a few seconds (not a quick reconnect): one pill at the top,
// gone when the socket is back. The system light in the user panel says the same, quietly.
function OfflineNotice() {
  const online = useStore((d) => d.online)
  const connecting = useStore((d) => !d.eventsClosed)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (online) return setShown(false)
    const timer = window.setTimeout(() => setShown(true), 3000)
    return () => window.clearTimeout(timer)
  }, [online])
  if (!shown || online) return null
  return (
    <div className="offline-notice" role="status">
      <Icon name={connecting ? 'retry' : 'warn'} size={16} />
      {connecting ? 'Connecting to the hub…' : "Can't reach the hub. Retrying."}
    </div>
  )
}

const SCHEDULED_KEY = 'scheduledPanel'

// Services narrowed to what is open: a thread, a bot's direct messages (that bot), or a page that
// belongs to an agent (its extension says which). Anything else: no narrowing.
const NO_AGENT = () => null
function ServicesForView({ page, channel, ...props }: { page?: ClientExtension; channel?: Channel } & Omit<Parameters<typeof ServicesPanel>[0], 'scope'>) {
  const pageAgent = (page?.useAgent ?? NO_AGENT)()
  // A machine's direct messages belong to its agent.
  const agent = page ? pageAgent : channel && isDm(channel) ? (channel.machine ?? null) : null
  const scope: ServicesScope | undefined = !page && channel && THREAD_TYPES.has(channel.type) ? { thread: channel.id } : agent ? { agent } : undefined
  return <ServicesPanel {...props} scope={scope} />
}

function Main() {
  drawn('app')
  const state = useStore((d) => d.state)
  const opened = useStore((d) => d.opened)
  const [current, setCurrent] = useRoute()
  const [drawer, setDrawer] = useState(() => !location.hash && isPhone())
  // Phones: the pane that is covered (the chat under the list, or the list under a chat) is hidden
  // from VoiceOver, which read and tapped it through the one in front. aria-hidden, not inert: inert
  // has the whole pane styled and laid out again as it changes (the list of 880 threads: 40 to 50
  // ms more layout on each open and Back at 4x), and a finger cannot reach a covered pane anyway.
  // Written on the elements after every render (a chat is new on each channel), only where it changes.
  const phone = useMediaQuery(PHONE)
  useLayoutEffect(() => {
    for (const el of document.querySelectorAll<HTMLElement>('.app > .sidebar, .app > section')) {
      const covered = phone && (el.classList.contains('sidebar') ? !drawer : drawer)
      if ((el.getAttribute('aria-hidden') === 'true') !== covered) {
        if (covered) el.setAttribute('aria-hidden', 'true')
        else el.removeAttribute('aria-hidden')
      }
    }
  })
  // On phones, arriving at a channel from outside the list (a notification, a link, Back)
  // shows that channel rather than leaving the list over it.
  useEffect(() => {
    const onHash = () => {
      if (isPhone() && /^#\/(c\/|overview$|inbox$)/.test(location.hash)) {
        navTurn(0)
        setDrawer(false)
      }
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const [modal, setModal] = useState<OpenModal | null>(null)
  const [linkSheet, setLinkSheet] = useState<SheetSpec | null>(null)
  useColumnKeys()
  // The header's back/list button: the drawer on phones, unfolds the channel list on desktop.
  const showChannels = () => (isPhone() ? backRef.current() : toggleColumn('side', false))
  const [guildPick, setGuildPick] = useState(() => localStorage.getItem('guild') ?? '')
  // Opening a channel moves the sidebar to its server and remembers it as that server's last.
  // A page (#/x/<id>) is in no server: the sidebar stays where it is.
  const openGuild = current && !current.startsWith('x:') && store.guildOf(current)
  useEffect(() => {
    if (!openGuild || !current || current === 'overview' || current === 'inbox') return
    setGuildPick(openGuild)
    localStorage.setItem('guild', openGuild)
    localStorage.setItem('lastByGuild', JSON.stringify({ ...JSON.parse(localStorage.getItem('lastByGuild') ?? '{}'), [openGuild]: current }))
  }, [current, openGuild])
  // The hub owner's rail entry that is picked: from opening its page until a channel it does not own.
  const owner = state?.hub_owner === true
  const railFor = (id: string | null) => (owner && id ? extensions.find((e) => e.rail && (id === `x:${e.id}` || (railPick === e.id && e.rail.owns?.(id))))?.id ?? null : null)
  const [railPick, setRailPick] = useState<string | null>(null)
  // A server picked on a phone shows its list without opening anything, so the open page stays
  // a rail entry's: picking the server still hands the column back to the server's list.
  const [railLeft, setRailLeft] = useState<string | null>(null)
  const railWanted = railLeft !== null && railLeft === current ? null : railFor(current)
  if (railWanted !== railPick) setRailPick(railWanted)
  // Phones: every way the list comes and goes (a row, Back, a link, a notification) pushes or pops.
  const shown = useRef(drawer)
  const swiped = useRef(false)
  useLayoutEffect(() => {
    const glide = !swiped.current
    swiped.current = false
    if (shown.current === drawer) return
    shown.current = drawer
    if (!isPhone()) return
    // With the sideways scroller the system's own scroll takes it there (nav-scroll.ts), unless
    // a swipe already has.
    if (navScrolls()) navScrollTo(drawer, glide)
    else navSlide(drawer ? 0 : 1, drawer ? 1 : 0)
  }, [drawer])
  // Phones: from one chat straight to another (a thread from its channel, a session from
  // Overview or Mentions, a notification, a link) the new one pushes over the old, and Back pops
  // back to it; with nothing left on the stack Back shows the list (chat-stack.ts).
  const route = useRef(current)
  const listed = useRef(drawer)
  const opening = useRef(0)
  const popping = useRef<{ to: string; over?: HTMLElement; under?: HTMLElement } | null>(null)
  const coming = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!location.hash) chatStack.clear()
    // The chat being left, copied before it goes, to lie beneath the one coming in.
    beforeRoute.current = (next) => {
      coming.current?.remove()
      coming.current = null
      const chat = document.querySelector<HTMLElement>('.app > .chat')
      if (!isPhone() || next === route.current || listed.current || popping.current || !chat || motion() === 'auto') return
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
    if (from === current) return void (drawer && (listed.current = true))
    route.current = current
    listed.current = drawer
    const pop = popping.current
    const left = coming.current
    popping.current = coming.current = null
    const page = document.querySelector<HTMLElement>('.app > .chat')
    if (pop?.to === current) {
      // Back: the chat leaves to the right over the one before, which comes up from beneath.
      pop.under?.remove()
      if (pop.over && page) navSlide(0, 1, () => pop.over!.remove(), { top: pop.over, under: page })
      else pop.over?.remove()
      return
    }
    if (!isPhone() || wasListed || !from || !current) {
      left?.remove()
      return chatStack.clear()
    }
    chatStack.moved(from, current)
    if (!left || !page) return void left?.remove()
    navSlide(1, 0, () => {
      left.remove()
      // Kept for a swipe back to show beneath; the last three only.
      if (chatStack.top() === from) snapshots.set(from, left)
      for (const r of [...snapshots.keys()].slice(0, -3)) snapshots.delete(r)
    }, { top: page, under: left })
  }, [current, drawer])
  // Phones: a finger down on a row asks for its chat's messages, so the chat is ready to slide in
  // when the tap ends, not loading as it slides (Xipz, item 40: prepared before the slide starts).
  // A chat already loaded asks for nothing (store.loadMessages).
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' || !isPhone()) return
      const row = (e.target as Element | null)?.closest?.<HTMLElement>('[data-nav]:not([data-voice-channel])')
      const id = row?.dataset['nav']
      if (id && /^\d+$/.test(id)) void store.loadMessages(id).catch(() => {})
    }
    document.addEventListener('pointerdown', down, { capture: true, passive: true })
    return () => document.removeEventListener('pointerdown', down, { capture: true })
  }, [])
  // With chats on the stack the sideways scroller is held still: a swipe back goes to the chat
  // before (usePhoneSwipes, over a copy of it), as without the scroller, not to the list.
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-nav-held', navScrolls() && !drawer && chatStack.size() > 0)
  }, [current, drawer])
  const back = () => {
    let to = chatStack.pop()
    while (to && to === current) to = chatStack.pop()
    // Back to the list: the slide sets off at once with the page as it is, and the list is said
    // open once it is over (navSlide's then), so its first frame is not held up by the redraw.
    if (!to) {
      if (isPhone() && motion() !== 'auto' && !navScrolls() && !navRun && document.querySelector('.app > .chat')) return navSlide(0, 1, undefined, undefined, () => setDrawer(true))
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
  const stacked = useRef<Stacked | null>(null)
  stacked.current = {
    under: () => {
      const top = chatStack.top()
      if (!top || top === current) return null
      const copy = snapshots.get(top) ?? ghost(null)
      show(copy, 30)
      return copy
    },
    back: (under) => {
      let to = chatStack.pop()
      while (to && to === current) to = chatStack.pop()
      if (!to) {
        under.remove()
        return setDrawer(true)
      }
      popping.current = { to, under }
      navigate(to)
    },
  }
  const membersSwipe = useRef<((open: boolean) => void) | null>(null)
  usePhoneSwipes(!linkSheet && !modal, drawer, openDrawer, membersSwipe, stacked)
  const closeDrawer = useCallback(() => {
    listed.current = false
    setDrawer(false)
  }, [])
  useListSwipe(drawer && !linkSheet && !modal && !navScrolls(), closeDrawer)
  // Phones with the sideways scroller (nav-scroll.ts): it stands where `drawer` says from the
  // first frame, and a swipe that comes to rest on the other side says so in turn.
  const listedNow = useRef(drawer)
  listedNow.current = drawer
  const loaded = Boolean(state)
  useLayoutEffect(() => {
    if (!loaded || !navScrolls()) return
    navScrollTo(listedNow.current, false)
    return onNavRest((list) => {
      if (list === listedNow.current) return
      swiped.current = true
      if (list) openDrawer()
      else closeDrawer()
    })
  }, [loaded, openDrawer, closeDrawer])
  // Scheduled for every server stays as he left it on this device (desktops: on a phone it would
  // cover the screen at start).
  const [panel, setPanel] = useState<{ kind: 'search'; q?: string; channelId?: string; everywhere?: boolean } | { kind: 'pins' | 'links' | 'threads' | 'members' | 'split' | 'workspace' | 'mentions' | 'channel'; channelId: string; modal?: boolean } | { kind: 'services' } | { kind: 'inbox' } | { kind: 'scheduled'; channelId?: string } | null>(() => (!isPhone() && localStorage.getItem(SCHEDULED_KEY) === 'on' ? { kind: 'scheduled' } : null))
  const scheduledOpen = panel?.kind === 'scheduled' && !panel.channelId
  useEffect(() => {
    if (isPhone()) return
    if (scheduledOpen) localStorage.setItem(SCHEDULED_KEY, 'on')
    else localStorage.removeItem(SCHEDULED_KEY)
  }, [scheduledOpen])
  // A channel's own page is about the chat that is open: it goes when another one opens.
  useEffect(() => setPanel((p) => (p?.kind === 'channel' && p.channelId !== current ? null : p)), [current])
  // Threads, Pinned and Inbox float over the layout as popouts on a desktop (Panels.tsx): the
  // columns of a wide screen stay where they are under them.
  // The Workspace floats too, over the chat (WorkspacePopover.tsx).
  const docked = panel && panel.kind !== 'threads' && panel.kind !== 'pins' && panel.kind !== 'inbox' && panel.kind !== 'workspace' ? panel : null
  // Phones: the keyboard goes down with the view it was for (Back to the list, another chat, a
  // swipe, a panel or a sheet); once the move is over, any field it left off screen too (one in a
  // view still sliding in is let be until then).
  useLayoutEffect(() => {
    dropKeyboard()
    const id = window.setTimeout(() => dropKeyboard('settled'), 450)
    return () => window.clearTimeout(id)
  }, [current, drawer, panel, modal, linkSheet])
  const account = state?.me.id
  useEffect(() => {
    if (!account) return
    const follow = () => {
      const id = boardForLocation(account)
      setPanel(p => id && store.channel(id) ? (p?.kind === 'workspace' && p.channelId === id ? p : { kind: 'workspace', channelId: id }) : p?.kind === 'workspace' ? null : p)
    }
    follow(); window.addEventListener('hashchange', follow)
    return () => window.removeEventListener('hashchange', follow)
  }, [account])
  const currentRef = useRef(current)
  currentRef.current = current
  // The agent asked to show a new board version: the request marks the thread's Workspace
  // button, and nothing opens by itself. The Workspace opens only from his click.
  useEffect(() => {
    if (!account) return
    const ask = (e: Event) => {
      const { thread } = (e as CustomEvent<{ thread: string; v: number }>).detail
      if (boardForLocation(account) !== thread) markAsked(thread)
    }
    window.addEventListener(BOARD_AUTO_OPEN, ask)
    return () => window.removeEventListener(BOARD_AUTO_OPEN, ask)
  }, [account])
  // "Open in Workspace" on a file in a chat: the Workspace of the chat it is in, at that file.
  useEffect(() => {
    if (!account) return
    const openAt = (e: Event) => {
      const { attachment, thread: named, item } = (e as CustomEvent<{ attachment?: string; thread?: string; item?: string }>).detail
      // Something an agent published, from its card in the chat.
      if (named && item) return setBoardLocation(account, named, true, true, item)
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
  const workspaceOpen = panel?.kind === 'workspace' ? panel.channelId : null
  useEffect(() => {
    if (workspaceOpen) clearAsked(workspaceOpen)
  }, [workspaceOpen])
  // Channel panels follow the open channel, and close on pages that aren't channels.
  useEffect(() => {
    setPanel((p) => {
      if (!p || !('channelId' in p) || p.kind === 'threads' || p.kind === 'workspace') return p
      if (!current || current === 'overview' || current === 'inbox') return null
      return p.kind === 'split' ? (p.channelId === current ? null : p) : { ...p, channelId: current }
    })
  }, [current])
  // Create Thread: a message in the channel starts one, so open the channel at its message box.
  const startThread = (channelId: string) => {
    const before = current === channelId ? null : document.querySelector('.chat .composer textarea')
    setCurrent(channelId)
    setDrawer(false)
    setPanel(null)
    let frames = 0
    const focus = () => {
      const box = document.querySelector<HTMLTextAreaElement>('.chat:not(.split) .composer textarea')
      if (box && (box !== before || frames > 30)) box.focus()
      else if (frames++ < 60) requestAnimationFrame(focus)
    }
    requestAnimationFrame(focus)
  }
  const togglePanel = (next: { kind: 'pins' | 'links' | 'threads' | 'members' | 'workspace'; channelId: string }) => setPanel((p) => (p && p.kind === next.kind && 'channelId' in p && p.channelId === next.channelId ? null : next))
  sessionActions.links = (channelId) => setPanel({ kind: 'links', channelId })
  sessionActions.threads = (channelId) => setPanel({ kind: 'threads', channelId })
  sessionActions.members = (channelId) => setPanel({ kind: 'members', channelId })
  sessionActions.channelPage = (channelId) => setPanel({ kind: 'channel', channelId })
  // A thread opened from its channel sits beside it on desktop (Discord's split view).
  sessionActions.openThread = (id) => {
    if (isPhone() || current === id) setCurrent(id)
    else setPanel({ kind: 'split', channelId: id })
  }
  sessionActions.services = () => setPanel((p) => (p?.kind === 'services' ? null : { kind: 'services' }))
  sessionActions.inbox = () => setPanel((p) => (p?.kind === 'inbox' ? null : { kind: 'inbox' }))
  sessionActions.search = (channelId) => setPanel({ kind: 'search', ...(channelId && { channelId }) })
  sessionActions.mentions = channelId => setPanel({ kind: 'mentions', channelId })
  // A request link (#/requests/<id>, from an agent or the CLI) opens the Inbox, where it waits.
  useEffect(() => {
    const onHash = () => {
      if (!/^#\/requests\/[0-9a-f]{12}$/.test(location.hash)) return
      history.replaceState(null, '', current ? (current === 'overview' || current === 'inbox' ? `#/${current}` : `#/c/${current}`) : '#')
      setPanel({ kind: 'inbox' })
    }
    onHash()
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [current])
  sessionActions.scheduled = (channelId) => setPanel((p) => (p?.kind === 'scheduled' && p.channelId === channelId ? null : { kind: 'scheduled', ...(channelId && { channelId }) }))
  const [jumpTo, setJumpTo] = useState<{ channelId: string; messageId: string; nonce: number } | null>(null)
  // A message link (#/c/<channel>/<message>) opens the channel and jumps to the message.
  useEffect(() => {
    const onHash = () => {
      const m = /^#\/c\/(\d+)\/(\d+)/.exec(location.hash)
      if (!m) return
      setJumpTo({ channelId: m[1]!, messageId: m[2]!, nonce: Date.now() })
      history.replaceState(null, '', `#/c/${m[1]}`)
    }
    onHash()
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const [switcher, setSwitcher] = useState<'switcher' | 'shortcuts' | null>(null)
  sessionActions.shortcuts = () => setSwitcher('shortcuts')
  // Opened by the service worker after another app shared to Vocorum (Web Share Target).
  const [shared, setShared] = useState<Shared | null>(null)
  // The hub's answer when a share arrived without the service worker: nothing was kept.
  const [shareAgain, setShareAgain] = useState(false)
  useEffect(() => {
    if (!shareAgain) return
    const timer = window.setTimeout(() => setShareAgain(false), 8000)
    return () => window.clearTimeout(timer)
  }, [shareAgain])
  useEffect(() => {
    if (!state?.me.id) return
    let request = 0
    const onHash = (boot?: unknown) => {
      const read = ++request
      const at = location.hash
      if (at === '#/share' || at === '#/share-again') history.replaceState(null, '', location.pathname + location.search)
      if (at === '#/share-again') setShareAgain(true)
      // A share kept on this device is offered until it is sent or cancelled: again on boot,
      // after a reload or a relaunch with the dialog open.
      else if (at === '#/share' || boot === true) void readShare().then((s) => { if (read === request) setShared(s) }).catch(() => { if (read === request) setShareAgain(true) })
    }
    onHash(true)
    window.addEventListener('hashchange', onHash)
    return () => { request++; window.removeEventListener('hashchange', onHash) }
  }, [state?.me.id, state?.guild.id])
  const endShare = () => {
    setShared((now) => now === shared ? null : now)
    if (shared) void discardShare(shared).catch(() => store.notice('Could not clear the shared files on this device.'))
  }
  // A chat no list shows (a test fixture) is not a recent visit either: it opens by its link alone.
  const routeListed = Boolean(current && state && (byId(state.channels, current) || byId(state.threads, current)))
  useEffect(() => {
    if (current && current !== 'overview' && current !== 'inbox' && routeListed) rememberVisit(current)
  }, [current, routeListed])
  // A link to a chat no list shows opens it by id rather than another channel.
  useEffect(() => {
    if (current && /^\d+$/.test(current) && state && !routeListed) void store.openById(current)
  }, [current, Boolean(state), routeListed])
  // Discord's navigation keys. Alt+arrows walk the sidebar rows in the order shown.
  useEffect(() => {
    // From the URL, not React state: the route updates a task after the hash changes.
    const routeNow = () => /^#\/c\/(\d+)/.exec(location.hash)?.[1] ?? null
    const typing = (e: KeyboardEvent) => editable(e.target)
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSwitcher((s) => (s === 'switcher' ? null : 'switcher'))
      } else if (mod && e.key === '/') {
        e.preventDefault()
        setSwitcher((s) => (s === 'shortcuts' ? null : 'shortcuts'))
      } else if (mod && e.altKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        // Ctrl+Alt+arrows: the previous or next server on the rail.
        const items = [...document.querySelectorAll<HTMLElement>('.rail .rail-item:not(.rail-global)')]
        const at = items.findIndex((r) => r.classList.contains('active'))
        const next = items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]
        if (next) {
          e.preventDefault()
          next.click()
        }
      } else if (mod && !e.shiftKey && !e.altKey && (e.key === '[' || e.key === ']')) {
        e.preventDefault()
        if (e.key === '[') history.back()
        else history.forward()
      } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'i' && !typing(e)) {
        e.preventDefault()
        setPanel((p) => (p?.kind === 'inbox' ? null : { kind: 'inbox' }))
      } else if (mod && !e.shiftKey && !e.altKey && (e.key.toLowerCase() === 'p' || (e.key.toLowerCase() === 'u' && !typing(e)))) {
        // Ctrl+P pins, Ctrl+U members (in the message box Ctrl+U stays underline).
        const id = routeNow()
        if (!id) return
        e.preventDefault()
        const kind = e.key.toLowerCase() === 'p' ? 'pins' : 'members'
        setPanel((p) => (p?.kind === kind && 'channelId' in p && p.channelId === id ? null : { kind, channelId: id }))
      } else if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'u') {
        const attach = document.querySelector<HTMLElement>('.chat .composer .attach')
        if (attach) {
          e.preventDefault()
          attach.click()
        }
      } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') {
        const emoji = document.querySelector<HTMLElement>('.chat .composer .emoji-button')
        if (emoji) {
          e.preventDefault()
          emoji.click()
        }
      } else if (!mod && !e.altKey && e.key.length === 1 && e.key !== ' ' && !typing(e) && !(e.target as HTMLElement).closest?.('.message') && !layerOpen()) {
        // Typing anywhere goes to the message box, as in Discord (a paste too: message-box.ts).
        const box = messageBox()
        if (box) focusBox(box)
      } else if (e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const stops = new Set<string>()
        const rows = [...document.querySelectorAll<HTMLElement>('.sidebar [data-nav]')].filter((r) => (!e.shiftKey || r.classList.contains('unread') || r.dataset['nav'] === routeNow()) && !stops.has(r.dataset['nav']!) && stops.add(r.dataset['nav']!))
        const at = rows.findIndex((r) => r.dataset['nav'] === routeNow())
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
          store.markAllSeen([...(store.data.state?.channels ?? []), ...(store.data.state?.threads ?? [])].filter((c) => (c.guild_id ?? store.data.state?.guild.id) === guildId).map((c) => c.id))
        } else store.markSeen(id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setCurrent])
  // Ctrl+F: search this channel (its in: chip); Ctrl+Shift+F: every server; Ctrl+,: Settings.
  const searchHere = useRef<string | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      if (e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setPanel(e.shiftKey ? { kind: 'search', everywhere: true } : { kind: 'search', ...(searchHere.current && { channelId: searchHere.current }) })
      } else if (e.key === ',' && !e.shiftKey) {
        e.preventDefault()
        sessionActions.settings?.()
      }
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [])

  useEffect(() => connectEvents((t, d) => store.apply(t, d), () => void store.resync(), (online) => store.setOnline(online)), [])
  useFocusReporting(current && current !== 'overview' && current !== 'inbox' ? current : null)
  useNotificationClicks((channelId, messageId) => (messageId ? jump(channelId, messageId) : setCurrent(channelId)))

  // Every Markdown block reads its text again when this context changes, so it must change
  // only when a name it resolves can. `state` itself is replaced by every presence update;
  // the lookups read it live.
  const names = useStore((d) => nameVersion(d.state))
  const users = useStore((d) => d.state?.users)
  const aliases = useStore((d) => d.state?.user_aliases)
  const roles = useStore((d) => d.state?.roles)
  const sessionThreads = useStore((d) => d.state?.sessionThreads)
  const ctx: MarkdownContext = useMemo(
    () => {
      const live = () => store.data.state
      return {
        userName: (raw) => {
          // A Discord id the mirror maps to a hub user (state.user_aliases) resolves to that user.
          const id = live()?.user_aliases?.[raw] ?? raw
          const user = live()?.users.find((u) => u.id === id)
          return user ? (user.global_name ?? user.username) : null
        },
        // By the index: a long message can mention hundreds of chats, and each search of the
        // lists was a pass over every channel and thread.
        channelName: (id) => { const s = live(); return (s && (byId(s.channels, id) ?? byId(s.threads, id))?.name) ?? null },
        openUser: (raw, at) => {
          const s = live()
          const user = s?.users.find((u) => u.id === (s.user_aliases?.[raw] ?? raw))
          if (!user || !at) return false
          // A machine's bot carries the name the chat it was mentioned in shows for it.
          const here = currentRef.current ? store.channel(currentRef.current) : undefined
          setLinkSheet(profileSheet({ user, machine: user.bot ? machineOf(s, here) : null }, beside(at, 'right'), here?.id ?? null))
          return true
        },
        openChannel: (id) => setCurrent(id),
        isThread: (id) => { const s = live(); return Boolean(s && byId(s.threads, id)) },
        role: (id) => {
          for (const list of Object.values(live()?.roles ?? {})) {
            const role = list.find((r) => r.id === id)
            if (role) return { name: role.name, color: role.color }
          }
          return null
        },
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
          return [...state.channels, ...state.threads]
            .filter((c) => wanted.has(c.type) && !c.thread_metadata?.archived && sameGuild(state, here, c))
            .map((c) => ({ label: `${c.type >= 10 && c.type <= 12 ? '' : '#'}${plain(c.name ?? '')}`, value: c.id, description: state.channels.find((p) => p.id === c.parent_id)?.name ?? undefined }))
        },
        linkMenu: ({ url, channelId }, at) =>
          setLinkSheet({
            at,
            title: channelId ? plain(live()?.threads.find((c) => c.id === channelId)?.name ?? live()?.channels.find((c) => c.id === channelId)?.name ?? 'Link') : 'Link',
            subtitle: url,
            groups: [
              [
                ...(channelId ? [{ label: 'Go to channel', icon: 'thread' as const, run: () => setCurrent(channelId) }] : []),
                { label: 'Open link', icon: 'external' as const, run: () => void window.open(url, '_blank', 'noopener') },
                { label: 'Copy link', icon: 'copy' as const, run: () => void navigator.clipboard?.writeText(url) },
                ...('share' in navigator ? [{ label: 'Share link', icon: 'share' as const, run: () => void navigator.share({ url }).catch(() => {}) }] : []),
              ],
            ],
          }),
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the values are read live; these say when a name changed
    [names, users, aliases, roles, sessionThreads, setCurrent],
  )

  if (!state)
    return (
      <div className="splash">
        <LoadingMark />
      </div>
    )
  const overview = current === 'overview'
  const inbox = current === 'inbox'
  const page = current?.startsWith('x:') ? extensions.find((e) => e.id === current.slice(2) && e.Page && (!e.ownerOnly || state.hub_owner === true)) : undefined
  const jump = (channelId: string, messageId: string) => {
    setJumpTo({ channelId, messageId, nonce: Date.now() })
    setCurrent(channelId)
    setDrawer(false)
    // On a phone the panel covers the thread: close it so the jump is visible.
    if (isPhone()) setPanel(null)
  }
  const routed = current && (state.channels.find((c) => c.id === current) ?? state.threads.find((c) => c.id === current) ?? opened[current])
  // Direct messages picked with none open: their own empty page, not some server's channel.
  const dmHome = !overview && !inbox && !page && guildPick === DM_GUILD && !routed
  // A link to a chat no list has: nothing in its place until the hub says what it is.
  const asking = Boolean(current && /^\d+$/.test(current) && !routed && opened[current] === undefined)
  const channel = overview || inbox || page || dmHome || asking ? undefined : routed || state.channels.find((c) => c.type === 0 && (c.guild_id ?? state.guild.id) === guildPick) || state.channels.find((c) => c.type === 0)
  searchHere.current = channel?.id ?? null
  // The server shown in the sidebar: the open channel's, else the one picked last.
  const guildIds = [...store.guilds().map((g) => g.id), ...(state.private_channels ? [DM_GUILD] : [])]
  const activeGuild = guildIds.includes(guildPick) ? guildPick : channel?.guild_id && guildIds.includes(channel.guild_id) ? channel.guild_id : state.guild.id
  // Reads the hub's live lists: the sidebar can keep an earlier copy of this callback.
  const pickGuild = (id: string) => {
    const state = store.data.state!
    setGuildPick(id)
    localStorage.setItem('guild', id)
    setRailLeft(current)
    if (isPhone()) return
    const last = JSON.parse(localStorage.getItem('lastByGuild') ?? '{}')[id] as string | undefined
    const newest = (list: Channel[]) => [...list].sort((a, b) => (snowflakeGt(store.lasts[a.id] ?? a.id, store.lasts[b.id] ?? b.id) ? -1 : 1))[0]
    const target = [...state.channels, ...state.threads].find((c) => c.id === last) ?? (id === DM_GUILD ? newest(state.channels.filter(isDm)) : state.channels.find((c) => c.type === 0 && c.guild_id === id))
    if (target) setCurrent(target.id)
    // No conversations yet: leave the open channel for the direct messages' own page.
    else if (id === DM_GUILD) location.hash = '#/dms'
  }
  const open = (id: string) => {
    // Phones, from the list: a chat with no messages here yet slides in once they are (or after
    // OPEN_WAIT_MS), not as an empty skeleton they then land on mid-slide or after it (Xipz: the
    // chat not in memory shows its skeleton while it slides in). The finger down on the row has
    // asked for them already. A later tap wins.
    const turn = ++opening.current
    if (isPhone() && drawer && id !== current && /^\d+$/.test(id) && !store.data.messages[id]?.list.length) {
      void store.messagesReady(id, OPEN_WAIT_MS).then(() => turn === opening.current && openNow(id))
      return
    }
    openNow(id)
  }
  const openNow = (id: string) => {
    // The chat already open, from the list: no route change follows to say the list was left.
    if (id === current) listed.current = false
    // Tapped on the list while it was still sliding in: a chat opened from the list, as any row is.
    if (navTurn(0)) listed.current = true
    setModal(null)
    setRailLeft(null)
    setCurrent(id)
    setDrawer(false)
  }
  const chatId = channel && ![2, 4, 15].includes(channel.type) ? channel.id : null
  membersSwipe.current = chatId && (!panel || (panel.kind === 'members' && panel.channelId === chatId)) ? (on) => setPanel(on ? { kind: 'members', channelId: chatId } : null) : null

  useAppBadge()

  // Where you are, for the desktop app's title bar and the browser tab (Discord's "#general | Server").
  const placeName = overview ? 'Dashboard' : inbox ? 'Mentions' : page ? (page.title ?? page.id) : activeGuild === DM_GUILD ? 'Direct messages' : (store.guilds().find((g) => g.id === activeGuild)?.name ?? state.guild.name)
  const here = overview || inbox || page || !channel ? null : isDm(channel) ? `@${dmName(channel, state.me.id)}` : THREAD_TYPES.has(channel.type) ? plain(channel.name ?? '') : `#${channel.name ?? ''}`
  const placeGuild = overview || inbox || page || activeGuild === DM_GUILD ? null : (store.guilds().find((g) => g.id === activeGuild) ?? null)
  const placeMark: PlaceMark | null = overview ? { glyph: 'eye' } : inbox ? { glyph: 'at' } : page ? null : activeGuild === DM_GUILD ? { glyph: 'chat' } : placeGuild?.icon ? { image: `/client/guild-icons/${placeGuild.id}?v=${placeGuild.icon}` } : { initials: initials(placeName) }
  const placeKey = JSON.stringify(placeMark)
  useEffect(() => {
    setPlace(placeName, placeMark)
    document.title = here && activeGuild !== DM_GUILD ? `${here} | ${placeName}` : here ?? placeName
  }, [placeName, placeKey, here, activeGuild])

  return (
    <div className="app">
      <OfflineNotice />
      {shareAgain && (
        <div className="offline-notice share-again" role="status">
          <Icon name="share" size={16} />
          That share didn't arrive. Please share it again.
        </div>
      )}
      {/* Discord's first Tab stop: straight to the conversation. */}
      <button className="skip-link" onClick={() => (document.querySelector<HTMLElement>('.composer textarea') ?? document.querySelector<HTMLElement>('.messages'))?.focus()}>
        Skip to the conversation
      </button>
      <Tooltips />
      <WhenHost />
      <RenameHost />
      <BulkModelHost />
      <Profiler id="sidebar" onRender={rendered}>
        <Sidebar state={state} current={overview ? 'overview' : inbox ? 'inbox' : page ? current : (channel?.id ?? null)} open={drawer} onOpen={open} ctx={ctx} guild={activeGuild} onGuild={pickGuild} onThreads={(channelId) => setPanel({ kind: 'threads', channelId, modal: true })} scheduled={panel?.kind === 'scheduled' && !panel.channelId} railPick={railPick} />
      </Profiler>
      {overview ? (
        <Overview onMenu={showChannels} onOpen={open} onSearch={() => setPanel({ kind: 'search' })} />
      ) : page?.Page ? (
        <page.Page key={`x${page.id}`} onMenu={showChannels} onOpen={open} />
      ) : inbox ? (
        <Inbox onMenu={showChannels} onJump={jump} onSearch={() => setPanel({ kind: 'search' })} />
      ) : channel && channel.type === 2 ? (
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
              jumpTo={jumpTo?.channelId === channel.id ? jumpTo : null}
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
        <Forum key={`f${channel.id}`} channel={channel} state={state} onMenu={showChannels} onOpen={open} onSearch={() => setPanel({ kind: 'search', ...(isPhone() && { channelId: channel.id }) })} />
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
          jumpTo={jumpTo?.channelId === channel.id ? jumpTo : null}
          onJumpStarted={(request) => setJumpTo((pending) => pending === request ? null : pending)}
          onSearch={() => setPanel({ kind: 'search', ...((isPhone() || isDm(channel)) && { channelId: channel.id }) })}
          open={panel && !(panel.kind === 'threads' && panel.modal) && (!('channelId' in panel) || panel.channelId === channel.id || panel.kind === 'threads') ? panel.kind : null}
          onPins={() => togglePanel({ kind: 'pins', channelId: channel.id })}
          onLinks={() => togglePanel({ kind: 'links', channelId: channel.id })}
          onThreads={() => togglePanel({ kind: 'threads', channelId: channel.parent_id && state.threads.some((t) => t.id === channel.id) ? channel.parent_id : channel.id })}
          onMembers={() => togglePanel({ kind: 'members', channelId: channel.id })}
          onWorkspace={() => { const open = panel?.kind === 'workspace' && panel.channelId === channel.id; if (open) holdBoardShut(channel.id); setBoardLocation(state.me.id, channel.id, !open) }}
        />
      ) : (
        <section className="chat no-channel">
          <button className="icon-button menu" onClick={() => setDrawer(true)} aria-label="Channels">
            <Icon name="back" />
          </button>
          {dmHome ? (
            <Empty icon="chat" title="No conversation open">
              Pick someone on the left, or{' '}
              <button className="link-button" onClick={(e) => setLinkSheet(newDmSheet(state, below(e.currentTarget), open))}>
                start a new message
              </button>
              .
            </Empty>
          ) : can(P.MANAGE_GUILD, null, activeGuild) ? (
            <Welcome name={state.guilds?.find((g) => g.id === activeGuild)?.name ?? state.guild.name} />
          ) : (
            <Empty icon="hash" title="No channels yet">Channels shared with you show here.</Empty>
          )}
        </section>
      )}
      {panel?.kind === 'search' && <SearchPanel key="search" initial={panel.q} scope={{ guildId: panel.everywhere ? null : activeGuild, channelId: panel.channelId ?? null }} onClose={() => setPanel(null)} onJump={jump} onOpen={(id) => (setPanel(null), open(id))} />}
      {linkSheet && <Sheet spec={linkSheet} onClose={() => setLinkSheet(null)} />}
      <CallPill state={state} current={channel?.id ?? null} listed={drawer} onOpen={open} />
      <LogOutHost />
      <PairLinkHost />
      <Notice state={state} current={current} onOpen={(channelId, messageId) => jump(channelId, messageId)} />
      {panel?.kind === 'services' && (
        <ServicesForView
          key={page ? `x${page.id}` : 'chat'}
          page={page}
          channel={channel}
          onClose={() => setPanel(null)}
          onOpen={(id) => {
            setCurrent(id)
            setDrawer(false)
            if (isPhone()) setPanel(null)
          }}
        />
      )}
      {panel?.kind === 'links' && <LinksPanel key={`l${panel.channelId}`} channelId={panel.channelId} onClose={() => setPanel(null)} onOpen={(id) => { setCurrent(id); setDrawer(false) }} onJump={jump} />}
      {panel?.kind === 'split' && channel && (() => {
        const thread = state.threads.find((t) => t.id === panel.channelId)
        if (!thread || thread.id === channel.id) return null
        return (
          <aside className="side-panel split-panel" role="complementary" aria-label="Thread">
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
      {panel?.kind === 'scheduled' && <ScheduledPanel key={`sch${panel.channelId ?? ''}`} channelId={panel.channelId} onClose={() => setPanel(null)} onJump={jump} onOpen={(id) => { setCurrent(id); setDrawer(false); if (isPhone()) setPanel(null) }} />}
      {panel?.kind === 'inbox' && <InboxPanel onClose={() => setPanel(null)} onJump={(c, m) => { jump(c, m); setPanel(null) }} onOpen={(id) => { setCurrent(id); setDrawer(false); setPanel(null) }} />}
      {panel?.kind === 'mentions' && store.channel(panel.channelId) && can(P.READ_MESSAGE_HISTORY, panel.channelId) && <ChatMentions key={panel.channelId} channelId={panel.channelId} onClose={() => setPanel(null)} onJump={jump}/>}
      {panel?.kind === 'threads' && <ThreadsPanel key={`t${panel.channelId}${panel.modal ? 'm' : ''}`} modal={panel.modal} channelId={panel.channelId} onClose={() => setPanel(null)} onOpen={(id) => { setCurrent(id); setDrawer(false); setPanel(null) }} onCreate={() => startThread(panel.channelId)} />}
      {panel?.kind === 'workspace' && channel?.id === panel.channelId && <WorkspacePopover key={`w${panel.channelId}`} channelId={panel.channelId} ctx={ctx} onClose={() => { holdBoardShut(panel.channelId); setBoardLocation(state.me.id, panel.channelId, false) }} onJump={jump} />}
      {panel?.kind === 'channel' && (
        <ChannelPage
          key={`cp${panel.channelId}`}
          channelId={panel.channelId}
          ctx={ctx}
          onClose={() => setPanel(null)}
          onJump={(c, m) => { jump(c, m); setPanel(null) }}
          onOpen={(id) => { setCurrent(id); setDrawer(false); setPanel(null) }}
          onCreate={() => startThread(panel.channelId)}
          onSearch={() => setPanel({ kind: 'search', channelId: panel.channelId })}
          // The page goes first: the options open over the chat they are about.
          onMore={() => { setPanel(null); requestAnimationFrame(() => sessionActions.options?.()) }}
        />
      )}
      {panel?.kind === 'members' && <MembersPanel key={`m${panel.channelId}`} channelId={panel.channelId} onClose={() => setPanel(null)} />}
      {panel?.kind === 'pins' && <PinsPanel key={`p${panel.channelId}`} channelId={panel.channelId} ctx={ctx} onClose={() => setPanel(null)} onJump={(c, m) => { jump(c, m); setPanel(null) }} />}
      {switcher === 'switcher' && <QuickSwitcher current={channel?.id ?? null} onOpen={open} onGuild={pickGuild} onClose={() => setSwitcher(null)} />}
      {/* Its close lands after its exit: by then Ctrl+K may have put the switcher in its place. */}
      {switcher === 'shortcuts' && <ShortcutSheet onClose={() => setSwitcher((s) => (s === 'shortcuts' ? null : s))} />}
      {shared && shared.owner === `${state.guild.id}:${state.me.id}` && <ShareDialog key={shared.id} shared={shared} onClose={endShare} onSent={(id) => { endShare(); open(id) }} />}
      {modal && modal.channelId === channel?.id && (
        <ModalDialog
          modal={modal}
          ctx={ctx}
          onClose={() => setModal(null)}
          onResult={(result) => {
            if (result.type === 9 && result.data) setModal({ channelId: modal.channelId, messageId: modal.messageId, data: result.data })
          }}
        />
      )}
    </div>
  )
}

export function App() {
  const [phase, setPhase] = useState<'loading' | 'login' | 'ready' | 'error'>('loading')
  // Signed in but in no server (never added, or removed from the last one): nothing to
  // open, and nothing wrong to retry.
  const noServer = useStore((d) => d.state !== null && !d.state.guild)
  const [error, setError] = useState('')
  // The hub's first answer can take long (a phone off home Wi-Fi, a dead kept connection, a hub
  // restarting): the first check is not waited on behind the splash for more than 3 s, and checks
  // never pile up behind one that still waits.
  const [slow, setSlow] = useState(false)
  const checking = useRef(false)
  // A try is out (the first, at launch, too): the card's ring turns instead of counting.
  const [trying, setTrying] = useState(true)
  const check = async () => {
    if (checking.current) return
    checking.current = true
    setTrying(true)
    try {
      // The state is asked for with the sign-in check, not after its answer: nothing in the request
      // depends on it, and the hub refuses a device that is not signed in (so nothing of the hub's
      // reaches a signed-out one; the check then says which screen to show).
      let state = store.loadState()
      state.catch(() => {})
      let status = await api.status()
      if (!status.signedIn && status.open) {
        await api.openSignIn()
        status = await api.status()
        // Signed in only now: the state asked before was refused.
        state = store.loadState()
        state.catch(() => {})
      }
      if (!status.signedIn) {
        // Signed out, here or by the hub: the app's icon stops showing the last count, and the
        // chats this device kept for the person go (a revoked device keeps nothing of them).
        if ('clearAppBadge' in navigator) void navigator.clearAppBadge().catch(() => {})
        void forgetMessages()
        return setPhase('login')
      }
      signedIn.local = Boolean(status.local)
      await state
      setPhase('ready')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setPhase('error')
    } finally {
      checking.current = false
      setTrying(false)
    }
  }
  useEffect(() => void check(), [])
  useEffect(() => {
    if (phase !== 'loading') return setSlow(false)
    const timer = window.setTimeout(() => setSlow(true), 3000)
    return () => window.clearTimeout(timer)
  }, [phase])
  // The network came back or changed (the app renewed its connections): ask again at once.
  useEffect(() => {
    if (phase !== 'error' && phase !== 'loading') return
    const again = () => void check()
    window.addEventListener('vocorum:hub-fresh', again)
    window.addEventListener('online', again)
    return () => {
      window.removeEventListener('vocorum:hub-fresh', again)
      window.removeEventListener('online', again)
    }
  }, [phase])
  // A hub that is restarting or out of reach: try again on its own every few seconds, counted
  // from the try that failed. The card's ring shows the same clock (retry.ts).
  const left = useRetry(phase === 'error' && !trying, () => void check())
  // The card: the hub did not answer, or has not yet for 3 s. When it answers, the card stays one
  // moment over what comes next (the app, or sign-in), its ring completing, and fades into it.
  const unreachable = phase === 'error' || (phase === 'loading' && slow)
  const [back, setBack] = useState(false)
  const shown = useRef(false)
  useLayoutEffect(() => {
    setBack(shown.current && !unreachable)
    shown.current = unreachable
  }, [unreachable])
  const card = (unreachable || back) && (
    <HubUnreachable
      state={!unreachable ? 'back' : trying ? 'trying' : 'waiting'}
      left={left}
      whole={RETRY_MS / 1000}
      note={phase !== 'error' || /can't reach the hub/i.test(error) ? 'Check this device is on your network. It tries again by itself.' : error}
      onTry={() => void check()}
      onGone={() => setBack(false)}
    />
  )
  if (phase === 'loading' && !slow)
    return (
      <div className="splash">
        <LoadingMark />
      </div>
    )
  if (unreachable) return card
  if (noServer)
    return (
      <>
        <div className="login">
          <div className="login-card" role="status">
            <div className="login-head">
              <h1>No servers yet</h1>
              <p>You're signed in, but no server on this hub has you in it yet. Ask the person who runs the hub to add you. Your servers show here once they do.</p>
            </div>
            <div className="login-choices">
              <button className="button success wide" onClick={() => void check()}>
                Check again
              </button>
              <button className="button wide" onClick={() => sessionActions.settings?.('devices')}>
                Add a device
              </button>
            </div>
            <SettingsHost />
            <button className="link-button login-help" onClick={() => void signOut()}>
              Log Out
            </button>
          </div>
        </div>
        {card}
      </>
    )
  return (
    <>
      {phase === 'login' ? <Login onDone={() => void check()} /> : <Main />}
      {card}
    </>
  )
}
