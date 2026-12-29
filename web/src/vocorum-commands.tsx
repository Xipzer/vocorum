// Vocorum's own slash commands: the app's common actions from any message box, listed under
// "Vocorum" above the bot's commands. Each opens a small card over the box (CommandCard) instead
// of a page, except those whose action is a page (Search, a Settings page). The catalogue, with
// what is still to come, is in the coordination notes (slash-catalogue.md).

import { shownState } from './background.ts'
import { useCallback, useEffect, useState, type ReactNode, type SyntheticEvent } from 'react'
import { Outlines } from './Outlines.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { applyTheme, savedTheme, themeId, themes, type Theme } from './themes.ts'
import { accentChoices, useChosenAccent, saveAccent, savedAccent } from './accent.ts'
import { api, showsServices, type Command, type Message } from './api.ts'
import { usePins } from './pin-news.ts'
import { TextRow, wordsOf } from './copy-menu.tsx'
import { Icon, type IconName } from './icons.tsx'
import { agentless } from './ConnectComputer.tsx'
import { sessionActions } from './Sheet.tsx'
import { Settings } from './Settings.tsx'
import { currentGuild } from './SettingsKit.tsx'
import { AddDevice, InvitePending } from './SettingsPeople.tsx'
import { currentInput, inputGeneration } from './input-owner.ts'
import { goTo, useBackEntry, useLayer } from './layers.ts'
import { can, canInvite, P } from './perms.ts'
import { STATUS_TEXT } from './Status.tsx'
import { FOREVER, LEVEL_TEXT, MUTE_FOR, effective, forever, mutedAbove } from './notify.ts'
import { remindOptions, remindSaid, remindTime } from './remind.ts'
import { stateName } from './state-words.ts'
import { Said } from './Unheard.tsx'
import { agentTalks, authorName, isDm, machineOf, snowflakeGt, store, THREAD_TYPES, useLasts, useLinkedSessions, useStore } from './store.ts'
import { toReminder, type NotifyLevel } from './api.ts'
import { useWorkspaceItems, useWorkspaceRead, type WorkspaceItem } from './workspace-items.ts'
import { openItemInWorkspace, openSiteInWorkspace } from './board-route.ts'
import { PanelTabs } from './PanelTabs.tsx'
import { clock, lineOf, summary, untilTime, plain } from './text.ts'
import { inSentence } from './direction.ts'
import { hubNow } from './hub-clock.ts'
import { when } from './time-format.ts'
import { byChat, useInboxAlerts } from './inbox-alerts.ts'
import { useUnreadChats } from './Panels.tsx'
import { snowflakeTime } from './thread-list.ts'

/** `args`: what was typed after the command's name ("/add-device iPad" gives "iPad"), or ''. */
type Ctx = { channelId: string; close: () => void; args: string }
export type VocorumCommand = Command & {
  vocorum: true
  icon: IconName
  /** The app it is listed under, when not Vocorum's own: an edition's assistant names itself. */
  app?: string
  /** Acts on the app, not on the chat the box is in: offered in a box that has no chat too. */
  anywhere?: boolean
  /** Offered here: a command that has nothing to act on is left out of the list. */
  offered?: (channelId: string) => boolean
  /** Its card; none: it runs at once (a page opens, or the action is done and said). */
  Card?: (ctx: Ctx) => ReactNode
  run?: (ctx: Ctx) => void
}

const define = (c: Omit<VocorumCommand, 'id' | 'options' | 'vocorum'>): VocorumCommand => ({ ...c, id: `vocorum:${c.name}`, options: [], vocorum: true })
export const isVocorum = (c: Command): c is VocorumCommand => 'vocorum' in c

/** One of a few that holds from now on: the card's main control. */
function Choices<T extends string>({ value, options, onPick, label }: { value: T; options: Array<{ id: T; label: string; swatch?: string; dot?: string }>; onPick: (id: T) => void; label: string }) {
  return <PanelTabs radio label={label} value={value} onChange={onPick} tabs={options.map((o) => ({ id: o.id, label: <>
    {o.swatch && <i className="vcard-swatch" style={{ background: o.swatch }} />}
    {o.dot && <i className={`status-icon ${o.dot}`} />}
    {o.label}
  </> }))} />
}

