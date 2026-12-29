// What a selection copies: the words that were lit, as they stand on the screen. The browser's own copy leaves out what the page
// draws by itself (a list's numbers, an emoji) and takes in what nobody reads (a button's name, a reaction's count). So the rows
// that are lit are read here, in one pass and three forms: plain words, the same for Vocorum's message box, and their look, with
// a table's cells and a link's address in it. Outside of what was written to him the browser copies as it always did.
import { SPOILER_WORD } from '../../src/spoiler-text.ts'
import { copiedHere, copyWords, justText, type Words } from './clipboard.tsx'
import { asNamed } from './direction.ts'
import { emojiSelection } from './emoji.tsx'
import type { SheetSpec } from './Sheet.tsx'

// Among the words and none of them: what is pressed, counted, or said about a message.
const LEFT_OUT = [
  'button:not(.line-link, .file-link, .text-file-name, .model-name, .model-effort, .poll-answer, .code-login, .dock-link, .spoiler-file)',
  'summary, details:not([open]) > *, textarea, select, audio, video, [hidden], [aria-hidden=true], [role=status], [role=alert], .visually-hidden',
  '.message-actions, .bot-tag, .queue-tag, .row-time, .system .message-time, .see-all, .reply-preview, .edited-tail, .ephemeral, .reactions, .thread-card, .dock-waits, .send-waiting',
  '.forwarded-label, .forwarded-source, .file-bytes, .voice-message, .poll-hint, .poll-count, .poll-foot, .codeblock-tools',
].join(', ')
// Stands apart on the screen: an empty line above and below it.
const APART = '.container, .separator, .embed-card, .day-divider'
const ROW = '.message, .day-divider', WRITTEN = '.message, .markdown', FIELD = 'input, textarea, select, [contenteditable]'
// What can stand within a line, whatever the stylesheet makes of it.
const PHRASE = /^(?:a|b|bdi|br|button|code|dd|dt|em|i|img|kbd|label|mark|s|small|span|strong|sub|sup|time|u|wbr)$/
const LOOK: Record<string, string> = { b: 'strong', strong: 'strong', dt: 'strong', em: 'em', i: 'em', u: 'u', s: 's', code: 'code' }

type Piece = Required<Words> & { /** It in a selection of its own: no bullet, no mark of a quote, no table of one cell. */ alone?: Piece }
const escaped = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
const words = (text: string): Piece => ({ text, box: text, html: escaped(text).replace(/\n/g, '<br>') })
const NONE = words('')
const each = (p: Piece, change: (text: string) => string, html = p.html): Piece => ({ text: change(p.text), box: change(p.box), html })
const join = (all: Piece[], by = '', html = escaped(by)): Piece =>
  ({ text: all.map((p) => p.text).join(by), box: all.map((p) => p.box).join(by), html: all.map((p) => p.html).join(html) })
const tagged = (tag: string, p: Piece): Piece => (tag && p.text ? { ...p, html: `<${tag}>${p.html}</${tag}>` } : p)
/** A line, or lines, of its own. */
const block = (p: Piece, tag = 'div'): Piece => ({ ...tagged(tag, p), alone: p })
/** An empty line that was written, and one that is there however many ask for it. */
const LINE: Piece = { ...NONE, html: '<div><br></div>' }, EDGE: Piece = { ...LINE }
const says = (p: Piece) => p.text.trim() !== ''

/** Blocks under each other. */
function together(all: Piece[]): Piece {
  const some = all.filter(says)
  if (some.length < 2) return some[0]?.alone ?? some[0] ?? NONE
  const out: Piece[] = [], empty = () => out.at(-1) === LINE || out.at(-1) === EDGE
  for (const p of all) if (says(p) || p === LINE || (p === EDGE && !empty())) if (out.length || says(p)) out.push(p)
  while (empty()) out.pop()
  return join(out, '\n', '')
}

