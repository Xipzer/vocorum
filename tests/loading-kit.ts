// Watches, in the page, every outline that stands for something on its way, and what takes its place when that comes
// (loading-shape.browser.test.ts).
import type { Page } from 'playwright-core'

/** One box of an outline against the box of the same classes that came: by how much it is off, in px. */
export type Off = { box: string; x: number; y: number; wide: number; high: number; /** The picture or dot in it. */ mark: number }
export type Load = {
  /** What the outline is called, and where it stands. */ label: string; at: string
  /** The boxes of the outline that none that came stands on. */ off: Off[]
  /** How many of its boxes came. None: `said` is what stands there instead. */ own: number; said: string; /** Not on its way itself as it went: then where it stood is not known. */ still: boolean
  /** By how much what stood beside it went in the frame the outline was gone, but for one that glides there, and in all. */ jump: number; moved: number; what: string
  /** A whole room, not a list. */ room: boolean
  /** Its mark: how far from the middle of what is left of it, and how much of its room a list in outline takes. */ mark?: [number, number]; wall: number
}

/** Slows what the page reads by `ms`, and keeps what it saw in `__loads`. */
export async function watchLoads(p: Page, ms = 700) {
  await p.addInitScript(({ ms }) => {
    const w = window as unknown as { __loads: unknown[]; __shot?: (name: string) => void }
    w.__loads = []
    const ask = window.fetch
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input), get = (init?.method ?? (input instanceof Request ? input.method : 'GET')) === 'GET'
      if (get && /\/client\/|\/assets\/emoji-/.test(url) && !/\/client\/(state|auth|events|version)|\/messages(\?|$)/.test(url)) await new Promise((r) => setTimeout(r, ms))
      return ask(input, init)
    }
    const SURFACE = '.sheet, [role="dialog"], [role="menu"], .side-panel, .panel, .wait-panel, .settings-push, .settings-content, .popover, .palette, .vcard, .workspace-pop, .main-page, .app > *'
    const DRAWN = /^(to-come|name|said|shape-to-come|outlines|outline-rows|visually-hidden)$/
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) }
    const px = (n: number) => Math.round(n * 10) / 10
    const keyOf = (el: Element) => { const own = el.classList.contains('st') ? ['st'] : [...el.classList].filter((c) => !DRAWN.test(c)); return own.length ? own.map((c) => `.${CSS.escape(c)}`).join('') : '' }
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } }
    type Box = ReturnType<typeof box>
    const markIn = (el: Element, bars: boolean): Box | null => { const m = [...el.querySelectorAll(bars ? 'i.shape-to-come' : 'svg, img')].find(shown); return m ? box(m) : null }
    type Part = Box & { key: string; mark: Box | null; /** The box it is in, of those before it. */ within: number }
    type Snap = { root: Element; surface: Element; label: string; at: string; top: number; known: Set<Element>; parts: Part[]; stood: Map<Element, number>; sig: string; still: boolean; tab: string; mark?: [number, number]; wall: number }
    /** Which of its tabs is open: with another one, another list comes. */
    const tabOf = (surface: Element) => [...surface.querySelectorAll('[role=tab]')].map((t, i) => (t.getAttribute('aria-selected') === 'true' ? i : '')).join('')
    const live = new Map<Element, Snap>(), left: { s: Snap; was: string; same: number; since: number; jump: number; what: string }[] = []
    /** Of a mark: how far from the middle of the room under what stands over it. */
    const middle = (root: Element, surface: Element): [number, number] | undefined => {
      const m = root.matches('.page-waits') && root.querySelector('.mark')
      if (!m) return undefined
      // Its room ends where the box it scrolls in does, or what stands under it begins.
      let room = root.parentElement!
      while (room !== surface && !/auto|scroll|hidden|clip/.test(getComputedStyle(room).overflowY)) room = room.parentElement!
      const at = m.getBoundingClientRect(), r = room.getBoundingClientRect(), own = root.getBoundingClientRect()
      // Not up yet.
      if (own.y >= innerHeight) return undefined
      // What lies over the foot of it, as a picker's row of groups does, is not its room.
      let foot = Math.min(innerHeight, r.bottom)
      const least = at.bottom
      while (foot > least && ![room, root].some((el) => el.contains(document.elementFromPoint(r.x + r.width / 2, foot - 1)))) foot -= 2
      return [px(at.x + at.width / 2 - r.x - r.width / 2), px(at.y + at.height / 2 - (own.y + foot) / 2)]
    }
    const snap = (root: Element, old?: Snap): Snap => {
      const surface = root.closest(SURFACE) ?? document.body, parts: Part[] = [], had = new Map<string, number>()
      // Under its first row stands what depends on how many there are.
      let next = Infinity
      // The rows of a menu keep their room, unseen.
      const there = root.matches('[data-menu]') ? (el: Element) => el.getBoundingClientRect().height > 0 && !el.matches('.loading-mark, .loading-mark *') : shown
      if (!root.matches('.page-waits')) for (const el of root.querySelectorAll('*')) {
        const key = keyOf(el)
        if (!key || !there(el)) continue
        const at = box(el), foot = had.get(key)
        if (foot !== undefined) { if (at.h > 14 && at.y >= foot - 1) next = Math.min(next, at.y); continue }
        const up = el.parentElement!.closest([...had.keys(), ':root'].join(', ')), within = up && root.contains(up) ? parts.findIndex((q) => q.key === keyOf(up)) : -1
        had.set(key, at.y + at.h)
        parts.push({ key, ...at, mark: markIn(el, true), within })
      }
      while (parts.length && parts.at(-1)!.y >= next - 1) parts.pop()
      // What he sees of it: not what is cut off under its foot.
      const stood = new Map<Element, number>(), view = surface.getBoundingClientRect(), foot = Math.min(view.bottom, innerHeight)
      for (const el of surface.querySelectorAll('*')) if (!root.contains(el) && !el.contains(root) && !el.closest('.outlines, .page-waits') && (el.localName === 'svg' || [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) && shown(el)) { const y = el.getBoundingClientRect().top; if (y < foot && y > view.top - 1) stood.set(el, y) }
      const up: string[] = []
      for (let el = root.parentElement; el && up.length < 3; el = el.parentElement) up.push(el.localName + keyOf(el))
      const sig = JSON.stringify([box(root), view])
      return { root, surface, mark: (old?.sig === sig && middle(root, surface)) || old?.mark, wall: root.matches('.page-waits') ? 0 : px((Math.min(foot, root.getBoundingClientRect().bottom) - root.getBoundingClientRect().top) / (foot - view.top)), label: root.getAttribute('aria-label') ?? root.querySelector('[role=status]')?.getAttribute('aria-label') ?? '', at: up.join(' < '), top: surface.getBoundingClientRect().top, known: old?.known ?? new Set(surface.querySelectorAll('*')), parts, stood, sig, still: old?.sig === sig, tab: tabOf(surface) }
    }
    const goneBy = (s: Snap) => {
      let by = 0, what = ''
      for (const [el, y] of s.stood) if (el.isConnected && shown(el) && el.getBoundingClientRect().top < innerHeight) { const d = el.getBoundingClientRect().top - y; if (Math.abs(d) > Math.abs(by)) { by = d; what = el.textContent!.trim().slice(0, 30) || el.localName } }
      return { by: px(by), what }
    }
    const tell = (s: Snap, jump: number, what: string) => {
      const fresh = (key: string) => [...s.surface.querySelectorAll(key)].filter((el) => !s.known.has(el) && !el.closest('.outlines') && shown(el))
      const off: Off[] = [], down = s.surface.getBoundingClientRect().top - s.top
      let own = 0
      const at: (Element | undefined)[] = []
      for (const [i, part] of s.parts.entries()) {
        // In the row that stands where its own does; one that has none of it says nothing of its place.
        const all = fresh(part.key).filter((el) => !at[part.within] || at[part.within]!.contains(el))
        if (!all.length) continue
        own++
        const each = all.map((el) => { const b = box(el), m = part.mark && markIn(el, false); return { el, x: px(b.x - part.x), y: px(b.y - part.y - down), wide: px(b.w - part.w), high: px(b.h - part.h), mark: m && part.mark ? px(Math.hypot(m.x + m.w / 2 - part.mark.x - part.mark.w / 2, m.y + m.h / 2 - down - part.mark.y - part.mark.h / 2)) : 0 } })
        const { el, ...best } = each.sort((a, b) => Math.abs(a.y) + Math.abs(a.high) / 4 - Math.abs(b.y) - Math.abs(b.high) / 4)[0]!
        at[i] = el
        off.push({ box: part.key, ...best })
      }
      const news = [...s.surface.querySelectorAll('*')].find((el) => !s.known.has(el) && !el.closest('.outlines, .page-waits, [role=status]') && shown(el) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()))
      const { by } = goneBy(s)
      w.__loads.push({ label: s.label, at: s.at, off, own, still: s.still, said: news?.textContent!.trim().slice(0, 60) ?? '', jump, moved: by, what, room: s.root.matches('.page-waits'), mark: s.mark, wall: s.wall } satisfies Load)
    }
    /** On its way in a move he can follow, which on a busy computer is already under way in the first frame. */
    const glides = (s: Snap) => document.getAnimations().some((a) => {
      const { target } = a.effect as KeyframeEffect, { iterations } = a.effect!.getTiming()
      return a.playState === 'running' && iterations === 1 && target && (s.surface.contains(target) || target.contains(s.surface)) && (a.effect as KeyframeEffect).getKeyframes().some((k) => 'transform' in k || 'translate' in k || 'height' in k || 'marginTop' in k)
    })
    const look = () => {
      for (const root of document.querySelectorAll('.outlines[aria-label], .page-waits, [role=status]:has(.to-come)')) {
        const old = live.get(root)
        if (root.parentElement!.closest('.outlines')) continue
        if (!shown(root)) continue
        if (!old) setTimeout(() => { if (root.isConnected) w.__shot?.(`${root.getAttribute('aria-label') ?? 'page'} 1`) }, 350)
        live.set(root, snap(root, old))
      }
      for (const [root, s] of live) if (!root.isConnected || !root.matches('.outlines, .page-waits') && !root.querySelector('.to-come')) {
        live.delete(root)
        const { by, what } = goneBy(s)
        left.push({ s, was: '', same: 0, since: performance.now(), jump: glides(s) ? 0 : by, what })
      }
      for (const one of [...left]) {
        if (!one.s.surface.isConnected || tabOf(one.s.surface) !== one.s.tab) { left.splice(left.indexOf(one), 1); continue }
        const now = JSON.stringify([box(one.s.surface), goneBy(one.s).by, one.s.parts.slice(0, 3).map((q) => { const el = one.s.surface.querySelector(q.key); return el && box(el) })])
        one.same = now === one.was ? one.same + 1 : 0; one.was = now
        if (one.same < 15 && performance.now() - one.since < 3000) continue
        left.splice(left.indexOf(one), 1)
        w.__shot?.(`${one.s.label} 2`)
        tell(one.s, one.jump, one.what)
      }
    }
    const beat = () => { look(); requestAnimationFrame(beat) }
    requestAnimationFrame(beat)
  }, { ms })
}
/** What was seen since it was asked last. */
export const loadsOf = (p: Page): Promise<Load[]> => p.evaluate(() => (window as unknown as { __loads: never[] }).__loads.splice(0))
