// How tall a textarea's text is at the box's width, read from a hidden copy. Setting the box itself
// to height auto to read it made the footer shorter for that layout: the chat above grew, and a list
// at its newest message was pulled up to that layout's end (WebKit, which has no scroll anchoring)
// and stayed short of the end once the box had its height back.
// The copy costs the page two rounds of its styles, and each chat that opens has the same empty box: what was measured holds.
const known = new Map<string, number>()
if (typeof document !== 'undefined') document.fonts?.addEventListener?.('loadingdone', () => known.clear())
const LOOK = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textTransform', 'textIndent', 'whiteSpace', 'wordBreak', 'overflowWrap'] as const
export function textHeight(el: HTMLTextAreaElement) {
  const style = getComputedStyle(el), look = LOOK.map((prop) => style[prop]), key = [el.clientWidth, ...look, el.value].join('\n')
  const was = known.get(key)
  if (was !== undefined) return was
  const copy = document.createElement('textarea')
  LOOK.forEach((prop, i) => { copy.style[prop] = look[i]! })
  Object.assign(copy.style, { position: 'absolute', top: '0', left: '0', visibility: 'hidden', boxSizing: 'border-box', width: `${el.clientWidth}px`, height: 'auto', minHeight: '0', maxHeight: 'none', border: '0', overflow: 'hidden' })
  copy.rows = 1
  copy.tabIndex = -1
  copy.setAttribute('aria-hidden', 'true')
  copy.value = el.value
  document.body.appendChild(copy)
  const height = copy.scrollHeight
  copy.remove()
  if (known.size > 50) known.clear()
  if (el.value.length < 500) known.set(key, height)
  return height
}