/** The lists of a message lie flat, each item as far in as it is deep: put into each other again. */
function listed(items: Array<{ li: HTMLLIElement; words: Piece; begun: boolean }>): Piece {
  const deep = ({ li }: { li: HTMLLIElement }) => Math.round(parseFloat(li.style.marginInlineStart) / 16) || 0, least = Math.min(...items.map(deep))
  const open: string[] = []
  let html = ''
  const lines = items.map((item) => {
    const { li, words, begun } = item, depth = deep(item) - least, numbered = li.parentElement!.localName === 'ol' && li.hasAttribute('value')
    const at = Math.min(depth, open.length), tag = numbered ? 'ol' : 'ul'
    while (open.length > at + 1) html += `</li></${open.pop()}>`
    if (open.length > at) html += open[at] === tag ? '</li>' : `</li></${open.pop()}>`
    if (open.length === at) html += `<${open[at] = tag}>`
    html += `<li${numbered ? ` value="${li.value}"` : ''}>${words.html}`
    return each(words, (text) => `${'  '.repeat(depth)}${begun ? `${numbered ? `${li.value}.` : '•'} ` : ''}${text}`)
  })
  while (open.length) html += `</li></${open.pop()}>`
  return { ...join(lines, '\n'), html, ...(items.length === 1 && { alone: items[0]!.words }) }
}

function tabled(rows: Array<{ head: boolean; cells: Piece[] }>): Piece {
  if (!rows.length) return NONE
  const look = rows.map(({ head, cells }) => `<tr>${cells.map(({ html }) => (head ? `<th>${html}</th>` : `<td>${html}</td>`)).join('')}</tr>`)
  const html = `<table>${rows[0]!.head ? `<thead>${look.shift()}</thead>` : ''}${look.length ? `<tbody>${look.join('')}</tbody>` : ''}</table>`
  if (rows.length === 1) {
    const lit = rows[0]!.cells.filter(says)
    return { ...join(lit, '\t'), html, ...(lit.length === 1 && { alone: lit[0]! }) }
  }
  const row = (cells: Piece[]) => each(join(cells.map((c) => each(c, (text) => text.replace(/\n/g, ' ').replace(/\|/g, '\\|'))), ' | '), (text) => `| ${text} |`)
  const width = rows[0]!.cells, head = rows[0]!.head ? row(rows.shift()!.cells) : row(width.map(() => NONE))
  return { ...join([head, words(`|${' --- |'.repeat(width.length)}`), ...rows.map(({ cells }) => row(cells))], '\n'), html }
}

