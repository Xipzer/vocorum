// The rules every surface keeps (every-surface.browser.test.ts), to be read on any page: how tall a button is, how large an
// icon beside its words, that what acts on a row stands in its middle, and no scrollbar where nothing scrolls.
import { STATE_WORDS } from '../web/src/state-words.ts'
import type { Page } from 'playwright-core'
import { askew, BARS, grown, SAID } from './row-lines-kit.ts'
import { drawnButtons, type Screen } from './surfaces-kit.ts'

/** A scrollbar for a rounding, one with nothing to scroll, and a page that also goes sideways. */
export const needless = (p: Page) => p.evaluate(() => {
  const out: string[] = []
  // As it is laid out: WebKit tells no width of a scrollbar's own style.
  const lane = (el: HTMLElement, style: CSSStyleDeclaration) => el.offsetWidth - el.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)
  for (const el of document.querySelectorAll<HTMLElement>('body, body *')) {
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !el.clientWidth) continue
    const style = getComputedStyle(el), scrolls = (v: string) => v === 'auto' || v === 'scroll'
    const wide = el.scrollWidth - el.clientWidth, tall = el.scrollHeight - el.clientHeight
    const name = `${el.tagName.toLowerCase()}.${el.className}`
    if (style.scrollbarWidth === 'none') continue
    // A list may keep an empty, unseen lane for its bar (`--lane-y`, 52-accessibility.css).
    // A bar for a rounding, not for content.
    if (scrolls(style.overflowX) && wide > 0 && wide < 4) out.push(`${name}: sideways by ${wide}`)
    if (scrolls(style.overflowY) && tall > 0 && tall < 4) out.push(`${name}: down by ${tall}`)
    // A chat keeps its bar's room in WebKit, unseen (53-offline-skeleton-gaps.css).
    if ((style.overflowX === 'scroll' && !wide || style.overflowY === 'scroll' && !tall && !el.matches('.chat-history') && lane(el, style) !== parseFloat(style.getPropertyValue('--lane')))) out.push(`${name}: a bar with nothing to scroll`)
    // What scrolls down and also goes sideways is a page or a list with something too wide in it.
    if (scrolls(style.overflowX) && scrolls(style.overflowY) && wide >= 4 && tall >= 4 && !el.closest('pre, code, table, textarea')) out.push(`${name}: a page that also goes sideways, by ${wide}`)
  }
  return out
})

// A button is 32 tall, and 40 where it stands alone, its words 14 (16 there on a computer) on one line. An icon alone is 32
// with a glyph of 20. A finger has 44 of each, and of a link that stands by itself, which is never drawn and takes
// nothing of a neighbour's.
const OF_THEIR_OWN = [
  '.composer, .reply-bar, .inline-ways, .format-bar, .upload-thumb, .emoji-rail, .attach-quick', // the message box, its bars and its sheet
  '.lightbox-bar, .lightbox-foot, .lightbox-nav', // the picture viewer
  '.voice-controls, .talk-screen-controls, .call-bubble-actions, .user-panel, .history-buttons, #desktop-alerts', // a call, the You bar, the title bar
  '.menu, .sheet-dismiss[data-mode=pushed], .channel-page-acts', // the arrow back, the head of a channel's page
  '.message-actions, .hold-row-quick, .category-add, .dm-new, .row-gear, .row-invite, .codeblock-copy, .share-file', // in rows lower than 32
  '.present-button, .settings-close, .offline-act', // round ones
  '.mark-trigger', // 32 with the border round it
  '.dm-find, .dm-start', // over the messages: the glass 18, a new message 22
].join()
/** Buttons, icons and links of another size than on every other surface, by the words on them. */
export const sizes = async (p: Page, screen: Screen) => (await drawnButtons(p, screen === 'phone' ? `${OF_THEIR_OWN}, .chat-actions` : OF_THEIR_OWN)).flatMap((b) => {
  const is = `"${b.words}" (${b.name})`, tall = b.alone ? 40 : 32, words = b.alone && screen === 'computer' ? 16 : 14, out: string[] = []
  if (b.kind === 'button') {
    if (b.height !== tall) out.push(`${is} is ${b.height} tall, not ${tall}`)
    if (b.font !== words) out.push(`${is} is written at ${b.font}, not ${words}`)
    if (b.lines > 1) out.push(`${is} takes ${b.lines} lines`)
  } else if (b.kind === 'icon' && !b.own) {
    if (b.width !== 32 || b.height !== 32) out.push(`${is} is ${b.width} by ${b.height}, not 32`)
    if (b.glyph && b.glyph !== 20) out.push(`${is} has a glyph of ${b.glyph}, not 20`)
  }
  if (b.short) out.push(`a finger has only ${b.short} of ${is}`)
  if (b.under && !b.own) out.push(`the reach of ${b.under} lies over ${is}`)
  return out
})
// A menu's icon is 20 beside 14 text, an iPhone sheet's 26 beside 16.
export const largeIcons = (p: Page, most: number) => p.evaluate(({ most, places }) => {
  const out: string[] = []
  const shown = (el: Element) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  const top = (word: Node) => { const range = document.createRange(); range.selectNodeContents(word); return range.getBoundingClientRect().top }
  const size = (el: Element) => parseFloat(getComputedStyle(el).fontSize)
  // A face of ours is a picture, not an icon.
  for (const svg of document.querySelectorAll('svg:not(.avatar svg)')) {
    const row = svg.closest('button, a, summary, h1, h2, h3, h4, label, [role=menuitem]')
    // An icon button's number is a badge on it, not its words; over its word, as a tab's, an icon is not beside it.
    if (!row || row.matches('.icon-button') || row.closest(places) || !shown(svg)) continue
    const { height: icon, bottom } = svg.getBoundingClientRect()
    const texts = [row, ...row.querySelectorAll('*')].filter((t) => shown(t) && !t.closest('.visually-hidden, .badge') && [...t.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim() && top(n) < bottom - 1)).map(size)
    if (texts.length && icon <= 40 && icon / Math.max(...texts) > most + 0.02) out.push(`an icon of ${icon} beside ${Math.max(...texts)} text: "${row.textContent!.trim().slice(0, 30)}"`)
  }
  return out
}, { most, places: OF_THEIR_OWN })
// A switch or a button beside the words of a row stands in the middle of them, also where names are long and notes have several
// lines; rows end at one edge, and first rows stand as far from their headings as the others on the page.
const PLACES = '.app, .settings-layer, .overlay, .modal, .sheet, .side-panel, [role=dialog], .panel-page, .drawer, .wait-panel'
export const rows = async (p: Page) => [
  ...await askew(p, PLACES),
  ...await grown(p, PLACES, () => askew(p, PLACES, `${BARS}, ${SAID}`)),
].map((x) => `${{ middle: 'is not in the middle of its row', field: 'is not on the middle of the field beside it', end: 'does not end where the others do', height: 'are not of one height', heading: 'is not as far from its heading as the others' }[x.rule]}, by ${x.off}: ${x.what}`)

