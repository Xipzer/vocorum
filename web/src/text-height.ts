// How tall a textarea's text is at the box's width, read from a hidden copy. Setting the box itself
// to height auto to read it made the footer shorter for that layout: the chat above grew, and a list
// at its newest message was pulled up to that layout's end (WebKit, which has no scroll anchoring)
// and stayed short of the end once the box had its height back.
export function textHeight(el: HTMLTextAreaElement) {
  const style = getComputedStyle(el)
  const copy = document.createElement('textarea')
  for (const prop of ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textTransform', 'textIndent', 'whiteSpace', 'wordBreak', 'overflowWrap'] as const) copy.style[prop] = style[prop]
  Object.assign(copy.style, { position: 'absolute', top: '0', left: '0', visibility: 'hidden', boxSizing: 'border-box', width: `${el.clientWidth}px`, height: 'auto', minHeight: '0', maxHeight: 'none', border: '0', overflow: 'hidden' })
  copy.rows = 1
  copy.tabIndex = -1
  copy.setAttribute('aria-hidden', 'true')
  copy.value = el.value
  document.body.appendChild(copy)
  const height = copy.scrollHeight
  copy.remove()
  return height
}
