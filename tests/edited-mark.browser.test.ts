// "(edited)" shows once: at the end of the last line of text, and under a message that ends in a code block or a list.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: the edited mark stands in the text, or under what is not text`, async () => {
  const p = await f.page(size)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.composer textarea').first()
    const mark = (text: string) => p.locator('.message', { hasText: text }).last().evaluate((el) => {
      const line = el.querySelector('.markdown > .paragraph:last-child')
      return { inline: line ? getComputedStyle(line, '::after').content : 'none', under: getComputedStyle(el.querySelector('.edited-tail')!).display }
    })
    for (const [before, after, inline] of [['Tide', 'Tide tables', true], ['Chart', 'Chart\n```\nnorth bay\n```', false], ['Depth', 'Depth\n- nine\n- ten', false]] as const) {
      await box.fill(before)
      if (size === 'phone') await p.locator('.composer').getByRole('button', { name: 'Send', exact: true }).click()
      else await box.press('Enter')
      const sent = await expect.poll(async () => (await f.demo.kimaki.messages.fetch({ limit: 10 })).find((m) => m.content === before)?.id).toBeTruthy().then(async () => (await f.demo.kimaki.messages.fetch({ limit: 10 })).find((m) => m.content === before)!.id)
      // The hub keeps a message before it tells of it: an edit in between would be told first.
      await p.locator(`#m-${sent}`).waitFor()
      const res = await p.evaluate(([c, m, content]) => fetch(`/client/channels/${c}/messages/${m}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) }).then((r) => r.status), [f.demo.kimaki.id, sent, after])
      expect(res).toBeLessThan(300)
      await p.locator(`#m-${sent} .edited-tail`).waitFor({ state: 'attached' })
      expect(await mark(before)).toEqual(inline ? { inline: '" (edited)"', under: 'none' } : { inline: 'none', under: 'block' })
    }
  } finally { await p.context().close() }
}, 60_000)
