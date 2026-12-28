// A user's picture from the hub (/client/avatars/:id), or a colour of their own with the app's sign when there is none.
// One source for every surface: the picture's version is the user's avatar hash as the hub's
// state has it now (a new one refetches), so a picture set once, here or brought over from
// Discord, shows the same in the member list, messages, the user panel, profiles, mentions and
// DMs. `version` is only for a user the state does not list. Without a hash (pictures set before
// the hub kept hashes) it still tries, and falls back to that on a 404; the hub saying the
// user changed (their picture arrived) asks again.

import { friendIn } from './friends/connect.ts'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { dmName, dmUser, givenBack, machineOf, onceHeld, sameShown, store, usePresence, userById, useStore, useTyping, writerMachine } from './store.ts'
import type { Channel, HubState, Presence, User } from './api.ts'
import { machineBotId } from './scope.ts'
import { LETTER_MS, usePicture } from './picture.ts'
import { keepOnly } from './message-cache.ts'
import { faceChanged, faceLost, keepFace, nameFaces, retryFaces, useFace } from './kept-faces.ts'
import { VocorumGlyph } from './icons.tsx'
import { ownColour } from '../../src/own-colour.ts'

/** Whoever has no picture: a colour of their own (own-colour.ts) with the app's sign on it, in white in every theme and place. */
export const PlainFace = ({ of, size }: { of: string; size: 'inline' | 'panel' }) =>
  <span className={`avatar ${size} plain`} style={{ background: ownColour(of) }} aria-hidden="true"><VocorumGlyph size="100%" round ink="#fff" /></span>

// Pictures the hub said are not there (404), or that would not load however often they were asked
// for, by user, so they are not asked for again. Cleared on reconnect (a request that
// failed while the hub restarted deserves another go), and for one user when the hub says that
// user changed.
const missing = new Map<string, Set<string>>()
const forbidden = new Set<string>()
const asked = new Map<string, number>()
const missingListeners = new Set<() => void>()
const tell = () => {
  for (const l of missingListeners) l()
}
export function forgetMissingImages() {
  retryFaces()
  const retry = new Set(missing.keys())
  for (const { id } of settling.values()) retry.add(id)
  for (const id of retry) asked.set(id, (asked.get(id) ?? 0) + 1)
  missing.clear()
  forbidden.clear()
  blips.clear()
  settling.clear()
  tell()
}
// An access refresh may restore a picture without changing its hash. Leave
// ordinary 404s alone so a permission change doesn't ask for every one again.
export function retryForbiddenPictures() {
  for (const id of forbidden) forgetPicture(id)
}
/** The hub says this user changed: a picture that was not there may be now. */
export function forgetPicture(id: string) {
  faceChanged(avatarSrc(id, null))
  // The image can arrive while a negative check is still in flight, even
  // at the same unversioned URL. Retire that check and its scheduled retry.
  let changed = missing.has(id)
  for (const src of missing.get(id) ?? []) blips.delete(src)
  for (const [src, check] of settling) if (check.id === id) {
    settling.delete(src)
    blips.delete(src)
    changed = true
  }
  if (!changed) return
  forbidden.delete(id)
  missing.delete(id)
  asked.set(id, (asked.get(id) ?? 0) + 1)
  tell()
}

