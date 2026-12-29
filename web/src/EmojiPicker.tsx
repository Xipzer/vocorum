// The emoji picker: the server's own emoji, then every standard emoji, searchable, grouped
// like Discord's, with the ones you use most on top. The lists load when it first opens.
// It is a Sheet card, so placement, focus, Escape and the press outside are the menus' own.
// Only the rows near the view are drawn: each grid is as tall as all its rows, so the list
// scrolls and the rail jumps as if every emoji were there. A drawn cell gets its image a
// little later than itself, a few rows at a time: every emoji is an SVG document of its own.

import { createContext, memo, type KeyboardEvent, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { copyText } from './clipboard.tsx'
import { Outlines } from './Outlines.tsx'
import { emojiData } from './emoji-data.ts'
import { emojiCalled } from './emoji-suggest.ts'
import { found } from '../../src/finder.ts'
import { NotLoaded } from './NotLoaded.tsx'
import type { Guild } from './api.ts'
import { GuildMark } from './ServerRail.tsx'
import { Empty } from './Empty.tsx'
import { Icon } from './icons.tsx'
import { groupGlyph } from './emoji-groups.tsx'
import { CustomEmoji, customName, customParts, customTag, emojify, serverEmoji } from './emoji.tsx'
import { below, measured, Sheet, usePress, type SheetAt, type SheetSpec } from './Sheet.tsx'
import { store, useStore } from './store.ts'
import { isPhone } from './viewport.ts'
import { handling } from './perf.ts'
import { W } from './menu-words.ts'
import { haptic } from './haptics.ts'

type Item = [emoji: string, name: string]
type Group = { name: string; emoji: Item[] }
type Groups = Group[]
// One emoji stands for each standard group on the rail, in the order of emoji-data.ts.
const GROUP_MARK: Record<string, string> = { 'Smileys & Emotion': '😀', 'People & Body': '👋', 'Animals & Nature': '🐻', 'Food & Drink': '🍔', 'Travel & Places': '✈️', Activities: '⚽', Objects: '💡', Symbols: '❤️', Flags: '🏳️' }
let cache: Groups | null = null
let short: Record<string, string> = {}
const load = async () => {
  const data = await emojiData()
  short = data.short
  return (cache ??= data.groups)
}

// A grid row's height, read from the grid's own style as it is measured (48 on a computer, 41 on
// a phone, as Discord's: styles/32-emoji-picker.css). One picker is open at a time.
let ROW = 48
// Cells are drawn up to this many rows past the view.
const EDGE = 12
// Images come this many rows a frame.
const BATCH = 2
/** Rows of the whole list, counted from its first group's first row: from, and up to. */
type Rows = [from: number, to: number]

const RECENT_KEY = 'emoji:recent'
const FAVORITES_KEY = 'emoji:favorites'
const TONE_KEY = 'emoji:tone'
const TONES = [['', 'Default'], ['🏻', 'Light'], ['🏼', 'Medium-light'], ['🏽', 'Medium'], ['🏾', 'Medium-dark'], ['🏿', 'Dark']] as const
export const savedTone = () => {
  try {
    const tone = localStorage.getItem(TONE_KEY)
    return TONES.find(([value]) => value === tone)?.[0] ?? ''
  } catch { return '' }
}

// A single modifier goes on the person, before any joined profession or
// gender. Families and multi-person sequences don't take a single tone.
export function withTone([emoji, name]: Item, tone: string): Item {
  if (emoji === '👪' || /\u200d\p{EBase}/u.test(emoji)) return [emoji, name]
  return [emoji.replace(/^(\p{EBase})\uFE0F?/u, `$1${tone}`), name]
}
function savedEmoji(key: string): string[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(items)) return [...new Set(items.filter((e): e is string => typeof e === 'string' && e.length > 0))]
  } catch {
    // Invalid or inaccessible history must not prevent opening the picker.
  }
  return []
}
export const recentEmoji = () => savedEmoji(RECENT_KEY).slice(0, 24)
export function rememberEmoji(emoji: string) {
  const next = [emoji, ...recentEmoji().filter((e) => e !== emoji)].slice(0, 24)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // Saving recents is optional. The pick itself still goes into the draft.
  }
}

