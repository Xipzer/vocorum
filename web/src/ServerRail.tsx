// Servers down the left, as Discord's: initials or a picture, a white mark for unread, red for mentions, in the
// order he gave them (src/server-order.ts), which he changes by dragging (rail-drag.ts).

import { Component, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { Guild } from './api.ts'
import { guildPicture } from './Avatar.tsx'
import { PHONE, useMediaQuery } from './viewport.ts'
import { useColumns } from './columns.ts'
import { orNotDone } from './hub-away.ts'
import { Icon } from './icons.tsx'
import { CountBadge } from './CountBadge.tsx'
import { motionAt } from './motion.ts'
import { effective } from './notify.ts'
import { usePicture } from './picture.ts'
import { markOf, useRailDrag } from './rail-drag.ts'
import { usePress } from './Sheet.tsx'
import { snowflakeGt, store, useLasts, useStore } from './store.ts'
import { useCallChannel } from './voice.ts'

export function initials(name: string) {
  const words = name.replace(/[^\p{L}\p{N}&\s]/gu, ' ').split(/\s+/).filter(Boolean)
  // Discord's rule: the first letter of each word, so one word gives one letter.
  return (words.length ? words.slice(0, 3).map((w) => [...w][0]) : ['?']).join('').toUpperCase()
}

/** A server as its picture, or its initials where it has none or it did not load. */
export function GuildMark({ guild, className }: { guild: Guild; className?: string }) {
  const [src, failed] = usePicture(guildPicture(guild)), letters = initials(guild.name)
  return <span className={`rail-guild${className ? ` ${className}` : ''}${src ? ' has-icon' : ''}`} data-long={(!src && [...letters].length > 2) || undefined}>{src ? <img src={src} alt="" onError={failed} /> : letters}</span>
}

// A server in the rail: a tap opens it; a long press (a phone) or a right click asks for its menu.
function RailServer({ onPress, onPointerDown, ...rest }: React.ComponentProps<'button'> & { onPress: (el: HTMLElement, at: { x: number; y: number }) => void }) {
  const self = useRef<HTMLButtonElement>(null)
  const press = usePress((at) => self.current && onPress(self.current, at))
  return <button ref={self} data-rail-server="" {...rest} {...press} onPointerDown={(e) => { press.onPointerDown(e); onPointerDown?.(e) }} />
}

/** Once the order has changed, here or on another device, each server glides from where it stood. The one he let go
 *  of comes down from his pointer instead (Ghost). */
class Glide extends Component<{ order: string; rail: RefObject<HTMLElement | null>; but: string | undefined; children: ReactNode }> {
  private tops() {
    return new Map([...this.props.rail.current?.querySelectorAll<HTMLElement>('[data-server]') ?? []].map((el) => [el.dataset['server']!, { el, top: el.offsetTop }]))
  }
  override getSnapshotBeforeUpdate(was: Glide['props']) {
    return was.order === this.props.order ? null : this.tops()
  }
  override componentDidUpdate(_: unknown, __: unknown, was: ReturnType<Glide['tops']> | null) {
    const rail = this.props.rail.current
    if (!was || !rail) return
    const { ms, ease } = motionAt(rail, '--move', '--ease-out')
    if (ms) for (const [id, { el, top }] of this.tops()) {
      const by = (was.get(id)?.top ?? top) - top
      if (by && id !== this.props.but) el.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { duration: ms, easing: ease })
    }
  }
  override render() { return this.props.children }
}

/** The server under his pointer; let go, it glides to its place. */
function Ghost({ guild, self, spot, landing, rail, onLanded }: { guild: Guild; self: RefObject<HTMLDivElement | null>; spot: RefObject<{ x: number; y: number }>; landing: boolean; rail: RefObject<HTMLElement | null>; onLanded: () => void }) {
  useLayoutEffect(() => { self.current!.style.transform = `translate(${spot.current.x}px, ${spot.current.y}px)` }, [])
  useLayoutEffect(() => {
    if (!landing) return
    const el = self.current!, to = rail.current && markOf(rail.current, guild.id)?.getBoundingClientRect()
    const { ms, ease } = motionAt(el, '--move', '--ease-out')
    if (!to || !ms) return onLanded()
    const glide = el.animate([{}, { transform: `translate(${to.left}px, ${to.top}px)`, opacity: 1 }], { duration: ms, easing: ease, fill: 'forwards' })
    glide.finished.then(onLanded, () => {})
    return () => glide.cancel()
  }, [landing])
  return createPortal(<div ref={self} className="rail-ghost" aria-hidden><GuildMark guild={guild} /></div>, document.body)
}