/** Each of these does something at once: none of them is the chosen one. */
function Acts({ label, acts }: { label: string; acts: Array<{ label: string; run: () => void }> }) {
  return <div className="vcard-choices" role="group" aria-label={label}>{acts.map((a) => <button key={a.label} type="button" className="button" onClick={a.run}>{a.label}</button>)}</div>
}

function ThemeCard({ args }: Ctx) {
  const [theme, setTheme] = useState<Theme>(savedTheme)
  // His choice, or null: then the ring is on the theme's own, which changes with the theme.
  const [accent, setAccent] = useState(savedAccent)
  const selectedAccent = useChosenAccent(accent)
  const offered = themes()
  const pickTheme = (t: Theme) => {
    setTheme(t)
    applyTheme(t)
  }
  // "/theme dark" or "/theme vocorum": that one at once, by its name (or the name it once had: og).
  useEffect(() => {
    const t = themeId(args.trim().toLowerCase())
    if (offered.some((o) => o.id === t)) pickTheme(t!)
  }, [args])
  return (
    <>
      <Choices label="Theme" value={theme} options={offered.map((o) => ({ id: o.id, label: o.label }))} onPick={pickTheme} />
      {/* The accent holds in every theme; the same swatches as Appearance (accent.ts). */}
      <Choices
        label="Accent"
        value={selectedAccent}
        options={accentChoices(accent).map((c) => ({ id: c.id, label: c.name, swatch: c.hex }))}
        onPick={(id) => {
          const value = accentChoices(accent).find((c) => c.id === id)!.value
          setAccent(value)
          saveAccent(value)
        }}
      />
    </>
  )
}

function StatusCard() {
  const chosen = useStore((d) => d.state?.user_status?.status ?? 'online')
  return (
    <Choices
      label="Status"
      value={chosen}
      options={(['online', 'idle', 'dnd', 'invisible'] as const).map((s) => ({ id: s, label: STATUS_TEXT[s], dot: s }))}
      onPick={(status) => void store.setUserStatus({ status }).catch(store.failed)}
    />
  )
}

const BAD = new Set(['failed', 'restarting'])
function ServicesCard({ close }: Ctx) {
  const services = useStore((d) => d.services) ?? []
  useEffect(() => {
    const off = showsServices()
    void store.loadServices().catch(() => {})
    return off
  }, [])
  const failed = services.filter((s) => BAD.has(s.status))
  const healthy = services.filter((s) => s.status === 'running' || s.status === 'waiting').length
  const shown = [...failed, ...services.filter((s) => !BAD.has(s.status))].slice(0, 5)
  return (
    <>
      <p className="vcard-line">{[failed.length && `${failed.length} need attention`, `${healthy} healthy`, `${services.length} in all`].filter(Boolean).join(' · ')}</p>
      <ul className="vcard-list">
        {shown.map((s) => (
          <li key={s.unit}>
            <i className={`st ${BAD.has(s.status) ? 'failed' : s.status === 'running' || s.status === 'waiting' ? 'done' : 'idle'}`} />
            <span className="vcard-name">{s.unit.replace(/\.(service|timer)$/, '')}</span>
            <span className="vcard-meta">{s.status}</span>
          </li>
        ))}
      </ul>
      <div className="vcard-actions">
        <button type="button" className="button" onClick={() => (close(), sessionActions.services?.())}>
          Open services
        </button>
      </div>
    </>
  )
}

function PinsCard({ channelId, close }: Ctx) {
  const { pins, error, retry } = usePins(channelId)
  const state = useStore((d) => d.state)
  // A bot is named as the chat names it: by its machine.
  const name = (m: Message) => authorName(state?.machine_bots, m.author, machineOf(state, store.channel(channelId)))
  if (error) return <NotLoaded line retry={retry} meanwhile={<Outlines of="pin line" label="Loading pinned messages" />}>{error}</NotLoaded>
  if (!pins) return <Outlines of="pin line" label="Loading pinned messages" />
  if (!pins.length) return <p className="vcard-line">Nothing is pinned here.</p>
  return (
    <ul className="vcard-list">
      {pins.slice(0, 5).map((m) => (
        <li key={m.id}>
          <TextRow
            as="button"
            says={() => wordsOf(m)}
            className="vcard-row"
            onClick={() => {
              close()
              goTo(`#/c/${channelId}/${m.id}`)
            }}
          >
            <b className="vcard-name" dir="auto">{name(m)}</b>
            <span className="vcard-text" dir="auto">{lineOf(summary(m, () => null))}</span>
            <span className="vcard-meta num">{when(m.timestamp)}</span>
          </TextRow>
        </li>
      ))}
      {pins.length > 5 && <li className="vcard-line">{`${pins.length - 5} more`}</li>}
    </ul>
  )
}