export function EmojiPicker({ anchor, guildId, onPick, onClose, multiple = false }: { anchor: DOMRect; guildId?: string; onPick: (emoji: string) => void; onClose: () => void; multiple?: boolean }) {
  // Below the button, right edges aligned; above it when there's no room. Inside the pane
  // that holds the button: opened from a reaction at the left of a row, it must not lie over
  // the channel list (unless the window is too narrow for anything else).
  const pane = useMemo(() => {
    const x = anchor.left + anchor.width / 2, y = anchor.top + anchor.height / 2
    return [...document.querySelectorAll('.chat')].findLast((el) => {
      const r = el.getBoundingClientRect()
      return r.left <= x && x <= r.right && r.top <= y && y <= r.bottom
    })
  }, [anchor])
  // What it was opened from, so that in a window drawn to another size it stays on it.
  const at = useMemo<SheetAt>(() => {
    const from = document.elementsFromPoint(anchor.left + anchor.width / 2, anchor.top + anchor.height / 2).find((el) => pane?.contains(el))?.closest('button, .message')
    const stood = from?.getBoundingClientRect()
    return {
      rect: anchor, align: 'end',
      get pane() { return pane?.getBoundingClientRect() },
      measure: measured(() => { if (!from?.isConnected || !stood) return null; const now = from.getBoundingClientRect(); return new DOMRect(anchor.x + now.right - stood.right, anchor.y + now.top - stood.top, anchor.width, anchor.height) }),
    }
  }, [anchor, pane])
  // A phone has Discord's iPhone picker: a bottom sheet (search, grid, categories along its foot)
  // moved by its handle and search, drawn up to full height or by typing in the search.
  const phone = isPhone()
  // One spec for as long as it is open: a new one while it slides away would be a new sheet.
  const picked = useRef(onPick)
  picked.current = onPick
  const spec = useMemo<SheetSpec>(() => ({ title: 'Pick an emoji', groups: [], popover: !phone, half: phone ? { shown: 0.62, from: '.emoji-head' } : undefined, cardClass: 'emoji-picker', at,
    card: (finish) => <Emoji guildId={guildId} onPick={(e, shift) => {
      // A reaction gives its own (Chat.tsx).
      if (!multiple) haptic('selection')
      if (multiple && shift && !phone) picked.current(e)
      else finish(() => picked.current(e))
    }} />,
  }), [phone, at, guildId, multiple])
  // In the pane, where the pane's own menus go: it takes the pane's surface colours.
  return createPortal(<Sheet spec={spec} onClose={onClose} />, phone ? document.body : (pane ?? document.body))
}

/** Discord's iPhone picker opened from the message box: in the keyboard's place, under the box
 *  (the + sheet's drawer, AttachSheet), the search, the emoji and the categories along its foot. */
export function EmojiDrawer({ guildId, onPick, onDelete, empty }: { guildId?: string; onPick: (emoji: string) => void; onDelete?: () => void; /** Nothing in the box to delete. */ empty?: boolean }) {
  return (
    <div className="emoji-picker emoji-drawer">
      <Emoji guildId={guildId} onPick={(e) => { haptic('selection'); onPick(e) }} onDelete={onDelete} empty={empty} />
    </div>
  )
}

type CellAction = { item: Item; at: SheetAt }
const CellActions = createContext<{ show: (action: CellAction) => void; favorite: (emoji: string, cell?: HTMLElement) => boolean }>({ show: () => {}, favorite: () => false })

type PickCell = (emoji: string, shift: boolean) => void
// Keep the image directly in the cell so the row loader can count it.
// Only a failed image needs initials; its button still has the full name.
function pickerGlyph(tag: string) {
  const custom = customParts(tag)
  if (!custom) return emojify(tag)
  const initials = <span className="picker-initials" title={`:${custom.name}:`} aria-hidden="true">{custom.name.slice(0, 2).toUpperCase()}</span>
  return <CustomEmoji {...custom} fallback={initials} />
}

