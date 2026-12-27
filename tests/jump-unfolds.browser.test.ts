// A search result inside something folded: the jump opens it, so the words he looked for are there to read.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

const lines = (n: number, from = 'Row') => Array.from({ length: n }, (_, i) => `${from} ${i}`)
const FOLDS = {
  'a relayed prompt': ['-# » Merged 2 queued messages', ...lines(9).map((l) => `-# ${l}`), '-# the lighthouse keeper'].join('\n'),
  'a long code block': ['```txt', ...lines(60), 'the lighthouse keeper', '```'].join('\n'),
}
for (const size of ['phone', 'desktop'] as const) for (const [what, text] of Object.entries(FOLDS)) test.skipIf(!behaviour)(`${size}: ${what} is open after a jump to it, and folds again by hand`, async () => {
  const room = await f.demo.website.threads.create({ name: `Harbour ${size} ${what}` })
  for (let i = 0; i < 12; i++) await room.send(lines(4, `Before ${i}`).join('\n'))
  const hit = await room.send(text)
  for (let i = 0; i < 12; i++) await room.send(lines(4, `After ${i}`).join('\n'))
  const p = await f.page(size)
  try {
    await f.go(p, `#/c/${room.id}`)
    await p.keyboard.press('Control+Shift+F')
    await p.locator('.search-page-field input').fill(`lighthouse in:${room.id}`)
    await p.locator(`[data-result="${hit.id}"]`).click()
    const row = p.locator(`#m-${hit.id}`), toggle = row.locator('.message-body > .steps > button, .codeblock-fold')
    await expect.poll(() => toggle.getAttribute('aria-expanded')).toBe('true')
    await p.waitForTimeout(900)
    // It was opened before it was placed: its start is in view.
    const top = await row.evaluate((el) => el.getBoundingClientRect().top - el.closest('.chat-history')!.getBoundingClientRect().top)
    expect(top).toBeGreaterThanOrEqual(-1)
    expect(top).toBeLessThan(500)
    await toggle.click()
    await expect.poll(() => toggle.getAttribute('aria-expanded')).toBe('false')
  } finally { await p.context().close() }
}, 60_000)
