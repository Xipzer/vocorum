// Vocorum's own slash commands: the app's common actions from any message box, listed under
// "Vocorum" above the bot's commands. Each opens a small card over the box (CommandCard) instead
// of a page, except those whose action is a page (Search, a Settings page). The catalogue, with
// what is still to come, is in the coordination notes (slash-catalogue.md).

import { useEffect, useState, type ReactNode } from 'react'
import { applyAccent, applyTheme, savedTheme, type Theme } from './App.tsx'
import { api, type Command, type Message } from './api.ts'
import { Icon, type IconName } from './icons.tsx'
import { sessionActions } from './Sheet.tsx'
import { AddDevice } from './SettingsPeople.tsx'
import { STATUS_TEXT } from './Status.tsx'
import { authorName, machineOf, snowflakeGt, store, useLasts, useStore } from './store.ts'
import { clock, summary } from './text.ts'

/** `args`: what was typed after the command's name ("/add-device iPad" gives "iPad"), or ''. */
type Ctx = { channelId: string; close: () => void; args: string }
export type VocorumCommand = Command & {
  vocorum: true
  icon: IconName
  /** Offered here: a command that has nothing to act on is left out of the list. */
  offered?: (channelId: string) => boolean
  /** Its card; none: it runs at once (a page opens, or the action is done and said). */
  Card?: (ctx: Ctx) => ReactNode
  run?: (ctx: Ctx) => void
}

const define = (c: Omit<VocorumCommand, 'id' | 'options' | 'vocorum'>): VocorumCommand => ({ ...c, id: `vocorum:${c.name}`, options: [], vocorum: true })
export const isVocorum = (c: Command): c is VocorumCommand => 'vocorum' in c

// A row of choices, one of them on: the card's main control.
function Choices<T extends string>({ value, options, onPick, label }: { value: T; options: Array<{ id: T; label: string; swatch?: string; dot?: string }>; onPick: (id: T) => void; label: string }) {
  return (
    <div className="vcard-choices" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className={`vcard-choice${value === o.id ? ' on' : ''}`} onClick={() => onPick(o.id)}>
          {o.swatch && <i className="vcard-swatch" style={{ background: o.swatch }} />}
          {o.dot && <i className={`status-icon ${o.dot}`} />}
          {o.label}
        </button>
      ))}
    </div>
  )
}

function ThemeCard({ args }: Ctx) {
  const [theme, setTheme] = useState<Theme>(savedTheme)
  const [accent, setAccent] = useState(localStorage.getItem('accent') === 'pink' ? 'pink' : 'cyan')
  const pickTheme = (t: Theme) => {
    setTheme(t)
    if (t === 'og') localStorage.setItem('theme', 'og')
    else localStorage.removeItem('theme')
    applyTheme(t)
  }
  // "/theme og" or "/theme vocorum": that one at once.
  useEffect(() => {
    const t = args.toLowerCase()
    if (t === 'og' || t === 'vocorum') pickTheme(t)
  }, [args])
  return (
    <>
      <Choices label="Theme" value={theme} options={[{ id: 'vocorum', label: 'Vocorum' }, { id: 'og', label: 'OG' }]} onPick={pickTheme} />
      {theme === 'vocorum' && (
        <Choices
          label="Accent"
          value={accent}
          options={[{ id: 'cyan', label: 'Cyber cyan', swatch: 'var(--cyan)' }, { id: 'pink', label: 'Hyper pink', swatch: 'var(--pink)' }]}
          onPick={(a) => {
            setAccent(a)
            localStorage.setItem('accent', a)
            applyAccent(a)
          }}
        />
      )}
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
      onPick={(status) => void store.setUserStatus({ status }).catch(store.say)}
    />
  )
}

const BAD = new Set(['failed', 'restarting'])
function ServicesCard({ close }: Ctx) {
  const services = useStore((d) => d.services) ?? []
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
          Open Services
        </button>
      </div>
    </>
  )
}