const Cell = memo(function Cell({ item, lit, pick, hover }: { item: Item; lit: boolean; pick: PickCell; hover: (item: Item) => void }) {
  const { show, favorite } = useContext(CellActions)
  const press = usePress(at => show({ item, at }))
  const [ring, setRing] = useState(false)
  return (
    <button className="emoji-cell" {...press} data-ring={ring || undefined} onAnimationEnd={() => setRing(false)}
      onClick={e => e.altKey ? setRing(favorite(item[0], e.currentTarget)) : pick(item[0], e.shiftKey)} onMouseEnter={() => hover(item)} aria-label={item[1] || item[0]}>
      {lit && pickerGlyph(item[0])}
    </button>
  )
})

// One group's grid, as tall as all of its rows, with the cells of the rows drawn; those of the rows lit have their image.
const Grid = memo(function Grid({ emoji, cols, from, to, lit, unlit, pick, hover }: { emoji: Item[]; cols: number; from: number; to: number; lit: number; unlit: number; pick: PickCell; hover: (item: Item) => void }) {
  const rows = cols ? Math.ceil(emoji.length / cols) : 0
  return (
    <div className="emoji-grid" style={cols ? { height: rows * ROW, paddingTop: Math.min(from, rows) * ROW } : undefined}>
      {emoji.slice(from * cols, to * cols).map((item, i) => {
        const row = from + Math.floor(i / cols)
        return <Cell key={item[0]} item={item} lit={row >= lit && row < unlit} pick={pick} hover={hover} />
      })}
    </div>
  )
})

// The rail has room for a symbol, not a custom emoji's full :name: fallback.
// The button itself always carries the server name.
function ServerMark({ guild, icon, first }: { guild?: Pick<Guild, 'id' | 'name'>; icon: string | null; first?: string }) {
  const src = icon ?? (first && `/client/emojis/${first}`)
  const [failed, setFailed] = useState<string>()
  if (!src || failed === src) return guild ? <GuildMark guild={{ ...guild, icon: null }} className="emoji-rail-letters" /> : <Icon name="smile" size={22} />
  return <img key={src} className={icon ? 'emoji-rail-server' : 'emoji'} src={src} alt="" onError={() => setFailed(src)} />
}

