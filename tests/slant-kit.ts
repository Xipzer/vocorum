import type { Page } from 'playwright-core'

/** Slanted letters their own box cuts: such a letter leans over the end of its line, and `overflow` cuts there ("kimaki" lost
 *  the dot of its last i). Words that end in an ellipsis are cut on purpose. */
export const cutSlant = (p: Page) => p.evaluate(() => {
  const pen = document.createElement('canvas').getContext('2d')!, found: string[] = []
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let text = texts.nextNode(); text; text = texts.nextNode()) {
    const on = text.parentElement!, words = text.textContent!.trim(), look = getComputedStyle(on)
    if (!words || look.fontStyle !== 'italic' || !on.checkVisibility()) continue
    let box: HTMLElement | null = on
    while (box && getComputedStyle(box).overflowX === 'visible') box = box.parentElement
    const all = document.createRange()
    all.selectNodeContents(text)
    const lines = [...all.getClientRects()]
    if (!box || !lines.length) continue
    pen.font = look.font
    const edge = getComputedStyle(box), { left, right } = box.getBoundingClientRect(), first = pen.measureText(words[0]!), last = pen.measureText(words.at(-1)!)
    const end = lines.at(-1)!.right, over = end + last.actualBoundingBoxRight - last.width - (right - parseFloat(edge.borderRightWidth))
    const start = lines[0]!.left, before = left + parseFloat(edge.borderLeftWidth) - (start - first.actualBoundingBoxLeft)
    if (over > 0.35 && end <= right + 0.6) found.push(`the last letter of "${words.slice(-20)}" loses ${over.toFixed(1)} px`)
    if (before > 0.35 && start >= left - 0.6) found.push(`the first letter of "${words.slice(0, 20)}" loses ${before.toFixed(1)} px`)
  }
  return found
})
