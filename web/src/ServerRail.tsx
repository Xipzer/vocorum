// Servers down the left, as Discord's: initials or a picture, a white mark for unread, red for mentions, in the
// order and the folders he gave them (src/server-order.ts), which he changes by dragging (rail-drag.ts).

import { Component, memo, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { isFolder, serversOf, type ServerFolder } from '../../src/server-order.ts'
import type { Guild, HubState } from './api.ts'
import { drawn } from './perf.ts'
import { guildPicture } from './Avatar.tsx'
import { useColumns } from './columns.ts'
import { CountBadge } from './CountBadge.tsx'
import { orNotDone } from './hub-away.ts'
import { ADD_SERVER } from './AddServer.tsx'
import { Icon } from './icons.tsx'
import { motionAt } from './motion.ts'
import { effective } from './notify.ts'
import { toggleFolder, useOpenFolders } from './open-folders.ts'
import { usePicture } from './picture.ts'
import { markOf, useRailDrag } from './rail-drag.ts'
import { putRight } from './scroller.ts'
import { hex } from './SettingsKit.tsx'
import { usePress } from './Sheet.tsx'
import { byId, callersIn, nameOfUser, sameShown, sameValues, store, useStore, useWithLasts } from './store.ts'
import { PHONE, useMediaQuery } from './viewport.ts'
import { useCallChannel } from './voice.ts'
import { E } from './emoji.tsx'
import { signsOf } from '../../src/signs.ts'
import { inSentence, sideBySide } from './direction.ts'
import { hubNow } from './hub-clock.ts'

export function initials(name: string) {
  const words = name.replace(/[^\p{L}\p{M}\p{N}&\s]/gu, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}&]/u.test(w))
  // Discord's rule: the first letter of each word, so one word gives one letter. A name with no letter is its first emoji.
  return words.length ? words.slice(0, 3).map((w) => signsOf(w)[0]).join('').toUpperCase() : signsOf(name.trim())[0] ?? '?'
}

/** A server as its picture, or its initials where it has none or it did not load. */
export function GuildMark({ guild, className }: { guild: Guild; className?: string }) {
  const [src, failed] = usePicture(guildPicture(guild)), letters = initials(guild.name)
  return <span dir="auto" className={`rail-guild${className ? ` ${className}` : ''}${src ? ' has-icon' : ''}`} data-long={(!src && signsOf(letters).length > 2) || undefined}>{src ? <img src={src} alt="" onError={failed} /> : <E>{letters}</E>}</span>
}

/** A server small, on a closed folder. */
function Mini({ guild }: { guild: Guild }) {
  const [src, failed] = usePicture(guildPicture(guild))
  return <span className="rail-mini" dir="auto">{src ? <img src={src} alt="" onError={failed} /> : <E>{signsOf(initials(guild.name)).slice(0, 2).join('')}</E>}</span>
}
const folderColour = (folder: ServerFolder) => ({ '--folder': folder.color === null ? undefined : hex(folder.color) }) as CSSProperties
/** Closed: its first four servers. Open: a folder in its colour. */
const FolderMark = ({ open, guilds }: { open: boolean; guilds: Guild[] }) => (
  <span className="rail-guild has-icon rail-folder-mark">{open ? <Icon name="folder" size={24} /> : guilds.slice(0, 4).map((g) => <Mini key={g.id} guild={g} />)}</span>
)

// A server or a folder in the rail: a tap opens it; a long press (a phone) or a right click asks for its menu.
function RailTile({ onPress, onPointerDown, ...rest }: React.ComponentProps<'button'> & { onPress: (el: HTMLElement, at: { x: number; y: number }) => void }) {
  const self = useRef<HTMLButtonElement>(null)
  const press = usePress((at) => self.current && onPress(self.current, at))
  return <button ref={self} data-rail-server="" {...rest} {...press} onPointerDown={(e) => { press.onPointerDown(e); onPointerDown?.(e) }} />
}

/** The picture of a server that has left, on its way out where it stood, under whatever lies over the rail. */
function shrinkAway(rail: HTMLElement, { el, top, left }: Stood, run: KeyframeAnimationOptions) {
  const gone = el.cloneNode(true) as HTMLElement
  gone.removeAttribute('data-server')
  gone.inert = true
  // Placed from what the rail's own places are counted from, which scrolls with it only where that is the rail itself.
  const scrolled = getComputedStyle(rail).position === 'static' ? 0 : rail.scrollTop
  Object.assign(gone.style, { position: 'absolute', top: `${top + scrolled}px`, left: `${left}px` })
  rail.append(gone)
  const over = () => gone.remove()
  gone.animate([{}, { transform: 'scale(0.5)', opacity: 0 }], { ...run, fill: 'forwards' }).finished.then(over, over)
}

