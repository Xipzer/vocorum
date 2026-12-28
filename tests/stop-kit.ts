// What stops or ends something is drawn one way on every surface (web/src/StopButton.tsx): on the neutral ground, with its word in
// red. In a line of text, and in a job's row on a computer, only the word is red; its sign alone, on a row of signs, is a softer
// red, and on a run in Agents, where it stands for the word, the same. A row of a card that ends something has its words in red, on the ground of the card. Read on the page (every-surface.browser.test.ts, stop-buttons.browser.test.ts), and in the sources (stop-source-kit.ts).
import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { ELSEWHERE, STOPS } from './stop-source-kit.ts'

const SIGN = /\bstop: '([^']+)'/.exec(fs.readFileSync(path.resolve(import.meta.dirname, '../web/src/icons.tsx'), 'utf8'))![1]!

export type Stop = { name: string; as: 'button' | 'word' | 'sign'; wrong: string[] }
/** Every button on the page that stops or ends something, a job's Cancel too, and what of it is drawn another way. */
export const drawnStops = (p: Page): Promise<Stop[]> => p.evaluate(({ sign, words, elsewhere }) => {
  const like = (look: string) => { const one = document.createElement('button'); one.className = look; document.body.append(one); const { color, backgroundColor } = getComputedStyle(one); one.remove(); return { color, ground: backgroundColor } }
  const red = like('button soft-danger').color, soft = like('icon-button soft-danger').color, none = like('icon-button').ground
  const grey = (c: string) => { const [r, g, b] = c.match(/[\d.]+/g)!.map(Number) as [number, number, number]; return c !== none && Math.max(r, g, b) - Math.min(r, g, b) <= (c.startsWith('color(') ? 0.05 : 12) }
  return [...document.querySelectorAll<HTMLButtonElement>('button, a.button, [role=button]')].flatMap((el) => {
    const text = el.innerText.trim().replace(/\s+/g, ' '), name = el.getAttribute('aria-label') || text
    const stops = [name, text].some((one) => new RegExp(words).test(one)) || el.closest('.job-cancel') || [...el.querySelectorAll('path')].some((x) => x.getAttribute('d') === sign)
    if (!stops || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !el.offsetWidth || el.closest('[role^=menuitem]') || new RegExp(elsewhere).test(el.className)) return []
    // The answer to its question is filled red.
    if (el.matches('.danger') && el.closest('.confirm-card, .settings-confirm, .hold-row-inline')) return []
    const as = el.matches('.icon-button') ? 'sign' as const : el.matches('.button') ? 'button' as const : 'word' as const, want = as === 'sign' && !el.closest('.run-tools') ? soft : red
    const says = `"${name}" (${el.localName}${[...el.classList].map((c) => `.${c}`).join('')})`, wrong: string[] = []
    const row = el.matches('.settings-item.act')
    if (as === 'word' && !row && !el.matches('.link-button, .line-link, .job-row .job-stop')) wrong.push(`${says} is no button of the app`)
    for (const part of [el, ...el.querySelectorAll<HTMLElement>('*')]) {
      if (part.localName === 'svg' ? part.matches('.send-mark') : part.matches('.visually-hidden') || ![...part.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue
      const is = getComputedStyle(part).color
      if (is !== want && !(as === 'sign' && el.disabled)) wrong.push(`${says} is ${is}, not ${want}`)
    }
    // One cell of a joined strip stands on the ground of that.
    const strip = getComputedStyle(el.parentElement!), own = getComputedStyle(el).backgroundColor, ground = as === 'button' && own === none && strip.overflow !== 'visible' ? strip.backgroundColor : own
    if (!row && (as === 'button' ? !grey(ground) : ground !== none)) wrong.push(`${says} stands on ${ground}, ${as === 'button' ? 'not on the ground of a button' : 'and has no ground of its own elsewhere'}`)
    return [{ name, as, wrong: [...new Set(wrong)] }]
  })
}, { sign: SIGN, words: STOPS.source, elsewhere: ELSEWHERE.source })
export const stops = async (p: Page) => (await drawnStops(p)).flatMap((one) => one.wrong)
/** Whether a finger's press reaches it over 44 round its middle, which is more than is drawn. */
export const reached = (one: Locator) => one.evaluate((el) => { const r = el.getBoundingClientRect(); return [-21, 0, 21].every((dy) => el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2 + dy))) })
