// A member's profile card, as Discord's popout: banner, avatar with presence, name, what
// they are doing, and the member menu's actions as buttons. A bottom sheet on phones.

import { BotTag } from './BotTag.tsx'
import { copyText } from './clipboard.tsx'
import { CountBadge } from './CountBadge.tsx'
import { useEffect, useLayoutEffect, useState, type CSSProperties } from 'react'
import type { GuildMember, HubState, User } from './api.ts'
import { Avatar, StatusDot } from './Avatar.tsx'
import { E } from './emoji.tsx'
import { haptic } from './haptics.ts'
import { Icon, type IconName } from './icons.tsx'
import { DrawerClose, sessionActions, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { longDay, machineLabel, plain } from './text.ts'
import { awaySince, awayState, useComputer } from './computer-away.ts'
import { authorName, store, usePresence, useStore, useTyping } from './store.ts'
import { goTo } from './layers.ts'
import { liveCustom, ownStatus, STATUS_TEXT } from './Status.tsx'
import { BIO_FEATURE } from '../../src/bio.ts'
import { WordsWithLinks } from './markdown.tsx'
import { RoleChips, rolesToChange, useGuild } from './SettingsPeople.tsx'
import { Feedback, useFeedback } from './SettingsKit.tsx'
import { TabPages } from './TabPages.tsx'
import { useDesktop } from './viewport.ts'
import { messageBox, typeIntoBox } from './message-box.ts'
import { chrome } from './TitleBar.tsx'
import { idItems } from './developer.ts'
import { W } from './menu-words.ts'
import { keptAt } from './kept.ts'
import { send } from './outbox.ts'
import { ownColour } from '../../src/own-colour.ts'
import { friendBy } from './friends/connect.ts'
import { Disconnect } from './friends/Connect.tsx'
import { AgentsButton } from './friends/FriendAgents.tsx'
import { FormError } from './ErrorNote.tsx'
import { inSentence, sideBySide } from './direction.ts'
import { useBusyHere } from './working.ts'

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
      machine ? [{ label: 'Copy Machine Name', icon: 'copy', run: () => void copyText(machine) }] : idItems({ label: W.copyUserId, icon: 'copyId' as const, run: () => void copyUserId(user.id) }),
    ].filter((g) => g.length > 0) as SheetSpec['groups'],
  }
}

const messageable = (state: HubState | null, user: User) => !user.bot && (friendBy(user.id)?.state ?? 'on') === 'on' && user.id !== state?.me.id && Boolean(state?.private_channels)

/** What his own card carries on a phone and an iPad, where tapping himself opens it as in Discord's apps: his status
 *  opens Change Online Status from here (R167). What else is his to set is in Settings, at its foot. */
export type SelfCard = { onStatus: () => void; onCustom: () => void; settings: () => void
  /** What his bar's buttons open, while the bar is his picture alone (an iPad with its list folded away). */
  panels?: Array<{ name: string; icon: IconName; count: number; open: () => void }> }

export function selfSheet(user: User, self: SelfCard): SheetSpec {
  return { title: 'Your profile', groups: [], cardClass: 'profile-sheet self-sheet whole', card: (finish) => <ProfileCard of={{ user }} channelId={null} finish={finish} self={self} />,
    foot: (finish) => <div className="profile-dock">
      <button onClick={() => chrome ? finish(self.settings) : self.settings()}>
        <Icon name="gear" size={26} />
        Settings
      </button>
    </div> }
}

