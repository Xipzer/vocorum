// A code block's copy button is a small control in the chat, so it wears the theme's own control
// fill at rest, hovered and pressed, and the icon colours of the other icon buttons: never a box
// tinted with the accent unless the theme's own buttons carry it (it was a navy
// accent-tinted tile with a white icon on a grey code block). Every theme, on a computer
// (hovered, pressed, copied, keyboard focus) and on a phone (shown at rest, and a tap leaves no
// hover behind). CODE_SHOTS=1 keeps a still of each beside the run's traces. FOLD_WEB=<dist> runs it against another build.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let chat: string
let id: string
let one: string

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const ch = await f.demo.kimaki.threads.create({ name: 'Code tools' })
  id = (await ch.send(['```sh', 'pnpm build', 'git status --short', '```'].join('\n'))).id
  one = (await ch.send(['```sh', 'pnpm test', '```'].join('\n'))).id
  await ch.send('Built.')
  chat = ch.id
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const THEMES = ['vocorum', 'light', 'ash', 'dark', 'onyx'] as const
type Look = { bg: string; ink: string }

// The theme's own control colours, resolved where the block is drawn.
const want = (p: Page) => p.locator(`[id="m-${id}"] .codeblock`).first().evaluate((block) => {
  const e = document.createElement('i')
  block.append(e)
  const read = (v: string, prop: 'backgroundColor' | 'color') => { e.style.background = e.style.color = ''; if (prop === 'color') e.style.color = `var(${v})`; else e.style.background = `var(${v})`; return getComputedStyle(e)[prop] }
  const out = {
    rest: { bg: read('--button-fill, var(--fill-control-hover)', 'backgroundColor'), ink: read('--text-muted', 'color') },
    hover: { bg: read('--button-fill-hover', 'backgroundColor'), ink: read('--text-strong', 'color') },
    press: { bg: read('--button-fill-press', 'backgroundColor'), ink: read('--text-strong', 'color') },
    ring: read('--accent-mark', 'color'),
  }
  e.remove()
  return out
})
const look = (p: Page): Promise<Look & { shown: string; outline: string }> => p.locator(`[id="m-${id}"] .codeblock-copy`).first().evaluate((el) => {
  const s = getComputedStyle(el)
  return { bg: s.backgroundColor, ink: s.color, shown: getComputedStyle(el.parentElement!).opacity, outline: s.outlineStyle === 'none' ? 'none' : `${s.outlineStyle} ${s.outlineColor}` }
})
const open = async (p: Page) => {
  await p.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } })
  })
  await f.go(p, `#/c/${chat}`)
  await p.locator(`[id="m-${id}"] .codeblock-copy`).first().waitFor({ state: 'attached' })
  await p.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' })
}
const shot = async (p: Page, name: string) => {
  const dir = process.env['CODE_SHOTS'] && process.env['DEVICE_TRACES']
  if (dir) await p.locator(`[id="m-${id}"] .codeblock`).first().screenshot({ path: `${dir}/${name}.png` })
}

