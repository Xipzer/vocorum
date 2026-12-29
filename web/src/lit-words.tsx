// What he has selected stays selected while the message goes on being written. The browser drops a selection's end that stands in
// words that change, and an answer changes many times a second: nothing in the paragraph under way could be copied.
import { Component, createRef, type ReactNode, type RefObject } from 'react'

// A mark still open stands as it was typed, and is drawn once it is closed: neither those nor spaces are counted.
const MARK = '[\\s*_~`|>#[\\]()-]', MARKS = new RegExp(MARK, 'g'), LEADING = new RegExp(`^${MARK}*`), TRAILING = new RegExp(`${MARK}*$`)
const bare = (text: string) => text.replace(MARKS, '')
type End = { at: number; /** What is not counted between there and the nearest letter of his. */ edge: string } | { node: Node; offset: number }
type Lit = { anchor: End; focus: End; backwards: boolean; words: string }

/** How many letters of `root` stand ahead of a place in it. */
function end(root: Node, node: Node, offset: number, before: boolean): End {
  if (!root.contains(node)) return { node, offset }
  const ahead = document.createRange()
  ahead.setStart(root, 0)
  ahead.setEnd(node, offset)
  const text = node.nodeType === Node.TEXT_NODE ? (node as Text).data : ''
  return { at: bare(ahead.toString()).length, edge: before ? LEADING.exec(text.slice(offset))![0] : TRAILING.exec(text.slice(0, offset))![0] }
}
/** That place in `root` as it is now: ahead of the letter that follows, or right behind the one before. */
function place(root: Node, end: End, before: boolean): [Node, number] | null {
  if ('node' in end) return end.node.isConnected ? [end.node, end.offset] : null
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const { edge } = end
  let left = end.at + (before ? 1 : 0)
  if (!left) return [root, 0]
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const text = (node as Text).data, here = bare(text).length
    if (here < left) { left -= here; continue }
    for (let i = 0; i < text.length; i++) if (bare(text[i]!) && !--left) {
      const at = before ? i - edge.length : i + 1
      return [node, at >= 0 && text.startsWith(edge, at) ? at + (before ? 0 : edge.length) : before ? i : i + 1]
    }
  }
  return null
}

export class LitWords extends Component<{ text: string; children: (root: RefObject<HTMLDivElement | null>) => ReactNode }> {
  root = createRef<HTMLDivElement>()
  override getSnapshotBeforeUpdate(was: { text: string }): Lit | null {
    const root = this.root.current, lit = was.text === this.props.text ? null : getSelection()
    if (!root || !lit?.rangeCount || !lit.anchorNode || !lit.focusNode) return null
    if (!root.contains(lit.anchorNode) && !root.contains(lit.focusNode)) return null
    const range = lit.getRangeAt(0), backwards = range.startContainer !== lit.anchorNode || range.startOffset !== lit.anchorOffset
    return {
      anchor: end(root, lit.anchorNode, lit.anchorOffset, !backwards), focus: end(root, lit.focusNode, lit.focusOffset, backwards),
      backwards, words: bare(range.toString()),
    }
  }
  override componentDidUpdate(_was: unknown, _state: unknown, lit: Lit | null) {
    const root = this.root.current, now = lit && getSelection()
    if (!root || !now) return
    // With nothing between them they are where a selection is about to begin: his mouse is down there.
    const anchor = place(root, lit.anchor, !lit.backwards), focus = lit.words ? place(root, lit.focus, lit.backwards) : anchor
    if (!anchor || !focus) return
    const range = document.createRange(), [from, to] = lit.backwards ? [focus, anchor] : [anchor, focus]
    range.setStart(...from)
    range.setEnd(...to)
    // Other words now: those he did not select.
    if (bare(range.toString()) === lit.words) now.setBaseAndExtent(...anchor, ...focus)
  }
  override render() { return this.props.children(this.root) }
}
