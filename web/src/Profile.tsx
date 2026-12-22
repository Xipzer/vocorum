// A member's profile card, as Discord's popout: banner, avatar with presence, name, what
// they are doing, and the member menu's actions as buttons. A bottom sheet on phones.

import { BotTag } from './BotTag.tsx'
import { copyText } from './clipboard.tsx'
import { CountBadge } from './CountBadge.tsx'
import { accentChoices, useChosenAccent } from './accent.ts'
import { useLayoutEffect, useState, type CSSProperties } from 'react'
import type { HubState, User } from './api.ts'
import { Avatar, StatusDot } from './Avatar.tsx'
import { E } from './emoji.tsx'
import { Icon, type IconName } from './icons.tsx'
import { DrawerClose, sessionActions, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { plain, wallHue } from './text.ts'
import { authorName, store, usePresence, useStore, useTyping } from './store.ts'
import { goTo } from './layers.ts'
import { liveCustom, ownStatus, STATUS_SUB, STATUS_TEXT } from './Status.tsx'
import { askLogOut } from './LogOut.tsx'
import type { ChosenStatus } from './api.ts'
import { rolesOf } from './scope.ts'
import { PanelTabs } from './Panels.tsx'
import { useDesktop } from './viewport.ts'
import { messageBox, typeIntoBox } from './message-box.ts'
import { chrome } from './TitleBar.tsx'
import { idItems } from './developer.ts'
import { W } from './menu-words.ts'
import { send } from './outbox.ts'
import { FormError } from './ErrorNote.tsx'

export type ProfileOf = { user: User; machine?: string | null }
type Action = { label: string; icon: IconName; run: () => void; go?: boolean }

export async function copyUserId(id: string) {
  await copyText(id, 'User ID copied')
}

export function profileSheet(of: ProfileOf, at: SheetAt, channelId: string | null): SheetSpec {
  const title = authorName(store.data.state?.machine_bots, of.user, of.machine)
  // A message can outlive its author's membership. Unlike the members panel,
  // its opener stays mounted, so retire the card and any queued sheet action.
  const viewer = store.viewerGuard()
  const guild = channelId && store.guildOf(channelId)
  const member = () => guild ? store.data.state?.members?.[guild]?.find(m => m.user_id === of.user.id) : undefined
  const scoped = Boolean(member())
  const current = () => viewer() && (!scoped || Boolean(member()))
  return { title, at, groups: [], card: finish => <ProfileCard of={of} channelId={channelId} current={current} finish={finish} /> }
}

/** Discord's menu of a person, from a right click on their name or picture; an agent's too. Touch has
 *  the message's own sheet there, with Message and Mention in it. `card`: where Profile opens. */
export function userMenu(of: ProfileOf, at: SheetAt, card: SheetAt, channelId: string | null, show: (spec: SheetSpec) => void): SheetSpec {
  const { user, machine } = of
  const state = store.data.state
  const viewer = store.viewerGuard()
  const act = (run: () => void) => () => { if (viewer()) run() }
  const box = messageBox()
  return {
    at,
    plain: true,
    title: authorName(state?.machine_bots, user, machine),
    groups: [
      [
        { label: 'Profile', icon: 'user', run: act(() => show(profileSheet(of, card, channelId))) },
        ...(box && !box.disabled ? [{ label: 'Mention', icon: 'at' as const, run: act(() => { typeIntoBox(`<@${user.id}> `) }) }] : []),
        ...(messageable(state, user) ? [{ label: 'Message', icon: 'chat' as const, run: act(() => void store.openDm({ recipient_id: user.id }).then((c) => { if (viewer()) goTo(`#/c/${c.id}`) }).catch(() => {})) }] : []),
      ],
      machine ? [{ label: 'Copy machine name', icon: 'copy', run: () => void copyText(machine) }] : idItems({ label: W.copyUserId, icon: 'copyId' as const, run: () => void copyUserId(user.id) }),
    ].filter((g) => g.length > 0) as SheetSpec['groups'],
  }
}

const messageable = (state: HubState | null, user: User) => !user.bot && user.id !== state?.me.id && Boolean(state?.private_channels)

/** What his own card carries on a phone, where tapping himself opens it as Discord's iPhone app
 *  does: his status, custom status, accent colour, settings and sign out, in its own sections. */
export type SelfCard = { onCustom: () => void; settings: () => void; addDevice?: () => void; signOut?: () => void; accent?: { value: () => string | null; pick: (value: string) => void }
  /** What his bar's buttons open, while the bar is his picture alone (an iPad with its list folded away). */
  panels?: Array<{ name: string; icon: IconName; count: number; open: () => void }> }

export function selfSheet(user: User, self: SelfCard): SheetSpec {
  return { title: 'Your profile', groups: [], cardClass: 'profile-sheet self-sheet whole', card: (finish) => <ProfileCard of={{ user }} channelId={null} finish={finish} self={self} />,
    foot: (finish) => <div className="profile-dock">
      <button onClick={() => chrome ? finish(self.settings) : self.settings()}>
        <Icon name="gear" size={22} />
        Settings
      </button>
    </div> }
}

function ProfileCard({ of, channelId, finish, self, current }: { of: ProfileOf; channelId: string | null; finish: (run: () => void) => void; self?: SelfCard; current?: () => boolean }) {
  const desktop = useDesktop()
  const [tab, setTab] = useState<'main' | 'activity'>('main')
  const state = useStore((d) => d.state)
  const typing = useTyping(channelId)?.[of.user.id]
  const pending = useStore(d => !d.online || d.presencePending)
  const latest = usePresence(of.user.id)
  const p = pending ? undefined : latest
  const removed = current && !current()
  useLayoutEffect(() => {
    if (removed) finish(() => {})
  }, [removed, finish])
  if (!state || removed) return null
  const { machine } = of
  const user = state.users.find(u => u.id === of.user.id) ?? of.user
  const me = user.id === state.me.id
  const running = machine ? p?.machines?.find((m) => m.machine.toLowerCase() === machine.toLowerCase()) : undefined
  const status = machine ? (running?.online ? 'online' : 'offline') : me ? ownStatus(state, p) : (p?.status ?? 'offline')
  const custom = user.bot ? null : liveCustom(me ? state.user_status?.custom_status : p?.custom_status)
  const name = authorName(state.machine_bots, user, machine)
  // His own is the accent he picked, wherever his card is opened.
  const hue = me ? 'var(--accent)' : user.color != null && !machine ? `#${user.color.toString(16).padStart(6, '0')}` : `rgb(${wallHue(machine ?? user.username)})`
  const where = (id: string | null) => {
    if (!id) return ''
    if (id === channelId) return 'here'
    const c = [...state.channels, ...state.threads].find((x) => x.id === id)
    return c ? (state.threads.some((t) => t.id === id) ? plain(c.name ?? '') : `#${c.name}`) : 'elsewhere'
  }
  const working = (typing ?? 0) > performance.now()
  // Where Discord lists roles: an agent's machine and what it is doing, a person's devices.
  const chips: Array<{ id?: string; dot: string; text: string }> = user.bot
    ? [
        ...(machine ? [{ dot: status, text: machine }] : []),
        { dot: working || running?.activity || p?.activity ? 'busy' : 'none', text: working ? 'Working here' : (running?.activity ?? (machine ? null : p?.activity) ?? (status === 'offline' ? 'Offline' : 'Idle')) },
      ]
    : (p?.devices ?? []).map((d) => ({ id: d.id, dot: d.visible ? 'online' : 'idle', text: [`${d.name}${d.visible ? '' : ' (away)'}`, where(d.channel_id)].filter(Boolean).join(' · ') }))
  const statusText = pending ? 'Status unavailable' : STATUS_TEXT[status]
  const onDiscord = user.discord ? p?.discord_status : undefined
  const presence = user.discord ? `${onDiscord ? `${STATUS_TEXT[onDiscord]} on` : 'On'} Discord, not yet on Vocorum` : user.pending ? 'Not yet on Vocorum' : user.bot && !pending ? null : statusText
  // Discord's Roles: what the person holds in the server the card was opened in.
  const roles = machine ? [] : rolesOf(state, channelId ? store.channel(channelId) : undefined, user.id)
  const guildId = channelId ? store.guildOf(channelId) : state.guild.id
  const joined = !machine && !user.pending && guildId ? state.members?.[guildId]?.find(m => m.user_id === user.id)?.joined_at : undefined
  const activity = !desktop && tab === 'activity'
  const member = () => guildId ? store.data.state?.members?.[guildId]?.find(m => m.user_id === user.id) : undefined
  const target = member()
  const allowed = () => (!current || current()) && member() === target
  const openDm = (to: { recipient_id: string }) => {
    void store.openDm(to).then(c => {
      if (allowed()) goTo(`#/c/${c.id}`)
    }).catch(() => {})
  }
  // On a computer a person's card ends in Discord's "Message @name" field instead of a button.
  const canMessage = messageable(state, user)
  const actions: Action[] = [
    ...(canMessage && !desktop ? [{ label: 'Message', icon: 'chat' as const, run: () => openDm({ recipient_id: user.id }) }] : []),
    ...(me && sessionActions.settings ? [{ label: W.editProfile, icon: 'pencil' as const, go: true, run: () => sessionActions.settings?.('account') }] : []),
    ...(self ? [] : machine ? [{ label: 'Copy machine name', icon: 'copy' as const, run: () => void copyText(machine) }] : idItems({ label: W.copyUserId, icon: 'copyId' as const, run: () => void copyUserId(user.id) })),
  ]
  const buttons = <div className="profile-actions">
    {actions.map((a) => (
      <button key={a.label} className={`button${desktop && a.go ? ' success' : ''}`} onClick={() => {
        const run = () => { if (allowed()) a.run() }
        if (self && !chrome) run()
        else finish(run)
      }}>
        <Icon name={a.icon} size={16} />
        {a.label}
      </button>
    ))}
  </div>
  return (
    <>
      <div className="profile-banner" style={{ '--person': hue } as CSSProperties} />
      {self && <DrawerClose onClick={() => finish(() => {})} />}
      <div className="profile-avatar">
        <Avatar id={user.id} name={name} size="panel" version={user.avatar} machine={machine} immediate />
        {onDiscord ? <i className={`presence ${onDiscord}`} role="img" aria-label={`${STATUS_TEXT[onDiscord]} on Discord`} />
          : !user.discord && <StatusDot status={pending ? 'unknown' : status} typing={working} label={statusText} />}
      </div>
      {self && (
        <button className="profile-bubble" onClick={() => finish(self.onCustom)}>
          {custom ? <E>{custom.text}</E> : <><Icon name="plus" size={16} /><span>Set a custom status</span></>}
        </button>
      )}
      <div className="profile-body">
        <div className="profile-name"><E>{name}</E></div>
        <div className="profile-user">
          {user.username}
          {user.bot && <BotTag />}
        </div>
        {custom && !self && <div className="profile-custom"><E>{custom.text}</E></div>}
        {presence && <div className="profile-presence">{presence}</div>}
        {!desktop && <>
          {buttons}
          <PanelTabs label="Profile" value={tab} onChange={setTab} tabs={[{ id: 'main', label: 'Main' }, { id: 'activity', label: 'Activity' }]} />
        </>}
        {activity && <div className="profile-heading">{user.bot ? 'Machine activity' : 'Devices'}</div>}
        {!desktop && !activity && machine && <><div className="profile-heading">Machine</div><div className="profile-user">{machine} · {STATUS_TEXT[status]}</div></>}
        {activity && !pending && !chips.length && <div className="profile-presence">No current activity</div>}
        {!pending && (desktop || activity) && chips.length > 0 && (
          <div className="profile-chips" aria-label={user.bot ? 'Machine and state' : 'Devices'}>
            {chips.map((c) => (
              <span key={c.id ?? c.text} className="profile-chip"><i className={`chip-dot ${c.dot}`} />{c.text}</span>
            ))}
          </div>
        )}
        {!desktop && !activity && joined && Number.isFinite(Date.parse(joined)) && <div className="profile-since">
          <div className="profile-heading">Member since</div>
          <time dateTime={joined}>{new Date(joined).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}</time>
        </div>}
        {!activity && roles.length > 0 && (
          <>
            <div className="profile-heading">Roles</div>
            <ul className="profile-chips" aria-label="Roles">
              {roles.map((r) => (
                <li key={r.id} className="profile-chip"><i className="chip-dot role" style={r.color ? { background: `#${r.color.toString(16).padStart(6, '0')}` } : undefined} />{r.name}</li>
              ))}
            </ul>
          </>
        )}
        {desktop && actions.length > 0 && buttons}
        {desktop && canMessage && <MessageField key={user.id} name={name} finish={finish} to={user.id} allowed={allowed} />}
        {self && !activity && <SelfSections self={self} finish={finish} />}
      </div>
    </>
  )
}

/** Keep the field open until the outbox owns the message. A dismissed card cannot send later. */
function MessageField({ name, to, finish, allowed }: { name: string; to: string; finish: (run: () => void) => void; allowed: () => boolean }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <form className="profile-message" aria-busy={busy} onSubmit={async (e) => {
      e.preventDefault()
      if (busy || !text.trim() || !allowed()) return
      const form = e.currentTarget
      setBusy(true)
      setError('')
      try {
        const dm = await store.openDm({ recipient_id: to }, 'inline')
        if (!form.isConnected || form.closest('[data-away]') || !allowed()) return
        const sent = send({ channelId: dm.id, content: text })
        if (!sent.saved) {
          setError(sent.error)
          return
        }
        void sent.answer.catch(store.failed)
        setText('')
        finish(() => { if (allowed()) goTo(`#/c/${dm.id}`) })
      } catch {
        setError('Could not open the conversation. Try again.')
      } finally {
        setBusy(false)
      }
    }}>
      <input readOnly={busy} value={text} onChange={(e) => setText(e.target.value)} placeholder={`Message @${name}`} aria-label={`Message @${name}`} enterKeyHint="send" />
      <FormError>{error}</FormError>
    </form>
  )
}