for (const theme of THEMES) {
  test.skipIf(!ready)(`${theme}, computer: the copy button wears the theme's control fill at rest, hovered, pressed and copied`, async () => {
    const p = await f.page({ width: 1280, height: 800 }, { theme })
    try {
      await open(p)
      const block = p.locator(`[id="m-${id}"] .codeblock`).first()
      const copy = block.locator('.codeblock-copy')
      const w = await want(p)
      const code = block.locator('pre code')
      await code.hover({ position: { x: 4, y: 4 } })
      await shot(p, `${theme}-computer-rest`)
      const room = await copy.evaluate((el) => { const b = el.getBoundingClientRect(), r = el.closest('.codeblock')!.getBoundingClientRect(); return [b.top - r.top, r.right - b.right].map((n) => Math.round(n * 2) / 2) })
      expect(room[0], 'as far from the top as from the right').toBe(room[1])
      expect(await look(p), 'at rest').toMatchObject({ ...w.rest, shown: '1' })
      await copy.hover()
      await shot(p, `${theme}-computer-hover`)
      expect(await look(p), 'hovered').toMatchObject(w.hover)
      await p.mouse.down()
      expect(await look(p), 'pressed').toMatchObject(w.press)
      await p.mouse.up()
      await block.getByRole('button', { name: 'Copied' }).waitFor()
      expect(await look(p), 'copied, still hovered').toMatchObject(w.hover)
      await code.hover({ position: { x: 4, y: 4 } })
      expect(await look(p), 'copied, at rest').toMatchObject(w.rest)
      await shot(p, `${theme}-computer-copied`)
      // Keyboard focus: the same ring as every other control, over the same fill.
      // Reached with Tab from a control placed just before it, as a keyboard would.
      await p.mouse.move(0, 0)
      await copy.evaluate((el) => { const from = document.createElement('button'); from.id = 'tab-from'; el.before(from); from.focus() })
      await p.keyboard.press('Tab')
      expect(await copy.evaluate((el) => document.activeElement === el)).toBe(true)
      await p.evaluate(() => document.getElementById('tab-from')?.remove())
      expect(await look(p), 'focused').toMatchObject({ ...w.rest, shown: '1', outline: `solid ${w.ring}` })
      await shot(p, `${theme}-computer-focus`)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`${theme}, phone: the copy button shows at rest in the theme's fill, and a tap leaves no hover`, async () => {
    const p = await f.page('phone', { theme }, { touch: true, ios: true })
    try {
      await open(p)
      const block = p.locator(`[id="m-${id}"] .codeblock`).first()
      await block.scrollIntoViewIfNeeded()
      const w = await want(p)
      await shot(p, `${theme}-phone-rest`)
      expect(await look(p), 'at rest').toMatchObject({ ...w.rest, shown: '1' })
      await block.locator('.codeblock-copy').tap()
      await block.getByRole('button', { name: 'Copied' }).waitFor()
      // A finger leaves at most the pressed look (as every control here), never the hover look.
      const tapped = await look(p)
      expect([w.rest.bg, w.press.bg], 'after a tap').toContain(tapped.bg)
      if (w.hover.bg !== w.press.bg) expect(tapped.bg).not.toBe(w.hover.bg)
      await shot(p, `${theme}-phone-copied`)
    } finally { await p.context().close() }
  }, 60_000)
}

// Every rule that paints the copy button, the markdown sheet's fallback included, takes its fill
// from the code tool tokens, and those come from the theme's buttons, not from the accent.
test.skipIf(!ready)('every copy button rule uses the theme control tokens, the fallback too', async () => {
  const p = await f.page({ width: 1280, height: 800 }, { theme: 'dark' })
  try {
    await open(p)
    const found = await p.evaluate(() => {
      const paints: string[] = [], tokens: string[] = []
      const walk = (rules: CSSRuleList) => {
        for (const rule of rules) {
          if (rule instanceof CSSStyleRule) {
            const bg = rule.style.getPropertyValue('background') || rule.style.getPropertyValue('background-color')
            if (rule.selectorText.includes('.codeblock-copy') && bg) paints.push(`${rule.selectorText} { ${bg} }`)
            for (const name of ['--code-tool-bg', '--code-tool-hover', '--code-tool-press']) {
              const value = rule.style.getPropertyValue(name)
              if (value) tokens.push(`${name}: ${value.trim()}`)
            }
          } else if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules)
        }
      }
      for (const sheet of document.styleSheets) { try { walk(sheet.cssRules) } catch { /* not ours */ } }
      return { paints, tokens }
    })
    expect(found.paints.length).toBeGreaterThanOrEqual(3)
    expect(found.paints.filter((rule) => !/var\(--code-tool-(bg|hover|press)\)/.test(rule))).toEqual([])
    expect(found.tokens.filter((t) => t.includes('accent'))).toEqual([])
    expect(found.tokens.map((t) => t.split(':')[0]).sort()).toEqual(['--code-tool-bg', '--code-tool-hover', '--code-tool-press'])
  } finally { await p.context().close() }
}, 60_000)

for (const name of ['a computer', 'a phone'] as const) {
  test.skipIf(!ready)(`${name}: the copy button stands as far from the card's top as from its right, on one line also from its foot`, async () => {
    const p = name === 'a phone' ? await f.page('phone', { theme: 'dark' }, { touch: true, ios: true }) : await f.page({ width: 1280, height: 800 }, { theme: 'dark' })
    try {
      await open(p)
      const gaps = (m: string) => p.locator(`[id="m-${m}"] .codeblock`).first().evaluate((el) => {
        const card = el.querySelector('pre')!.getBoundingClientRect(), b = el.querySelector('.codeblock-copy')!.getBoundingClientRect()
        return { top: b.top - card.top, right: card.right - b.right, foot: card.bottom - b.bottom, card: card.height }
      })
      const line = await gaps(one), more = await gaps(id)
      // Discord's iPhone sets code at 15 on a 20 line, 4 inside its rule (capture 016): one line is 30 tall, a computer's 34.
      const [gap, card, type] = name === 'a phone' ? [3, 30, '15px/20px'] : [5, 34, '14px/18px']
      expect(line).toEqual({ top: gap, right: gap, foot: gap, card })
      expect({ top: more.top, right: more.right }).toEqual({ top: gap, right: gap })
      expect(await p.locator(`[id="m-${id}"] .codeblock pre code`).first().evaluate((el) => { const s = getComputedStyle(el); return `${s.fontSize}/${s.lineHeight}` })).toBe(type)
    } finally { await p.context().close() }
  }, 30_000)
}
