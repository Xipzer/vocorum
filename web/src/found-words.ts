// Where words stand in what is drawn, and headings by the name a link calls them.

/** In small letters, each where it was: a letter that would become two stays as it is. A line end is a space. */
export const low = (text: string) => {
  const small = text.replace(/\s/g, ' ').toLowerCase()
  return small.length === text.length ? small : Array.from({ length: text.length }, (_, i) => { const one = text[i]!.toLowerCase(); return one.length === 1 ? (/\s/.test(one) ? ' ' : one) : text[i]! }).join('')
}

/** Every place of `wanted` in `text`, both in small letters. */
export function places(text: string, wanted: string) {
  const at: number[] = []
  if (wanted) for (let i = text.indexOf(wanted); i >= 0; i = text.indexOf(wanted, i + wanted.length)) at.push(i)
  return at
}

const BLOCK = 'p, li, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote, dt, dd, div'
const UNSEEN = '.spoiler:not(.shown), .visually-hidden, [aria-hidden="true"], button, script, style'

/** `wanted` in small letters, in each block of `root` by itself. */
export function wordsFound(root: Element, wanted: string): Range[] {
  const out: Range[] = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let block: Element | null = null, text = '', nodes: Array<[node: Text, start: number]> = []
  const flush = () => {
    const point = (at: number) => { const [node, start] = nodes.findLast(([, from]) => from <= at)!; return [node, at - start] as const }
    for (const at of places(low(text), wanted)) {
      const range = new Range(), [last, to] = point(at + wanted.length - 1)
      range.setStart(...point(at))
      range.setEnd(last, to + 1)
      out.push(range)
    }
    text = ''
    nodes = []
  }
  for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
    const parent = node.parentElement!, own = parent.closest(BLOCK)
    if (own !== block) { flush(); block = own }
    if (!node.data || parent.closest(UNSEEN)) continue
    nodes.push([node, text.length])
    text += node.data
  }
  flush()
  return out
}

/** The name a heading has in a link, as GitHub makes it: small letters, no signs, a dash for a space. */
const nameOf = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-')
/** The heading a link `#name` means; the second of one name is `name-1`. */
export function headingNamed(root: Element, name: string): Element | null {
  let wanted = name
  try { wanted = decodeURIComponent(name) } catch { /* As it was written. */ }
  wanted = wanted.toLowerCase()
  const seen = new Map<string, number>()
  for (const el of root.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const own = nameOf(el.textContent ?? ''), n = seen.get(own) ?? 0
    seen.set(own, n + 1)
    if ((n ? `${own}-${n}` : own) === wanted) return el
  }
  return null
}