function InboxCard({ close }: Ctx) {
  // As its tabs For you and Unreads count them.
  const needs = byChat(useInboxAlerts().needs).length, unread = useUnreadChats().length
  return (
    <>
      <p className="vcard-line">{`${needs} ${needs === 1 ? 'session needs' : 'sessions need'} you · ${unread} ${unread === 1 ? 'chat' : 'chats'} unread`}</p>
      <div className="vcard-actions">
        <button type="button" className="button" onClick={() => (close(), sessionActions.inbox?.())}>
          Open Inbox
        </button>
      </div>
    </>
  )
}

const SETTINGS: Array<{ id: string; label: string }> = [
  { id: 'account', label: 'My Account' },
  { id: 'devices', label: 'Devices' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'accessibility', label: 'Accessibility' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'advanced', label: 'Advanced' },
  { id: 'updates', label: 'Updates' },
]
function SettingsCard({ close }: Ctx) {
  return (
    <div className="vcard-choices">
      {SETTINGS.map((s) => (
        <button key={s.id} type="button" className="button" onClick={() => (close(), sessionActions.settings?.(s.id))}>
          {s.label}
        </button>
      ))}
    </div>
  )
}

// The chat a command acts on, as the hub knows it.
const chatOf = (channelId: string) => store.channel(channelId)

// Only the chat's own server, never the primary-server fallback. Older hubs
// without permission data cannot confirm that this person may invite anyone.
function inviteGuild(channelId: string, confirming = false) {
  const { state, pendingAccess, online, quiet } = store.data
  const chat = chatOf(channelId)
  // A line that is back in a moment (`quiet`) takes nothing from what he may do.
  if (!state || !(online || quiet) || (pendingAccess && !confirming) || !chat?.guild_id || chat.guild_id === state.admin_guild_id) return
  if (![0, 2, 5, 15].includes(chat.type) && !THREAD_TYPES.has(chat.type)) return
  const guild = state.guilds?.find(g => g.id === chat.guild_id)
  if (guild?.permissions && canInvite(guild.id) && can(P.VIEW_CHANNEL, chat)) return guild
}

