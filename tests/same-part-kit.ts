// One look for one part: what is the same thing is drawn the same way on every surface (every-surface.browser.test.ts).
import type { Page } from 'playwright-core'
import type { Screen } from './surfaces-kit.ts'

type Look = { part: string; /** Where it stands. */ of: string; css: 'font' | 'borderRadius' | 'textTransform' | 'size'; look?: string; phone?: string }
/** What says which of a choice is chosen, a round one of one and a square one of several. */
const MARKS = '.settings-dot, .sheet-radio, .sheet-check, .forward-check'
/** A part that more than one surface draws, and the one look it has. */
const PARTS: Look[] = [
  { part: 'the title of a dialog', of: '.modal-header h2, .ask-title, .give-head h2', css: 'font', look: '20px/600/24px', phone: '17px/600/22px' },
  { part: 'a card in a list of the Inbox', of: '.inbox-panel .panel-body :is(.request-card, .inbox-card, .plan-list .db-card)', css: 'borderRadius', look: '12px' },
  // On a phone both are those of Discord's iPhone app.
  { part: 'a switch', of: '.settings-switch', css: 'size', phone: '56 by 28' },
  { part: 'the mark of a choice', of: MARKS, css: 'size', look: '20 by 20', phone: '24 by 24' },
]

/** What looks another way than the same part does elsewhere:
 *  - a letter in a circle that does not go with the size of the circle;
 *  - words of weight 900, which no rule asks for: a <b> in a title that is bold already;
 *  - a bot without the tag BOT;
 *  - the dot of a state beside another line of its row than the first;
 *  - on a phone the mark of a choice anywhere else than at the end of its row; several on one line are no rows, and have it first;
 *  - a question whose lines stand as close as the browser sets them. */
export const sameParts = (p: Page, screen: Screen): Promise<string[]> => p.evaluate(({ parts, marks, phone }) => {
  const out: string[] = []
  const shown = (el: Element) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().width > 0
  const words = (el: Element) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30)
  const name = (el: Element) => `${el.localName}${[...el.classList].slice(0, 2).map((c) => `.${c}`).join('')}`
  for (const { part, of, css, look, phone: onPhone } of parts) for (const el of document.querySelectorAll<HTMLElement>(of)) {
    const want = (phone && onPhone) || look
    if (!want || !shown(el)) continue
    const style = getComputedStyle(el), is = css === 'font' ? `${style.fontSize}/${style.fontWeight}/${style.lineHeight}` : css === 'size' ? `${el.offsetWidth} by ${el.offsetHeight}` : style[css]
    if (is !== want) out.push(`${part}: ${name(el)} "${words(el)}" is ${is}, not ${want}`)
  }
  if (phone) for (const mark of document.querySelectorAll(marks)) {
    const row = mark.parentElement!, from = mark.getBoundingClientRect().left, { top } = row.getBoundingClientRect()
    if ([...row.parentElement!.children].some((el) => el !== row && shown(el) && Math.abs(el.getBoundingClientRect().top - top) < 4)) continue
    if (shown(mark) && [...row.children].some((el) => el !== mark && shown(el) && el.getBoundingClientRect().right > from)) out.push(`the mark of "${words(row)}" does not end its row`)
  }
  for (const el of document.querySelectorAll<HTMLElement>('.avatar:not(img)')) {
    const wide = el.offsetWidth, is = parseFloat(getComputedStyle(el).fontSize), want = Math.max(wide * 0.4, wide / 4 + 6)
    if (el.textContent && shown(el) && !el.closest('[data-leaving], [data-arrives]') && Math.abs(is - want) > 0.6) out.push(`a circle of ${wide} has a letter of ${is}, not ${want}: ${name(el.parentElement!)}`)
  }
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), read = new Set<Element>()
  for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
    const el = node.parentElement!
    if (!node.data.trim() || read.has(el) || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
    read.add(el)
    if (Number(getComputedStyle(el).fontWeight) > 800) out.push(`${name(el)} "${words(el)}" is bolder than bold`)
    if (/^bot$/i.test(node.data.trim()) && !el.matches('.bot-tag')) out.push(`${name(el)} says ${node.data.trim()} without the tag of a bot`)
  }
  for (const el of document.querySelectorAll('.modal p, .confirm-card p')) if (shown(el) && words(el) && getComputedStyle(el).lineHeight === 'normal') out.push(`"${words(el)}" has no line height`)
  for (const dot of document.querySelectorAll('.st')) {
    const box = dot.getBoundingClientRect()
    if (!shown(dot) || box.width > 10) continue
    let lines: DOMRect[] = []
    for (let row = dot.parentElement; row && !lines.length && row.getBoundingClientRect().height < 220; row = row.parentElement) {
      const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), range = document.createRange()
      while (walk.nextNode()) {
        if (!walk.currentNode.textContent!.trim() || !walk.currentNode.parentElement!.checkVisibility({ visibilityProperty: true })) continue
        range.selectNodeContents(walk.currentNode)
        lines.push(...[...range.getClientRects()].filter((r) => r.width > 1 && r.height > 4 && r.left >= box.right - 1 && r.left - box.right < 40))
      }
      if (lines.length) {
        // (A row of two lines has it on the middle of both.)
        const first = lines.reduce((a, b) => (b.top < a.top ? b : a)), last = lines.reduce((a, b) => (b.bottom > a.bottom ? b : a)), middle = box.top + box.height / 2, two = row.closest('.run-row, .today-row, .service-row.two')
        const off = Math.min(Math.abs(first.top + first.height / 2 - middle), two ? Math.abs((first.top + last.bottom) / 2 - middle) : Infinity)
        if (off > 2.5) out.push(`the dot of ${name(row)} "${words(row)}" is ${Math.round(off)} beside its first line`)
      }
    }
    lines = []
  }
  return [...new Set(out)]
}, { parts: PARTS, marks: MARKS, phone: screen === 'phone' })