// Missing or forbidden images wait for a fresh grant, update or reconnect.
// Anything else (the hub restarting under a deploy, a proxy's 502, a dropped request, a
// window waking from sleep) left none in its place everywhere that picture shows, the user
// panel and every message of his, until the app reconnected, which a short blip never makes it do.
// So a failure is asked about once: 401/403/404 wait for an update; anything else tries again a
// little later, every place at once, waiting longer each time. Both have an end. The check takes
// the answer's status and lets its body go: left unread, the request stayed open for as long as
// the page lived. And the tries are these four: a picture that still will not load after them is
// remembered as a 404 is, until the app reconnects or the hub says the user changed.
const AGAIN_MS = [2_000, 5_000, 15_000, 60_000]
const settling = new Map<string, { id: string }>()
const blips = new Map<string, number>()
async function settle(id: string, src: string) {
  if (settling.has(src)) return
  const check = { id }
  settling.set(src, check)
  let status = 0
  try {
    const answer = await fetch(src, { cache: 'no-store', credentials: 'same-origin' })
    status = answer.status
    void answer.body?.cancel().catch(() => {})
  } catch {}
  if (settling.get(src) !== check) return
  const n = blips.get(src) ?? 0
  const denied = status === 401 || status === 403
  if (denied || status === 404 || n >= AGAIN_MS.length) {
    if (denied) forbidden.add(id)
    settling.delete(src)
    missing.set(id, (missing.get(id) ?? new Set()).add(src))
    return tell()
  }
  blips.set(src, n + 1)
  window.setTimeout(() => {
    if (settling.get(src) !== check) return
    settling.delete(src)
    asked.set(id, (asked.get(id) ?? 0) + 1)
    tell()
  }, AGAIN_MS[n])
}
const useAsked = (id: string) =>
  useSyncExternalStore(
    (l) => (missingListeners.add(l), () => missingListeners.delete(l)),
    () => `${asked.get(id) ?? 0}:${missing.get(id)?.size ?? 0}`,
  )

// Pictures an edition has for a user itself (on this device only), used before the hub's.
const known = new Map<string, string>()
const knownListeners = new Set<() => void>()
export function setKnownPicture(id: string, src: string | null) {
  if ((known.get(id) ?? null) === src) return
  if (src) known.set(id, src)
  else known.delete(id)
  for (const l of knownListeners) l()
}
const useKnownPicture = (id: string) =>
  useSyncExternalStore(
    (l) => (knownListeners.add(l), () => knownListeners.delete(l)),
    () => known.get(id) ?? null,
  )

/** The hub's address of a user's picture at a version (the user's avatar hash). */
export const avatarSrc = (id: string, version: string | null | undefined) => `/client/avatars/${id}${version ? `?v=${version}` : ''}`

/** A machine's picture wherever it shows (its messages, the member list, a profile, a DM): its
 *  own icon, else the picture of its own Discord bot (machine_bots), else none. */
export function machinePicture(state: HubState | null | undefined, machine: string | null | undefined): string | null {
  if (!state || !machine) return null
  const icon = machineIcon(state.machine_icons, machine, 'avatar')
  if (icon) return icon
  const ownId = machineBotId(state, machine)
  const own = ownId ? userById(state.users, ownId) : undefined
  return own?.avatar ? avatarSrc(own.id, own.avatar) : null
}

/** A picture the hub names has this long before a colour stands in for it, which would say that there is none. */
const NAMED_MS = 3_000