function Emoji({ guildId, onPick, onDelete, empty }: { guildId?: string; onPick: PickCell; onDelete?: () => void; empty?: boolean }) {
  const [catalogue, setGroups] = useState<Groups | null>(cache)
  const [tone, setTone] = useState(savedTone)
  const [toneMenu, setToneMenu] = useState<SheetSpec | null>(null)
  const [lost, setLost] = useState(false)
  const read = () => { setLost(false); void load().then(setGroups, () => setLost(true)) }
  const groups = useMemo(() => !tone || !catalogue ? catalogue : catalogue.map(group =>
    group.name === 'People & Body' ? { ...group, emoji: group.emoji.map(item => withTone(item, tone)) } : group), [catalogue, tone])
  const [available, setAvailable] = useState<Awaited<ReturnType<typeof serverEmoji>>>([])
  const server = useMemo(() => available.map((e): Item => [customTag(e), e.name]), [available])
  const guild = useStore((d) => d.state?.guilds?.find((g) => g.id === guildId) ?? d.state?.guild)
  const serverName = guild?.name ?? 'This server'
  const guildIcon = guild && 'icon' in guild && guild.icon ? `/client/guild-icons/${guild.id}?v=${guild.icon}` : null
  useEffect(() => {
    void serverEmoji(guildId).then(setAvailable)
  }, [guildId])
  // The field shows each letter at once; the list follows it in a transition.
  const [q, setQ] = useState('')
  const [term, setTerm] = useState('')
  const asked = useRef('')
  const [hover, setHover] = useState<Item | null>(null)
  useEffect(() => {
    if (!catalogue) read()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const names = useMemo(() => new Map([...(catalogue ?? []).flatMap((g) => g.emoji), ...server]), [catalogue, server])
  const [used] = useState(recentEmoji)
  const [favorites, setFavorites] = useState(() => savedEmoji(FAVORITES_KEY))
  const [action, setAction] = useState<CellAction | null>(null)
  // Favorites stand above the rest: the cell clicked stays under the pointer as a row comes or goes there.
  const held = useRef<{ cell: HTMLElement; top: number }>(undefined)
  useLayoutEffect(() => {
    const at = held.current
    held.current = undefined
    if (at?.cell.isConnected) scroll.current!.scrollTop += at.cell.getBoundingClientRect().top - at.top
  }, [favorites])
  /** Puts it in Favorites, or takes it out; true when it went in. */
  const favorite = useCallback((emoji: string, cell?: HTMLElement) => {
    const before = savedEmoji(FAVORITES_KEY), others = before.filter(e => e !== emoji), added = others.length === before.length
    const next = added ? [emoji, ...others] : others
    try {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(next))
      held.current = cell && { cell, top: cell.getBoundingClientRect().top }
      setFavorites(next)
      return added
    } catch { store.fail('Could not save emoji favorites on this device.') }
    return false
  }, [])
  const cellActions = useMemo(() => ({ show: setAction, favorite }), [favorite])
  // Keep the target independent of recycled grid rows and the draft selection.
  const menu = useMemo<SheetSpec | null>(() => {
    if (!action) return null
    const { item: [emoji, name], at } = action
    return { title: name || emoji, at, badge: emojify(emoji), groups: [[
      { label: favorites.includes(emoji) ? W.removeFromFavorites : W.addToFavorites, icon: 'star', run: () => void favorite(emoji) },
      { label: 'Copy Emoji', icon: 'copy', run: () => void copyText(emoji) },
    ]] }
  }, [action, favorites, favorite])
  const all = useMemo<Array<Group & { mark: ReactNode }>>(() => {
    if (!groups) return []
    // Another server's emoji in the recent list can't be sent here: leave them out.
    const label = (e: string) => names.get(e) ?? names.get(e.replace(/\p{EMod}/gu, '')) ?? names.get(e.replace(/\p{EMod}/gu, '\uFE0F'))
    const recent = used.filter((e) => !customName(e) || names.has(e))
    return [
      { name: 'Frequently Used', emoji: recent.map((e): Item => [e, label(e) ?? '']), mark: <Icon name="clock" /> },
      { name: 'Favorites', emoji: favorites.filter(e => label(e)).map((e): Item => [e, label(e)!]), mark: <Icon name="star" /> },
      { name: serverName, emoji: server, mark: <ServerMark guild={guild} icon={guildIcon} first={available[0]?.id} /> },
      ...groups.map((g) => ({ ...g, mark: emojify(GROUP_MARK[g.name] ?? g.emoji[0]?.[0] ?? '') })),
    ].filter((g) => g.emoji.length)
  }, [groups, server, names, used, favorites, serverName, guild, guildIcon, available])
  // Every name, plain once, for the search: Discord's short ones too ("tada").
  const index = useMemo(() => [...server, ...(groups ?? []).flatMap((g) => g.emoji)].map((item) => ({ item, ...emojiCalled(item[1], short[item[0]], item[0]) })), [groups, server])
  const shown = useMemo<Groups>(() => (term && groups ? [{ name: 'Results', emoji: found(index, term, (one) => one).map(({ item }) => item) }] : all), [term, groups, index, all])

  const none = Boolean(term) && shown[0]?.emoji.length === 0

  const scroll = useRef<HTMLDivElement>(null)
  const rail = useRef<HTMLElement>(null)
  // Columns across and rows in view, read from the list once it is laid out.
  const [size, setSize] = useState({ cols: 0, rows: 0 })
  const measure = () => {
    const el = scroll.current
    const grid = el?.querySelector('.emoji-grid')
    if (!el || !grid) return
    const style = getComputedStyle(grid)
    const cols = style.gridTemplateColumns.split(' ').length
    ROW = parseFloat(style.gridAutoRows) || 48
    const rows = Math.ceil(el.clientHeight / ROW)
    setSize((s) => (s.cols === cols && s.rows === rows ? s : { cols, rows }))
  }
  // Each group's first row among all the rows, and the count of them after the last group.
  const first = useMemo(() => {
    const out = [0]
    for (const g of shown) out.push(out.at(-1)! + (size.cols ? Math.ceil(g.emoji.length / size.cols) : 0))
    return out
  }, [shown, size.cols])
  // The rows drawn and, among them, the rows whose images are in, as last worked out from
  // where the list is scrolled; null with the list at its top, where the rows in view are
  // known before anything is laid out.
  const [drawn, setDrawn] = useState<{ rows: Rows; lit: Rows } | null>(null)
  const rows: Rows = drawn?.rows ?? [0, size.rows]
  const lit: Rows = drawn ? [Math.max(drawn.lit[0], rows[0]), Math.min(drawn.lit[1], rows[1])] : [0, 0]
  // The part of some rows that falls in a group, counted from the group's first row.
  const span = (g: number, [from, to]: Rows): Rows => {
    const count = first[g + 1]! - first[g]!
    return [Math.min(count, Math.max(0, from - first[g]!)), Math.min(count, Math.max(0, to - first[g]!))]
  }
  // The rows within `margin` of the view. Every grid has its full height, so its place is the laid out one.
  const near = (margin: number): Rows => {
    const el = scroll.current!
    const from = el.scrollTop - margin, to = el.scrollTop + el.clientHeight + margin
    let a = Infinity, b = 0
    el.querySelectorAll<HTMLElement>('.emoji-grid').forEach((grid, g) => {
      if (g + 1 >= first.length) return
      const count = first[g + 1]! - first[g]!
      const top = Math.max(0, Math.floor((from - grid.offsetTop) / ROW)), end = Math.min(count, Math.ceil((to - grid.offsetTop) / ROW))
      if (top >= end) return
      a = Math.min(a, first[g]! + top)
      b = Math.max(b, first[g]! + end)
    })
    return a < b ? [a, b] : [0, 0]
  }
  // Each frame draws the cells in view, all of them, and two more rows on each side: a cell
  // is cheap. Its image is not, and a view of them arriving at once holds a slow phone for
  // half a second. So images come two rows a frame, the view first; a slow phone's frames are
  // longer, and it asks for them no faster than it can show them. Past the view they come
  // only while hardly any are still loading, a batch each time the browser has nothing else
  // to do. Images already in memory need none of this: they are there in the frame that asks.
  const frame = useRef(0)
  const idle = useRef(0)
  const free = useRef(false)
  const heading = useRef(1)
  const last = useRef(0)
  // A search on its way: the rows wait for its results.
  const [pending, start] = useTransition()
  const busy = useRef(false)
  const step = () => {
    frame.current = 0
    const el = scroll.current
    if (busy.current || !size.cols || !el) return
    const moved = el.scrollTop - last.current
    last.current = el.scrollTop
    if (moved) heading.current = Math.sign(moved)
    // Flung: these rows cross the view within two frames. Nothing of them would be seen.
    if (Math.abs(moved) > el.clientHeight / 2) {
      later()
      return
    }
    const [va, vb] = near(0), [ka, kb] = near(EDGE * ROW)
    let [a, b] = rows
    if (b <= va || a >= vb) a = b = va
    a = Math.max(ka, Math.min(a, va) - 2)
    b = Math.min(kb, Math.max(b, vb) + 2)
    let now = { rows, lit }
    for (let round = 0, batch = BATCH; ; round++, batch *= 2) {
      // Images still loading: in all the rows lit, and in those of them in view.
      let coming = 0, inView = 0
      el.querySelectorAll('.emoji-grid').forEach((grid, g) => {
        const from = first[g]! + span(g, now.rows)[0]
        for (let i = 0; i < grid.children.length; i++) {
          const img = grid.children[i]!.firstElementChild
          if (!(img instanceof HTMLImageElement) || img.complete) continue
          coming++
          const row = from + Math.floor(i / size.cols)
          if (row >= va && row < vb) inView++
        }
      })
      // The rows just lit came from memory: more of them now, up to a view's worth a frame.
      if (round && coming) free.current = false
      if (round && (coming || now.lit[1] - now.lit[0] - (lit[1] - lit[0]) >= size.rows)) break
      let [la, lb] = [Math.max(now.lit[0], a), Math.min(now.lit[1], b)]
      // Scrolled on from rows whose images are still loading: those are let go, and the view's come first.
      if (coming - inView > 3 * size.cols) [la, lb] = [Math.max(la, va), Math.min(lb, vb)]
      if (lb <= la || lb <= va || la >= vb) la = lb = heading.current < 0 ? vb : va
      let left = batch
      const up = (to: number) => {
        const n = Math.min(left, Math.max(0, la - to))
        la -= n
        left -= n
      }
      const down = (to: number) => {
        const n = Math.min(left, Math.max(0, to - lb))
        lb += n
        left -= n
      }
      if (heading.current < 0) {
        up(va)
        down(vb)
      } else {
        down(vb)
        up(va)
      }
      // Past the view, ahead of the scroll first.
      if (coming > size.cols || !free.current) left = 0
      if (heading.current < 0) {
        up(a)
        down(b)
      } else {
        down(b)
        up(a)
      }
      const more = la !== now.lit[0] || lb !== now.lit[1]
      if (!more && a === now.rows[0] && b === now.rows[1]) break
      const next = { rows: [a, b] as Rows, lit: [la, lb] as Rows }
      flushSync(() => setDrawn(next))
      now = next
      if (!more) break
    }
    // Rows drawn past the view still without their images: their turn comes when nothing else is waiting.
    if (idle.current || free.current || (now.lit[0] <= a && now.lit[1] >= b)) return
    const ready = () => {
      idle.current = 0
      free.current = true
      later()
    }
    idle.current = 'requestIdleCallback' in window ? requestIdleCallback(ready, { timeout: 2000 }) : setTimeout(ready, 100)
  }
  const later = () => {
    frame.current ||= requestAnimationFrame(() => live.current.step())
  }
  const live = useRef({ measure, step })
  useLayoutEffect(() => {
    live.current = { measure, step }
  })
  useLayoutEffect(measure, [shown])
  useEffect(() => {
    const el = scroll.current!
    const observer = new ResizeObserver(() => {
      live.current.measure()
      later()
    })
    observer.observe(el)
    // An image's load does not bubble: heard on its way down.
    el.addEventListener('load', later, true)
    el.addEventListener('error', later, true)
    return () => {
      observer.disconnect()
      el.removeEventListener('load', later, true)
      el.removeEventListener('error', later, true)
      cancelAnimationFrame(frame.current)
      if ('cancelIdleCallback' in window) cancelIdleCallback(idle.current)
      else clearTimeout(idle.current)
      frame.current = idle.current = 0
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // After every change to the rows, the next frame draws what is still missing; so does an image that arrives.
  useEffect(() => {
    if (pending) return
    busy.current = false
    later()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, drawn, size, shown])
  const search = (value: string) => {
    setQ(value)
    const next = value.trim().toLowerCase()
    if (next === asked.current) return
    asked.current = next
    busy.current = true
    start(() => {
      setTerm(next)
      setDrawn(null)
    })
  }
  // New results, or the groups back, start at the top.
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = last.current = 0
  }, [term])

  // The rail follows the scroll: the current group is the last one whose heading has reached the top.
  const [current, setCurrent] = useState(0)
  const [jump, setJump] = useState<number | null>(null)
  // Where a rail click left the list: a group too near the end to reach the top keeps its marker.
  const jumped = useRef<number | null>(null)
  const spy = () => {
    const el = scroll.current
    if (!el || term || (jumped.current !== null && Math.abs(el.scrollTop - jumped.current) < 1)) return
    jumped.current = null
    const sections = [...el.querySelectorAll('section')]
    const at = el.scrollTop + 1
    setCurrent(Math.max(0, sections.findLastIndex((s) => s.offsetTop <= at)))
  }
  // A jump draws the rows it lands on in the same frame: no blank list in between.
  useLayoutEffect(() => {
    if (jump === null || term) return
    const section = scroll.current?.querySelectorAll('section')[jump]
    if (section) {
      scroll.current!.scrollTop = section.offsetTop
      jumped.current = last.current = scroll.current!.scrollTop
      if (size.cols) setDrawn({ rows: near(0), lit })
    }
    setCurrent(jump)
    setJump(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, term])
  useEffect(() => {
    const r = rail.current
    const item = r?.children[current] as HTMLElement | undefined
    if (!r || !item) return
    // Along the foot of a phone's sheet the rail runs across.
    if (r.scrollWidth > r.clientWidth) {
      if (item.offsetLeft < r.scrollLeft) r.scrollLeft = item.offsetLeft - 8
      else if (item.offsetLeft + item.offsetWidth > r.scrollLeft + r.clientWidth) r.scrollLeft = item.offsetLeft + item.offsetWidth + 8 - r.clientWidth
      return
    }
    if (item.offsetTop < r.scrollTop) r.scrollTop = item.offsetTop - 8
    else if (item.offsetTop + item.offsetHeight > r.scrollTop + r.clientHeight) r.scrollTop = item.offsetTop + item.offsetHeight + 8 - r.clientHeight
  }, [current])

  // A cell's group and its place in it.
  const where = (el: EventTarget): [number, number] | null => {
    if (!(el instanceof HTMLElement) || !el.classList.contains('emoji-cell') || !el.parentElement) return null
    const g = [...scroll.current!.querySelectorAll('.emoji-grid')].indexOf(el.parentElement)
    return shown[g] ? [g, span(g, rows)[0] * size.cols + [...el.parentElement.children].indexOf(el)] : null
  }
  // The rows to draw so a cell has its own row and the ones before and after it: Tab and the
  // arrows reach every emoji, in groups not drawn yet too.
  const around = (g: number, i: number): Rows | null => {
    const row = first[g]! + Math.floor(i / size.cols)
    const next: Rows = [Math.min(rows[0], Math.max(0, row - 1)), Math.max(rows[1], Math.min(first.at(-1)!, row + 2))]
    return next[0] === rows[0] && next[1] === rows[1] ? null : next
  }
  // The arrows move between cells, across groups, whether or not the cell they go to is drawn yet.
  const arrow = (e: KeyboardEvent) => {
    const at = where(e.target)
    if (!at || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const [g, i] = at, { cols } = size
    const count = (k: number) => shown[k]?.emoji.length ?? 0
    let to: [number, number]
    if (e.key === 'ArrowRight') to = i + 1 < count(g) ? [g, i + 1] : [g + 1, 0]
    else if (e.key === 'ArrowLeft') to = i ? [g, i - 1] : [g - 1, count(g - 1) - 1]
    else if (e.key === 'ArrowDown') to = i + cols < count(g) ? [g, i + cols] : Math.floor(i / cols) < Math.floor((count(g) - 1) / cols) ? [g, count(g) - 1] : [g + 1, Math.min(i % cols, count(g + 1) - 1)]
    else if (e.key === 'ArrowUp') to = i >= cols ? [g, i - cols] : [g - 1, Math.min(Math.floor((count(g - 1) - 1) / cols) * cols + (i % cols), count(g - 1) - 1)]
    else return
    e.preventDefault()
    if (!shown[to[0]] || to[1] < 0) return
    const next = around(...to)
    if (next) flushSync(() => setDrawn({ rows: next, lit }))
    const from = Math.max(0, (next ?? rows)[0] - first[to[0]]!)
    ;(scroll.current!.querySelectorAll('.emoji-grid')[to[0]]?.children[to[1] - from * cols] as HTMLElement | undefined)?.focus()
  }
  const picked = useRef(onPick)
  picked.current = onPick
  const pick = useRef<PickCell>((e, shift) => {
    rememberEmoji(e)
    picked.current(e, shift)
  }).current
  // From the search: Enter takes the first of what is found, an arrow down goes to it. Typed fast, the list is a step behind the words.
  const fromSearch = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown') {
      const first = scroll.current!.querySelector<HTMLElement>('.emoji-cell')
      if (first) { e.preventDefault(); first.focus() }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (e.repeat) return
      if (groups) takeFirst(e.currentTarget.value, e.shiftKey)
      else early.current = { words: e.currentTarget.value, more: e.shiftKey }
    }
  }
  const takeFirst = (typed: string, more: boolean) => {
    const words = typed.trim(), [first] = words ? found(index, words, (one) => one) : []
    if (first) pick(first.item[0], more)
  }
  // Enter before the emoji were there.
  const early = useRef<{ words: string; more: boolean } | null>(null)
  useEffect(() => {
    if (!groups || !early.current) return
    const { words, more } = early.current
    early.current = null
    takeFirst(words, more)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups])
  return (
    <>
      <div className="emoji-head">
        <label className="search">
          <Icon name="search" size={18} />
          <input dir="auto" data-autofocus value={q} onChange={(e) => search(e.target.value)} onKeyDown={fromSearch} placeholder="Find the perfect emoji" aria-label="Search emoji" />
        </label>
        {!isPhone() && <button className="icon-button emoji-tone" aria-label="Skin tone" title="Skin tone" aria-haspopup="menu" aria-expanded={!!toneMenu}
          onClick={e => setToneMenu({ title: 'Skin tone', at: below(e.currentTarget), groups: [TONES.map(([value, label]) => ({
            label, radio: true, checked: tone === value, art: emojify(`👍${value}`), run: () => {
              setTone(value)
              try { localStorage.setItem(TONE_KEY, value) } catch { /* The current picker still works. */ }
            },
          }))] })}>{emojify(`👍${tone}`)}</button>}
      </div>
      <div className="emoji-body">
        <nav ref={rail} className="emoji-rail" aria-label="Emoji categories">
          {all.map((g, i) => (
            <button
              key={g.name}
              className="emoji-rail-item"
              aria-current={!term && i === current ? 'true' : undefined}
              aria-label={g.name}
              title={g.name}
              onClick={() => {
                setQ('')
                if (asked.current) {
                  // Out of a search: the groups come back with the rows of the one jumped to.
                  asked.current = ''
                  setTerm('')
                  setDrawn({ rows: [0, 0], lit: [0, 0] })
                }
                setJump(i)
              }}
            >
              {(isPhone() && groupGlyph(g.name)) || g.mark}
            </button>
          ))}
          {/* Opened from the box (EmojiDrawer): Discord's delete key at the rail's end, the keyboard being down. */}
          {onDelete && (
            <button className={`emoji-rail-item emoji-delete${empty ? ' idle' : ''}`} aria-label="Delete" title="Delete" onClick={onDelete}>
              <Icon name="backspace" size={24} full />
            </button>
          )}
        </nav>
        <div
          ref={scroll}
          className="emoji-scroll"
          onScroll={handling('scroll', () => {
            spy()
            later()
          })}
          onFocus={(e) => {
            const at = where(e.target)
            const next = at && around(...at)
            if (next) setDrawn({ rows: next, lit })
          }}
          onKeyDown={arrow}
        >
          {!groups && (
            lost ? <NotLoaded reads={read} meanwhile={<Outlines of="emoji" label="Loading the emoji" />}>Couldn't load the emoji.</NotLoaded> : <Outlines of="emoji" label="Loading the emoji" />
          )}
          <CellActions.Provider value={cellActions}>
            {!none && shown.map((g, i) => (
              <section key={g.name}>
                <h4>{g.name}</h4>
                <Grid emoji={g.emoji} cols={size.cols} from={span(i, rows)[0]} to={span(i, rows)[1]} lit={span(i, lit)[0]} unlit={span(i, lit)[1]} pick={pick} hover={setHover} />
              </section>
            ))}
          </CellActions.Provider>
          {none && <div role="status"><Empty icon="search" title="No emoji found" /></div>}
        </div>
      </div>
      <div className="emoji-foot">{hover ? <><span className="emoji-big">{pickerGlyph(hover[0])}</span>:{hover[1].replace(/\s+/g, '_')}:</> : 'Pick an emoji'}</div>
      {menu && createPortal(<Sheet spec={menu} onClose={() => setAction(null)} />, document.body)}
      {toneMenu && createPortal(<Sheet spec={toneMenu} onClose={() => setToneMenu(null)} />, document.body)}
    </>
  )
}