/** Reads what a range covers of the page. */
function reader(range: Range) {
  const lit = (node: Node) => range.intersectsNode(node)
  const letters = (text: Text) => {
    const lit = text.data.slice(text === range.startContainer ? range.startOffset : 0, text === range.endContainer ? range.endOffset : undefined)
    // What a person wrote keeps every sign; a line of the app has some of its own around a name.
    return text.parentElement?.closest('.markdown') ? lit : asNamed(lit)
  }
  // What of it stands before the selection, and after.
  const before = (el: Element) => {
    const cut = new Range()
    if (el.contains(range.startContainer)) cut.setStart(el, 0), cut.setEnd(range.startContainer, range.startOffset)
    return cut.toString()
  }
  const after = (el: Element) => {
    const cut = new Range()
    if (el.contains(range.endContainer)) cut.setStart(range.endContainer, range.endOffset), cut.setEnd(el, el.childNodes.length)
    return cut.toString()
  }
  const gone = (el: Element, { display } = getComputedStyle(el)) => display === 'none' || el.matches(LEFT_OUT)

  /** A run of words, with what is drawn as a picture and what stands for a person, a role or a channel. */
  const inline = (node: Node): Piece => {
    if (!lit(node)) return NONE
    if (node instanceof Text) return words(letters(node))
    if (!(node instanceof HTMLElement)) return NONE
    if (node.matches('.sticker')) return words(node.textContent!)
    const style = getComputedStyle(node)
    if (gone(node, style)) return NONE
    if (node instanceof HTMLImageElement) return words(node.matches('.emoji') ? node.alt : '')
    // The name of a key that is asked for stands in a field. What is put into the one beside it is never read.
    if (node instanceof HTMLInputElement) return words(node.matches('.secret-ask-name') ? node.value : '')
    if (node.localName === 'br') return words('\n')
    if (node.matches('.spoiler:not(.shown)')) return words(SPOILER_WORD)
    if (node.dataset['glyph']) return words(node.dataset['glyph'])
    const parts = [...node.childNodes].map(inline), named = node.matches('.mention'), beside = /flex|grid/.test(style.display)
    let read = beside ? join(parts.map(trimmed).filter(says), ' ') : join(parts)
    if (named) read = trimmed(read)
    if (!read.text) return NONE
    if (node.matches('.channel-chip, .writer-thread')) read = join([words('#'), read])
    if (node.dataset['tag'] && !before(node) && !after(node)) read = { ...read, box: node.dataset['tag'] }
    // A chat's own address and a file's lead nowhere but here.
    if (node instanceof HTMLAnchorElement && /^(?:https?|mailto):/.test(node.href) && node.origin !== location.origin && !node.pathname.startsWith('/attachments/')) return { ...read, html: `<a href="${escaped(node.href)}">${read.html}</a>` }
    return tagged(node.matches('.author') ? 'strong' : LOOK[node.localName] ?? '', read)
  }
  const trimmed = (p: Piece) => each(p, (text) => text.trim(), p.html.trim())

  /** One element that stands on lines of its own. */
  const box = (el: Element): Piece[] => {
    if (el.matches('.md-gap')) return [LINE]
    if (gone(el)) return []
    if (PHRASE.test(el.localName)) return [block(inline(el))]
    if (el.matches('.spoiler:not(.shown)')) return [block(words(SPOILER_WORD))]
    switch (el.localName) {
      case 'hr': return [LINE]
      case 'pre': return [code(el.querySelector('code') ?? el)]
      case 'h1': case 'h2': case 'h3': return [block(together(blocks(el)), el.localName)]
      case 'ul': case 'ol': return [listed([...el.children].filter((li): li is HTMLLIElement => li instanceof HTMLLIElement && lit(li))
        .map((li) => ({ li, words: together(blocks(li)), begun: !before(li).trim() })).filter((item) => says(item.words)))]
      case 'table': return [tabled([...(el as HTMLTableElement).rows].filter(lit)
        .map((row) => ({ head: row.parentElement!.localName === 'thead', cells: [...row.cells].map((cell) => (lit(cell) ? together(blocks(cell)) : NONE)) })).filter(({ cells }) => cells.some(says)))]
      case 'blockquote': {
        const said = together(blocks(el))
        return [{ ...each(said, (text) => text.replace(/^(?=.)/gm, '> ').replace(/^$/gm, '>'), `<blockquote>${said.html}</blockquote>`), alone: said }]
      }
    }
    const all = blocks(el)
    return el.matches(APART) ? [EDGE, ...all, EDGE] : el.matches('.message:not(.compact)') ? [EDGE, ...all] : all
  }
  const code = (el: Element): Piece => {
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let text = ''
    while (texts.nextNode()) if (lit(texts.currentNode) && !texts.currentNode.parentElement!.closest('.diff-named')) text += letters(texts.currentNode as Text)
    const said = words(text)
    return { ...said, html: `<pre><code>${escaped(text)}</code></pre>`, ...(!text.includes('\n') && { alone: tagged('code', said) }) }
  }

  /** What stands in an element, block under block. */
  const blocks = (el: Element): Piece[] => {
    const style = getComputedStyle(el), pair = el.matches('.kv-row')
    if (pair || /flex|grid/.test(style.display)) return beside(el, (last, next) => pair || (style.display.includes('flex') ? !style.flexDirection.startsWith('column') : next.top < last.bottom - 1))
    const out: Piece[] = []
    let line: Piece[] = []
    // The room after an icon is no part of the words.
    const end = () => { while (/^[^\S\n]*$/.test(line[0]?.text ?? 'x')) line.shift(); if (line.length) out.push(block(join(line))); line = [] }
    const read = (parent: Element) => {
      for (const child of parent.childNodes) {
        if (!lit(child)) continue
        const el = child instanceof Element ? child : null, within = !el || /^(?:inline|contents)/.test(getComputedStyle(el).display)
        if (within && (!el || PHRASE.test(el.localName))) line.push(inline(child))
        // A box without a line of its own: its words go on in this one.
        else if (within && el!.localName === 'div' && !el!.matches('.spoiler')) read(el!)
        else end(), out.push(...box(el!))
      }
    }
    read(el)
    end()
    return out
  }
  /** The same where the stylesheet puts its parts beside each other: short ones are one line, as they are on the screen. */
  const beside = (el: Element, sameLine: (last: DOMRect, next: DOMRect) => boolean): Piece[] => {
    const out: Piece[] = []
    let line: Piece[] = [], last: DOMRect | undefined
    const end = () => { out.push(...(line.length > 1 ? [block(join(line.map((p) => trimmed(p.alone ?? p)), ' '))] : line)); line = [] }
    for (const child of el.childNodes) {
      if (!lit(child)) continue
      const parts = child instanceof Element ? box(child) : [block(inline(child))]
      if (!parts.length || (parts.length === 1 && !says(parts[0]!) && parts[0] !== LINE)) continue
      const spot = new Range()
      spot.selectNode(child)
      const next = child instanceof Element ? child.getBoundingClientRect() : spot.getBoundingClientRect()
      if (parts.length > 1 || parts[0]!.text.includes('\n') || (last && !sameLine(last, next))) end()
      if (parts.length > 1 || parts[0]!.text.includes('\n')) out.push(...parts)
      else line.push(parts[0]!)
      last = next
    }
    end()
    return out
  }
  return box
}