function InviteCard({ channelId, close }: Ctx) {
  const [members, setMembers] = useState(false)
  const [confirming, setConfirming] = useState(false)
  // Back or Escape belongs to the invitation, never to the reply beneath it.
  useBackEntry(true, close)
  useLayer(!members, close)
  const [origin] = useState(() => ({
    channelId, guild: inviteGuild(channelId)?.id, viewer: store.viewerGuard(),
    access: store.data.viewerVersion, input: inputGeneration(),
  }))
  // Settings reads the server picked across windows. Keep its existing Members
  // layer inside this guard until it closes: a later refresh must never move an
  // unfinished form or its private result to another viewer or server.
  const current = useCallback(() => {
    if (channelId !== origin.channelId || !origin.viewer() || origin.input !== inputGeneration()) return
    if (origin.access !== store.data.viewerVersion && !(confirming && (store.data.viewerVersion ?? 0) === (origin.access ?? 0) + 1)) return
    const { state } = store.data
    const guild = inviteGuild(channelId, confirming)
    if (state && guild && guild.id === origin.guild && currentInput() && currentGuild(state).id === guild.id) return guild
  }, [channelId, origin, confirming])
  const guild = useStore(current)
  useEffect(() => {
    if (!guild) return close()
    const changed = () => { if (!current()) close() }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [guild, current, close])
  if (!guild) return null
  // React capture includes the Settings portal. Recheck at the gesture too,
  // before a pending storage event or store notification can arrive.
  const guard = (e: SyntheticEvent) => {
    if (current()) return
    e.preventDefault()
    e.stopPropagation()
    close()
  }
  return (
    <>
      <p className="vcard-line">To invite someone to <strong>{inSentence(guild.name)}</strong> with their own account, choose “Invite a person” in Members.</p>
      <div className="vcard-actions" onClickCapture={guard} onChangeCapture={guard} onSubmitCapture={guard}>
        <button type="button" className="button" onClick={() => setMembers(true)}>Open members</button>
        {members && <InvitePending.Provider value={setConfirming}><Settings initial="members" onClose={close} /></InvitePending.Provider>}
      </div>
    </>
  )
}

export const inviteCommand = define({ name: 'invite', description: 'Invite a person through Members', icon: 'invite', offered: id => !!inviteGuild(id), Card: InviteCard })

const MUTES: Array<{ id: string; label: string; ms: number }> = [...Object.entries(MUTE_FOR).map(([d, ms]) => ({ id: d, label: `For ${d}`, ms })), { id: 'forever', label: 'Until I turn it back on', ms: FOREVER }]
const untilText = (t: number) => (forever(t) ? 'until you turn it back on' : `until ${untilTime(t)}`)
function MuteCard({ channelId, close }: Ctx) {
  const state = useStore((d) => d.state)
  const chat = chatOf(channelId)
  if (!state || !chat) return null
  // Only this chat's own mute can be ended here; one of what it stands in is said.
  const until = state.notifications?.settings[channelId]?.muted_until ?? null, muted = until && until > hubNow() ? until : null, above = mutedAbove(state, chat)
  const set = (until: number | null, said: string) =>
    void store.setNotification(channelId, { muted_until: until }).then(() => (close(), store.notice(said)), store.failed)
  if (muted) {
    return (
      <>
        <p className="vcard-line">{`Muted ${untilText(muted)}.${above ? ` ${above}.` : ''}`}</p>
        <div className="vcard-actions">
          <button type="button" className="button success" onClick={() => set(null, above ? `Unmuted. ${above}.` : 'Unmuted')}>
            Unmute
          </button>
        </div>
      </>
    )
  }
  return <>{above && <p className="vcard-line">{`${above}.`}</p>}<Acts label="Mute for" acts={MUTES.map((m) => ({ label: m.label, run: () => set(hubNow() + m.ms, `Muted ${untilText(hubNow() + m.ms)}`) }))} /></>
}

function NotificationsCard({ channelId }: Ctx) {
  const state = useStore((d) => d.state)
  const chat = chatOf(channelId)
  if (!state || !chat) return null
  const own = state.notifications?.settings[channelId]?.level ?? null
  // What it follows when it has no level of its own: the level above it.
  const above = effective(state, { ...chat, id: '__none__' } as typeof chat).level
  const set = (level: NotifyLevel | null) => void store.setNotification(channelId, { level }).catch(store.failed)
  return (
    <Choices
      label="Notifications"
      value={own ?? 'default'}
      options={[{ id: 'default', label: `Default (${LEVEL_TEXT[above]})` }, ...(Object.entries(LEVEL_TEXT) as Array<[NotifyLevel, string]>).map(([id, label]) => ({ id, label }))]}
      onPick={(id) => set(id === 'default' ? null : (id as NotifyLevel))}
    />
  )
}

function RemindCard({ channelId, close }: Ctx) {
  const [current] = useState(() => store.viewerGuard())
  // The times as the card opened: a later render does not move them.
  const [options] = useState(() => remindOptions())
  const set = (at: number) =>
    current() && void api.remind({ channel_id: channelId, at }).then(
      (s) => {
        if (!current()) return
        const r = toReminder(s)
        store.upsertReminder(r)
        close()
        store.notice(`Reminder set for ${remindSaid(r.at)}.`)
      },
      store.failed,
    )
  return <Acts label="Remind me" acts={options.map((o) => ({ label: `${o.label} · ${remindTime(o.at).replace(/^Tomorrow /, '')}`, run: () => set(o.at) }))} />
}

// A thread's own channel: in a thread, its parent's threads.
const threadHome = (channelId: string) => {
  const chat = chatOf(channelId)
  return chat && THREAD_TYPES.has(chat.type) && chat.parent_id ? chat.parent_id : channelId
}
function ThreadsCard({ channelId, close }: Ctx) {
  const home = threadHome(channelId)
  const threads = useStore((d) => d.state?.threads) ?? []
  const lasts = useLasts()
  const open = threads.filter((t) => t.parent_id === home && !t.thread_metadata?.archived).sort((a, b) => (snowflakeGt(lasts[a.id] ?? a.id, lasts[b.id] ?? b.id) ? -1 : 1))
  return (
    <>
      {open.length ? (
        <ul className="vcard-list">
          {open.slice(0, 5).map((t) => (
            <li key={t.id}>
              <button type="button" className="vcard-row" onClick={() => (close(), sessionActions.openThread?.(t.id))}>
                <Icon name="thread" size={16} />
                <span className="vcard-text" dir="auto">{plain(t.name ?? '')}</span>
                {lasts[t.id] && <span className="vcard-meta num">{when(snowflakeTime(lasts[t.id]))}</span>}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="vcard-line">No active threads here.</p>
      )}
      <div className="vcard-actions">
        <button type="button" className="button" onClick={() => (close(), sessionActions.threads?.(home))}>
          Open threads
        </button>
      </div>
    </>
  )
}

// The thread's Workspace: what its agent published (pages, documents, sites), newest change first.
const KIND_WORDS: Record<WorkspaceItem['kind'], string> = { html: 'Page', doc: 'Document', site: 'Site', email: 'Email' }
const workspaceOn = () => store.data.state?.features?.includes('workspace-items') === true
function WorkspaceCard({ channelId, close }: Ctx) {
  const items = useWorkspaceItems(channelId), read = useWorkspaceRead(channelId)
  const open = (i: WorkspaceItem) => {
    close()
    if (i.kind === 'site') openSiteInWorkspace(channelId, i.id)
    else openItemInWorkspace(channelId, i.id, i.v)
  }
  return (
    <>
      {items.length ? (
        <ul className="vcard-list">
          {items.slice(0, 5).map((i) => (
            <li key={i.id}>
              <button type="button" className="vcard-row" onClick={() => open(i)}>
                <Icon name={i.kind === 'site' ? 'external' : i.kind === 'html' ? 'sidebar' : 'file'} size={16} />
                <span className="vcard-text" dir="auto">{i.title}</span>
                <span className="vcard-meta">{i.kind === 'site' ? (i.site?.status === 'running' ? 'Running' : 'Stopped') : `${KIND_WORDS[i.kind]} · v${i.v}`}</span>
              </button>
            </li>
          ))}
          {items.length > 5 && <li className="vcard-line">{`${items.length - 5} more`}</li>}
        </ul>
      ) : (
        read.retry ? <NotLoaded line reads={read.retry} meanwhile={<Outlines of="paper" label="Loading the Workspace" />}>Couldn't load the Workspace.</NotLoaded> : !read.known ? <Outlines of="paper" label="Loading the Workspace" />
          : <p className="vcard-line">Nothing is in this chat’s Workspace yet.</p>
      )}
    </>
  )
}

function LinksCard({ channelId, close }: Ctx) {
  const links = useStore((d) => d.linked[channelId])
  const sessions = useLinkedSessions(channelId)
  const [lost, setLost] = useState(false)
  const read = useCallback(() => {
    setLost(false)
    void store.loadLinks(channelId).catch(() => setLost(true))
  }, [channelId])
  useEffect(read, [read])
  if (!links) return lost ? <NotLoaded line reads={read} meanwhile={<Outlines of="chat" label="Loading linked sessions" />}>Couldn't load the linked sessions.</NotLoaded> : <Outlines of="chat" label="Loading linked sessions" />
  return (
    <>
      {links.length ? (
        <ul className="vcard-list">
          {links.slice(0, 5).map((l) => {
            const session = sessions[l.id], state = shownState(session, undefined, l.id)
            return (
              <li key={l.id}>
                <button type="button" className="vcard-row" onClick={() => (close(), goTo(`#/c/${l.id}`))}>
                  <i className={`st ${state}`} />
                  <span className="vcard-text" dir="auto">{chatOf(l.id)?.name ?? 'A thread you cannot see'}</span>
                  {(session || state !== 'idle') && <span className="vcard-meta"><Said state={state}>{stateName(state, session)}</Said></span>}
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="vcard-line">No sessions are linked to this thread.</p>
      )}
      <div className="vcard-actions">
        <button type="button" className="button" onClick={() => (close(), sessionActions.links?.(channelId))}>
          Open linked sessions
        </button>
      </div>
    </>
  )
}

export const VOCORUM_COMMANDS: VocorumCommand[] = [
  define({ name: 'theme', anywhere: true, description: 'Switch theme and pick the accent', icon: 'palette', Card: ThemeCard }),
  define({ name: 'status', anywhere: true, description: 'Set yourself online, idle, do not disturb or invisible', icon: 'user', Card: StatusCard }),
  define({ name: 'services', anywhere: true, description: 'What runs on the hub machine and what needs attention', icon: 'service', offered: () => Boolean(store.data.services?.length), Card: ServicesCard }),
  define({ name: 'pins', description: 'Pinned messages in this chat', icon: 'pin', Card: PinsCard }),
  define({ name: 'inbox', anywhere: true, description: 'What needs you, and unread chats', icon: 'bell', Card: InboxCard }),
  define({ name: 'settings', anywhere: true, description: 'Open a settings page', icon: 'gear', Card: SettingsCard }),
  define({ name: 'search', description: 'Search the messages in this chat', icon: 'search', run: ({ channelId }) => sessionActions.search?.(channelId) }),
  // "/add-device Kitchen iPad" names it; with nothing typed the new device names itself.
  define({ name: 'add-device', anywhere: true, description: 'Add your phone, tablet or another computer with a QR code or a code', icon: 'handset', Card: ({ args, close }) => <AddDevice inline={{ name: args.trim().slice(0, 64), onClose: close }} /> }),
  inviteCommand,
  define({
    name: 'mark-read',
    description: 'Mark everything in this chat as read',
    icon: 'check',
    run: ({ channelId }) => {
      store.markSeen(channelId)
      store.notice('Marked as read')
    },
  }),
  define({ name: 'threads', description: 'Active threads here, newest first', icon: 'thread', offered: (id) => !isDm(chatOf(id)), Card: ThreadsCard }),
  define({ name: 'mute', description: 'Mute this chat for a while, or unmute it', icon: 'silent', Card: MuteCard }),
  define({ name: 'notifications', description: 'What notifies you in this chat', icon: 'bell', offered: (id) => !isDm(chatOf(id)), Card: NotificationsCard }),
  define({ name: 'remind', description: 'Remind me of this chat later', icon: 'clock', offered: () => store.data.reminders !== null, Card: RemindCard }),
  define({ name: 'members', description: 'Who is in this chat', icon: 'members', run: ({ channelId }) => sessionActions.members?.(channelId) }),
  define({ name: 'scheduled', description: 'Messages scheduled to post here', icon: 'calendar', offered: () => store.data.reminders !== null, run: ({ channelId }) => sessionActions.scheduled?.(channelId) }),
  define({ name: 'workspace', description: 'What the agent here published: pages, documents and sites', icon: 'sidebar', offered: (id) => !agentless(store.data) && workspaceOn() && agentTalks(chatOf(id)), Card: WorkspaceCard }),
  define({ name: 'links', description: 'Sessions linked to this chat and how each is doing', icon: 'linked', offered: (id) => !agentless(store.data) && agentTalks(chatOf(id)), Card: LinksCard }),
  define({ name: 'shortcuts', anywhere: true, description: 'Keyboard shortcuts', icon: 'keyboard', run: () => sessionActions.shortcuts?.() }),
]

/** `chat`: false for a box that sends somewhere of its own (no pins, members or threads to act on). */
export const vocorumCommandsFor = (channelId: string, chat = true) => VOCORUM_COMMANDS.filter((c) => (chat || c.anywhere) && (!c.offered || c.offered(channelId)))

/** The card a chosen Vocorum command opens over the message box. */
export function CommandCard({ command, channelId, args = '', onClose }: { command: VocorumCommand; channelId: string; args?: string; onClose: () => void }) {
  const Card = command.Card!
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <section className="vcard" aria-label={`/${command.name}`}>
      <header className="vcard-head">
        <Icon name={command.icon} size={18} />
        <span className="slash-chip">/{command.name}</span>
        <span className="vcard-title">{command.description}</span>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close" title="Close">
          <Icon name="close" />
        </button>
      </header>
      <div className="vcard-body">
        <Card channelId={channelId} close={onClose} args={args} />
      </div>
    </section>
  )
}