// On a phone a row has one thing at its right: what it is set to, a switch, one button, or the arrow to the page where the rest of
// it stands (SettingsKit.tsx, Behind). What picks, plays, counts or answers is a bar of its own, and a choice of three is one thing.
const NO_ROW = '.message, .composer, .chat-header, .panel-head, .panel-tabs, .user-panel, .settings-phone-head, .sheet-head, .lightbox, .search-filter-field, .tl-lane, .colour-choice, .emoji-picker, .keyboard-bar, .reactions, [role=tablist], [role=radiogroup], ' +
  '.selection-controls, .run-bar, .voice-strip, .reply-bar, .log-picked, .service-search, .audio-player, .choice-foot, .oneoff-row, .secret-machines'
/** Pages still to be drawn so. One that is goes from this list. */
const LATER = new RegExp(`^(${[
  // Drawn by Theme: the pages outside Settings.
  'Machines, (Stats|a new computer)', 'Usage, limits of every kind', 'Inbox, Bookmarks', 'Dialog, what is shared with Sam',
].join('|')})$`)
export const oneThing = async (p: Page, where: string) => LATER.test(where) ? [] : p.evaluate((apart) => {
  const PRESS = 'button, a[href], [role=button], [role=switch], select, summary, .button, input:is([type=color], [type=checkbox])', wide = innerWidth * 0.62
  const shown = (el: Element) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().width > 0
  const onTop = (el: Element) => {
    const { left, right, top, width, height } = el.getBoundingClientRect(), y = top + height / 2
    if (y < 0 || y > innerHeight || right < 1 || left > innerWidth - 1) return false
    const there = document.elementFromPoint(Math.min(innerWidth - 2, Math.max(1, left + width / 2)), y)
    return Boolean(there && (el.contains(there) || there.contains(el)))
  }
  const says = (el: Element, n: number) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, n)
  const presses = [...document.querySelectorAll(PRESS)].filter((el) => shown(el) && !el.parentElement!.closest(PRESS) && !el.closest(apart) && onTop(el)), small = presses.filter((el) => el.getBoundingClientRect().width <= wide)
  /** Where the words of a row stand, but for those on what is pressed in it. */
  const words = (row: Element) => {
    const all: DOMRect[] = [], walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    while (walk.nextNode()) {
      const on = walk.currentNode.parentElement!
      if (!walk.currentNode.textContent!.trim() || !shown(on) || on.closest('.visually-hidden, svg') || small.some((el) => el !== row && el.contains(on))) continue
      const range = document.createRange()
      range.selectNodeContents(walk.currentNode)
      all.push(...[...range.getClientRects()].filter((r) => r.width > 1 && r.height > 4))
    }
    return all
  }
  const rows = new Map<Element, Element[]>()
  for (const el of small) {
    const { left, top, bottom } = el.getBoundingClientRect()
    for (let row = el.parentElement; row && row !== document.body && row.getBoundingClientRect().height <= 300; row = row.parentElement) {
      const its = words(row)
      if (!its.some((w) => w.right <= left + 2) || Math.min(...its.map((w) => w.top)) >= bottom || Math.max(...its.map((w) => w.bottom)) <= top) continue
      rows.set(row, [...(rows.get(row) ?? []), el])
      break
    }
  }
  return [...rows].filter(([, all]) => all.length > 1).map(([row, all]) => `${all.length} things at the right of "${says(row, 40)}": ${all.map((el) => says(el, 20)).join(', ')}`)
}, NO_ROW)

