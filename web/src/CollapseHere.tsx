import { useEffect, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { isEnd, type Following } from './follow.ts'
import { Icon } from './icons.tsx'
import { listen } from './perf.ts'
import { unfolded } from './unfold.ts'

// Only the chat's own disclosures. Never treat arbitrary aria-expanded
// controls (especially message actions) as folds.
const toggles = '.relay > button.relay-toggle, .message > button.steps, .message-body > .steps > button, .codeblock > button.codeblock-fold'
// What it folds: the block it stands in, over the line of another agent's words the one that line stands in.
const boxOf = (toggle: Element) => (toggle.closest('.message-body > .steps') ?? toggle).parentElement!
type Block = { toggle: HTMLButtonElement; box: HTMLElement; name: string; key: number }

function inView(pane: HTMLElement, block: Block) {
  const { toggle, box } = block
  if (!pane.contains(toggle) || !toggle.matches(toggles) || boxOf(toggle) !== box || toggle.disabled || toggle.ariaExpanded !== 'true') return false
  const view = pane.getBoundingClientRect(), body = box.getBoundingClientRect(), button = toggle.getBoundingClientRect()
  if (body.height <= view.height || body.bottom <= view.top) return false
  // Code has its own Show less at the foot, and Copy at the top.
  if (box.classList.contains('codeblock')) {
    const tools = box.querySelector('.codeblock-tools')
    return !!tools && tools.getBoundingClientRect().bottom <= view.top && button.top >= view.bottom
  }
  return button.bottom <= view.top
}

// The shortcut lives beside the title, outside the selectable transcript.
// Only expanded blocks need measuring. Reuse the existing toggle so folding
// never copies the prompt, parses it again or owns another expansion state.
export function CollapseHere({ pane, content, follow }: {
  pane: RefObject<HTMLDivElement | null>; content: RefObject<HTMLDivElement | null>; follow: Following
}) {
  const [active, setActive] = useState<Block | null>(null)
  useEffect(() => {
    const list = pane.current, rows = content.current
    if (!list || !rows) return
    const open = new Map<HTMLButtonElement, Block>()
    let serial = 0
    let unlisten: (() => void) | null = null
    const check = () => {
      let next: Block | null = null
      for (const [toggle, block] of open) {
        if (!rows.contains(toggle) || toggle.ariaExpanded !== 'true') {
          size.unobserve(block.box)
          open.delete(toggle)
        } else if (inView(list, block) && (!next || block.box.contains(next.box))) next = block
      }
      setActive(next)
      if (!open.size) {
        unlisten?.()
        unlisten = null
        size.disconnect()
      }
    }
    const size = new ResizeObserver(check)
    const watch = (toggle: HTMLButtonElement) => {
      if (toggle.ariaExpanded !== 'true' || open.has(toggle)) return
      const box = boxOf(toggle)
      const name = box.classList.contains('codeblock') ? 'code' : toggle.matches('.message > .steps') ? 'of these steps' : 'of this message'
      if (!open.size) {
        size.observe(list)
        size.observe(rows)
        unlisten = listen(list, 'scroll', check, { passive: true })
      }
      open.set(toggle, { toggle, box, name, key: ++serial })
      size.observe(box)
    }
    rows.querySelectorAll<HTMLButtonElement>(toggles).forEach(watch)
    const changes = new MutationObserver(entries => {
      for (const { target } of entries) {
        if (target instanceof HTMLButtonElement && target.matches(toggles)) watch(target)
      }
      if (open.size) check()
    })
    changes.observe(rows, { subtree: true, attributeFilter: ['aria-expanded', 'disabled'] })
    return () => { changes.disconnect(); size.disconnect(); unlisten?.() }
  }, [pane, content])

  if (!active) return null
  const collapse = () => {
    const list = pane.current
    if (!list || !inView(list, active)) return
    const { box, toggle } = active
    const view = list.getBoundingClientRect(), bottom = box.getBoundingClientRect().bottom
    const pinned = isEnd(list)
    follow.stop(list)
    flushSync(() => toggle.click())
    if (!list.contains(toggle) || toggle.ariaExpanded !== 'false') return
    // What he reads stays where it is: nothing is on its way from where it stood.
    unfolded(list)
    // Keep visible following text at its old Y. In the middle of a huge
    // block the surviving anchor is its own disclosure, just inside the pane.
    const r = toggle.getBoundingClientRect()
    const delta = bottom <= view.bottom ? box.getBoundingClientRect().bottom - bottom : r.top - view.top - 8
    follow.scroll(list, pinned ? list.scrollHeight : list.scrollTop + delta)
    follow.settle(list)
    toggle.focus({ preventScroll: true })
  }
  return <button key={active.key} type="button" className="collapse-here" aria-label={`Show less ${active.name}`} aria-expanded="true" onClick={collapse}>
    <span>Show less</span><Icon name="chevron" size={14} />
  </button>
}