/** What a selection holds; null where the browser's own copy says it as well. */
export function selected(range: Range): Words | null {
  const at = range.commonAncestorContainer
  let el = at instanceof Element ? at : at.parentElement!
  if (el.closest(FIELD)) return null
  const lit = (all: string) => [...el.querySelectorAll(all)].filter((part) => range.intersectsNode(part))
  const rows = el.closest(WRITTEN) ? [] : lit(ROW).filter((row) => !row.parentElement!.closest('.message'))
  if (!el.closest(WRITTEN) && !rows.length && !lit('.markdown').length) {
    const drawn = emojiSelection(range)
    return drawn && { ...justText(asNamed(drawn.text)), html: drawn.html }
  }
  // A part of a link is a link, and a part of a code block is code.
  while (PHRASE.test(el.localName)) el = el.parentElement!
  el = el.closest('pre') ?? (el.matches('thead, tbody, tr') ? el.closest('table')! : el)
  const { text, box, html } = together((rows.length ? rows : [el]).flatMap(reader(range)))
  return text ? { text, box, html: `<meta charset="utf-8">${html}` } : null
}

/** The words of what is drawn, for what has none of its own: a line about the chat, an agent's steps. */
export function drawnWords(el: Element): Words | null {
  const range = new Range()
  range.selectNodeContents(el)
  const read = selected(range)
  return read && { text: read.text, box: read.box }
}

/** The menu of the selection that was clicked on, or null. Read now: the menu takes the focus, and with it the selection. */
export function selectionMenu(e: { clientX: number; clientY: number; currentTarget: Element }): SheetSpec | null {
  const selection = getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return null
  const range = selection.getRangeAt(0), hit = (r: DOMRect) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
  if (!range.intersectsNode(e.currentTarget) || ![...range.getClientRects()].some(hit)) return null
  const words = selected(range) ?? justText(asNamed(selection.toString()))
  return words.text ? { at: { x: e.clientX, y: e.clientY }, title: 'Selected text', groups: [[{ label: 'Copy Selection', icon: 'copy', duringTap: true, run: () => void copyWords(words) }]] } : null
}

export function installCopy() {
  document.addEventListener('copy', (e) => {
    const selection = getSelection()
    if (!selection?.rangeCount || selection.isCollapsed || !e.clipboardData || (e.target instanceof Element && e.target.closest(FIELD))) return
    const words = selected(selection.getRangeAt(0))
    if (!words) {
      const text = selection.toString(), named = asNamed(text)
      if (named !== text) e.clipboardData.setData('text/plain', named), e.preventDefault()
      return
    }
    e.clipboardData.setData('text/plain', words.text)
    e.clipboardData.setData('text/html', words.html!)
    e.preventDefault()
    copiedHere(words)
  })
}
