// A question's answers on a phone, on the Dashboard and in Agents: side by side while they fit, as under a message.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const LONG = ['Keep the old covers and publish the page today', 'Wait until the photographer has sent the new ones']
async function questions(where: 'dashboard' | 'agents', theme = 'vocorum') {
  const p = await f.page('phone', theme === 'vocorum' ? {} : { theme }, { ios: true })
  const since = new Date(Date.now() - 180_000).toISOString()
  const ask = (text: string, labels: string[]) => ({ text, messageId: '101', choices: labels.map((label, i) => ({ customId: `c${i}`, label, style: i ? 2 : 3 })) })
  const sessions = [
    { id: f.demo.thread.id, title: 'Publish the preview', state: 'waiting', since, machine: 'studio', ask: ask('Publish the preview now?', ['Yes', 'No']) },
    { id: f.demo.website.id, title: 'Review the cover', state: 'waiting', since, machine: 'studio', ask: ask('Which cover should the page have?', LONG) },
    { id: f.demo.kimaki.id, title: 'Tidy the notes', state: 'waiting', since, machine: 'studio', ask: ask('Which order?', ['A: by date', 'B: as it is now']) },
  ]
  await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [{ name: 'studio', online: true, waiting: 3, running: 0, failed: 0 }], sessions } }))
  await f.go(p, '#/overview')
  if (where === 'agents') {
    await p.locator('.chat-header .menu').first().tap()
    await p.locator('.agents-button').first().tap()
    await p.locator('.agents-panel').getByRole('tab', { name: /^Waiting/ }).tap()
  }
  const list = p.locator(where === 'agents' ? '.agents-panel' : '.chat.overview')
  await list.locator('.ov-choices').nth(2).waitFor()
  await p.waitForTimeout(400)
  return { p, list }
}

for (const where of ['dashboard', 'agents'] as const) {
  test.skipIf(!behaviour)(`${where}: short answers stand side by side, long ones each on a line`, async () => {
    const { p, list } = await questions(where)
    try {
      const boxes = await list.locator('.ov-choices').evaluateAll((all) => all.map((row) => [...row.querySelectorAll('.button')].map((el) => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top), height: b.height, over: b.right > row.getBoundingClientRect().right + 0.5 || el.scrollWidth > el.clientWidth } })))
      expect(boxes.map((row) => new Set(row.map((b) => b.top)).size)).toEqual([1, 2, 1])
      expect(boxes.flat().some((b) => b.over)).toBe(false)
      for (const b of boxes.flat()) expect(b.height).toBeGreaterThanOrEqual(32)
    } finally { await p.context().close() }
  }, 60_000)
  for (const theme of ['vocorum', 'light']) test.skipIf(!stills)(`stills: ${where}, ${theme}`, async () => {
    const { p } = await questions(where, theme)
    await still(p, `phone-answers-${where}-${theme}`)
    await p.context().close()
  }, 60_000)
}