type Stood = { el: HTMLElement; /** As he sees it, with the rail scrolled as it is. */ top: number; left: number; height: number; folder?: string }
/** Once the order has changed, here or on another device, or a folder has opened or closed, each server and folder
 *  glides from where it stood. The one he let go of comes down from his pointer instead (Ghost). A server that joins
 *  grows into its place, and one that leaves shrinks where it stood; `known` tells it from one a folder shows or hides. */
class Glide extends Component<{ order: string; known: string[]; rail: RefObject<HTMLElement | null>; but: string | undefined; children: ReactNode }> {
  private places() {
    const found = new Map<string, Stood>(), rail = this.props.rail.current, scrolled = rail?.scrollTop ?? 0
    for (const el of rail?.querySelectorAll<HTMLElement>('[data-server], [data-folder], [data-foot]') ?? []) {
      const folder = el.dataset['server'] ? el.closest<HTMLElement>('[data-folder]') : null
      found.set(el.dataset['server'] ?? el.dataset['folder'] ?? el.dataset['foot']!, { el, top: el.offsetTop + (folder?.offsetTop ?? 0) - scrolled, left: el.offsetLeft + (folder?.offsetLeft ?? 0), height: el.offsetHeight, folder: folder?.dataset['folder'] })
    }
    return found
  }
  override getSnapshotBeforeUpdate(was: Glide['props']) {
    return was.order === this.props.order ? null : this.places()
  }
  override componentDidUpdate(before: Glide['props'], _: unknown, was: Map<string, Stood> | null) {
    const rail = this.props.rail.current
    if (!was || !rail) return
    const { ms, ease } = motionAt(rail, '--move', '--ease-out')
    if (!ms) return
    putRight.get(rail)?.()
    const now = this.places(), run = { duration: ms, easing: ease }
    const spring = motionAt(rail, '--spring-in', '--spring'), fade = motionAt(rail, '--fast', '--ease-out')
    // Another hub's list, or the first one: nobody joined or left.
    const same = before.known.some((id) => this.props.known.includes(id))
    const joined = (id: string) => same && !before.known.includes(id) && this.props.known.includes(id)
    if (same) for (const [id, stood] of was) if (before.known.includes(id) && !this.props.known.includes(id)) shrinkAway(rail, stood, run)
    const by = (id: string) => (was.get(id)?.top ?? now.get(id)!.top) - now.get(id)!.top
    const sees = ({ top, height }: Stood) => top < rail.clientHeight && top + height > 0
    for (const [id, stands] of now) {
      const { el, height, folder } = stands, old = was.get(id), way = by(id) - (folder ? by(folder) : 0)
      // One he sees neither where it stood nor where it stands does not fly past those he sees.
      if (id === this.props.but || (old && !sees(old) && !sees(stands))) continue
      if (!old && joined(id)) {
        el.animate([{ transform: 'scale(0.5)' }, { transform: 'none' }], { duration: spring.ms, easing: spring.ease })
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: fade.ms, easing: fade.ease })
        continue
      }
      // Out of the folder that has just opened.
      if (!old && folder) el.animate([{ transform: 'translateY(-12px)', opacity: 0 }, { transform: 'none', opacity: 1 }], run)
      else if (Math.abs(way) >= 1) el.animate([{ transform: `translateY(${way}px)` }, { transform: 'none' }], run)
      const ground = old && old.height !== height && el.querySelector<HTMLElement>(':scope > .rail-ground')
      if (ground) ground.animate([{ height: `${old.height}px` }, { height: `${height}px` }], run)
    }
  }
  override render() { return this.props.children }
}

/** What is under his pointer; let go, it glides to its place, or into the closed folder it is in now. */
function Ghost({ id, into, self, spot, landing, rail, onLanded, children }: { id: string; into: string | undefined; self: RefObject<HTMLDivElement | null>; spot: RefObject<{ x: number; y: number }>; landing: boolean; rail: RefObject<HTMLElement | null>; onLanded: () => void; children: ReactNode }) {
  useLayoutEffect(() => { self.current!.style.transform = `translate(${spot.current.x}px, ${spot.current.y}px)` }, [])
  useLayoutEffect(() => {
    if (!landing) return
    const el = self.current!, box = rail.current, tile = box && markOf(box, id)
    if (box) putRight.get(box)?.()
    const to = (tile ?? (box && into ? markOf(box, into) : null))?.getBoundingClientRect()
    const { ms, ease } = motionAt(el, '--move', '--ease-out')
    if (!to || !ms) return onLanded()
    const end = tile ? { transform: `translate(${to.left}px, ${to.top}px)`, opacity: 1 } : { transform: `translate(${to.left + to.width / 4}px, ${to.top + to.height / 4}px) scale(0.5)`, opacity: 0 }
    const glide = el.animate([{}, end], { duration: ms, easing: ease, fill: 'forwards' })
    glide.finished.then(onLanded, () => {})
    return () => glide.cancel()
  }, [landing])
  return createPortal(<div ref={self} className="rail-ghost" aria-hidden>{children}</div>, document.body)
}