function PinsCard({ channelId, close }: Ctx) {
  const [pins, setPins] = useState<Message[] | null>(null)
  const state = useStore((d) => d.state)
  // A bot is named as the chat names it: by its machine.
  const name = (m: Message) => authorName(state?.machine_bots, m.author, machineOf(state, store.channel(channelId)))
  useEffect(() => {
    let live = true
    api.pins(channelId).then((r) => live && setPins(r.messages), () => live && setPins([]))
    return () => void (live = false)
  }, [channelId])
  if (!pins) return <p className="vcard-line">Loading…</p>
  if (!pins.length) return <p className="vcard-line">Nothing is pinned here.</p>
  return (
    <ul className="vcard-list">
      {pins.slice(0, 5).map((m) => (
        <li key={m.id}>
          <button
            type="button"
            className="vcard-row"
            onClick={() => {
              close()
              location.hash = `#/c/${channelId}/${m.id}`
            }}
          >
            <b className="vcard-name">{name(m)}</b>
            <span className="vcard-text">{summary(m, () => null)}</span>
            <span className="vcard-meta num">{clock(m.timestamp)}</span>
          </button>
        </li>
      ))}
      {pins.length > 5 && <li className="vcard-line">{`${pins.length - 5} more`}</li>}
    </ul>
  )
}

function InboxCard({ close }: Ctx) {
  const sessions = useStore((d) => d.sessions)
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  const state = useStore((d) => d.state)
  const needs = Object.values(sessions).filter((s) => s.state === 'waiting' || s.state === 'failed').length
  const unread = state ? [...state.channels, ...state.threads].filter((c) => lasts[c.id] && snowflakeGt(lasts[c.id], seen[c.id])).length : 0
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
        <button key={s.id} type="button" className="vcard-choice" onClick={() => (close(), sessionActions.settings?.(s.id))}>
          {s.label}
        </button>
      ))}
    </div>
  )
}

export const VOCORUM_COMMANDS: VocorumCommand[] = [
  define({ name: 'theme', description: 'Switch between the Vocorum and OG themes and pick the accent', icon: 'palette', Card: ThemeCard }),
  define({ name: 'status', description: 'Set yourself online, idle, do not disturb or invisible', icon: 'user', Card: StatusCard }),
  define({ name: 'services', description: 'What runs on the hub machine and what needs attention', icon: 'server', offered: () => Boolean(store.data.services?.length), Card: ServicesCard }),
  define({ name: 'pins', description: 'Pinned messages in this chat', icon: 'pin', Card: PinsCard }),
  define({ name: 'inbox', description: 'Sessions that need you and unread chats', icon: 'bell', Card: InboxCard }),
  define({ name: 'settings', description: 'Open a settings page', icon: 'gear', Card: SettingsCard }),
  define({ name: 'search', description: 'Search the messages in this chat', icon: 'search', run: ({ channelId }) => sessionActions.search?.(channelId) }),
  // "/add-device Kitchen iPad" names it; with nothing typed the new device names itself.
  define({ name: 'add-device', description: 'Add your phone, tablet or another computer with a QR code or a code', icon: 'phone', Card: ({ args, close }) => <AddDevice inline={{ name: args.trim().slice(0, 64), onClose: close }} /> }),
  define({
    name: 'mark-read',
    description: 'Mark everything in this chat as read',
    icon: 'check',
    run: ({ channelId }) => {
      store.markSeen(channelId)
      store.notice('Marked as read')
    },
  }),
]

export const vocorumCommandsFor = (channelId: string) => VOCORUM_COMMANDS.filter((c) => !c.offered || c.offered(channelId))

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
          <Icon name="close" size={16} />
        </button>
      </header>
      <div className="vcard-body">
        <Card channelId={channelId} close={onClose} args={args} />
      </div>
    </section>
  )
}