/** `machine`: a bot's picture as that machine (machinePicture), where it has one. */
export function Avatar({ id, size, version, machine, immediate }: { id: string; name: string; size: 'inline' | 'panel'; version?: string | null; machine?: string | null; immediate?: boolean }) {
  const override = useStore((d) => machinePicture(d.state, machine))
  const mine = useKnownPicture(id)
  const listed = useStore((d) => (d.state ? userById(d.state.users, id)?.avatar : undefined))
  const again = useAsked(id)
  const src = override ?? mine ?? avatarSrc(id, listed !== undefined ? listed : version)
  const named = src !== avatarSrc(id, null)
  const [failed, setFailed] = useState<string | null>(null)
  const [picture, setPicture] = useState<string>()
  const kept = useFace(src)!, here = kept !== src
  const loaded = here || picture === src
  const [retry, setRetry] = useState(0)
  const [late, setLate] = useState(false)
  const away = useStore((d) => d.keptAt !== undefined)
  // Kept as it shows, and a newer version loaded behind the one that is drawn.
  const keep = () => { if (store.data.online && loaded) keepFace(src) }, back = useRef(keep)
  useEffect(() => {
    keep()
    // Back online: anything that didn't finish (a request cut by a hub restart) loads again.
    back.current = loaded ? keep : () => { setFailed(null); setRetry((n) => n + 1) }
  })
  useEffect(() => onceHeld((d) => d.online, () => back.current()), [])
  useEffect(() => {
    if (loaded) return setLate(false)
    const timer = window.setTimeout(() => setLate(true), named ? NAMED_MS : LETTER_MS)
    return () => window.clearTimeout(timer)
  }, [loaded, src, named])
  const standIn = () => <PlainFace of={machine ?? id} size={size} />
  if (here) return <img className={`avatar ${size}`} src={kept} alt="" decoding="sync" onError={() => faceLost(kept)} />
  // A computer or a friend known by name alone has no picture to ask the hub for.
  if (failed === `${src}#${again}` || missing.get(id)?.has(src) || (!override && !mine && !/^\d+$/.test(id))) return standIn()
  // Asked again (back online, or the hub said the user changed): past the browser's memory of it.
  const n = retry + (asked.get(id) ?? 0)
  const url = n > 1 || asked.has(id) ? `${src}${src.includes('?') ? '&' : '?'}r=${n}` : src
  // Someone the hub names no picture for has their colour from the first frame, not an empty circle until it says so.
  // So has everyone whose picture the device lacks, with no hub in reach or one that is slow to send it.
  const first = away || late || (!named && (immediate || listed === null))
  const pending = first && !loaded
  return <>
    {pending && standIn()}
    <img
      className={pending ? undefined : `avatar ${size}${loaded ? '' : ' loading'}`}
      hidden={pending}
      src={url}
      alt=""
      decoding="async"
      loading={!first && !immediate && size === 'inline' ? 'lazy' : 'eager'}
      onLoad={() => {
        settling.delete(src)
        blips.delete(src)
        setPicture(src)
      }}
      onError={() => {
        setFailed(`${src}#${again}`)
        void settle(id, src)
      }}
    />
  </>
}

type Pictured = { id: string; icon?: string | null }
export const guildPicture = (guild: Pictured | null | undefined) => (guild?.icon ? `/client/guild-icons/${guild.id}?v=${guild.icon}` : null)
/** A server's picture, or `children` where it has none or it did not load. */
export function GuildPicture({ guild, children }: { guild: Pictured | null | undefined; children: ReactNode }) {
  const [src, failed] = usePicture(guildPicture(guild))
  return src ? <img src={src} alt="" onError={failed} /> : children
}

// A machine's picture (its Discord bot avatar or server icon), matched case-insensitively.
export function machineIcon(icons: Record<string, { avatar: string | null; guild_icon: string | null }> | undefined, machine: string | null | undefined, kind: 'avatar' | 'guild_icon'): string | null {
  if (!icons || !machine) return null
  const key = Object.keys(icons).find((k) => k.toLowerCase() === machine.toLowerCase())
  const hash = key ? icons[key]![kind] : null
  return hash ? `/client/machine-icons/${encodeURIComponent(key!)}/${kind}?v=${hash}` : null
}

/** Who wrote a message, as a picture: a machine's bot by the machine whose channel it posted in, as the
 *  chat shows it and as shownAuthor names it (another machine's agent by its own), anyone else by their own. Every list of messages outside
 *  the chat (notifications, pins, unreads, search, forum posts) takes it from here. */
export function AuthorAvatar({ author, channel, name, size }: { author: Pick<User, 'id' | 'bot' | 'avatar' | 'writer'>; channel: Channel | null | undefined; name: string; size: 'inline' | 'panel' }) {
  const machine = useStore((d) => writerMachine(author, machineOf(d.state, channel)))
  return <Avatar id={author.id} name={name} size={size} version={author.avatar} machine={machine} />
}