/** What the servers show for their chats: whether one of them is unread, and the mentions in each. Each message anywhere
 *  asks, so they are gone through only when something of that has moved, and of thousands only those that say something. */
type News = { unread: Record<string, true>; count: Record<string, number> }
const sameNews = (a: News, b: News) => a === b || (sameValues(a.unread, b.unread) && sameValues(a.count, b.count))
function useNews(clock: number): News {
  const last = useRef<{ of: HubState; mentions: Record<string, number>; marks: number; clock: number; news: News } | null>(null)
  return useWithLasts(({ state, mentions }) => {
    const { marks } = store, kept = last.current
    if (kept?.marks === marks && kept.mentions === mentions && kept.clock === clock && sameShown(kept.of, state)) return kept.news
    const news: News = { unread: {}, count: {} }
    for (const id of new Set([...store.unread, ...Object.keys(mentions)])) {
      const c = byId(state!.channels, id) ?? byId(state!.threads, id), server = c?.guild_id ?? state!.guild.id
      if (!c) continue
      if (mentions[id]) news.count[server] = (news.count[server] ?? 0) + mentions[id]!
      if (!news.unread[server] && store.unread.has(id) && !effective(state!, c).mutedUntil) news.unread[server] = true
    }
    last.current = { of: state!, mentions, marks, clock, news }
    return news
  }, sameNews)
}