// A phone's rows stand on cards, on a page of Settings and in a dialog alike. What has a frame of its own is a card already, and
// several on one line are no rows.
export const noCard = (p: Page) => p.evaluate(() => {
  const probe = document.createElement('i'), on = (e: Element | null, card: string): boolean => Boolean(e) && (getComputedStyle(e!).backgroundColor === card || on(e!.parentElement, card))
  probe.style.background = 'var(--group)'
  return [...document.querySelectorAll('.settings-item, .settings-radio, .settings-list > *, .settings-channel:not(.category), .access-list > li, .oneoff-row')]
    .filter((row) => row.getBoundingClientRect().height > 0 && !row.matches('.share-row, .settings-code *, .secret-machine'))
    .filter((row) => { row.append(probe); const card = getComputedStyle(probe).backgroundColor; probe.remove(); return !on(row, card) })
    .map((row) => `no card under "${row.textContent!.trim().slice(0, 30)}"`)
})

/** What waits for him has one colour, and so has its name: in a heading and in a row. `said`: how often it stands here. */
export const waitsGrey = (p: Page) => p.evaluate((words) => {
  const probe = document.body.appendChild(document.createElement('i'))
  probe.style.color = 'var(--waiting-text)'
  const want = getComputedStyle(probe).color, out: string[] = [], texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  probe.remove()
  for (let n = texts.nextNode(); n; n = texts.nextNode()) {
    const el = n.parentElement!
    if ((n as Text).data.trim() !== words || !el.checkVisibility({ visibilityProperty: true }) || el.closest('.visually-hidden, .outlines')) continue
    const got = getComputedStyle(el).color
    out.push(got === want ? '' : `"${words}" in ${got}, not ${want}: ${el.tagName.toLowerCase()}.${el.className}`)
  }
  return { said: out.length, wrong: out.filter(Boolean) }
}, STATE_WORDS.waiting)

/** What a reader is told of each thing that can be pressed or written in: its name, never nothing, and never the same twice in one row
 *  with nothing between them to tell them apart. */
export const heard = (p: Page) => p.evaluate(() => {
  const PRESS = 'a[href], button, input:not([type=hidden]), textarea, select, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=option], [role=switch], [role=checkbox], [role=radio], [role=slider]'
  // Rows of what he named himself: two of them may have one name.
  const NAMED = '.channel, .switcher-item, .search-place, .settings-item.opens'
  const words = (e: Element): string => {
    let out = ''
    for (const n of e.childNodes) {
      if (n instanceof Text) out += n.data
      else if (n instanceof Element && n.getAttribute('aria-hidden') !== 'true' && n.checkVisibility()) out += ` ${n.getAttribute('aria-label') ?? n.getAttribute('alt') ?? words(n)} `
    }
    return out
  }
  const nameOf = (e: Element) => {
    const by = e.getAttribute('aria-labelledby')?.split(' ').map((id) => document.getElementById(id)).map((x) => (x ? x.getAttribute('aria-label') ?? x.textContent : '')).join(' ')
    const labels = [...(e as HTMLInputElement).labels ?? []].map(words).join(' ')
    return (by || e.getAttribute('aria-label') || labels || (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement ? e.placeholder : words(e)) || e.getAttribute('title') || '').replace(/\s+/g, ' ').trim()
  }
  const all = [...document.querySelectorAll(PRESS)].filter((e) => e.checkVisibility({ visibilityProperty: true }) && !e.closest('[aria-hidden=true], [inert]'))
  const at = (e: Element) => `${e.parentElement?.className ?? ''} > ${e.localName}.${e.className}`.slice(0, 90)
  return all.flatMap((e, i) => {
    const name = nameOf(e), before = all[i - 1]
    if (!name) return [`no name: ${at(e)}`]
    return before && !e.matches(NAMED) && before.parentElement === e.parentElement && nameOf(before) === name && e.textContent === before.textContent && !e.getAttribute('aria-describedby') ? [`"${name.slice(0, 40)}" twice: ${at(e)}`] : []
  })
})
