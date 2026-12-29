// People on a hub, like Discord's server settings: roles and their permissions,
// members with their roles, invites, the server-wide permissions of @everyone,
// and one channel's permission overrides. The hub enforces every rule (only roles
// below your highest, never a permission you lack); the UI disables what would
// be refused and shows the hub's reason when something still is.

import { channelAudience } from '../../src/channel-audience.ts'
import { friendBy } from './friends/connect.ts'
import { listed, OneOff, OneOffRow, OneOffRows, Places } from './OneOff.tsx'
import { QrCode } from './QrCode.tsx'
import { remindSaid } from './remind.ts'
import { copyText, useCopyMark } from './clipboard.tsx'
import { createContext, Fragment, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { FormError } from './ErrorNote.tsx'
import { because } from './failure.ts'
import { api, ApiError, within, type AppDownload, type CodeWays, type MadeCode, type Reach, type SignInCode, type Channel, type Guild, type GuildMember, type HubState, type Overwrite, type Presence, type Role, type User } from './api.ts'
import { hubAway, orNotDone } from './writes.ts'
import { native, ownComputer, shareOrigin } from './native.ts'
import { openOutside } from './outside.ts'
import { Avatar } from './Avatar.tsx'
import { BotTag } from './BotTag.tsx'
import { Icon } from './icons.tsx'
import { useRowsGlide } from './rows-glide.ts'
import { useSeenWhole } from './scroll-anchor.ts'
import { orderActions, useOrderRow, useRowOrder, type RowOrder } from './row-order.ts'
import { useTip } from './tips.tsx'
import { bits, can, isPrivate, permissionsIn, P, PERMISSION_GROUPS } from './perms.ts'
import { ReadersRows } from './guests/ReadersMark.tsx'
import { below, Sheet, sessionActions, usePress, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { isPhone } from './viewport.ts'
import { startAnew } from './signout.ts'
import { machineName, store, THREAD_TYPES, unnamed, usePresence, usePresences, useStore } from './store.ts'
import { Act, Behind, ColourChoice, currentGuild, Feedback, Group, hex, Item, Page, Switch, TextSetting, Thing, ThingSign, Unfolds, useEditorReturn, useFeedback, useInnerPage, useKept, useRoomy, usePageOpen } from './SettingsKit.tsx'
import { Confirm } from './Confirm.tsx'
import { PressButton, usePressed } from './PressButton.tsx'
import { useWish } from './wish.ts'
import { clockLeft, dayTime } from './text.ts'
import { useBackEntry, useLayer } from './layers.ts'
import { idItems } from './developer.ts'
import { W } from './menu-words.ts'
import { focusHome } from './live-rows.ts'
import { WaitLine, Waits } from './WaitRing.tsx'
import { downloadLabel, filesFor, isAppImage } from '../../src/app-download-label.ts'
import { inSentence } from './direction.ts'
import { failureText } from './failure.ts'
import { hubNow } from './hub-clock.ts'
import { Outside, Step } from './Steps.tsx'
import { found } from '../../src/finder.ts'

const fmtTime = (ms: number) => dayTime(new Date(ms))
const nameOf = (u: User | undefined) => (u ? (u.global_name ?? u.username) : 'Someone')
// The agents of a hub write as one bot: with one computer it is called what the chat calls its agent, with more it names them.
// The shared bot, where one machine alone uses it, has that machine's name and face.
const onlyMachine = (u: User | undefined, presence: Presence | undefined) => (u?.bot && presence?.machines?.length === 1 ? presence.machines[0]!.machine : undefined)
const memberName = (u: User | undefined, presence: Presence | undefined) => {
  const machine = onlyMachine(u, presence)
  return machine ? machineName(machine) : nameOf(u)
}

type RoleChange = Parameters<typeof api.patchRole>[2]
const ROLE_POSITIONS_FEATURE = 'role-positions'
const PRIVATE_CHANNEL_FEATURE = 'private-channel'
const roleChanged = () => new Error('Roles changed. Check the current settings and try again.')
const confirmsRole = (role: Role, change: RoleChange) =>
  (Object.keys(change) as Array<keyof RoleChange>).every(key => role[key] === change[key])
// The role a menu or a Delete question was opened on, as it is now: the same one while its name
// (what the question says), its rank and its permissions (what may be done to it) are as they
// were. By value: every read of the state brings new objects for roles nobody changed, and what
// is open under his pointer must not close for that.
const sameRole = (a: Role, b: Role) => a.id === b.id && a.name === b.name && a.position === b.position && a.permissions === b.permissions

// A role's permissions, a member's roles and a channel's override are each sent whole, built from
// what is on screen. A second change before the first answers would be built without it and drop it
// on the hub, so each waits for the one before: its controls are off while one is out, on every
// page that shows them.
const writing = new Set<string>()
const READ_MS = 15_000
const writingWatchers = new Set<() => void>()
let writingVersion = 0
const watchWriting = (fn: () => void) => (writingWatchers.add(fn), () => void writingWatchers.delete(fn))
const changeWriting = () => { writingVersion++; for (const fn of writingWatchers) fn() }
async function oneAtATime<T>(key: string, run: () => Promise<T>) {
  if (writing.has(key)) throw roleChanged()
  writing.add(key)
  changeWriting()
  try {
    return await run()
  } catch (error) {
    // Not known whether it was made: what the hub has now is shown before anything can be pressed again.
    if (hubAway(error)) await within(READ_MS, (signal) => store.loadState(false, signal)).catch(() => {})
    throw error
  } finally {
    writing.delete(key)
    changeWriting()
  }
}

// The two roles that decide who may use the agents (RESERVED_ROLE_NAMES in src/members.ts): the hub's owner alone
// changes, gives, takes, moves or deletes them.
const hubsOwn = (state: HubState, role: Role) => state.hub_owner === false && /^(no-)?kimaki$/i.test(role.name)

// The server open in Settings, or `of`: its roles and members, and where the viewer stands in it.
export function useGuild(state: HubState, of?: string) {
  const open = (live: HubState): Guild => (of === undefined ? currentGuild(live) : live.guilds?.find((g) => g.id === of) ?? { id: '', name: '', icon: null, permissions: '0' })
  const guild = open(state)
  const roles = state.roles?.[guild.id] ?? []
  const members = state.members?.[guild.id] ?? []
  const owner = guild.owner_id ? guild.owner_id === state.me.id : state.hub_owner !== false
  const mine = members.find((m) => m.user_id === state.me.id)?.roles ?? []
  const top = owner ? Infinity : Math.max(0, ...roles.filter((r) => mine.includes(r.id)).map((r) => r.position))
  const known = /^\d+$/.test(guild.permissions ?? '')
  const perms = owner ? ~0n : known ? bits(guild.permissions) : 0n
  const admin = owner || (perms & P.ADMINISTRATOR) !== 0n
  const positions = new Map(roles.map((r) => [r.id, r.position]))
  const grantable = (bit: bigint) => admin || (perms & bit) === bit
  // A reply belongs to the memberships that authorised it, not just the two
  // user ids. Removal and regrant can reuse both ids while a request is out.
  const viewer = store.viewerGuard()
  const access = store.data.viewerVersion
  const actor = members.find(m => m.user_id === state.me.id)
  const canRoles = Boolean(guild.id) && (owner || (known && !!actor)) && can(P.MANAGE_ROLES, null, guild.id)
  const sameServer = () => {
    const live = store.data.state
    return viewer() && live && open(live).id === guild.id && live.me.id === state.me.id && can(P.MANAGE_ROLES, null, guild.id)
  }
  const resolving = () => store.data.pendingAccess?.has('*') || store.data.pendingAccess?.has(guild.id)
  const checking = useStore(d => !!(d.pendingAccess?.has('*') || d.pendingAccess?.has(guild.id)))
  useSyncExternalStore(watchWriting, () => writingVersion)
  const permissionsKey = (role: Role) => `${guild.id}:role:${role.id}`
  const rolesKey = (member: GuildMember) => `${guild.id}:member:${member.user_id}`
  // Role replies contain the whole role. Apply only the requested fields to
  // the original row. A late reply must not reinsert a deleted role or undo
  // a newer permission, rank or name received over the socket.
  const editRole = (role: Role, change: RoleChange) => 'permissions' in change ? oneAtATime(permissionsKey(role), () => writeRole(role, change)) : writeRole(role, change)
  const writeRole = async (role: Role, change: RoleChange) => {
    const find = () => store.data.state?.roles?.[guild.id]?.find(r => r.id === role.id)
    const before = find()
    if (!sameServer() || resolving() || !before || role.position !== before.position || role.permissions !== before.permissions) throw roleChanged()
    const version = store.data.viewerVersion
    const reply = await api.patchRole(guild.id, role.id, change)
    const after = find()
    if (!sameServer() || !after || reply.id !== role.id || !confirmsRole(reply, change)) throw roleChanged()
    if (confirmsRole(after, change)) return
    if (after !== before || resolving() || version !== store.data.viewerVersion) throw roleChanged()
    store.apply('GUILD_ROLE_UPDATE', { guild_id: guild.id, role: { ...after, ...change } })
  }
  // Roles moved in one request: all the listed rows must still be as shown, and the reply must
  // put them in the order asked. The hub numbers the whole list again (no gaps, no ties), so a
  // number can differ from the one asked; the order cannot. The reply is the hub's order after this
  // move: a row still where it was takes its new place; a row moved since (by the socket or a read)
  // keeps what it has; a read on its way brings the hub's order itself.
  const moveRoles = async (moves: Array<[Role, number]>) => {
    const find = (id: string) => store.data.state?.roles?.[guild.id]?.find(r => r.id === id)
    if (!sameServer() || resolving() || moves.some(([role]) => find(role.id) !== role || !manageable(role))) throw roleChanged()
    const reply = await api.moveRoles(guild.id, moves.map(([role, position]) => ({ id: role.id, position })))
    const placed = (role: Role) => reply.find(r => r.id === role.id)?.position
    const asked = [...moves].sort((a, b) => a[1] - b[1])
    if (!sameServer() || moves.some(([role]) => placed(role) === undefined) || asked.some(([role], i) => i > 0 && placed(asked[i - 1]![0])! >= placed(role)!)) throw roleChanged()
    if (resolving()) return
    for (const [role] of moves) {
      const after = find(role.id)
      if (after && after.position === role.position) store.apply('GUILD_ROLE_UPDATE', { guild_id: guild.id, role: { ...after, position: placed(role)! } })
    }
  }
  const current = (member: GuildMember) => {
    const live = store.data.state
    const list = live?.members?.[guild.id]
    return viewer() && store.data.viewerVersion === access && live?.roles?.[guild.id] === state.roles?.[guild.id] &&
      list?.find(m => m.user_id === state.me.id) === actor && list?.includes(member)
  }
  // Mutations of the role list and assignments need the same server, actor
  // and hierarchy that authorised the click, including after a menu closes.
  const authorised = () => {
    const live = store.data.state
    return !!live && canRoles && sameServer() && !resolving() && access === store.data.viewerVersion &&
      live.roles?.[guild.id] === state.roles?.[guild.id] &&
      live.members?.[guild.id]?.find(m => m.user_id === state.me.id) === actor
  }
  const manageable = (role: Role) => role.id !== guild.id && !hubsOwn(state, role) && (owner || role.position < top)
  const reachable = (m: GuildMember) => owner || m.user_id === state.me.id || (m.user_id !== guild.owner_id && top > 0 && m.roles.every(id => (positions.get(id) ?? Infinity) < top))
  const canGrantRole = (role: Role) => /^\d+$/.test(role.permissions) && grantable(bits(role.permissions))
  const removeRole = async (role: Role) => {
    if (!authorised() || !roles.includes(role) || !manageable(role)) throw roleChanged()
    const reply = await api.deleteRole(guild.id, role.id)
    if (!sameServer() || reply.deleted !== role.id) throw roleChanged()
    if (!store.data.state?.roles?.[guild.id]?.some(r => r.id === role.id)) return // already echoed
    if (!authorised()) throw roleChanged()
    store.apply('GUILD_ROLE_DELETE', { guild_id: guild.id, role_id: role.id })
  }
  const setRoles = (member: GuildMember, next: string[]) => oneAtATime(rolesKey(member), () => writeRoles(member, next))
  const writeRoles = async (member: GuildMember, next: string[]) => {
    if (!authorised() || !current(member) || !reachable(member)) throw roleChanged()
    for (const id of new Set([...member.roles, ...next])) {
      const adding = next.includes(id)
      if (member.roles.includes(id) === adding) continue
      const role = roles.find(r => r.id === id)
      if (!role || !manageable(role) || (adding && !canGrantRole(role))) throw roleChanged()
    }
    // Refusals belong to the same role and membership snapshot as successes.
    const result = await api.setMemberRoles(guild.id, member.user_id, next).catch(error => {
      if (authorised() && current(member)) throw error
      return null
    })
    if (!result || !authorised() || !current(member)) return
    if (result.user_id !== member.user_id || result.roles.length !== next.length || !next.every(id => result.roles.includes(id))) throw roleChanged()
    // Never replay a user (including an old picture) captured before the write.
    const user = store.data.state?.users.find(u => u.id === member.user_id)
    if (user) store.apply('GUILD_MEMBER_UPDATE', { guild_id: guild.id, user, roles: result.roles })
  }
  return {
    current,
    editRole,
    moveRoles,
    // A role's permissions, or a member's roles, still on their way to the hub.
    sendingPermissions: (role: Role) => writing.has(permissionsKey(role)),
    sendingRoles: (member: GuildMember) => writing.has(rolesKey(member)),
    authorised,
    removeRole,
    sameServer,
    resolving,
    checking,
    setRoles,
    guild,
    roles,
    members,
    owner,
    everyone: roles.find((r) => r.id === guild.id),
    // Roles the viewer may edit, assign or remove: below their highest.
    manageable,
    // Bits the viewer may hand out.
    grantable,
    // Both editors change the same membership. Self edits still obey role rank.
    // An unresolved rank is not evidence that the member ranks below us.
    reachable,
    canGrantRole,
    canRoles,
    canServer: can(P.MANAGE_GUILD, null, guild.id),
  }
}
type GuildCtx = ReturnType<typeof useGuild>

const roleColor = (role: Role | undefined) => (role?.color ? hex(role.color) : undefined)

// The colour of a member's name: their highest coloured role, else their own.
function memberColor(ctx: GuildCtx, member: GuildMember | undefined, user: User | undefined) {
  const role = ctx.roles.find((r) => r.color && member?.roles.includes(r.id))
  return roleColor(role) ?? (user?.color != null ? hex(user.color) : undefined)
}

const ONLY_HERE = 'Only this computer reaches the hub. Others need a private network first, such as Tailscale.'
const here = (origin: string) => ownComputer(new URL(origin).hostname)

/** The code to type, and the hub's name, which the app asks for where it does not find the hub by itself. */
const TypedCode = ({ code, label, alone, hub }: { code: string; label: string; alone?: boolean; hub?: string }) => <>
  <p className="settings-add-code">{alone ? 'Code' : 'Or type'} <code aria-label={label}>{code}</code></p>
  {hub && <p>Hub: {hub}</p>}
</>

/** A code to send to `to`, with what brings the other device in: the hub's setup page, which the app's camera takes too,
 *  or this page's own address where the hub has no such page. `onAnew`: another, once it ran out. */
export function CodeCard({ ref, code, expires, ways, to, places = 1, taken = [], onEnd, onAnew, current }: { ref?: React.RefObject<HTMLDivElement | null>; code: string; expires: number; ways?: CodeWays | null; to?: string; places?: number; taken?: MadeCode['taken']; onEnd?: () => unknown; onAnew?: () => void; current?: () => boolean }) {
  const link = ways?.link ?? (ways === null && here(shareOrigin()) ? null : `${shareOrigin()}/#pair=${code}`)
  // A prompt may outlive this receipt. Copy and Share supersede each
  // other here, in addition to the clipboard's global latest-write check.
  const own = useRef<HTMLDivElement>(null), card = ref ?? own
  const attempt = useRef(0)
  const [expired, setExpired] = useState<number>()
  useLayoutEffect(() => {
    // An open card can outlast its pairing, including while Share is open.
    // Check the wall clock on use too: a hidden window can delay timers.
    let timer: number
    const check = () => {
      window.clearTimeout(timer)
      const remaining = expires - hubNow()
      if (remaining > 0) timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647))
      else setExpired(expires)
    }
    check()
    document.addEventListener('visibilitychange', check)
    return () => {
      attempt.current++
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [code, expires])
  if (expired === expires || !(hubNow() < expires)) return <div className="settings-item-note" role="status">{onAnew ? <>The code expired. <button type="button" className="button" onClick={onAnew}>New code</button></> : 'This code expired. Make a new one in Members.'}</div>
  const begin = () => {
    const id = ++attempt.current
    return () => id === attempt.current && hubNow() < expires && !!card.current?.isConnected &&
      !card.current.closest('[inert], [aria-hidden="true"], [data-leaving]') && (!current || current())
  }
  const send = async (url: string, shares: boolean) => {
    const valid = begin()
    if (!shares) return copyText(url, 'Link copied', valid)
    if (!valid()) return null
    try { await navigator.share({ url }) }
    catch (e) {
      if (!valid() || (e instanceof DOMException && e.name === 'AbortError')) return null
      store.fail('Could not share the invite. Try again.')
      return false
    }
  }
  return (
    <div ref={card} className="settings-code">
      <OneOff of="person" to={to} scan="Scan it with their phone’s camera, or send the link." way={{ link, until: expires, places, taken }} until={link ? `Ends ${remindSaid(expires)}` : ONLY_HERE}
        code={<TypedCode code={code} label="Pairing code" alone={!link} hub={ways?.hub.short} />} send={send} onEnd={onEnd} />
    </div>
  )
}

/** A code for someone who is signed in nowhere, where that has just been said of them. */
export function NewCode({ who }: { who: { id: string; name: string } }) {
  const [code, setCode] = useState<SignInCode | null>(null)
  const feedback = useFeedback(), card = useRef<HTMLDivElement>(null)
  useSeenWhole(card, code?.code)
  const make = () => void feedback.run(async () => setCode(await api.welcome(who.id)))
  return code ? <CodeCard ref={card} code={code.code} expires={code.expires_at} ways={code.ways} to={who.name} onAnew={make} />
    : <><button type="button" className="button" onClick={make}>New sign-in code</button><Feedback text={feedback.text} /></>
}

// --- roles

// One toggle per permission, grouped like Discord's role editor.
/** `everyone`: what each person on the server may do, not those of one role. */
function PermissionSwitches({ value, everyone, editable, grantable, onChange }: { value: bigint; everyone: boolean; editable: boolean; grantable: (bit: bigint) => boolean; onChange: (next: bigint) => void }) {
  return (
    <>
      {PERMISSION_GROUPS.map((group) => (
        <Group key={group.title} title={`${group.title} permissions`}>
          {group.items.map((p) => {
            const on = (value & p.bit) !== 0n
            const locked = !editable || (!on && !grantable(p.bit))
            return (
              <Item key={p.label} label={p.label} edge={everyone && on && p.bit === P.ADMINISTRATOR ? 'warn' : undefined} note={!editable || on || grantable(p.bit) ? p.note : `${p.note} You don’t have this permission, so you can’t grant it.`}>
                <Switch label={p.label} checked={on} disabled={locked} onChange={(next) => onChange(next ? value | p.bit : value & ~p.bit)} />
              </Item>
            )
          })}
        </Group>
      ))}
    </>
  )
}

function RoleEditor({ state, ctx, role, onBack }: { state: HubState; ctx: GuildCtx; role: Role; onBack: () => void }) {
  const everyone = role.id === ctx.guild.id
  // Creating or updating a role refreshes permissions. Keep the editor open
  // during that check, but only offer actions that can actually be accepted.
  const allowed = ctx.canRoles && (everyone || ctx.manageable(role))
  const editable = allowed && !ctx.checking
  // Keep the same role and unfinished name in view while read-only. Losing
  // permission cancels the confirmation, never the user's typing.
  const feedback = useFeedback({ target: `role:${ctx.guild.id}:${role.id}` })
  const [deleting, setDeleting] = useState<Role | null>(null)
  if (deleting && (!editable || !sameRole(deleting, role))) setDeleting(null)
  else if (deleting && deleting !== role) setDeleting(role)
  const patch = (body: RoleChange, done?: string) => void feedback.run(() => ctx.editRole(role, body), done)
  const holders = ctx.members.filter((m) => m.roles.includes(role.id))
  const others = ctx.members.filter((m) => !m.roles.includes(role.id) && ctx.reachable(m))
  const user = (id: string) => state.users.find((u) => u.id === id)
  const presences = usePresences(), named = (id: string) => memberName(user(id), presences[id])
  const setHolder = (m: GuildMember, on: boolean) =>
    void feedback.run(() => ctx.setRoles(m, on ? [...m.roles, role.id] : m.roles.filter((x) => x !== role.id)).then(() => { if (!on) offerRole(ctx.guild.id, m, role) }))
  const current = role.color ? hex(role.color) : null
  const name = everyone ? '@everyone' : role.name, roomy = useRoomy(), [choosing, setChoosing] = usePageOpen('role colour')
  const picture = <ThingSign name={everyone ? 'members' : 'shield'} colour={current ?? undefined} />
  const colours = <ColourChoice target={`role:${ctx.guild.id}:${role.id}`} grantGuild={ctx.guild.id} label="Role Colour" value={current} disabled={!editable} onSave={color => ctx.editRole(role, { color: color ?? 0 })} />
  useInnerPage(name, onBack)
  return (
    <>
      <button className="settings-back" onClick={onBack}>
        <Icon name="back" size={16} /> Roles
      </button>
      <Page title={name}>
        {!roomy && <Thing picture={picture} name={name}>{everyone ? 'The default for everyone on the server' : `${holders.length} ${holders.length === 1 ? 'member' : 'members'}`}</Thing>}
        {!allowed && <p className="settings-note">{!ctx.canRoles ? 'You need Manage Roles to change roles.' : hubsOwn(state, role) ? 'Only the hub\'s owner can change this role: it decides who may use the agents.' : 'This role is at or above your highest role, so you can only look.'}</p>}
        <Feedback text={feedback.text} />
        {!everyone && (
          <Group title={roomy ? 'Display' : undefined}>
            <TextSetting target={`role:${ctx.guild.id}:${role.id}`} grantGuild={ctx.guild.id} saveMode="recover" label="Role Name" value={role.name} max={100} disabled={!editable} onSave={(v) => ctx.editRole(role, { name: v })} />
            {roomy ? <Item stack label="Role Colour" note="Members use the colour of their highest role.">{colours}</Item>
              : <Item label="Role Colour" value={current ? <span className="settings-value-colour" style={{ background: current }} role="img" aria-label={current} /> : 'Default'} opens={() => setChoosing(true)} />}
            <Item label="Show members separately" note="In their own group in the member list.">
              <Switch label="Show members separately" checked={role.hoist} disabled={!editable} onChange={(v) => patch({ hoist: v })} />
            </Item>
            <Item label="Allow anyone to @mention this role" note="Everyone with the role is notified.">
              <Switch label="Allow anyone to @mention this role" checked={role.mentionable} disabled={!editable} onChange={(v) => patch({ mentionable: v })} />
            </Item>
          </Group>
        )}
        <PermissionSwitches value={bits(role.permissions)} everyone={everyone} editable={editable && !ctx.sendingPermissions(role)} grantable={ctx.grantable} onChange={(next) => patch({ permissions: String(next) })} />
        {!everyone && (
          <Group title={`Members · ${holders.length}`}>
            {holders.length === 0 && <p className="settings-empty">Nobody has this role yet.</p>}
            <div className="settings-list">
              {holders.map((m) => (
                <div key={m.user_id} className="settings-list-row">
                  <Avatar id={m.user_id} size="panel" version={user(m.user_id)?.avatar} machine={onlyMachine(user(m.user_id), presences[m.user_id])} />
                  <div className="settings-item-text">
                    <div className="settings-label" dir="auto">{named(m.user_id)}</div>
                  </div>
                  {editable && ctx.reachable(m) && (
                    <button className="button soft-danger" disabled={ctx.sendingRoles(m)} onClick={() => setHolder(m, false)}>
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
            {editable && ctx.canGrantRole(role) && others.length > 0 && (
              <select className="settings-input settings-select settings-add-member" aria-label="Add a member to this role" value="" onChange={(e) => {
                const member = others.find(m => m.user_id === e.target.value)
                if (member) setHolder(member, true)
              }}>
                <option value="">Add a member…</option>
                {others.map((m) => (
                  <option key={m.user_id} value={m.user_id} disabled={ctx.sendingRoles(m)}>
                    {named(m.user_id)}
                  </option>
                ))}
              </select>
            )}
          </Group>
        )}
        {!everyone && editable && (
          !roomy ? <Group><Act last icon="trash" onPress={() => setDeleting(role)}>Delete Role</Act></Group> : <Group title="Delete Role" note="Members lose what this role gave them. Channel overrides for it go too.">
            <button className="button soft-danger" onClick={() => setDeleting(role)}>
              Delete Role
            </button>
          </Group>
        )}
        {!everyone && editable && deleting && <Confirm title={`Delete ${inSentence(role.name)}?`} line="This can’t be undone." action="Delete Role" icon="trash" danger onClose={() => setDeleting(null)} onConfirm={() => feedback.run(() => ctx.removeRole(role))} />}
        {choosing && !roomy && (
          <Behind title="Role Colour" onBack={() => setChoosing(false)}>
            <Thing picture={picture} name={name}>Members use the colour of their highest role.</Thing>
            <Group>{colours}</Group>
          </Behind>
        )}
      </Page>
    </>
  )
}

export function RolesPage({ state }: { state: HubState }) {
  const ctx = useGuild(state)
  const panel = useRef<HTMLElement>(null)
  const [origin] = useState(() => ({ guild: ctx.guild.id, viewer: store.viewerGuard() }))
  const [creating, setCreating] = useState(false)
  // The order he asked for, shown until the hub has answered.
  const [moving, setMoving] = useState<string[] | null>(null)
  const [editing, setEditing] = useKept<string | null>('role open', null)
  // Where there is no room beside the list for more, a role is a page over it, and the list stays as it is.
  const roomy = useRoomy()
  useRowsGlide(panel, roomy && editing)
  const editorReturn = useEditorReturn()
  const edit = (id: string) => { if (roomy) editorReturn.leave(panel.current); setEditing(id) }
  const feedback = useFeedback()
  const [menu, setMenu] = useState<{ role: Role; checking: boolean; at: { x: number; y: number } } | null>(null)
  const [deleting, setDeleting] = useState<Role | null>(null)
  const writable = ctx.canRoles && !ctx.checking && !moving && !creating
  const list = ctx.roles.filter((r) => r.id !== ctx.guild.id).sort((a, b) => moving ? moving.indexOf(a.id) - moving.indexOf(b.id) : b.position - a.position)
  // The one over it or under it, where the two may trade places.
  const next = (r: Role, by: -1 | 1) => { const at = list.indexOf(r), other = at < 0 ? undefined : list[at + by]; return !ctx.checking && ctx.canRoles && other && ctx.manageable(r) && ctx.manageable(other) ? other : undefined }
  // A hub that moves roles together takes the new order in one request, so it never holds half of it: those that go trade
  // their numbers. Two on one position (an older shell's single move) have none to trade, and the hub numbers the rest around them.
  const together = state.features?.includes(ROLE_POSITIONS_FEATURE)
  const reorder = (to: Role[]) => {
    const goes = list.map((r, i) => i).filter((i) => list[i] !== to[i])
    if (moving || !goes.length) return
    const from = goes[0]!, until = goes.at(-1)! + 1, stood = list.slice(from, until).map((r) => r.position)
    const top = Math.max(stood[0]!, stood.length), numbers = new Set(stood).size === stood.length ? stood : stood.map((_, i) => top - i)
    setMoving(to.map((r) => r.id))
    void feedback.run(() => ctx.moveRoles(to.slice(from, until).map((r, i) => [r, numbers[i]!]))).finally(() => setMoving(null))
  }
  // An older hub takes two: only the first move (and its own echo) may intervene between them, and
  // closing or replacing the list retires the second.
  const swap = (a: Role, b: Role) => {
    const box = panel.current
    if (!box || moving || !ctx.manageable(a) || !ctx.manageable(b)) return
    const to = list.map((r) => (r === a ? b : r === b ? a : r))
    if (together) return reorder(to)
    setMoving(to.map((r) => r.id))
    void feedback.run(async () => {
      await ctx.editRole(a, { position: b.position })
      if (ctx.resolving()) await store.loadState()
      if (box !== panel.current || !box.isConnected || box.closest('[inert], [aria-hidden="true"], [data-leaving]')) return
      const live = store.data.state
      const id = ctx.guild.id
      const rows = live?.roles?.[id] ?? []
      const sameOrder = rows.length === ctx.roles.length && ctx.roles.every(old => {
        const now = rows.find(r => r.id === old.id)
        return now && now.position === (old === a ? b.position : old.position) && now.permissions === old.permissions && now.name === old.name
      })
      const actor = (s: HubState) => s.members?.[id]?.find(m => m.user_id === s.me.id)
      if (!live || !ctx.sameServer() || !sameOrder || currentGuild(live).owner_id !== ctx.guild.owner_id ||
          JSON.stringify(actor(live)) !== JSON.stringify(actor(state))) throw roleChanged()
      await ctx.editRole(b, { position: a.position })
    }).finally(() => setMoving(null))
  }
  const order = useRowOrder(panel, {
    on: !roomy && Boolean(together) && writable, onLift: () => setMenu(null),
    // Up and down to the first he may not move.
    stops: (id) => {
      const at = list.findIndex((r) => r.id === id), run = (by: -1 | 1) => { const all: Role[] = []; for (let i = at; list[i] && ctx.manageable(list[i]!); i += by) all.push(list[i]!); return all }
      return at < 0 ? [] : [...run(-1).reverse(), ...run(1).slice(1)].map((r) => ({ of: r.id }))
    },
    onPlace: (id, { of, side }) => {
      const role = list.find((r) => r.id === id), rest = list.filter((r) => r !== role), at = rest.findIndex((r) => r.id === of) + (side === 'after' ? 1 : 0)
      if (!role) return
      reorder([...rest.slice(0, at), role, ...rest.slice(at)])
      store.countTip('order', true)
    },
    onStep: (id, by) => { const role = list.find((r) => r.id === id), other = role && next(role, by); if (other) swap(role, other) },
  })
  // Of those he found here: with the second role he makes himself it would come over the list and push it down.
  const [several] = useState(() => list.filter(ctx.manageable).length > 1)
  const tip = useTip('order', !roomy && Boolean(together) && ctx.canRoles && several && list.length > 1)
  // By the store: a role just made is open before this page is drawn with it. Of another server he picked nothing is asked: back
  // on this one the role is open again, and tells what was refused meanwhile.
  const lost = editing !== null && ctx.guild.id === origin.guild && !store.data.state?.roles?.[ctx.guild.id]?.some((r) => r.id === editing)
  useLayoutEffect(() => { if (lost) { editorReturn.back(); setEditing(null) } }, [lost])
  if (ctx.guild.id !== origin.guild || !origin.viewer()) return <Page title="Roles"><p className="settings-note">Server changed. Reopen settings to manage roles.</p></Page>
  const doomed = deleting && ctx.roles.find(r => r.id === deleting.id)
  if (deleting && (!writable || !doomed || !sameRole(doomed, deleting) || !ctx.manageable(doomed))) setDeleting(null)
  else if (deleting && doomed && doomed !== deleting) setDeleting(doomed)
  const role = editing ? ctx.roles.find((r) => r.id === editing) : undefined
  const editor = role && <RoleEditor key={role.id} state={state} ctx={ctx} role={role} onBack={() => { editorReturn.back(); setEditing(null) }} />
  if (editor && roomy) return editor
  const count = (r: Role) => ctx.members.filter((m) => m.roles.includes(r.id)).length
  const create = (source?: Role) => {
    const el = panel.current
    const visible = () => el && el === panel.current && el.isConnected && !el.closest('[inert], [aria-hidden="true"], [data-leaving]')
    if (!visible() || !writable || !ctx.authorised()) return
    if (source && (!ctx.roles.includes(source) || source.id === ctx.guild.id || !ctx.canGrantRole(source))) return
    const body = source ? { name: source.name, color: source.color, permissions: source.permissions, hoist: source.hoist, mentionable: source.mentionable } : { name: 'new role' }
    setCreating(true)
    void feedback.run(async () => {
      const r = await api.createRole(ctx.guild.id, body)
      if (visible() && ctx.sameServer() && ctx.resolving()) await store.loadState()
      if (!visible() || !ctx.sameServer() || ctx.resolving() || ctx.roles.some(old => old.id === r.id)) throw roleChanged()
      // The socket can confirm creation first, or even delete it before
      // the response. Never upsert a missing role into a newer list.
      const echoed = store.data.state?.roles?.[ctx.guild.id]?.find(row => row.id === r.id)
      if (!echoed) {
        if (!ctx.authorised() || r.name !== body.name || r.permissions !== (source?.permissions ?? '0')) throw roleChanged()
        store.apply('GUILD_ROLE_CREATE', { guild_id: ctx.guild.id, role: r })
      }
      if (!source) edit(r.id)
    }, source ? `Duplicated ${source.name}.` : undefined).finally(() => setCreating(false))
  }
  // A role's menu, as Discord's: Edit, Duplicate, Delete (asks first) and Copy ID. A right click
  // or a hold (RoleRow): iOS sends no contextmenu for a long press, so on an iPhone or an iPad
  // Duplicate and Copy ID had no way in.
  const roleMenu = (at: { x: number; y: number }, r: Role) => setMenu({ role: r, checking: ctx.checking, at })
  // Resolve the actions against current roles and permissions, not the opening click.
  // A right click immediately after creating a role can land inside the
  // permission refresh. Keep just the request to inspect that same row.
  // Previously exposed actions must close as soon as another check starts.
  const target = menu && ctx.roles.find(r => r.id === menu.role.id)
  if (menu) {
    if (!target || (ctx.checking && !menu.checking) || (!ctx.checking && !sameRole(target, menu.role))) setMenu(null)
    // The check it was opened in is over, or a read brought the same role as a new object: it is
    // the menu of that role as it stands now.
    else if (!ctx.checking && (menu.checking || target !== menu.role)) setMenu({ ...menu, checking: false, role: target })
  }
  const actions = (r: Role, at: { x: number; y: number }): SheetSpec => {
    const everyone = r.id === ctx.guild.id, up = next(r, -1), down = next(r, 1)
    return {
      at,
      title: r.name,
      groups: [
        [
          { label: 'Edit', icon: 'gear', run: () => edit(r.id) },
          ...(roomy ? [] : orderActions(up ? () => swap(r, up) : null, down ? () => swap(r, down) : null)),
          ...(!everyone && writable && ctx.canGrantRole(r) ? [{ label: 'Duplicate', icon: 'copy' as const, run: () => create(r) }] : []),
          ...(!everyone && writable && ctx.manageable(r) ? [{ label: 'Delete', icon: 'trash' as const, red: true, run: () => { if (ctx.authorised()) setDeleting(r) } }] : []),
        ],
        idItems({ label: W.copyRoleId, icon: 'copyId' as const, run: () => void copyText(r.id) }),
      ],
    }
  }
  const says = (r: Role) => `${count(r)} ${count(r) === 1 ? 'member' : 'members'}${(bits(r.permissions) & P.ADMINISTRATOR) !== 0n ? ' · Administrator' : ''}`
  const dot = (r: Role) => <i className="settings-role-dot" style={{ background: roleColor(r) ?? 'var(--text-faint)' }} aria-hidden="true" />
  const asks = (r: Role) => deleting === r && <Confirm title={`Delete ${inSentence(r.name)}?`} line="This can’t be undone." action="Delete Role" icon="trash" danger onClose={() => setDeleting(null)} onConfirm={() => feedback.run(() => ctx.removeRole(r))} />
  if (!roomy) return (
    <Page title="Roles">
      <Group note={ctx.owner ? 'A role decides what the people who have it may do.' : 'You can manage the roles below your own highest role.'}>
        {ctx.canRoles && <Act icon="plus" disabled={!writable} onPress={() => create()}>Create Role</Act>}
        <Feedback text={editor ? null : feedback.text} />
      </Group>
      {tip && <p className="settings-note">Hold a role to move it.</p>}
      <section ref={panel} className="settings-channel-group" aria-label="Roles" aria-busy={moving !== null}>
        {list.map((r) => <Fragment key={r.id}><RoleLine role={r} order={order} lead={dot(r)} note={says(r)} onHold={(at) => roleMenu(at, r)} onOpen={() => edit(r.id)} />{asks(r)}</Fragment>)}
        {ctx.everyone && <RoleLine role={ctx.everyone} order={order} name="@everyone" lead={<Icon name="members" size={26} />} note="The default for everyone on the server" onHold={(at) => roleMenu(at, ctx.everyone!)} onOpen={() => edit(ctx.guild.id)} />}
      </section>
      {editor && <Behind title="Role" of={editing!} onBack={() => setEditing(null)}>{editor}</Behind>}
      {menu && target && !ctx.checking && <Sheet spec={actions(target, menu.at)} opening={menu.at} onClose={() => setMenu(null)} />}
    </Page>
  )
  const row = (r: Role) => (
    <Fragment key={r.id}>
    <RoleRow onPress={(at) => roleMenu(at, r)}>
      {dot(r)}
      <div className="settings-item-text">
        <div className="settings-label" dir="auto">{r.name}</div>
        <div className="settings-item-note">{says(r)}</div>
      </div>
      <div className="settings-row-tools">
        {ctx.canRoles && (
          <>
            <button className="icon-button" aria-disabled={moving !== null || undefined} disabled={!next(r, -1)} onClick={() => swap(r, next(r, -1)!)} aria-label={`Move ${r.name} up`} title="Move up">
              <Icon name="down" className="settings-up" />
            </button>
            <button className="icon-button" aria-disabled={moving !== null || undefined} disabled={!next(r, 1)} onClick={() => swap(r, next(r, 1)!)} aria-label={`Move ${r.name} down`} title="Move down">
              <Icon name="down" />
            </button>
          </>
        )}
        <button className="icon-button" onClick={() => edit(r.id)} aria-label={`Edit ${r.name}`} title="Edit">
          <Icon name="gear" />
        </button>
      </div>
    </RoleRow>
    {asks(r)}
    </Fragment>
  )
  return (
    <Page title="Roles">
      <Group
        note={ctx.owner ? 'A role decides what the people who have it may do.' : 'You can manage the roles below your own highest role.'}
        action={
          <button className="button success" disabled={!writable} onClick={() => create()}>
            Create Role
          </button>
        }
      >
        <Feedback text={feedback.text} />
      </Group>
      <section ref={panel} className="settings-channel-group" aria-label="Roles" aria-busy={moving !== null}>
        {list.map(row)}
        {ctx.everyone && (
          <RoleRow onPress={(at) => roleMenu(at, ctx.everyone!)}>
            <Icon name="members" size={18} />
            <div className="settings-item-text">
              <div className="settings-label">@everyone</div>
              <div className="settings-item-note">The default for everyone on the server</div>
            </div>
            <div className="settings-row-tools">
              <button className="icon-button" onClick={() => edit(ctx.guild.id)} aria-label="Edit @everyone" title="Edit">
                <Icon name="gear" />
              </button>
            </div>
          </RoleRow>
        )}
      </section>
      {menu && target && !ctx.checking && <Sheet spec={actions(target, menu.at)} opening={menu.at} onClose={() => setMenu(null)} />}
    </Page>
  )
}

// --- members

// Drafts only, never results. Key by the same viewer/device identity as the
// other settings editors, and by the server that owns this particular form.
type InviteDraft = { username: string; display: string }
const inviteDrafts = new Map<string, InviteDraft>()
const inviting = new Set<string>()
// Only a submitted invitation can have a matching membership event. The
// outer command needs this fact, never the recipient or their private code.
export const InvitePending = createContext<((active: boolean) => void) | null>(null)
function mayInvite(state: HubState, guildId: string, mounted = false) {
  const pending = store.data.pendingAccess
  const guild = state.guilds?.find(g => g.id === guildId)
  return guildId !== state.admin_guild_id && (mounted || (!pending?.has('*') && !pending?.has(guildId))) &&
    Boolean(state.members?.[guildId]?.some(m => m.user_id === state.me.id)) &&
    /^\d+$/.test(guild?.permissions ?? '') && (bits(guild?.permissions) & (P.ADMINISTRATOR | P.MANAGE_GUILD)) !== 0n
}

// A reconnect can replace a membership without another access event. The
// member event spells UTC +00:00 and the state read spells it Z. Nick and
// roles may change without changing the membership.
const joined = (member: GuildMember) => member.joined_at?.replace(/\+00:00$/, 'Z')
function inviteMembership(guild: string, actor: GuildMember, username: string) {
  let recipient: GuildMember | undefined
  let replyId: string | undefined
  let readAfterReply: (() => boolean) | undefined
  let retired = false
  let previous: GuildMember[] | undefined
  const observe = () => {
    const live = store.data.state
    const members = live?.members?.[guild]
    if (retired || !live) return
    const fresh = !recipient && readAfterReply?.()
    if (members === previous && !fresh) return
    previous = members
    const sender = members?.find(m => m.user_id === actor.user_id)
    if (!sender || joined(sender) !== joined(actor)) { retired = true; return }
    // A new person's unique username can arrive in the add before the POST
    // tells us their id. Pin the first join; never adopt a later one.
    const id = recipient?.user_id ?? replyId ?? live.users.find(u => u.username === username && !u.bot)?.id
    const member = members?.find(m => m.user_id === id)
    // The POST commits the add before returning. A fresh snapshot missing
    // that id retires the receipt even if the add event never reached us.
    if (!member) {
      if (recipient || fresh) retired = true
      return
    }
    if (recipient && joined(member) !== joined(recipient)) retired = true
    else recipient = member
  }
  const unsubscribe = store.subscribe(observe)
  const off = store.onEvent((type, data) => {
    if (type === 'GUILD_MEMBER_REMOVE' && replyId && data.guild_id === guild && data.user?.id === replyId) retired = true
  })
  return {
    stop() { retired = true; unsubscribe(); off() },
    bind(id: string) {
      replyId = id
      readAfterReply = store.stateReadAfterNow()
      previous = undefined
      observe()
      return () => !retired && (!recipient || recipient.user_id === id)
    },
  }
}

/** Settings was opened to invite: the form is there at once, until it has been. */
type InviteFirst = { current: boolean }
function InvitePerson({ ctx, state, first }: { ctx: GuildCtx; state: HubState; first?: InviteFirst }) {
  const guild = ctx.guild.id
  const audience = JSON.stringify([store.settingsViewer(), guild])
  const viewer = store.viewerGuard()
  const access = useStore(d => d.viewerVersion ?? 0)
  const progress = useContext(InvitePending)
  const [open, setOpen] = useKept('invite open', false)
  // Not as a phone's page slides in: the keyboard would rise under it.
  const [typing, setTyping] = useState(true)
  const [draft, setDraft] = useState<InviteDraft>(() => inviteDrafts.get(audience) ?? { username: '', display: '' })
  const { username, display } = draft
  const [many, setMany] = useKept('invite places', 1)
  const edit = (next: InviteDraft) => {
    inviteDrafts.set(audience, next)
    setDraft(next)
    setKnown(null)
  }
  const [result, setResult] = useState<{ id: string; username: string; name: string; code: string; codeId?: string; expires: number; ways?: CodeWays | null; access: number; sameMembers: () => boolean } | null>(null)
  // Whose name was typed for someone new: the owner takes them back as who they were.
  const [known, setKnown] = useState<{ id: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const request = useRef<symbol | null>(null)
  const feedback = useFeedback({ latestOnly: true })
  const current = () => {
    const live = store.data.state
    return !!live && viewer() && audience === JSON.stringify([store.settingsViewer(), guild]) && currentGuild(live).id === guild && mayInvite(live, guild)
  }
  const tracking = useRef<ReturnType<typeof inviteMembership> | null>(null)
  // Invites for several: the one made here with its code, and those that were open when he came.
  const [made, setMade] = useState<(SignInCode & MadeCode) | null>(null)
  const [links, setLinks] = useState<MadeCode[]>([])
  const mine = made?.id
  const readLinks = async () => {
    const open = await api.openInvites(guild), own = mine && (open.find((i) => i.id === mine) ?? await api.madeCode(mine))
    setLinks(open.filter((i) => i.id !== mine))
    if (own) setMade((was) => was && was.id === own.id ? { ...was, ...own } : was)
  }
  const reads = !!links.length || (!!made && made.open !== false)
  useEffect(() => {
    let there = true
    const read = () => readLinks().catch(() => {}).finally(() => { if (there && reads) timer = window.setTimeout(read, 2000) })
    let timer = 0
    void read()
    return () => { there = false; window.clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guild, mine, reads])
  const end = async (id: string) => {
    await api.endCode(id)
    if (id === mine) setMade(null)
    else setLinks((was) => was.filter((i) => i.id !== id))
  }
  const makeMany = () => {
    if (request.current || !current()) return
    const token = request.current = Symbol()
    setBusy(true)
    void feedback.run(async () => {
      const r = await api.inviteMany(guild, many)
      if (request.current !== token || !current()) return
      setMade(r)
      setMany(1)
      setOpen(false)
    }).finally(() => { if (request.current === token) { request.current = null; setBusy(false) } })
  }
  const active = busy || result !== null || made !== null
  useLayoutEffect(() => {
    if (!active) { tracking.current?.stop(); tracking.current = null }
  }, [active])
  useLayoutEffect(() => {
    if (!progress || !active) return
    progress(true)
    return () => progress(false)
  }, [progress, active])
  // Adding a member itself refreshes server access. Withhold the private
  // receipt during the check and match the new membership on the fresh read.
  const confirmed = result && result.sameMembers() && !ctx.checking && (result.access === access || (
    result.access + 1 === access && ctx.members.some(m => m.user_id === result.id) &&
    state.users.some(u => u.id === result.id && u.username === result.username && !u.bot)))
  // Its code is used once who waited for it has a device.
  const waited = useRef<string>(undefined)
  if (result && state.users.some((u) => u.id === result.id && u.pending)) waited.current = result.id
  const joined = result && waited.current === result.id && state.users.some((u) => u.id === result.id && !u.pending)
  useLayoutEffect(() => {
    if (result && !ctx.checking && !confirmed) setResult(null)
  }, [result, confirmed, ctx.checking])
  const dismiss = () => {
    request.current = null
    setBusy(false)
    setOpen(false)
    setResult(null)
    feedback.set(null)
  }
  // Where a row has room for one thing at its right it is a row, and the form and the code it makes stand on the page behind it.
  const roomy = useRoomy(), [root] = useState(() => Boolean(first?.current))
  const nested = roomy && (open || result !== null)
  const asks = useRef<HTMLFormElement>(null), gives = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null)
  // The page goes to all of the form, not to this field.
  useLayoutEffect(() => { if (open && typing) field.current?.focus({ preventScroll: true }) }, [open, typing])
  useSeenWhole(asks, roomy && open)
  useSeenWhole(gives, (confirmed && result.code) || made?.code)
  const entry = useBackEntry(nested, dismiss)
  useLayer(nested, entry.back)
  const openForm = (type = true) => {
    setTyping(type)
    setDraft(inviteDrafts.get(audience) ?? { username: '', display: '' })
    feedback.set(null)
    setOpen(true)
    setResult(null)
  }
  // After Settings has its own step back, so Back takes the form away first.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!first?.current) return
    first.current = false
    openForm(!isPhone())
  }, [])
  useLayoutEffect(() => () => { request.current = null; tracking.current?.stop() }, [])
  const members = new Set(ctx.members.map((m) => m.user_id))
  const candidates = state.users.filter((u) => !u.bot && !u.guest && !members.has(u.id) && !friendBy(u.id))
  const invite = (source: HTMLElement, person?: string) => {
    // Its page, not what was pressed: the choice of who is on the hub already goes as the last of them is added.
    const page = source.closest('.settings-content')
    const visible = () => !!page?.isConnected && !page.closest('[inert], [aria-hidden="true"], [data-leaving]')
    if (request.current || !visible() || !current()) return
    const live = store.data.state!
    if (person ? (person !== known?.id && !live.users.some(u => u.id === person && !u.bot)) || (person !== known?.id && live.members?.[guild]?.some(m => m.user_id === person)) : username.trim().length < 2) return
    const key = JSON.stringify([audience, person ? 'member' : 'new', person ?? username.trim()])
    if (inviting.has(key)) return
    const actor = live.members?.[guild]?.find(m => m.user_id === live.me.id)
    if (!actor) return
    tracking.current?.stop()
    const membership = person ? null : inviteMembership(guild, actor, username.trim())
    tracking.current = membership
    inviting.add(key)
    const token = request.current = Symbol()
    const valid = () => request.current === token && visible() && current()
    setBusy(true)
    setResult(null)
    void feedback.run(async () => {
      const r = await api.invite(guild, person ? { user_id: person } : { username: username.trim(), ...(display.trim() && { global_name: display.trim() }) }).catch((e: unknown) => {
        const who = e instanceof ApiError && e.reason === 'known' ? (e.body as { user?: { id: string; name: string } }).user : undefined
        if (!who) throw e
        if (valid()) setKnown(who)
        return null
      })
      if (!r) return
      if (request.current !== token || !viewer()) return
      if (r.user.bot || (person ? r.user.id !== person : r.user.username !== username.trim())) throw new Error('The invitation was not confirmed.')
      const sameMembers = membership?.bind(r.user.id)
      if (ctx.resolving()) await store.loadState()
      if (!valid() || (store.data.viewerVersion ?? 0) > access + 1) return
      if (sameMembers && !sameMembers()) return
      const unchanged = inviteDrafts.get(audience) === draft
      if (!person && unchanged) inviteDrafts.delete(audience)
      if (person) {
        await store.loadState()
        if (!valid()) return
        setKnown(null)
        if (!r.code) return feedback.set({ ok: true, text: 'Added to the server.' })
        inviteDrafts.delete(audience)
        setResult({ sameMembers: () => !!store.data.state?.members?.[guild]?.some(m => m.user_id === person), id: person, username: r.user.username, name: nameOf(r.user), code: r.code, codeId: r.id, expires: r.expires_at, ways: r.ways, access: store.data.viewerVersion ?? 0 })
        setOpen(false)
        return
      }
      if (sameMembers && r.code && r.expires_at) setResult({ sameMembers, id: r.user.id, username: r.user.username, name: nameOf(r.user), code: r.code, codeId: r.id, expires: r.expires_at, ways: r.ways, access })
      if (unchanged) setOpen(false)
    }).finally(() => {
      inviting.delete(key)
      if (request.current === token) { request.current = null; setBusy(false) }
    })
  }
  const codes = <>
    {result && confirmed && (joined ? <p className="settings-added" role="status">{inSentence(result.name)} has joined.</p> : <CodeCard ref={gives} current={() => current() && result.sameMembers()} code={result.code} expires={result.expires} ways={result.ways} to={result.name} onEnd={result.codeId ? () => api.endCode(result.codeId!).then(() => setResult(null)) : undefined} />)}
    {made && (made.open === false ? <OneOffRow of="person" way={made} /> : <CodeCard ref={result ? undefined : gives} current={current} code={made.code} expires={made.until} ways={made.ways} places={made.places} taken={made.taken} onEnd={() => end(made.id)} />)}
  </>
  const others = <OneOffRows of="person" ways={links} until={(at) => `Ends ${remindSaid(at)}`} onEnd={end} />
  const form = (
    <form
      ref={asks}
      className="settings-create"
      aria-label="Invite a person"
      onSubmit={(e) => {
        e.preventDefault()
        if (many > 1) makeMany()
        else invite(e.currentTarget, known?.id)
      }}
    >
      <Places of="person" value={many} onChange={setMany} />
      {many > 1 ? <p className="settings-item-note">Each gives their own name as they come in.</p> : <div className="settings-two">
        <label className="settings-field">
          <span className="settings-label">Username</span>
          <input ref={field} dir="auto" className="settings-input" value={username} maxLength={32} placeholder="sam" autoCapitalize="none" spellCheck={false} onChange={(e) => edit({ ...draft, username: e.target.value.toLowerCase() })} />
          <span className="settings-item-note">Letters, digits, dots and underscores.</span>
        </label>
        <label className="settings-field">
          <span className="settings-label">Display Name</span>
          <input dir="auto" className="settings-input" value={display} maxLength={32} placeholder="Optional" onChange={(e) => edit({ ...draft, display: e.target.value })} />
        </label>
      </div>}
      {unnamed(state) && <p className="settings-item-note">They will see you as "owner". <button type="button" className="link-button" onClick={() => sessionActions.settings?.('account')}>Add your name</button></p>}
      <Feedback text={feedback.text} />
      {known && many < 2 && <p className="settings-item-note" role="status">You invited {inSentence(known.name)} before.</p>}
      <div className="settings-actions">
        {roomy && <button type="button" className="button" onClick={() => { inviteDrafts.delete(audience); dismiss() }}>
          Cancel
        </button>}
        <button type="submit" className="button success" disabled={busy || ctx.checking || (many < 2 && username.trim().length < 2)}>
          <Waits on={busy} failed={feedback.text?.ok === false}>{known && many < 2 ? 'Invite again' : 'Create Invite'}</Waits>
        </button>
      </div>
    </form>
  )
  const whoIsHere = candidates.length > 0 && (
    <div className="settings-actions">
      <select
        className="settings-input settings-select"
        aria-label="Add someone already on the hub"
        value=""
        disabled={busy || ctx.checking}
        onChange={(e) => e.target.value && invite(e.currentTarget, e.target.value)}
      >
        <option value="">Add someone already on the hub…</option>
        {candidates.map((u) => (
          <option key={u.id} value={u.id}>
            {nameOf(u)}
          </option>
        ))}
      </select>
    </div>
  )
  if (!roomy) {
    const there = open || result !== null || made !== null
    return (
      <>
        <Group><Act icon="invite" opens disabled={busy || ctx.checking} onPress={() => { if (current()) openForm(false) }}>Invite a person</Act></Group>
        {(links.length > 0 || (!there && feedback.text)) && <Group>{others}{!there && <Feedback text={feedback.text} />}</Group>}
        {there && (
          <Behind title="Invite a person" root={root} onBack={() => { dismiss(); setMade(null) }}>
            <p className="settings-note">A new account on this hub, with a sign-in code.</p>
            {codes}
            {open && form}
            {open && whoIsHere}
            {!open && <Feedback text={feedback.text} />}
          </Behind>
        )}
      </>
    )
  }
  return (
    <Group
      title="Invite a person"
      note="A new account on this hub, with a sign-in code."
      action={!open && (
        <button className="button success" aria-label="Invite a person" disabled={busy || ctx.checking} onClick={() => {
          if (current()) openForm()
        }}>
          Invite
        </button>
      )}
    >
      {codes}
      {others}
      {open ? form : whoIsHere}
      {!open && <Feedback text={feedback.text} />}
    </Group>
  )
}

/** What he may give and take of this member's roles: Members in Settings and the person's card ask it alike. */
export function rolesToChange(ctx: GuildCtx, member: GuildMember) {
  const may = ctx.canRoles && !ctx.checking && ctx.reachable(member)
  return {
    held: ctx.roles.filter((r) => member.roles.includes(r.id)).sort((a, b) => b.position - a.position),
    takes: (role: Role) => may && ctx.manageable(role),
    addable: may ? ctx.roles.filter((r) => ctx.manageable(r) && !member.roles.includes(r.id) && ctx.canGrantRole(r)) : [],
  }
}

/** A role taken from somebody can be given back, beside what he has by then. */
function offerRole(guild: string, { user_id }: GuildMember, role: Role) {
  const roles = () => store.data.state?.members?.[guild]?.find((m) => m.user_id === user_id)?.roles
  if (roles()?.includes(role.id) !== false) return
  store.offerBack(`${role.name} removed`, async () => { const now = roles(); if (now && !now.includes(role.id)) await api.setMemberRoles(guild, user_id, [...now, role.id]) }, 'The role is not back.')
}

/** A member's roles, with an X on each he may take and "+ Role" for those he may give. */
export function RoleChips({ ctx, member, name, label, run }: { ctx: GuildCtx; member: GuildMember; name: string; label: string; run: (job: () => Promise<unknown>) => unknown }) {
  const { held, takes, addable } = rolesToChange(ctx, member)
  const setRoles = (roles: string[], gone?: Role) => void run(() => ctx.setRoles(member, roles).then(() => { if (gone) offerRole(ctx.guild.id, member, gone) }))
  return (
    <ul className={`role-chips${addable.length || held.some(takes) ? ' changes' : ''}`} {...focusHome} aria-label={label}>
      {held.map((r) => (
        <li key={r.id} className="role-chip" data-row-action="">
          <i className="role-chip-dot" style={{ background: roleColor(r) ?? 'var(--text-faint)' }} aria-hidden="true" />
          <span dir="auto">{r.name}</span>
          {takes(r) && (
            <button type="button" disabled={ctx.sendingRoles(member)} onClick={() => setRoles(member.roles.filter((x) => x !== r.id), r)} aria-label={`Remove ${r.name} from ${name}`} title="Remove role">
              <Icon name="close" size={14} />
            </button>
          )}
        </li>
      ))}
      {addable.length > 0 && (
        <li role="none" className="role-chip-give">
          <span aria-hidden="true">+ Role</span>
          <select className="role-chip-add" aria-label={`Add a role to ${name}`} disabled={ctx.sendingRoles(member)} value="" onChange={(e) => e.target.value && setRoles([...member.roles, e.target.value])}>
            <option value="">+ Role</option>
            {addable.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </li>
      )}
    </ul>
  )
}

function MemberRow({ state, ctx, member }: { state: HubState; ctx: GuildCtx; member: GuildMember }) {
  const user = state.users.find((u) => u.id === member.user_id)
  const feedback = useFeedback()
  const [removing, setRemoving] = useState<{ current: () => boolean } | null>(null)
  const me = member.user_id === state.me.id
  const isOwner = ctx.guild.owner_id === member.user_id
  const presence = usePresence(member.user_id), status = presence?.status ?? (me ? 'online' : 'offline')
  const agents = user?.bot ? presence?.machines ?? [] : [], name = memberName(user, presence)
  const canRemove = !ctx.checking && !isOwner && (me || (ctx.canServer && ctx.reachable(member)))
  // The row is keyed by user id, but a confirmation belongs to the
  // membership, roles and authority at the time Remove was first pressed.
  const stillAllowed = () => {
    const live = store.data.state
    if (!live || ctx.resolving() || !ctx.current(member)) return false
    const guild = currentGuild(live)
    return guild.id === ctx.guild.id && guild.owner_id === ctx.guild.owner_id &&
      guild.owner_id !== member.user_id && (me || can(P.MANAGE_GUILD, null, guild.id))
  }
  const remove = () =>
    feedback.run(async () => {
      if (!removing?.current()) return
      const result = await api.removeMember(ctx.guild.id, member.user_id).catch(error => {
        if (removing.current()) throw error
        return null
      })
      if (!removing.current() || result?.removed !== member.user_id) return
      if (me) return startAnew()
      store.apply('GUILD_MEMBER_REMOVE', { guild_id: ctx.guild.id, user })
    })
  if (removing && (!canRemove || !removing.current())) setRemoving(null)
  const canCode = state.hub_owner !== false && !me && !user?.bot && !ctx.checking
  // What ends a membership is behind the row, as Discord's: never a red button in the open beside every name.
  const [menu, setMenu] = useState<SheetAt | null>(null)
  if (menu && !canRemove && !canCode) setMenu(null)
  const more = (at: SheetAt) => (canRemove || canCode) && setMenu(at)
  const press = usePress(more)
  // The owner sends anyone a code for their next device: who never had one is asked in the open, the rest is behind the
  // row (signed out everywhere, or the only phone is lost). Where they are still signed in, it takes those devices' place.
  const [sent, setWelcome] = useKept<SignInCode & { current: () => boolean } | null>(`sign-in code ${member.user_id}`, null), welcome = sent?.current() ? sent : null
  const [welcoming, setWelcoming] = useState(false)
  const [stillOn, setStillOn] = useState<number | null>(null)
  const canWelcome = canCode && Boolean(user?.pending)
  const currentCode = () => {
    const live = store.data.state
    return !!live && live.hub_owner !== false && !ctx.resolving() && !!ctx.current(member) && currentGuild(live).id === ctx.guild.id
  }
  // The same row can survive loss and restoration of owner access. Drop
  // its old receipt permanently, including one still awaiting a response.
  useLayoutEffect(() => { if (sent && !welcome) setWelcome(null) })
  if (stillOn && !canCode) setStillOn(null)
  const sendCode = (again = false) => {
    if (welcoming || !currentCode()) return
    // Someone who never had a device has used it once they have one.
    const isPending = () => !!store.data.state?.users.find(u => u.id === member.user_id)?.pending
    const first = isPending(), current = () => currentCode() && (!first || isPending())
    setWelcoming(true)
    setStillOn(null)
    void feedback.run(async () => {
      try {
        const reply = await api.welcome(member.user_id, again)
        if (current()) setWelcome({ ...reply, current })
      } catch (e) {
        if (!current()) return
        if (!again && e instanceof ApiError && e.reason === 'signed-in') return setStillOn(Number((e.body as { devices?: number }).devices) || 1)
        throw e
      }
    }).finally(() => setWelcoming(false))
  }
  const code = useRef<HTMLDivElement>(null)
  useSeenWhole(code, welcome?.code)
  const picture = <Avatar id={member.user_id} size="panel" version={user?.avatar} machine={onlyMachine(user, presence)} />
  const face = (
    <span className="member-avatar">
      {picture}
      <i className={`presence ${status}`} aria-label={status} />
    </span>
  )
  const label = <bdi>{member.nick ?? name}</bdi>, colour = { color: memberColor(ctx, member, user) }
  const says = user?.pending ? `${inSentence(user.username)} · Not yet on Vocorum` : agents.length > 1 ? agents.map((m) => machineName(m.machine)).join(', ') : user?.username
  const asked = <>
    {welcome && <CodeCard ref={code} current={welcome.current} code={welcome.code} expires={welcome.expires_at} ways={welcome.ways} to={name} onAnew={() => sendCode()} />}
    {stillOn !== null && <Confirm title={`New code for ${inSentence(name)}?`} line={`It signs out the ${stillOn === 1 ? 'device' : `${stillOn} devices`} they are signed in on.`} action="New code" icon="key" danger onClose={() => setStillOn(null)} onConfirm={() => sendCode(true)} />}
  </>
  const asksOut = removing && (
    <Confirm
      title={me ? `Leave ${inSentence(ctx.guild.name)}?` : `Remove ${inSentence(name)} from ${inSentence(ctx.guild.name)}?`}
      line={me ? 'You will need an invite to come back.' : 'They lose access to its channels.'}
      danger
      action={me ? 'Leave' : 'Remove'}
      icon={me ? 'signout' : 'close'}
      onClose={() => setRemoving(null)}
      onConfirm={remove}
    />
  )
  const chips = <RoleChips ctx={ctx} member={member} name={name} label={`Roles of ${name}`} run={feedback.run} />
  const roomy = useRoomy(), [open, setOpen] = usePageOpen(`member ${member.user_id}`), { held, addable } = rolesToChange(ctx, member)
  const called = <span className="settings-called" style={colour}>{label}{user?.bot && <BotTag />}</span>
  // One line each where there is no room for more: what he may do with them stands on the page behind it.
  if (!roomy) {
    const ids = idItems({ label: W.copyUserId, icon: 'copyId' as const, run: () => void copyText(member.user_id) })
    return (
      <>
        <Item lead={face} label={called} note={user?.pending ? 'Not yet on Vocorum' : undefined} value={isOwner ? 'Owner' : me ? 'You' : undefined} opens={() => setOpen(true)} />
        {!open && feedback.text?.ok === false && <Feedback text={feedback.text} />}
        {open && (
          <Behind title="Member" onBack={() => setOpen(false)}>
            <Thing picture={<span className="settings-profile-avatar">{picture}</span>} name={called}>{[says, isOwner && 'Owner'].filter(Boolean).join(' · ')}</Thing>
            {held.length + addable.length > 0 && <Group title="Roles">{chips}</Group>}
            {(canCode || ids.length > 0) && (
              <Group>
                {canCode && <Act icon="handset" disabled={welcoming} onPress={() => sendCode()}>{canWelcome ? 'Welcome' : 'New Sign-in Code'}</Act>}
                {ids.map((one) => <Act key={one.label} icon={one.icon!} onPress={one.run!}>{one.label}</Act>)}
              </Group>
            )}
            {asked}
            {canRemove && <Group><Act last icon={me ? 'signout' : 'close'} onPress={() => setRemoving({ current: stillAllowed })}>{me ? W.leaveServer : W.removeFromServer}</Act></Group>}
            {canRemove && asksOut}
            <Feedback text={feedback.text} />
          </Behind>
        )}
      </>
    )
  }
  return (
    <div className="settings-member">
      <div className="settings-member-main" {...((canRemove || canCode) && press)}>
        {face}
        <div className="settings-item-text">
          <div className="settings-label" style={colour}>
            {label}
            {isOwner && <span className="settings-tag">Owner</span>}
            {user?.bot && <BotTag />}
            {me && <span className="settings-tag">You</span>}
          </div>
          <div className="settings-item-note">{says}</div>
        </div>
        {canWelcome && !welcome && (
          <button className="button" disabled={welcoming} onClick={() => sendCode()}>
            Welcome
          </button>
        )}
        {(canRemove || canCode) && (
          <button className="icon-button" aria-haspopup="menu" aria-label={`More for ${name}`} title="More" onClick={(e) => more(below(e.currentTarget))}>
            <Icon name="more" />
          </button>
        )}
      </div>
      {menu && (
        <Sheet
          opening={menu}
          spec={{ at: menu, title: name, groups: [
            ...(canCode && !canWelcome ? [[{ label: 'New Sign-in Code', icon: 'handset' as const, run: () => sendCode() }]] : []),
            ...(canRemove ? [[{ label: me ? W.leaveServer : W.removeFromServer, icon: me ? 'signout' as const : 'close' as const, red: true, run: () => setRemoving({ current: stillAllowed }) }]] : []),
            idItems({ label: W.copyUserId, icon: 'copyId' as const, run: () => void copyText(member.user_id) }),
          ] }}
          onClose={() => setMenu(null)}
        />
      )}
      {asked}
      {asksOut}
      {chips}
      <Feedback text={feedback.text} />
    </div>
  )
}

export function MembersPage({ state, invite }: { state: HubState; invite?: InviteFirst }) {
  const ctx = useGuild(state)
  const user = (id: string) => state.users.find((u) => u.id === id)
  const sorted = [...ctx.members].sort((a, b) => Number(b.user_id === ctx.guild.owner_id) - Number(a.user_id === ctx.guild.owner_id) || nameOf(user(a.user_id)).localeCompare(nameOf(user(b.user_id))))
  // Discord's Search Members: by display name or username.
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const shown = found(sorted, query, (m) => { const u = user(m.user_id); return { names: [m.nick, u?.global_name, u?.username] } })
  const roomy = useRoomy(), row = (m: GuildMember) => <MemberRow key={m.user_id} state={state} ctx={ctx} member={m} />
  return (
    <Page title="Members">
      {mayInvite(state, ctx.guild.id, true) && <InvitePerson key={store.settingsViewer()} ctx={ctx} state={state} first={invite} />}
      <Group title={`Members · ${sorted.length}`}>
        <label className="settings-search settings-members-search">
          <Icon name="search" size={16} />
          <input dir="auto" type="search" value={query} placeholder="Search members" aria-label="Search members" onChange={(e) => setQuery(e.target.value)} />
        </label>
        {q && shown.length === 0 && <p className="settings-search-empty">No members match.</p>}
        {roomy ? <div className="settings-list">{shown.map(row)}</div> : shown.map(row)}
      </Group>
    </Page>
  )
}

// --- server-wide permissions: what @everyone can do

export function ServerPermissionsPage({ state }: { state: HubState }) {
  const ctx = useGuild(state)
  const feedback = useFeedback({ target: `role:${ctx.guild.id}:${ctx.guild.id}` })
  const everyone = ctx.everyone
  const extra = ctx.roles.filter((r) => r.id !== ctx.guild.id && bits(r.permissions) !== 0n)
  return (
    <Page title="Permissions">
      <Group note="Roles add to this, and channels can override both.">
        <Feedback text={feedback.text} />
      </Group>
      {everyone && (
        <PermissionSwitches
          value={bits(everyone.permissions)}
          everyone
          editable={ctx.canRoles && !ctx.checking && !ctx.sendingPermissions(everyone)}
          grantable={ctx.grantable}
          onChange={(next) => void feedback.run(() => ctx.editRole(everyone, { permissions: String(next) }))}
        />
      )}
      {extra.length > 0 && (
        <Group title="Roles that add permissions" note="Edit them under Roles.">
          <div className="settings-list">
            {extra.map((r) => {
              const names = PERMISSION_GROUPS.flatMap((g) => g.items).filter((p) => (bits(r.permissions) & p.bit) !== 0n && (bits(everyone?.permissions) & p.bit) === 0n)
              return (
                <div key={r.id} className="settings-list-row">
                  <i className="settings-role-dot" style={{ background: roleColor(r) ?? 'var(--text-faint)' }} aria-hidden="true" />
                  <div className="settings-item-text">
                    <div className="settings-label" dir="auto">{r.name}</div>
                    <div className="settings-item-note">{(bits(r.permissions) & P.ADMINISTRATOR) !== 0n ? 'Administrator: every permission' : names.map((p) => p.label).join(', ') || 'Nothing beyond @everyone'}</div>
                  </div>
                </div>
              )
            })}
          </div>
        </Group>
      )}
    </Page>
  )
}

// --- one channel's overrides (Discord's channel Permissions)

type Tri = 'allow' | 'neutral' | 'deny'
const TRI: Array<{ id: Tri; label: string; path: string }> = [
  { id: 'deny', label: 'Deny', path: 'M7 7l10 10M17 7 7 17' },
  { id: 'neutral', label: 'Inherit', path: 'M16 8 8 16' },
  { id: 'allow', label: 'Allow', path: 'm6.5 12.5 3.5 3.5 7.5-8' },
]

function TriState({ label, value: kept, disabled, pending: waits, onChange }: { label: string; value: Tri; disabled: boolean; pending: boolean; onChange: (v: Tri) => unknown }) {
  const { value, held: pending, choose } = useWish(kept, onChange, waits)
  // A group is one Tab stop. Keep focus while a write is acknowledged,
  // but block further changes until access has settled.
  const move = (e: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    if (disabled || pending || e.repeat) return
    const next = (i + step + TRI.length) % TRI.length
    e.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
    if (TRI[next]!.id !== value) choose(TRI[next]!.id)
  }
  return (
    <div className="settings-tri" role="radiogroup" aria-label={label}>
      {TRI.map((t, i) => (
        <button key={t.id} role="radio" aria-checked={value === t.id} aria-label={`${t.label} ${label}`} title={t.label} className={`settings-tri-${t.id}${value === t.id ? ' on' : ''}`}
          tabIndex={value === t.id ? 0 : -1} disabled={disabled} aria-disabled={pending || undefined}
          onKeyDown={(e) => move(e, i)} onClick={() => !pending && value !== t.id && choose(t.id)}>
          <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={t.path} />
          </svg>
        </button>
      ))}
    </div>
  )
}

type Subject = Pick<Overwrite, 'id' | 'type'>
const subjectKey = (t: Subject) => `${t.type}:${t.id}`
const sameOverrides = (left: Overwrite[], right: Overwrite[]) => left.length === right.length && left.every(a =>
  right.some(b => a.id === b.id && a.type === b.type && a.allow === b.allow && a.deny === b.deny))

// Mirror the hub's overwrite checks: channel permissions govern the bits,
// server membership and rank govern the people and roles they apply to.
function overrideScope(state: HubState, channel: Channel) {
  const guildId = channel.guild_id ?? state.guild.id
  const guild: Pick<Guild, 'id' | 'owner_id'> | undefined = state.guilds?.find(g => g.id === guildId) ?? (state.guild.id === guildId ? state.guild : undefined)
  const members = new Map(state.members?.[guildId]?.map(m => [m.user_id, m]))
  const positions = new Map(state.roles?.[guildId]?.map(r => [r.id, r.position]))
  const actor = members.get(state.me.id)
  const owner = guild?.owner_id === state.me.id
  const rank = (id: string) => positions.get(id)
  const top = Math.max(0, ...(actor?.roles ?? []).map(id => rank(id) ?? 0))
  const perms = permissionsIn(channel)
  const grant = (bit: bigint) => owner || (perms !== null && ((perms & P.ADMINISTRATOR) !== 0n || (perms & bit) === bit))
  const editable = Boolean(guild && (actor || owner) && grant(P.MANAGE_ROLES))
  const exists = (t: Subject) => t.type === 0 ? t.id === guildId || positions.has(t.id) : members.has(t.id)
  const reachable = (t: Subject) => {
    if (!editable || !exists(t)) return false
    if (owner) return true
    if (t.type === 0) return t.id === guildId || (rank(t.id) ?? Infinity) < top
    return t.id === state.me.id || (t.id !== guild?.owner_id && top > 0 && members.get(t.id)!.roles.every(id => (rank(id) ?? Infinity) < top))
  }
  return { editable, exists, reachable, grant }
}

export function ChannelPermissionsPage({ state, channel }: { state: HubState; channel: Channel }) {
  const guildId = channel.guild_id ?? state.guild.id
  const roles = state.roles?.[guildId] ?? []
  const members = state.members?.[guildId] ?? []
  const guildOwner = state.guilds?.find(g => g.id === guildId)?.owner_id
  const overwrites = channel.permission_overwrites ?? []
  const scope = overrideScope(state, channel)
  const resolving = useStore(d => d.pendingAccess?.has(guildId) || d.pendingAccess?.has('*'))
  const writes = `overwrites:${guildId}:${channel.id}`
  const busy = useSyncExternalStore(watchWriting, () => writing.has(writes))
  const editable = scope.editable && !busy && !resolving
  const feedback = useFeedback({ target: writes })
  const [selected, setSelected] = useState<string | null>(`0:${guildId}`)
  const presences = usePresences()
  const [review, setReview] = useState<{ revision: string; current: () => boolean } | null>(null)
  const selection = useRef(0)
  const panel = useRef<HTMLDivElement>(null)
  const choose = (value: string | null) => {
    selection.current++
    setReview(null)
    feedback.set(null)
    setSelected(value)
  }
  if (THREAD_TYPES.has(channel.type)) {
    const parent = store.channel(channel.parent_id ?? '')
    return (
      <Page title="Permissions">
        <ReadersRows id={channel.id} />
        <Group note={`Threads follow the permissions of ${parent ? inSentence(`#${parent.name}`) : 'their channel'}.`}>
          {parent && (
            <button className="button" onClick={() => sessionActions.channelSettings?.(parent.id, 'permissions')}>
              Open #{inSentence(parent.name)} permissions
            </button>
          )}
        </Group>
      </Page>
    )
  }
  const user = (id: string) => state.users.find((u) => u.id === id)
  const named = (id: string) => memberName(user(id), presences[id])
  const label = (o: { id: string; type: 0 | 1 }) => (o.type === 0 ? (o.id === guildId ? '@everyone' : (roles.find((r) => r.id === o.id)?.name ?? 'Deleted role')) : named(o.id))
  const targets: Subject[] = [{ id: guildId, type: 0 }, ...overwrites.filter(o => o.id !== guildId && scope.exists(o))]
  const target = targets.find(t => subjectKey(t) === selected)
  // Losing a subject must never redirect the next click to @everyone, or
  // silently reselect a replacement with the same id.
  if (selected && !target) setSelected(null)
  const ow = overwrites.find(o => subjectKey(o) === selected)
  const allow = bits(ow?.allow)
  const deny = bits(ow?.deny)
  const viewer = store.viewerGuard()
  const visible = () => viewer() && panel.current?.isConnected && !panel.current.closest('[inert], [aria-hidden="true"], [data-leaving]')
  const run = (work: () => Promise<void>) => {
    if (!editable || !visible()) return undefined
    setReview(null)
    return feedback.run(() => oneAtATime(writes, work))
  }
  const send = async (t: Subject, ask: () => ReturnType<typeof api.setOverwrite>) => {
    const live = store.data.state
    const access = store.data.viewerVersion
    const here = store.channel(channel.id)
    if (!live || !here || !visible() || !overrideScope(live, here).reachable(t)) return false
    const result = await ask()
    // The response contains the entire list, also for a page opened since. A newer channel or
    // membership snapshot supersedes it, including our own event echoed before the reply.
    const now = store.data.state
    if (!viewer() || !now || access !== store.data.viewerVersion || result.channel_id !== channel.id || store.channel(channel.id) !== here ||
        now.members?.[guildId] !== live.members?.[guildId] || now.roles?.[guildId] !== live.roles?.[guildId]) return false
    store.apply('CHANNEL_PERMISSIONS_UPDATE', result)
    return true
  }
  const write = (t: Subject, body: Omit<Overwrite, 'id'> | null) => send(t, () => api.setOverwrite(channel.id, t.id, body))
  const put = (t: Subject, a: bigint, d: bigint) => write(t, { type: t.type, allow: String(a), deny: String(d) })
  const set = (bit: bigint, v: Tri) => run(async () => {
    if (target && scope.grant(bit)) await put(target, v === 'allow' ? allow | bit : allow & ~bit, v === 'deny' ? deny | bit : deny & ~bit)
  })
  const everyoneOw = overwrites.find((o) => o.id === guildId)
  const privateNow = isPrivate(channel)
  // Private: you keep access and @everyone loses View channel, both in one request, for the audience
  // shown here. An older hub takes two: access for you first, and closing this page retires the second.
  const setPrivate = (on: boolean) =>
    run(async () => {
      if (state.features?.includes(PRIVATE_CHANNEL_FEATURE)) {
        const seen = channelAudience({ guildId, overwrites, roles, members, botId: state.bot?.id })
        await send({ id: guildId, type: 0 }, () => api.setPrivate(channel.id, { private: on, seen }))
        return
      }
      const ea = bits(everyoneOw?.allow)
      const ed = bits(everyoneOw?.deny)
      if (on) {
        const choice = selection.current
        const mine = overwrites.find((o) => o.id === state.me.id)
        const self: Overwrite = { id: state.me.id, type: 1, allow: String(bits(mine?.allow) | P.VIEW_CHANNEL), deny: String(bits(mine?.deny) & ~P.VIEW_CHANNEL) }
        const expected = [...overwrites.filter(o => o.id !== self.id), self]
        const sent = await put(self, bits(self.allow), bits(self.deny))
        if (!visible() || choice !== selection.current) return
        // Only the expected self grant may intervene. An unrelated change,
        // even to a different subject, requires reviewing the audience again.
        if (!sent && store.data.pendingAccess) {
          if (!sameOverrides(expected, store.channel(channel.id)?.permission_overwrites ?? [])) return
          await store.loadState()
        }
        const current = store.channel(channel.id)
        const live = store.data.state
        if (!visible() || !live || !current || choice !== selection.current || !sameOverrides(expected, current.permission_overwrites ?? [])) return
        const latest = overrideScope(live, current)
        if (!latest.editable || !latest.grant(P.VIEW_CHANNEL)) return
        // A refresh can replace every object even for our own echo. Compare
        // the actual audience rather than treating that as a new decision.
        const audience = (s: HubState) => JSON.stringify([
          s.members?.[guildId]?.map(m => [m.user_id, m.joined_at, m.roles]),
          s.roles?.[guildId]?.map(r => [r.id, r.position, r.permissions]),
        ])
        if (audience(live) !== audience(state)) throw new Error('Server access changed. Check the audience and try again.')
        await put({ id: guildId, type: 0 }, ea & ~P.VIEW_CHANNEL, ed | P.VIEW_CHANNEL)
      } else if (ea === 0n && (ed & ~P.VIEW_CHANNEL) === 0n) {
        await write({ id: guildId, type: 0 }, null)
      } else {
        await put({ id: guildId, type: 0 }, ea, ed & ~P.VIEW_CHANNEL)
      }
    })
  const missingRoles = roles.filter(r => scope.reachable({ id: r.id, type: 0 }) && !targets.some(t => t.id === r.id))
  // A server's owner may do everything in every channel: a permission of their own would change nothing.
  const missingMembers = members.filter(m => m.user_id !== guildOwner && scope.reachable({ id: m.user_id, type: 1 }) && !targets.some(t => t.id === m.user_id))
  const add = (value: string) => {
    const [type, id] = value.split(':') as ['0' | '1', string]
    const choice = selection.current
    run(async () => {
      await put({ id, type: type === '0' ? 0 : 1 }, 0n, 0n)
      if (visible() && choice === selection.current && store.channel(channel.id)?.permission_overwrites?.some(o => subjectKey(o) === value)) choose(value)
    })
  }
  const items = PERMISSION_GROUPS.map((g) => ({ ...g, items: g.items.filter((p) => p.channel) })).filter((g) => g.items.length)
  const category = state.channels.find(c => c.id === channel.parent_id && c.type === 4 && (c.guild_id ?? state.guild.id) === guildId)
  const source = category?.permission_overwrites
  const canSync = category && source && channel.permission_overwrites && [0, 2, 5, 15].includes(channel.type) &&
    scope.editable && overrideScope(state, category).editable
  const matches = source && sameOverrides(overwrites, source)
  if (review && (!canSync || resolving || !review.current())) setReview(null)
  const sync = (confirm: boolean) => {
    if (!canSync || matches || (confirm && !review?.current())) return
    const version = store.data.viewerVersion, choice = selection.current
    const current = () => viewer() && version === store.data.viewerVersion && choice === selection.current &&
      !store.data.pendingAccess?.has(guildId) && !store.data.pendingAccess?.has('*') &&
      store.channel(channel.id) === channel && store.channel(category.id) === category &&
      store.data.state?.members?.[guildId] === state.members?.[guildId] && store.data.state?.roles?.[guildId] === state.roles?.[guildId]
    if (!current()) return
    run(async () => {
      const refresh = () => {
        if (viewer() && version === store.data.viewerVersion) store.apply('ACCESS_CHANGED', { guild_id: guildId })
      }
      if (confirm && review) {
        // Even an uncertain write may change our own access. Re-read instead
        // of installing a whole permissions list or retrying the write.
        try { await api.syncCategory(channel.id, review.revision) } finally { refresh() }
      } else {
        try {
          const result = await api.reviewCategory(channel.id)
          if (!visible() || !current()) return
          if (result.channel_id !== channel.id || result.category_id !== category.id || !result.revision ||
              result.channel !== channel.name || result.category !== category.name ||
              !sameOverrides(overwrites, result.before) || !sameOverrides(source, result.source)) throw new Error('Permissions changed. Review again.')
          setReview({ revision: result.revision, current })
        } catch (e) {
          if (!visible() || !current()) return
          refresh()
          throw e
        }
      }
    })
  }
  const changes = () => {
    const value = (o: Overwrite | undefined, bit: bigint) => bits(o?.allow) & bit ? 'Allow' : bits(o?.deny) & bit ? 'Deny' : 'Inherit'
    const subjects = new Map([...overwrites, ...source!].map(o => [subjectKey(o), o]))
    return [...subjects].map(([key, subject]) => {
      const from = overwrites.find(o => subjectKey(o) === key), to = source!.find(o => subjectKey(o) === key)
      if (from && to && sameOverrides([from], [to])) return null
      const lines = items.flatMap(g => g.items).filter(p => value(from, p.bit) !== value(to, p.bit)).map(p =>
        `${p.label}: ${value(from, p.bit)} → ${value(to, p.bit)}`)
      return <Item key={key} label={`${!to ? 'Remove' : !from ? 'Add' : 'Change'} ${subject.type ? 'member' : 'role'}: ${label(subject)}`} note={lines.join(' · ') || 'No explicit permissions'} />
    })
  }
  return (
    <Page title="Permissions">
      <ReadersRows id={channel.id} />
      {/* One height, the same or not: each choice below decides that, and would go from under the next press. */}
      {canSync && <Group title="Category permissions">
        <Item line label={`${matches ? 'Same as' : 'Not the same as'} ${inSentence(category.name)}`} note="Future changes are separate.">
          {!matches && <button className="button" aria-label="Review permissions" disabled={!editable} onClick={() => sync(false)}>Review</button>}
        </Item>
        {!matches && review && review.current() && editable && <Confirm title={`Replace all overrides on ${inSentence(`#${channel.name}`)}?`} line="People may gain access to it and its history." action="Sync permissions" danger onClose={() => setReview(null)} onConfirm={() => sync(true)}><div className="settings-changes">{changes()}</div></Confirm>}
      </Group>}
      <Group>
        <Item label="Private Channel" note={channel.type === 4 ? 'This changes the category only. Sync individual channels from their Permissions page.' : 'Only roles and members you pick see it.'}>
          <Switch label="Private Channel" sure checked={privateNow} disabled={!scope.editable || !scope.grant(P.VIEW_CHANNEL)} saving={!editable} onChange={setPrivate} />
        </Item>
        {!scope.editable && <p className="settings-note">You need Manage Roles in this channel to change its permissions.</p>}
        <Feedback text={feedback.text} />
      </Group>
      <Group title="Advanced permissions" note="Inherit follows the server’s roles.">
        <div className="settings-overwrites" ref={panel}>
          <div className="settings-targets" role="listbox" aria-label="Roles and members">
            <div className="settings-targets-head">Roles and members</div>
            {targets.map((t) => (
              <button key={subjectKey(t)} role="option" aria-selected={t === target} className="settings-target" onClick={() => choose(subjectKey(t))}>
                {t.type === 0 ? <i className="settings-role-dot" style={{ background: roleColor(roles.find((r) => r.id === t.id)) ?? 'var(--text-faint)' }} aria-hidden="true" /> : <Avatar id={t.id} size="inline" version={user(t.id)?.avatar} machine={onlyMachine(user(t.id), presences[t.id])} />}
                <span dir="auto">{label(t)}</span>
              </button>
            ))}
            {scope.editable && (missingRoles.length > 0 || missingMembers.length > 0) && (
              <select className="settings-input settings-target-add" aria-disabled={!editable || undefined} aria-label="Add a role or member" value="" onChange={(e) => e.target.value && add(e.target.value)}>
                <option value="">Add a role or member…</option>
                {missingRoles.length > 0 && (
                  <optgroup label="Roles">
                    {missingRoles.map((r) => (
                      <option key={r.id} value={`0:${r.id}`}>
                        {r.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                {missingMembers.length > 0 && (
                  <optgroup label="Members">
                    {missingMembers.map((m) => (
                      <option key={m.user_id} value={`1:${m.user_id}`}>
                        {named(m.user_id)}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            )}
          </div>
          {!target ? <p className="settings-note">Choose a role or member.</p> : <div>
            <div className="settings-overwrite-head">
              <span className="settings-heading" dir="auto">{label(target)}</span>
              {scope.reachable(target) && target.id !== guildId && (
                <button className="button soft-danger" disabled={!scope.editable || !scope.grant(deny)} aria-disabled={!editable || undefined} onClick={() => run(async () => {
                  const was = { type: target.type, allow: String(allow), deny: String(deny) }
                  await write(target, null)
                  if (!store.channel(channel.id)?.permission_overwrites?.some((o) => o.id === target.id)) store.offerBack('Permissions removed', async () => { store.apply('CHANNEL_PERMISSIONS_UPDATE', await api.setOverwrite(channel.id, target.id, was)) }, 'The permissions are not back.')
                })}>
                  Remove
                </button>
              )}
            </div>
            {items.map((g) => (
              <div key={g.title} className="settings-bit-group">
                <div className="settings-subheading">{g.title}</div>
                {g.items.map((p) => (
                  <Item key={`${selected} ${p.label}`} label={p.label} note={p.note}>
                    <TriState label={p.label} value={(allow & p.bit) !== 0n ? 'allow' : (deny & p.bit) !== 0n ? 'deny' : 'neutral'} disabled={!scope.reachable(target) || !scope.grant(p.bit)} pending={!editable} onChange={(v) => set(p.bit, v)} />
                  </Item>
                ))}
              </div>
            ))}
          </div>}
        </div>
      </Group>
    </Page>
  )
}

// --- this person's other devices

// Under a code: what a device set up by hand needs (the same facts as the QR code), the whole pairing link to copy, and a name
// for the new device. It unfolds there, or on a phone has a page of its own. `said`: how the last code came out.
function AdvancedSetup({ code: { qr, app_link, places }, open, onOpen, name, setName, onRename, said }: { code: { qr: string; app_link: string | null; places: number }; open: boolean; onOpen: (open: boolean) => void; name: string; setName: (name: string) => void; onRename: () => Promise<boolean> | undefined; said: ReturnType<typeof useFeedback>['text'] }) {
  const id = useId(), roomy = useRoomy()
  const { copied, copy } = useCopyMark(), { on, failed, press } = usePressed()
  const url = new URL(qr), q = url.searchParams, link = app_link ?? qr
  const facts: Array<[string, string]> = [
    ['Hub address', `${q.get('h') ?? ''} (${url.hostname.replace(/^\[|\]$/g, '')})`],
    ['Port', q.get('p') ?? ''],
    ['Setup port', url.port],
    ['Certificate fingerprint', (q.get('fp') ?? '').toUpperCase().replace(/(..)(?!$)/g, '$1:')],
  ]
  const rows = <>
    {facts.map(([label, value]) => (
      <Item key={label} label={label} note={<code>{value}</code>} />
    ))}
    <Item label="Pairing link" note="For Advanced setup on the new device.">
      <button className="button" onClick={() => void copy(link)}>
        <Icon name="copy" size={16} />
        {copied === link ? 'Copied' : 'Copy'}
      </button>
    </Item>
  </>
  // The new code is on the page this one lies over.
  const use = async () => { if (await onRename() && !roomy) onOpen(false) }
  // One name would be on all of several.
  const naming = places === 1 && (
    <form className="settings-field" onSubmit={(e) => { e.preventDefault(); void press(use) }}>
      <label className="settings-label" htmlFor={id}>Device name</label>
      <div className="settings-item-note" id={`${id}-note`}>Empty: the new device names itself. A new name makes a new code.</div>
      <div className="settings-field-row">
        <input dir="auto" id={id} className="settings-input" value={name} maxLength={64} placeholder="Like Kitchen iPad" aria-describedby={`${id}-note`} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="button" disabled={!name.trim()} aria-disabled={on || undefined}><Waits on={on} failed={failed}>Use this name</Waits></button>
      </div>
    </form>
  )
  const theirs = <p className="settings-item-note">For someone else's device, invite them instead: Members, Invite.</p>
  if (roomy) return <Unfolds label="Advanced setup" open={open} onOpen={onOpen}><div className="settings-add-more">{rows}{naming}{theirs}</div></Unfolds>
  return <>
    <Item label="Advanced setup" opens={() => onOpen(true)} />
    {open && <Behind title="Advanced setup" onBack={() => onOpen(false)}>
      <div className="settings-add-more">
        <Group>{rows}</Group>
        {naming && <Group>{naming}</Group>}
        {theirs}
      </div>
      <Feedback text={said} />
    </Behind>}
  </>
}

// Add a device: a QR code and a short code the new device scans or types. It needs no name (the
// device names itself) and says when the code was used. In a browser it also hands this device's
// sign-in to the Vocorum app here.
// inline: the /add-device card in a conversation. It makes its code at once (with the name given),
// says while it waits and when the device is in; Cancel or Done closes it.
// The app for the computer this page is open on, before Open in app (Native app first); a Mac file
// for one chip only beside another, the one for every Mac first. Not signed yet: the one step each
// system asks for to open it.
export function thisSystem(userAgent = navigator.userAgent): 'windows' | 'darwin' | 'linux' | null {
  if (/iPhone|iPad|iPod|Android/.test(userAgent) || (/Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1)) return null
  return /Windows/.test(userAgent) ? 'windows' : /Macintosh/.test(userAgent) ? 'darwin' : /Linux|X11|CrOS/.test(userAgent) ? 'linux' : null
}
/** The app for this computer and the link that signs it in. */
function ThisComputerApp({ link, downloads, leads, children }: { link: string; downloads: AppDownload[]; /** It is what the page is for. */ leads?: boolean; children?: React.ReactNode }) {
  const system = thisSystem()
  const mine = filesFor(downloads, system, navigator.userAgent)
  const byHand = mine.some(isAppImage), opens = !mine.length || !mine.every(isAppImage)
  return (
    <>
      {mine.length > 0 && <div className="settings-add-app">
        <p>To use the app on this computer, download it, open it, then {opens ? 'press Open in app' : 'paste the link under Enter code'}.{system === 'darwin' ? `${mine.length > 1 ? ' Not sure which Mac? About This Mac says Chip for Apple Silicon, Processor for Intel.' : ''} If macOS says it cannot check the app: System Settings, Privacy and Security, Open Anyway.` : system === 'windows' ? ' If Windows says it protected your PC: More info, then Run anyway.' : ''}</p>
        <div className="settings-add-actions">
          {mine.map((i, n) => (
            <a key={i.file} className={`button${leads && n === 0 ? ' success' : ''}`} href={i.url ?? `/client/app/files/${encodeURIComponent(i.version ?? '')}/${encodeURIComponent(i.file)}`} download={i.url ? undefined : i.file} target={i.url ? '_blank' : undefined} rel={i.url ? 'noopener' : undefined}>
              {downloadLabel(i.platform, i.file)}
            </a>
          ))}
        </div>
        {byHand && opens && <p>With the AppImage, copy the link and paste it under Enter code in the app.</p>}
      </div>}
      <div className="settings-add-actions">
        {opens && <a className="button" href={link}>Open in app</a>}
        {byHand && <PressButton className="button" icon="copy" onPress={() => copyText(link, 'Link copied')}>{W.copyLink}</PressButton>}
        {children}
      </div>
    </>
  )
}

// The way from this computer alone to his other devices: the private network first, then his word that they may connect.
// `onOpen`: they can. Null while the hub has not said, and where it cannot be done from here.
const REACH_MS = 3000, GET_TAILSCALE = 'https://tailscale.com/download'
function LetDevicesIn({ onOpen, second, onNear }: { onOpen: () => void; /** The app for this computer stands over it. */ second: boolean; /** One press is left: that one is what the page is for. */ onNear: (near: boolean) => void }) {
  const [at, setAt] = useState<Reach | null>(null)
  const [pressed, setPressed] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const [asleep, setAsleep] = useState<string | null>(null)
  const opened = useRef(onOpen)
  opened.current = onOpen
  useEffect(() => {
    let active = true, timer = 0
    // The hub starts again on the way, so an answer that does not come is no failure.
    const ask = () => void api.reach().then((r) => {
      if (!active) return
      if (r.state === 'open') return opened.current()
      setAt(r)
    }, () => {}).finally(() => { if (active) timer = window.setTimeout(ask, REACH_MS) })
    ask()
    return () => { active = false; window.clearTimeout(timer) }
  }, [])
  const near = at?.tailscale?.is === 'on' && at.tailscale.phones.length > 0
  useEffect(() => { onNear(near) }, [near, onNear])
  if (!at || (native && !at.browser)) return <p className="settings-item-note">{ONLY_HERE}</p>
  const opening = pressed || at.state === 'opening'
  const open = (account?: string) => {
    setPressed(true)
    setRefused(null)
    api.openToDevices(account).then(setAt, (error) => setRefused(because('Your devices cannot connect yet.', error))).finally(() => setPressed(false))
  }
  const wrong = opening ? null : (refused ?? at.failed)
  const look = `button${second ? '' : ' success'}`, { tailscale } = at
  const again = at.again && <p className="settings-item-note">The Vocorum app on this computer signs in again afterwards.</p>
  const press = (look: string) => at.network && native ? (
    <a className={look} href={`${at.browser}/#/settings/add-device`} target="_blank" rel="noreferrer noopener">
      Open in Browser <Icon name="external" size={16} />
    </a>
  ) : (
    <button className={look} disabled={opening || !at.network} onClick={() => open()}>
      <Waits on={opening} failed={!!wrong}>Let my devices connect</Waits>
    </button>
  )
  // How the last try ended is so until the next one; a press that was refused is said once.
  const said = <>
    {!opening && !refused && at.failed && <p className="settings-feedback">{at.failed}</p>}
    <FormError>{refused}</FormError>
  </>
  if (!tailscale) return (
    <>
      <p>
        {at.network
          ? `Lets your own devices on ${at.network === 'wireguard' ? 'WireGuard' : 'Tailscale'} reach this hub. Each one still needs a code from you.`
          : second ? 'To use your phone too, install Tailscale on both and sign in with the same account.'
          : 'Install Tailscale here and on your other devices, and sign in with the same account.'}
      </p>
      {again}
      <div className="settings-add-actions">
        {at.network ? press(look) : <Outside to={GET_TAILSCALE} className={look}>Get Tailscale <Icon name="external" size={16} /></Outside>}
      </div>
      {said}
    </>
  )
  const on = tailscale.is === 'on', phone = tailscale.phones[0]
  // A page that opens by itself after a press may be held back by the browser: its link stands there then.
  const wake = () => (setAsleep(null), api.wakeTailscale()).then((now) => {
    setAt((was) => was && { ...was, tailscale: now })
    if (now.sign_in) openOutside(now.sign_in)
  }, (error) => { setAsleep(failureText(error, 'Tailscale was not turned on.')); return false })
  return (
    <>
      {second && <h4 className="reach-head">Your phone and other devices</h4>}
      <ol className="bring-steps reach-steps">
        <Step n={1} done={on}>
          {on ? <p>{tailscale.account ? <>Tailscale is on here, as <b>{inSentence(tailscale.account)}</b>.</> : 'Tailscale is on here.'}</p>
            : tailscale.is === 'missing' && !tailscale.own ? <><Outside to={GET_TAILSCALE} className={look}>Get Tailscale <Icon name="external" size={16} /></Outside><p>Free. It joins your own devices, wherever they are.</p></>
            : tailscale.sign_in ? <Outside to={tailscale.sign_in} className={look}>{tailscale.asks ? 'Approve in Tailscale' : 'Sign in to Tailscale'} <Icon name="external" size={16} /></Outside>
            : <PressButton className={look} onPress={wake}>{tailscale.is === 'off' ? 'Turn on Tailscale' : 'Sign in to Tailscale'}</PressButton>}
          {!on && tailscale.own && (tailscale.other ? <><p><b>{inSentence(tailscale.other)}</b> signed in there. Your devices are on another account.</p><button className="button" disabled={opening} onClick={() => open(tailscale.other)}><Waits on={opening} failed={!!wrong}>Use this account</Waits></button></> : <p>{tailscale.asks ? 'Your Tailscale asks you about each new device. This one is called vocorum.' : 'Free. It joins your own devices, wherever they are. Nothing to install here.'}</p>)}
          {!on && <FormError>{asleep ?? tailscale.why}</FormError>}
        </Step>
        <Step n={2} done={!!phone}>
          {phone ? <p><b>{inSentence(phone)}</b> is in Tailscale too.</p> : <>
            <p>Scan this with your phone to get Tailscale there{tailscale.account ? <>. Sign in as <b>{inSentence(tailscale.account)}</b>.</> : ', and sign in with the same account.'}</p>
            <QrCode bare text={GET_TAILSCALE} label="QR code for Tailscale" />
          </>}
        </Step>
        <Step n={3}>
          {press(near ? 'button success' : 'button')}
          <p>Then a code for your phone comes here.{tailscale.listed && <> The hub's name goes into a public list: {inSentence(tailscale.listed)}</>}</p>
          {again}
          {said}
        </Step>
      </ol>
    </>
  )
}

// A hub open on its own computer only: the app on this computer can reach it (its loopback link) and needs nothing else, so it
// stands first. No other device can yet: what that takes comes after it, and grows at the end as the hub answers.
function ThisComputerOnly({ link, downloads, onOpen }: { link: string | null; downloads: AppDownload[]; onOpen: () => void }) {
  const [near, setNear] = useState(false)
  return (
    <div className="settings-add-text">
      {link && <ThisComputerApp link={link} downloads={downloads} leads={!near} />}
      <LetDevicesIn onOpen={onOpen} second={link !== null} onNear={setNear} />
    </div>
  )
}

// The code is read by a camera, and what it opens is not there without it.
const NeedsTailscale = ({ account }: { account?: string | null }) => account ? <p className="settings-item-note">Your phone needs Tailscale first, signed in as <b>{inSentence(account)}</b>.</p> : null

export function AddDevice({ onAdded, onCode, inline, first, titled }: { onAdded?: () => void; /** A code stands here now, or none any more. */ onCode?: (there: boolean) => void; /** The head of its page says what it is. */ titled?: boolean; /** Settings was opened for this: it asks for its code at once, one time. */ first?: { current: boolean }; inline?: { name: string; onClose: () => void } }) {
  const [code, setCode] = useKept<Awaited<ReturnType<typeof api.pairDevice>> | null>('code', null)
  const [added, setAdded] = useKept<string | null>('code, who came in last', null)
  const [taken, setTaken] = useKept<MadeCode['taken']>('code, who came in', [])
  // Advanced setup, with a name for the device chosen here, and the one the code was made with.
  const roomy = useRoomy(), [more, setMore] = usePageOpen('advanced setup')
  const [name, setName] = useKept('code, a name', inline?.name ?? '')
  const [given, setGiven] = useKept('code, its name', '')
  // A code was made at least once: when none is shown now, it expired or was cancelled.
  const [made, setMade] = useKept('code, made', false)
  const [now, setNow] = useState(hubNow())
  const feedback = useFeedback()
  const [making, setMaking] = useState(false)
  const [dismissed, setDismissed] = useKept('code, ended', false)
  const start = (named = name.trim(), places = code?.places ?? 1) => {
    if (making) return
    // The one that stood here lets nobody in any more. One whose time ran out does not anyway.
    if (code) void orNotDone(api.endCode(code.id), 'The code before was not ended, so it still works.').catch((error: unknown) => { if (hubNow() < code.expires_at) store.failed(error) })
    setMaking(true)
    return feedback.run(async () => {
      setAdded(null)
      setDismissed(false)
      setTaken([])
      // One name would be on all of them.
      const own = places > 1 ? '' : named
      setCode(await api.pairDevice(own, places))
      setGiven(own)
      setMade(true)
      setNow(hubNow())
    }).finally(() => setMaking(false))
  }
  // No place is left, its time is over, or he ended it: those who came in are in.
  const over = (came: MadeCode['taken']) => {
    setCode(null)
    setTaken([])
    // A page goes with what it is about; a fold stays as he left it, for the next one.
    if (!roomy) setMore(false)
    if (!came.length) return
    setAdded(listed(came.map((d) => d.name || 'The new device')))
    onAdded?.()
  }
  // The countdown, and word from the hub once the code is used.
  useEffect(() => {
    if (!code || making) return
    let active = true, reading = false
    const tick = window.setInterval(() => {
      // One that no other device could use yet runs out while he installs what they need: the page stays.
      if (hubNow() >= code.expires_at) { active = false; over(taken); if (!code.qr) start() }
      else setNow(hubNow())
    }, 1000)
    const ask = window.setInterval(
      () => {
        if (!active || reading) return
        reading = true
        void api.madeCode(code.id).then((now) => {
          if (!active) return
          if (now.taken.length !== taken.length) setTaken(now.taken)
          if (now.open) return
          active = false
          over(now.taken)
        }, () => {}).finally(() => { reading = false })
      },
      2000,
    )
    return () => { active = false; window.clearInterval(tick); window.clearInterval(ask) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, making, onAdded, taken])
  const there = code !== null, told = useRef(false)
  useEffect(() => {
    if (told.current === there) return
    told.current = there
    onCode?.(there)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [there])
  // The card asks for its code as it appears.
  const asked = useRef(false)
  useEffect(() => {
    if (asked.current || !(inline || first?.current)) return
    asked.current = true
    if (first) first.current = false
    start(inline?.name)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const left = code ? Math.max(0, code.expires_at - now) : 0
  const shown = code ? `${code.code.slice(0, 3)} ${code.code.slice(3)}` : ''
  const advanced = code?.qr && <AdvancedSetup code={{ ...code, qr: code.qr }} open={more} onOpen={setMore} name={name} setName={setName} onRename={() => start()} said={feedback.text} />
  const cancel = inline && code && <button className="link-button settings-quiet" onClick={() => { void orNotDone(api.endCode(code.id), 'The code was not ended, so it still works.').catch(store.failed); inline.onClose() }}>Cancel</button>
  if (inline)
    return (
      <div className="add-device-card">
        <div className="add-device-card-head">
          <b>Add a device</b>
          <span role="status">{added ? `${added} was added.` : making ? <WaitLine>Making a code</WaitLine> : code && !code.qr ? '' : code ? <WaitLine>Waiting for the device</WaitLine> : feedback.text ? 'Could not make a code.' : made ? 'The code expired.' : <WaitLine>Making a code</WaitLine>}</span>
        </div>
      {code && !code.qr && <ThisComputerOnly link={native ? null : code.app_link} downloads={code.downloads ?? []} onOpen={() => start()} />}
      {code?.qr && (
        <div className="settings-add">
          <QrCode text={code.qr} label="Pairing QR code" />
          <div className="settings-add-text">
            <p className="settings-add-code">
              <code aria-label="Code">{shown}</code> · {clockLeft(left)} left
            </p>
            <p>Scan this with the new device, in the Vocorum app or with its camera.</p>
            <NeedsTailscale account={code.needs} />
            <p>
              No camera? Choose Enter code in its app. It works once.
              {code.hub && ` Hub: ${code.hub.short}.`}
            </p>
            {!native && code.app_link ? <ThisComputerApp link={code.app_link} downloads={code.downloads ?? []}>{cancel}</ThisComputerApp> : <div className="settings-add-actions">{cancel}</div>}
          </div>
        </div>
      )}
      {advanced}
        {!code && (added || made || feedback.text) && (
          <div className="settings-add-actions">
            {!added && (
              <button className="button success" disabled={making} onClick={() => start(name.trim())}>
                <Waits on={making} failed={!!feedback.text}>New code</Waits>
              </button>
            )}
            <button className="button" onClick={inline.onClose}>
              Done
            </button>
          </div>
        )}
        <Feedback text={feedback.text} />
      </div>
    )
  return (
    <Group
      title={titled ? undefined : 'Add a device'}
      note={code ? undefined : 'It is signed in as you.'}
      // One that no other device could use yet is made again by itself.
      made={code && (code.qr ?? true)}
    >
      {added && <p className="settings-added" role="status">{added} was added.</p>}
      {!added && !code && made && !making && !dismissed && <p className="settings-item-note" role="status">The code expired.</p>}
      {code && !code.qr && <ThisComputerOnly link={native ? null : code.app_link} downloads={code.downloads ?? []} onOpen={() => start()} />}
      {(!code || code.qr) && <OneOff of="device" to={given} scan="Scan it with the new device’s camera." way={code?.qr ? { link: code.qr, until: code.expires_at, places: code.places, taken } : null} until={`${clockLeft(left)} left`}
        code={<><TypedCode code={shown} label="Code" hub={code?.hub?.short} /><NeedsTailscale account={code?.needs} /></>} onMake={async (places) => start(undefined, places) ?? null} onEnd={async () => { const ended = await api.endCode(code!.id); setDismissed(true); over(ended.taken) }} />}
      {code?.qr && !native && code.app_link && <>
        <ThisComputerApp link={code.app_link} downloads={code.downloads ?? []} />
      </>}
      {advanced}
      <Feedback text={feedback.text} />
    </Group>
  )
}

/** A role where a row has room for one thing at its right: a press opens it, a hold its menu, and moving on from there takes it along. */
function RoleLine({ role, name = role.name, order, lead, note, onHold, onOpen }: { role: Role; name?: string; order: RowOrder; lead: React.ReactNode; note: string; onHold: (at: { x: number; y: number }) => void; onOpen: () => void }) {
  return <Item hears={useOrderRow(role.id, order, onHold)} lead={lead} label={name} note={note} opens={onOpen} />
}

// A role's row: its menu by a right click or a hold (usePress, the same as every row's).
function RoleRow({ onPress, children }: { onPress: (at: { x: number; y: number }) => void; children: React.ReactNode }) {
  const press = usePress(onPress)
  return <div className="settings-channel" {...press}>{children}</div>
}
