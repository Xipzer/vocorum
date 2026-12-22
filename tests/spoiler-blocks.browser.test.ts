// A spoiler over whole blocks (a code block, a list, a heading, a quote) hides them all until it is pressed, on a
// phone as the app and on a desktop; pressing it moves nothing. The thread name offered from a message says Spoiler.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let thread: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Covers' })
  await t.send('Look: ||\n```ts\nconst secret = 1\n```\n# secret heading\n- secret item\n> secret quote\n|| after it')
  thread = t.id
  await f.demo.kimaki.send('||secret one\nsecret two|| the rest')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const phone of [true, false]) {
  test.skipIf(!ready)(`${phone ? 'phone as the app' : 'desktop'}: blocks in a spoiler are hidden until it is pressed, and stay in place`, async () => {
    const p = await f.page(phone ? 'phone' : 'desktop', {}, { ios: phone })
    try {
      await f.go(p, `#/c/${thread}`)
      const message = p.locator('.chat-history .message, .message', { hasText: 'after it' }).last()
      await message.waitFor()
      const readable = () => message.evaluate((el) => {
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let out = ''
        while (walk.nextNode()) {
          const at = walk.currentNode.parentElement!
          if (getComputedStyle(at).visibility !== 'hidden') out += `${walk.currentNode.textContent} `
        }
        return out.replace(/\s+/g, ' ')
      })
      expect(await readable()).toContain('after it')
      expect(await readable()).not.toContain('secret')
      expect(await readable()).not.toContain('||')
      const cover = message.getByRole('button', { name: 'Show spoiler' })
      const box = () => message.locator('.spoiler').boundingBox()
      const before = await box()
      expect(before!.width).toBeLessThanOrEqual((await message.boundingBox())!.width)
      if (phone) await cover.tap()
      else {
        await cover.focus()
        await p.keyboard.press('Enter')
      }
      await expect.poll(readable).toContain('secret item')
      for (const word of ['const secret', 'secret heading', 'secret quote']) expect(await readable()).toContain(word)
      expect(await box()).toEqual(before)
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!ready)('Create Thread offers "Spoiler" for a spoiler that runs over lines, not its first line', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.message', { hasText: 'the rest' }).last().click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Create Thread' }).click()
    expect(await p.getByRole('dialog', { name: 'Create Thread' }).getByRole('textbox').inputValue()).toBe('Spoiler the rest')
  } finally { await p.context().close() }
}, 60_000)
