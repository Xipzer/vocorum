import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold, thread: string
const title = 'Compare the bay maps'
const command = 'ls survey_images'
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Harbour survey' })
  thread = t.id
  await t.send('The drawings are ready.')
  await t.send(`-# ┣ shell _${command}_`)
  await t.send(`-# ┣ shell _${title}_ (background)`)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) for (const size of ['desktop', 'large', 'phone']) {
  test.skipIf(!behaviour)(`Saved and live shell rows share type metrics, ${theme} ${size}`, async () => {
    const phone = size === 'phone'
    const p = await f.page(phone ? 'phone' : 'desktop', { theme, chatFont: size === 'large' ? '20' : '16' }, { ios: phone })
    if (engine === 'webkit') await pairedEvents(f, p)
    const tool = (id: string, title: string) => ({ id, name: 'shell', status: 'running', title })
    const view = { thread_id: thread, run: 'survey', seq: 1, reasoning: null, tools: [tool('a', title), tool('b', command)] }
    try {
      await p.route('**/client/overview', r => r.fulfill({ json: { machines: [], sessions: [{ id: thread, state: 'busy', since: new Date().toISOString(), title: 'Harbour survey', lastStep: title }] } }))
      await p.route(`**/client/threads/${thread}/live`, r => r.fulfill({ json: view }))
      await f.go(p, `#/c/${thread}`)
      await p.locator('.steps').last().waitFor()
      f.hub.events.send('THREAD_LIVE', { ...view, seq: 2 }, { channelId: thread })
      await f.hub.events.flush()
      const live = p.locator('.steps-live')
      await live.locator('.live-tool').first().waitFor()
      await p.evaluate(() => document.fonts.ready.then(() => {}))
      const metrics = (selector: string) => p.locator(selector).evaluateAll(rows => rows.map(row => {
        const measure = (element: Element) => {
          const style = getComputedStyle(element), rect = element.getBoundingClientRect()
          return { font: style.fontSize, line: style.lineHeight, weight: style.fontWeight, style: style.fontStyle, width: rect.width, height: rect.height, x: rect.left - row.getBoundingClientRect().left }
        }
        const text = row.querySelector('em,code')!
        return { tool: measure(row.querySelector('.step-tool')!), title: measure(text), value: text.textContent, height: row.getBoundingClientRect().height }
      }))
      const visible = await metrics('.steps-live .tool-shell')
      const folder = process.env['SHELL_ROWS']
      if (folder) await live.screenshot({ path: `${folder}/${theme}-${size}.png` })
      await p.locator('.steps').last().click()
      const expanded = await metrics('.steps-list .tool-shell, .steps-live .tool-shell')
      if (folder) fs.writeFileSync(`${folder}/${theme}-${size}.json`, JSON.stringify({ visible, expanded }))
      expect(visible.map(v => v.value)).toEqual([title, title, command])
      expect(expanded.map(v => v.value)).toEqual([command, title, title, command])
      // The saved row also has a trailing status. Use a short title so both
      // occupy one line even on the phone, then compare the actual text boxes.
      expect(visible[0]!.tool.font).toBe(phone ? '14px' : '13px')
      expect.soft(visible[1]).toEqual(visible[0])
      expect.soft(expanded[2]).toEqual(expanded[1])
      expect.soft(expanded[3]).toEqual(expanded[0])
      expect(visible[0]!.title.style).toBe('italic')
      expect(expanded[0]!.title.style).toBe('normal')
    } finally { await p.context().close() }
  }, 30_000)
}
