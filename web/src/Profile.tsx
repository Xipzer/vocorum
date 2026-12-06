// A member's profile card, as Discord's popout: banner, avatar with presence, name, what
// they are doing, and the member menu's actions as buttons. A bottom sheet on phones.

import { useState } from 'react'
import type { User } from './api.ts'
import { Avatar, machineIcon } from './Avatar.tsx'
import { E } from './emoji.tsx'
import { Icon, type IconName } from './icons.tsx'
import { sessionActions, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { plain, wallHue } from './text.ts'
import { authorName, store, usePresence, useStore, useTyping } from './store.ts'
import { liveCustom, ownStatus, STATUS_SUB, STATUS_TEXT } from './Status.tsx'
import type { ChosenStatus } from './api.ts'
import { rolesOf } from './scope.ts'

export type ProfileOf = { user: User; machine?: string | null }
type Action = { label: string; icon: IconName; run: () => void }

export function profileSheet(of: ProfileOf, at: SheetAt, channelId: string | null): SheetSpec {
  const title = authorName(store.data.state?.machine_bots, of.user, of.machine)
  return { title, at, groups: [], card: (finish) => <ProfileCard of={of} channelId={channelId} finish={finish} /> }
}

/** What his own card carries on a phone, where tapping himself opens it as Discord's iPhone app
 *  does: his status, custom status, accent colour, settings and sign out, in its own sections. */
export type SelfCard = { onCustom: () => void; settings: () => void; addDevice?: () => void; signOut?: () => void; accent?: { value: () => string; pick: (value: string) => void } }

export function selfSheet(user: User, self: SelfCard): SheetSpec {
  return { title: 'Your profile', groups: [], cardClass: 'profile-sheet self-sheet', card: (finish) => <ProfileCard of={{ user }} channelId={null} finish={finish} self={self} /> }
}

function ProfileCard({ of, channelId, finish, self }: { of: ProfileOf; channelId: string | null; finish: (run: () => void) => void; self?: SelfCard }) {
  const state = useStore((d) => d.state)
  const typing = useTyping(channelId)?.[of.user.id]
  const p = usePresence(of.user.id)
  if (!state) return null
  const { user, machine } = of
  const me = user.id === state.me.id
  const running = machine ? p?.machines?.find((m) => m.machine.toLowerCase() === machine.toLowerCase()) : undefined
  const status = machine ? (running?.online ? 'online' : 'offline') : me ? ownStatus(state, p) : (p?.status ?? 'offline')
  const custom = user.bot ? null : liveCustom(me ? state.user_status?.custom_status : p?.custom_status)
  const name = authorName(state.machine_bots, user, machine)
  const hue = user.color != null && !machine ? `#${user.color.toString(16).padStart(6, '0')}` : `rgb(${wallHue(machine ?? user.username)})`
  const where = (id: string | null) => {
    if (!id) return 'Overview'
    if (id === channelId) return 'here'
    const c = [...state.channels, ...state.threads].find((x) => x.id === id)
    return c ? (state.threads.some((t) => t.id === id) ? plain(c.name ?? '') : `#${c.name}`) : 'elsewhere'
  }
  const working = (typing ?? 0) > Date.now()
  // Where Discord lists roles: an agent's machine and what it is doing, a person's devices.
  const chips: Array<{ dot: string; text: string }> = user.bot
    ? [
        ...(machine ? [{ dot: status, text: machine }] : []),
        { dot: working || running?.activity || p?.activity ? 'busy' : 'none', text: working ? 'Working here' : (running?.activity ?? (machine ? null : p?.activity) ?? (status === 'offline' ? 'Offline' : 'Idle')) },
      ]
    : (p?.devices ?? []).map((d) => ({ dot: d.visible ? 'online' : 'idle', text: `${d.name}${d.visible ? '' : ' (away)'} · ${where(d.channel_id)}` }))
  const presence = user.bot ? null : user.pending ? 'Not joined yet' : STATUS_TEXT[status]
  // Discord's Roles: what the person holds in the server the card was opened in.
  const roles = machine ? [] : rolesOf(state, channelId ? store.channel(channelId) : undefined, user.id)
  const openDm = (to: { recipient_id: string }) => void store.openDm(to).then((c) => (location.hash = `#/c/${c.id}`)).catch(() => {})
  const actions: Action[] = [
    ...(!user.bot && !me && state.private_channels ? [{ label: 'Message', icon: 'chat' as const, run: () => openDm({ recipient_id: user.id }) }] : []),
    ...(me && sessionActions.settings ? [{ label: 'Edit Profile', icon: 'pencil' as const, run: () => sessionActions.settings?.('account') }] : []),
    ...(self ? [] : [machine ? { label: 'Copy machine name', icon: 'copy' as const, run: () => void navigator.clipboard?.writeText(machine) } : { label: 'Copy user ID', icon: 'copy' as const, run: () => void navigator.clipboard?.writeText(user.id) }]),
  ]
  return (
    <>
      <div className="profile-banner" style={{ background: hue }} />
      {self && (
        <button className="icon-button profile-close" aria-label="Close" onClick={() => finish(() => {})}>
          <Icon name="close" size={20} />
        </button>
      )}
      <div className="profile-avatar">
        <Avatar id={user.id} name={name} size="panel" version={user.avatar} src={machine ? machineIcon(state.machine_icons, machine, 'avatar') : null} />
        <i className={`presence ${status}`} role="img" aria-label={STATUS_TEXT[status]} />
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
          {user.bot && <span className="bot-tag">BOT</span>}
        </div>
        {custom && !self && <div className="profile-custom"><E>{custom.text}</E></div>}
        {presence && <div className="profile-presence">{presence}</div>}
        {chips.length > 0 && (
          <div className="profile-chips" aria-label={user.bot ? 'Machine and state' : 'Devices'}>
            {chips.map((c) => (
              <span key={c.text} className="profile-chip"><i className={`chip-dot ${c.dot}`} />{c.text}</span>
            ))}
          </div>
        )}
        {roles.length > 0 && (
          <>
            <div className="profile-heading">Roles</div>
            <ul className="profile-chips" aria-label="Roles">
              {roles.map((r) => (
                <li key={r.id} className="profile-chip"><i className="chip-dot role" style={r.color ? { background: `#${r.color.toString(16).padStart(6, '0')}` } : undefined} />{r.name}</li>
              ))}
            </ul>
          </>
        )}
        <div className="profile-actions">
          {actions.map((a, i) => (
            <button key={a.label} className={`button${i === 0 ? ' success' : ''}`} onClick={() => finish(a.run)}>
              <Icon name={a.icon} size={16} />
              {a.label}
            </button>
          ))}
        </div>
        {self && <SelfSections self={self} finish={finish} />}
      </div>
      {self && (
        <div className="profile-dock">
          <button onClick={() => finish(self.settings)}>
            <Icon name="gear" size={22} />
            Settings
          </button>
        </div>
      )}
    </>
  )
}

function SelfSections({ self, finish }: { self: SelfCard; finish: (run: () => void) => void }) {
  const chosen = useStore((d) => d.state?.user_status?.status ?? 'online')
  const [accent, setAccent] = useState(() => self.accent?.value() ?? '')
  const pick = (status: ChosenStatus) => void store.setUserStatus({ status }).catch(store.say)
  return (
    <>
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
            {([['cyan', 'Cyber cyan'], ['pink', 'Hyper pink']] as const).map(([value, label]) => {
              const on = value === 'pink' ? accent === 'pink' : accent !== 'pink'
              return (
                <button key={value} className="profile-row" role="radio" aria-checked={on} onClick={() => (setAccent(value), self.accent!.pick(value))}>
                  <i className="swatch" style={{ background: `var(--${value})` }} />
                  <span className="profile-row-text">{label}</span>
                  {on && <i className="profile-row-on" aria-hidden="true" />}
                </button>
              )
            })}
          </div>
        </>
      )}
      {self.addDevice && (
        <div className="profile-group">
          <button className="profile-row" onClick={() => finish(self.addDevice!)}>
            <Icon name="phone" size={20} />
            <span className="profile-row-text">Add a device</span>
          </button>
        </div>
      )}
      {self.signOut && (
        <div className="profile-group">
          <button className="profile-row red" onClick={() => finish(self.signOut!)}>
            <Icon name="signout" size={20} />
            <span className="profile-row-text">Log Out</span>
          </button>
        </div>
      )}
    </>
  )
}