// The picture for a direct message: the person's avatar, or the machine's bot picture.
// A direct message's status, one rule for its row in the list and its header: a machine's DM is its
// machine online or not, a person's is their presence.
/** Null for a friend with a Vocorum of their own: whether they are there is not known here. */
export function dmStatus(channel: Channel, user: User | undefined, machines: ReadonlyArray<{ name: string; online: boolean | null }>, presence: Presence | undefined) {
  if (channel.machine) return machines.find((m) => m.name.toLowerCase() === channel.machine!.toLowerCase())?.online === false ? 'offline' : 'online'
  if (friendIn(channel.id)) return null
  return user ? (presence?.status ?? 'offline') : 'offline'
}

/** The status on a picture. While that person or agent types it is Discord's: two and a half times as wide, in the
 *  status's colour, with three dots that breathe (21-members-presence.css). `label`: what a reader hears at rest,
 *  where nothing beside the picture says it. */
export function StatusDot({ status, typing = false, label }: { status: string; typing?: boolean; label?: string }) {
  // The picture's cut-out follows it until it is round again.
  const [wide, setWide] = useState(typing)
  if (typing && !wide) setWide(true)
  useEffect(() => {
    if (typing || !wide) return
    const id = window.setTimeout(() => setWide(false), 250)
    return () => window.clearTimeout(id)
  }, [typing, wide])
  const said = typing ? 'Typing' : label
  return <i className={`presence ${status}${typing ? ' typing' : ''}${wide ? ' wide' : ''}`} {...(said && { role: 'img', 'aria-label': said })}>{wide && <><b /><b /><b /></>}</i>
}

/** Whether they type in this chat now; drawn again when the last word of it has run out. */
export function useTypes(channelId: string | null | undefined, userId: string | undefined): boolean {
  const until = useTyping(userId ? channelId : null)?.[userId ?? '']
  const [, again] = useState(0)
  const live = until !== undefined && until > performance.now()
  useEffect(() => {
    if (!live) return
    const id = window.setTimeout(() => again(n => n + 1), Math.max(1, until - performance.now()))
    return () => window.clearTimeout(id)
  })
  return live
}

export function DmPresence({ channel }: { channel: Channel }) {
  const me = useStore((d) => d.state?.me.id ?? '')
  const user = dmUser(channel, me)
  const presence = usePresence(channel.machine ? null : user?.id)
  const machines = useStore((d) => d.machines)
  const typing = useTypes(channel.id, user?.id)
  useStore((d) => d.friends)
  const status = dmStatus(channel, user, machines, presence)
  return status && <StatusDot status={status} typing={typing} />
}

export function DmAvatar({ channel, size }: { channel: Channel; size: 'inline' | 'panel' }) {
  const state = useStore((d) => d.state)
  const me = state?.me.id ?? ''
  const user = dmUser(channel, me)
  const name = dmName(channel, me)
  if (channel.machine) return <Avatar id={user?.id ?? channel.id} name={name} size={size} machine={channel.machine} version={user?.avatar} />
  return <Avatar id={user?.id ?? channel.id} name={name} size={size} version={user?.avatar} />
}

/** Keeps on this device the pictures the hub's state names, and no others (kept-faces.ts). */
export function useNamedFaces() {
  // Used by the whole app: a message in another thread moves only a count in the state, and names no picture.
  const state = useStore((d) => (d.keptAt === undefined && !d.pendingAccess ? d.state : null), sameShown)
  const guilds = state ? store.guilds() : null
  useLayoutEffect(() => {
    if (!state || !guilds) return
    const machines = Object.entries(state.machine_icons ?? {}).flatMap(([name]) => (['avatar', 'guild_icon'] as const).map((kind) => machineIcon(state.machine_icons, name, kind)))
    nameFaces(`${state.bot.id}:${state.me.id}`, [
      ...state.users.map((u) => avatarSrc(u.id, u.avatar)), ...guilds.map(guildPicture), ...machines,
    ].filter((src) => src !== null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.users, state?.machine_icons, state?.bot.id, state?.me.id, guilds])
  // And the chats he may read, no others.
  useEffect(() => {
    if (state) keepOnly(`${state.bot.id}:${state.me.id}`, (id) => givenBack(store.channel(id)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.channels, state?.threads])
}