type Pressed = (el: HTMLElement, at: { x: number; y: number }) => void
/** `open`: the server that shows as the open one, if any does. `clock`: another once a mute has run out. `onLift`: something is being moved, and its menu goes. */
export const ServerRail = memo(function ServerRail({ current, open, clock, onGuild, onPress, onFolder, onLift, onAdd, adds = ADD_SERVER, children }: {
  /** What the plus is for. */ adds?: string; current: string; open: string | null; clock: number; onGuild: (id: string) => void; onPress: (id: string, ...at: Parameters<Pressed>) => void; onFolder: (folder: ServerFolder, ...at: Parameters<Pressed>) => void; onLift: () => void; /** None: he may not make a server here. */ onAdd?: () => void; children: ReactNode
}) {
  drawn('server-rail')
  const columns = useColumns()
  const narrow = useMediaQuery(PHONE)
  const state = useStore((d) => d.state, sameShown)!
  const kept = useStore((d) => d.serverOrder)
  const heard = useNews(clock)
  const callId = useCallChannel()
  const call = callId && state.channels.find(c => c.id === callId)
  const callGuild = call && (call.guild_id ?? state.guild.id)
  const guilds = new Map(store.guilds().map((g) => [g.id, g])), admin = state.admin_guild_id === undefined ? undefined : guilds.get(state.admin_guild_id)
  // A hub that keeps no order sends its servers as they are.
  const items = kept ? store.serverItems() : [...guilds.keys()].filter((id) => id !== admin?.id)
  const openFolders = useOpenFolders()
  const folders = items.filter(isFolder)
  const inside = (folder: ServerFolder) => folder.servers.map((id) => guilds.get(id)!)
  const called = (folder: ServerFolder) => folder.name ?? sideBySide(inside(folder).map((g) => g.name), ', ')
  const rail = useRef<HTMLDivElement>(null)
  const { lift, said, ghost, spot, landed, held, ...drag } = useRailDrag(rail, {
    items, open: openFolders, on: kept !== null && serversOf(items).length > 1, onLift,
    name: (id) => { const folder = folders.find((f) => f.id === id); return folder ? (folder.name ? `the folder ${folder.name}` : `the folder of ${called(folder)}`) : guilds.get(id)?.name ?? '' },
    onStep: (step) => void orNotDone(store.moveServer(step), 'The server was not moved.').catch(store.failed),
  })
  const moved = (id: string) => ({
    'data-lifted': lift?.id === id ? lift.by : undefined,
    'data-drop': lift?.place?.of === id ? lift.place.side : undefined,
  })
  const movable = (id: string) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => drag.onPointerDown(id, e),
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => drag.onKeyDown(id, e),
    onBlur: () => drag.onBlur(id),
  })
  const news = (g: Guild) => ({ unread: g.id !== current && heard.unread[g.id] === true, count: heard.count[g.id] ?? 0, inVoice: g.id === callGuild })
  const marks = (count: number, inVoice: boolean) => (
    <>
      {inVoice && <span className="rail-speaker" aria-hidden><Icon name="speaker" size={14} /></span>}
      <CountBadge count={count} className="rail-badge" />
    </>
  )
  const tell = (name: string, count: number, muted: boolean, inVoice: boolean, callers: string[] = []) => `${name}${count ? `, ${count} mentions` : ''}${muted ? ', muted' : ''}${callers.length ? `, in a call: ${callers.join(', ')}` : ''}${inVoice ? ', in voice' : ''}`
  const server = (g: Guild) => {
    const { unread, count, inVoice } = news(g)
    const muted = (state.notifications?.settings[g.id]?.muted_until ?? 0) > hubNow()
    // The others: that he is in it himself is said as "in voice".
    const callers = callersIn(state, g.id).filter((id) => id !== state.me.id).map((id) => nameOfUser(id) ?? '').filter(Boolean)
    return (
      <RailTile
        key={g.id}
        onPress={(el, at) => { onPress(g.id, el, at); if (g !== admin) held(g.id) }}
        className={`rail-item${g.id === open ? ' active' : ''}${unread ? ' unread' : ''}${g === admin ? ' admin' : ''}`}
        onClick={() => onGuild(g.id)}
        title={g === admin ? `${inSentence(g.name)}: only you and your admin agent` : g.name}
        aria-label={tell(g.name, count, muted, inVoice, callers)}
        aria-description={unread ? 'Unread messages' : undefined}
        data-muted={muted || undefined}
        aria-current={g.id === open}
        {...(g === admin ? { 'data-foot': 'admin' } : { 'data-server': g.id, ...moved(g.id), ...movable(g.id) })}
      >
        <i className="rail-pip"><i /></i>
        <GuildMark guild={g} />
        {marks(count, inVoice)}
      </RailTile>
    )
  }
  // Closed, a folder says what its servers would: unread, their mentions together, a call, and that the open one is in it.
  const folder = (item: ServerFolder) => {
    const here = inside(item), isOpen = openFolders.includes(item.id), told = isOpen ? [] : here.map(news)
    const count = told.reduce((sum, n) => sum + n.count, 0), inVoice = told.some((n) => n.inVoice), name = called(item)
    return (
      <div key={item.id} className="rail-folder" data-folder={item.id} data-open={isOpen || undefined} style={folderColour(item)} {...moved(item.id)}>
        <i className="rail-ground" aria-hidden />
        <RailTile
          onPress={(el, at) => { onFolder(item, el, at); held(item.id) }}
          className={`rail-item${!isOpen && here.some((g) => g.id === open) ? ' active' : ''}${told.some((n) => n.unread) ? ' unread' : ''}`}
          onClick={() => toggleFolder(item.id, folders.map((f) => f.id))}
          title={name}
          aria-label={tell(item.name ? `${name}, folder` : `Folder: ${name}`, count, false, inVoice)}
          aria-description={told.some((n) => n.unread) ? 'Unread messages' : undefined}
          aria-expanded={isOpen}
          {...movable(item.id)}
        >
          <i className="rail-pip"><i /></i>
          <FolderMark open={isOpen} guilds={here} />
          {marks(count, inVoice)}
        </RailTile>
        {isOpen && here.map(server)}
      </div>
    )
  }
  const moving = lift?.by === 'pointer' ? folders.find((f) => f.id === lift.id) ?? guilds.get(lift.id) : undefined
  return (
    <>
      <div ref={rail} className="rail" role="navigation" aria-label="Servers" inert={!narrow && columns.rail.collapsed} data-dragging={lift ? '' : undefined} data-open={open ?? undefined}>
        {children}
        <Glide order={JSON.stringify([items, openFolders])} known={[...guilds.keys()]} rail={rail} but={lift?.id}>{items.map((item) => (isFolder(item) ? folder(item) : server(guilds.get(item)!)))}</Glide>
        {admin && <i className="rail-line" data-foot="line" aria-hidden />}
        {admin && server(admin)}
        {onAdd && (
          <button className="rail-item" data-foot="add" onClick={onAdd} title={adds} aria-label={adds} aria-haspopup={adds === ADD_SERVER ? 'dialog' : undefined}>
            <span className="rail-guild rail-add"><Icon name="plus" size={20} /></span>
          </button>
        )}
      </div>
      <p className="visually-hidden rail-said" aria-live="assertive">{said}</p>
      {moving && lift && (
        <Ghost key={lift.id} id={lift.id} into={folders.find((f) => f.servers.includes(lift.id))?.id} self={ghost} spot={spot} landing={Boolean(lift.landing)} rail={rail} onLanded={landed}>
          {'servers' in moving ? <div className="rail-folder" style={folderColour(moving)}><i className="rail-ground" /><FolderMark open={false} guilds={inside(moving)} /></div> : <GuildMark guild={moving} />}
        </Ghost>
      )}
    </>
  )
})