function SelfSections({ self, finish }: { self: SelfCard; finish: (run: () => void) => void }) {
  const chosen = useStore((d) => d.state?.user_status?.status ?? 'online')
  const [accent, setAccent] = useState(() => self.accent?.value() ?? null)
  const selectedAccent = useChosenAccent(accent)
  const pick = (status: ChosenStatus) => void store.setUserStatus({ status }).catch(store.failed)
  return (
    <>
      {self.panels && (
        <div className="profile-group">
          {self.panels.map((i) => (
            <button key={i.name} className="profile-row" onClick={() => finish(i.open)}>
              <Icon name={i.icon} size={20} />
              <span className="profile-row-text">{i.name}</span>
              <CountBadge count={i.count} />
            </button>
          ))}
        </div>
      )}
      <div className="profile-heading">Status</div>
      <div className="profile-group" role="radiogroup" aria-label="Status">
        {(['online', 'idle', 'dnd', 'invisible'] as const).map((s) => (
          <button key={s} className="profile-row" role="radio" aria-checked={chosen === s} onClick={() => pick(s)}>
            <i className={`status-icon ${s}`} />
            <span className="profile-row-text">
              {STATUS_TEXT[s]}
              {STATUS_SUB[s] && <small>{STATUS_SUB[s]}</small>}
            </span>
            {chosen === s && <i className="profile-row-on" aria-hidden="true" />}
          </button>
        ))}
      </div>
      {self.accent && (
        <>
          <div className="profile-heading">Accent colour</div>
          <div className="profile-group" role="radiogroup" aria-label="Accent colour">
            {accentChoices(accent).map((c) => {
              const on = selectedAccent === c.id
              return (
                <button key={c.id} className="profile-row" role="radio" aria-checked={on} onClick={() => (setAccent(c.value), self.accent!.pick(c.value))}>
                  <i className="swatch" style={{ background: c.hex }} />
                  <span className="profile-row-text">{c.name}</span>
                  {on && <i className="profile-row-on" aria-hidden="true" />}
                </button>
              )
            })}
          </div>
        </>
      )}
      {self.addDevice && (
        <div className="profile-group">
          <button className="profile-row" onClick={() => chrome ? finish(self.addDevice!) : self.addDevice?.()}>
            <Icon name="phone" size={20} />
            <span className="profile-row-text">Add a device</span>
          </button>
        </div>
      )}
      {self.signOut && (
        <div className="profile-group">
          <button className="profile-row red" onClick={() => finish(askLogOut)}>
            <Icon name="signout" size={20} />
            <span className="profile-row-text">Log Out</span>
          </button>
        </div>
      )}
    </>
  )
}