/** `open`: the server that shows as the open one, if any does. `onLift`: one is being moved, and its menu goes. */
export function ServerRail({ current, open, onGuild, onPress, onLift, children }: {
  current: string; open: string | null; onGuild: (id: string) => void; onPress: (id: string, el: HTMLElement, at: { x: number; y: number }) => void; onLift: () => void; children: ReactNode
}) {
  const columns = useColumns()
  const narrow = useMediaQuery(PHONE)
  const state = useStore((d) => d.state)!
  const order = useStore((d) => d.serverOrder)
  const seen = useStore((d) => d.seen)
  const lasts = useLasts()
  const mentions = useStore((d) => d.mentions)
  const callId = useCallChannel()
  const call = callId && state.channels.find(c => c.id === callId)
  const callGuild = call && (call.guild_id ?? state.guild.id)
  const all = [...state.channels, ...state.threads]
  const guilds = store.guilds(), admin = guilds.find((g) => g.id === state.admin_guild_id), mine = guilds.filter((g) => g !== admin)
  const rail = useRef<HTMLDivElement>(null)
  const ids = mine.map((g) => g.id)
  const { lift, said, ghost, spot, landed, held, ...drag } = useRailDrag({
    rail, ids, name: (id) => mine.find((g) => g.id === id)?.name ?? '', on: order !== null && mine.length > 1, onLift,
    onStep: (step) => void orNotDone(store.moveServer(step), 'The server was not moved.').catch(store.failed),
  })
  const moving = lift && mine.find((g) => g.id === lift.id)
  const server = (g: Guild) => {
    const own = all.filter((c) => (c.guild_id ?? state.guild.id) === g.id)
    const unread = g.id !== current && own.some((c) => snowflakeGt(lasts[c.id], seen[c.id]) && !effective(state, c).mutedUntil)
    const count = own.reduce((sum, c) => sum + (mentions[c.id] ?? 0), 0)
    const muted = (state.notifications?.settings[g.id]?.muted_until ?? 0) > Date.now()
    const inVoice = g.id === callGuild
    const label = `${g.name}${count ? `, ${count} mentions` : ''}${muted ? ', muted' : ''}${inVoice ? ', in voice' : ''}`
    return (
      <RailServer
        key={g.id}
        onPress={(el, at) => { onPress(g.id, el, at); if (g !== admin) held(g.id) }}
        className={`rail-item${g.id === open ? ' active' : ''}${unread ? ' unread' : ''}${g === admin ? ' admin' : ''}`}
        onClick={() => onGuild(g.id)}
        title={g === admin ? `${g.name}: only you and your admin agent` : g.name}
        aria-label={label}
        data-muted={muted || undefined}
        aria-current={g.id === open}
        {...(g !== admin && {
          'data-server': g.id,
          'data-lifted': lift?.id === g.id ? lift.by : undefined,
          'data-drop': lift?.place?.of === g.id ? lift.place.side : undefined,
          onPointerDown: (e) => drag.onPointerDown(g.id, e),
          onKeyDown: (e) => drag.onKeyDown(g.id, e),
          onBlur: () => drag.onBlur(g.id),
        })}
      >
        <i className="rail-pip"><i /></i>
        <GuildMark guild={g} />
        {inVoice && <span className="rail-speaker" aria-hidden><Icon name="speaker" size={14} /></span>}
        <CountBadge count={count} className="rail-badge" />
      </RailServer>
    )
  }
  return (
    <>
      <div ref={rail} className="rail" role="navigation" aria-label="Servers" inert={!narrow && columns.rail.collapsed} data-dragging={lift ? '' : undefined}>
        {children}
        <Glide order={ids.join()} rail={rail} but={lift?.id}>{mine.map(server)}</Glide>
        {admin && <i className="rail-line" aria-hidden />}
        {admin && server(admin)}
      </div>
      <p className="visually-hidden rail-said" aria-live="assertive">{said}</p>
      {moving && lift.by === 'pointer' && <Ghost key={moving.id} guild={moving} self={ghost} spot={spot} landing={Boolean(lift.landing)} rail={rail} onLanded={landed} />}
    </>
  )
}