function ProfileCard({ of, channelId, finish, self, current }: { of: ProfileOf; channelId: string | null; finish: (run: () => void) => void; self?: SelfCard; current?: () => boolean }) {
  const desktop = useDesktop()
  const [tab, setTab] = useState<'main' | 'activity'>('main')
  const state = useStore((d) => d.state)
  const typing = useTyping(channelId)?.[of.user.id], busyHere = useBusyHere(channelId)
  const pending = useStore(d => !d.quiet && (!d.online || d.presencePending))
  const latest = usePresence(of.user.id)
  const p = pending ? undefined : latest
  const computer = useComputer(of.machine)
  const removed = current && !current()
  useEffect(() => haptic('light'), [])
  useLayoutEffect(() => {
    if (removed) finish(() => {})
  }, [removed, finish])
  if (!state || removed) return null
  const { machine } = of
  const user = state.users.find(u => u.id === of.user.id) ?? of.user
  const me = user.id === state.me.id
  const running = machine ? p?.machines?.find((m) => m.machine.toLowerCase() === machine.toLowerCase()) : undefined
  const status = machine ? ((computer ? computer.online : running?.online) ? 'online' : 'offline') : me ? ownStatus(state, p) : (p?.status ?? 'offline')
  const custom = user.bot ? null : liveCustom(me ? state.user_status?.custom_status : p?.custom_status)
  const name = authorName(state.machine_bots, user, machine)
  const friend = user.bot ? undefined : friendBy(user.id)
  const writes = self && state.features?.includes(BIO_FEATURE)
  // His own is the accent he picked, wherever his card is opened.
  const hue = me ? 'var(--accent)' : user.color != null && !machine ? `#${user.color.toString(16).padStart(6, '0')}` : ownColour(machine ?? user.id)
  const where = (id: string | null) => {
    if (!id) return ''
    if (id === channelId) return 'here'
    const c = [...state.channels, ...state.threads].find((x) => x.id === id)
    return c ? (state.threads.some((t) => t.id === id) ? plain(c.name ?? '') : `#${c.name}`) : 'elsewhere'
  }
  const working = busyHere(machine, typing)
  // Where Discord lists roles: an agent's machine and what it is doing, a person's devices.
  const chips: Array<{ id?: string; dot: string; text: string }> = user.bot
    ? [
        ...(machine ? [{ dot: status, text: machineLabel(machine) }] : []),
        { dot: working || running?.activity || p?.activity ? 'busy' : 'none', text: working ? 'Working here' : (running?.activity ?? (machine ? null : p?.activity) ?? (user.discord ? 'On Discord' : status === 'offline' ? awaySince(computer) : 'Idle')) },
      ]
    : (p?.devices ?? []).map((d) => ({ id: d.id, dot: d.visible ? 'online' : 'idle', text: sideBySide([`${d.name}${d.visible ? '' : ' (away)'}`, where(d.channel_id)]) }))
  const statusText = pending ? 'Status unavailable' : STATUS_TEXT[status]
  const onDiscord = user.discord ? p?.discord_status : undefined
  const presence = friend ? (friend.state === 'on' ? 'In a Vocorum of their own' : 'Not connected any more') : user.discord ? `${onDiscord ? `${STATUS_TEXT[onDiscord]} on` : 'On'} Discord${user.bot ? '' : ', not yet on Vocorum'}` : user.pending ? 'Not yet on Vocorum' : user.bot && !pending ? null : statusText
  const guildId = channelId ? store.guildOf(channelId) : state.guild.id
  const joined = !machine && !user.pending && guildId ? state.members?.[guildId]?.find(m => m.user_id === user.id)?.joined_at : undefined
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
    ...(self ? [] : machine ? [{ label: 'Copy Machine Name', icon: 'copy' as const, run: () => void copyText(machine) }] : idItems({ label: W.copyUserId, icon: 'copyId' as const, run: () => void copyUserId(user.id) })),
  ]
  const buttons = <div className="profile-actions">
    {actions.map((a) => (
      <button key={a.label} className={`button${!desktop ? ` wide${a.go ? ' primary' : ''}` : a.go ? ' success' : ''}`} onClick={() => {
        const run = () => { if (allowed()) a.run() }
        if (self && !chrome) run()
        else finish(run)
      }}>
        <Icon name={a.icon} size={16} />
        {a.label}
      </button>
    ))}
    {friend && <AgentsButton friendId={user.id} wide={!desktop} finish={finish} />}
    {friend && <Disconnect userId={user.id} wide={!desktop} onDone={() => finish(() => {})} />}
  </div>
  const devices = chips.length > 0 && (
    <div className="profile-chips" aria-label={user.bot ? 'Machine and state' : 'Devices'}>
      {chips.map((c) => (
        <span key={c.id ?? c.text} className="profile-chip"><i className={`chip-dot ${c.dot}`} /><bdi>{c.text}</bdi></span>
      ))}
    </div>
  )
  const held = !machine && channelId && guildId && target && <Roles state={state} guild={guildId} member={target} name={name} />
  const activity = <>
    <div className="profile-heading">{user.bot ? 'Machine activity' : 'Devices'}</div>
    {!pending && (devices || <div className="profile-presence">No current activity</div>)}
  </>
  const since = joined && Number.isFinite(Date.parse(joined)) ? joined : undefined
  // A person met in a direct message can have nothing of the first tab: then the other one stands alone, without tabs,
  // and only while it has something to say.
  const main = Boolean(self?.panels || user.bio || writes || machine || since || held)
  return (
    <>
      <div className="profile-banner" style={{ '--person': hue } as CSSProperties} />
      {self && <DrawerClose onClick={() => finish(() => {})} />}
      <div className="profile-avatar">
        <Avatar id={user.id} size="panel" version={user.avatar} machine={machine} immediate />
        {onDiscord ? <i className={`presence ${onDiscord}`} role="img" aria-label={`${STATUS_TEXT[onDiscord]} on Discord`} />
          : !user.discord && !friend && <StatusDot status={pending ? 'unknown' : status} typing={working} label={statusText} />}
      </div>
      {self && (
        <button className="profile-bubble" dir="auto" onClick={self.onCustom}>
          {custom ? <E>{custom.text}</E> : <><i className="profile-bubble-plus" aria-hidden="true"><Icon name="plus" size={12} /></i><span>Set Custom Status</span></>}
        </button>
      )}
      <div className="profile-body">
        <div className="profile-name" dir="auto"><E>{name}</E></div>
        <div className="profile-user">
          {!friend && <bdi>{user.username}</bdi>}
          {user.bot && <BotTag />}
        </div>
        {custom && !self && <div className="profile-custom" dir="auto"><E>{custom.text}</E></div>}
        {presence && (self ? (
          <button className="profile-presence" aria-haspopup="menu" title="Change Online Status" onClick={self.onStatus}>
            <i className={`status-icon ${pending ? 'unknown' : status}`} aria-hidden="true" />{presence}<Icon name="down" size={14} />
          </button>
        ) : <div className="profile-presence">{presence}</div>)}
        {desktop && user.bio && <div className="profile-bio" dir="auto"><WordsWithLinks text={user.bio} /></div>}
        {!desktop && buttons}
        {desktop ? <>
          {!pending && devices}
          {held}
          {(actions.length > 0 || friend) && buttons}
          {canMessage && <MessageField key={user.id} name={name} finish={finish} to={user.id} allowed={allowed} />}
        </> : friend ? null : !main ? devices && activity : <TabPages label="Profile" value={tab} onChange={setTab} tabs={[{ id: 'main', label: 'Main' }, { id: 'activity', label: 'Activity' }]} page={(id) => id === 'activity' ? activity : <>
          {self?.panels && (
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
          {(user.bio || writes) && <div className="profile-heading">Bio</div>}
          {user.bio ? <div className="profile-bio" dir="auto"><WordsWithLinks text={user.bio} /></div>
            : writes && <button className="profile-write" onClick={() => { const go = () => sessionActions.settings?.('bio'); if (chrome) finish(go); else go() }}>Write something about yourself</button>}
          {machine && <><div className="profile-heading">Machine</div><div className="profile-user">{machineLabel(machine)} · {status === 'offline' ? awayState(computer) : STATUS_TEXT[status]}</div></>}
          {since && <div className="profile-since">
            <div className="profile-heading">Member Since</div>
            <time dateTime={since}>{longDay(since)}</time>
          </div>}
          {held}
        </>} />}
      </div>
    </>
  )
}

/** Discord's Roles: what the person holds in the server the card was opened in, and what the reader may give and take of it. */
function Roles({ state, guild, member, name }: { state: HubState; guild: string; member: GuildMember; name: string }) {
  const ctx = useGuild(state, guild)
  const feedback = useFeedback({ target: `roles:${guild}:${member.user_id}` })
  const { held, addable } = rolesToChange(ctx, member)
  if (!held.length && !addable.length && !feedback.text) return null
  return (
    <div className="profile-roles">
      <div className="profile-heading">Roles</div>
      <RoleChips ctx={ctx} member={member} name={name} label="Roles" run={feedback.run} />
      <Feedback text={feedback.text} />
    </div>
  )
}

/** Keep the field open until the outbox owns the message. A dismissed card cannot send later. */
function MessageField({ name, to, finish, allowed }: { name: string; to: string; finish: (run: () => void) => void; allowed: () => boolean }) {
  // The card closed before it went: what he wrote is there when it opens again.
  const [left] = useState(() => keptAt<string>(`message:${to}`))
  const [text, setText] = useState(left.get() ?? '')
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
        left.drop()
        finish(() => { if (allowed()) goTo(`#/c/${dm.id}`) })
      } catch {
        setError('Could not open the conversation. Try again.')
      } finally {
        setBusy(false)
      }
    }}>
      <input dir="auto" readOnly={busy} value={text} onChange={(e) => { setText(e.target.value); left.set(e.target.value) }} placeholder={`Message ${inSentence(`@${name}`)}`} aria-label={`Message @${name}`} enterKeyHint="send" />
      <FormError>{error}</FormError>
    </form>
  )
}
