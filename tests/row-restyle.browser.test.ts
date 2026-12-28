// A message that arrives restyles itself, not the page, and so does the app as he leaves it or comes back. One selector whose :has() looks for any button or link,
// or whose :has() reaches every child of a box, makes the browser work the whole page's styles out again for each
// added row: at phone width WebKit took about 40 ms a message in a chat of 50. Measured against a full restyle of
// the same page, so the machine's speed does not matter.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Harbour survey' })
  thread = t.id
  for (let i = 0; i < 48; i++) await t.send(i % 3 ? `Chart ${i} is **drawn**, see https://example.org/${i}` : `- depth ${i}\n- tide \`${i}\`\n\n| Bay | Depth |\n| --- | --- |\n| North | ${i} |`)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const [name, size, opts] of [['phone app', { width: 440, height: 956 }, { ios: true, touch: true }], ['narrow window', { width: 440, height: 956 }, {}], ['iPad', { width: 1032, height: 1376 }, { ios: true, touch: true }], ['computer', 'desktop', {}]] as const) {
  test.skipIf(!ready)(`${name}: a new row's styles cost a small part of the page's`, async () => {
    const p = await f.page(size, {}, opts)
    try {
      await f.go(p, `#/c/${thread}`)
      await p.locator('.message').last().waitFor()
      await p.waitForTimeout(1000)
      // With a pointer over the chat, as on a computer or an iPad's trackpad.
      await p.mouse.move(220, 400)
      const cost = await p.evaluate(() => {
        const last = [...document.querySelectorAll<HTMLElement>('.chat-history .message')].at(-1)!, box = document.querySelector<HTMLElement>('.chat-history')!
        const sheet = document.head.appendChild(document.createElement('style'))
        const timed = (change: () => void) => { const from = performance.now(); change(); void getComputedStyle(last).color; void box.scrollHeight; return performance.now() - from }
        const row = () => { const c = last.cloneNode(true) as HTMLElement, took = timed(() => last.after(c)); c.remove(); void box.scrollHeight; return took }
        let n = 0
        const page = () => timed(() => { sheet.textContent = `*, *::before, *::after { --restyle: ${n++}; }` })
        const middle = (one: () => number) => { one(); return Array.from({ length: 11 }, one).sort((a, b) => a - b)[5]! }
        // An older page: forty rows put in above.
        const first = document.querySelector<HTMLElement>('.chat-history .message')!, some = [...document.querySelectorAll<HTMLElement>('.chat-history .message')].slice(-40)
        const older = () => { const add = some.map((r) => r.cloneNode(true) as HTMLElement), took = timed(() => first.before(...add)); add.forEach((r) => r.remove()); void box.scrollHeight; return took }
        // A menu, a sheet or a tip that closes leaves the end of the body.
        const closed = () => { const tip = document.body.appendChild(document.createElement('div')); void box.scrollHeight; return timed(() => tip.remove()) }
        // A menu or a sheet that opens comes to the end of the body.
        const opened = () => { const layer = document.createElement('div'); layer.className = 'sheet-layer'; const took = timed(() => document.body.append(layer)); layer.remove(); void box.scrollHeight; return took }
        // Another window takes the focus, or the app is put away, and he comes back.
        const away = () => timed(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')) }), back = () => timed(() => { document.hasFocus = () => true; window.dispatchEvent(new Event('focus')) })
        const left = middle(() => { const took = away(); back(); return took }), returned = middle(() => { away(); return back() })
        const out = { left, returned, row: middle(row), older: middle(older), closed: middle(closed), opened: middle(opened), page: middle(page) }
        sheet.remove()
        return out
      })
      if (process.env['RESTYLE_TO']) (await import('node:fs')).appendFileSync(process.env['RESTYLE_TO'], `${name} ${JSON.stringify(cost)}\n`)
      expect(cost.row / cost.page, JSON.stringify(cost)).toBeLessThan(0.25)
      expect(cost.left / cost.page, JSON.stringify(cost)).toBeLessThan(0.25)
      expect(cost.returned / cost.page, JSON.stringify(cost)).toBeLessThan(0.25)
      expect(cost.closed / cost.page, JSON.stringify(cost)).toBeLessThan(0.25)
      expect(cost.opened / cost.page, JSON.stringify(cost)).toBeLessThan(0.25)
      // WebKit asks each :has() again for every row of an older page: main took 0.34 to 0.7 of the page's time.
      if (engine === 'webkit') expect(cost.older / cost.page, JSON.stringify(cost)).toBeLessThan(0.3)
    } finally { await p.context().close() }
  }, 60_000)
}
