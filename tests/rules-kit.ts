// The rules every surface keeps (every-surface.browser.test.ts), to be read on any page: how tall a button is, how large an
// icon beside its words, that what acts on a row stands in its middle, and no scrollbar where nothing scrolls.
import type { Page } from 'playwright-core'
import { askew, BARS, grown, SAID } from './row-lines-kit.ts'
import { drawnButtons, type Screen } from './surfaces-kit.ts'

/** A scrollbar for a rounding, one with nothing to scroll, and a page that also goes sideways. */
export const needless = (p: Page) => p.evaluate(() => {
  const out: string[] = []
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
    if ((style.overflowX === 'scroll' && !wide || style.overflowY === 'scroll' && !tall && getComputedStyle(el, '::-webkit-scrollbar').width !== style.getPropertyValue('--lane'))) out.push(`${name}: a bar with nothing to scroll`)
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
  '.lightbox-bar, .lightbox-foot', // the picture viewer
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
