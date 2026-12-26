// A list of choices in a message that is edited while someone uses it: a new caption changes nothing,
// other labels under the same values make it another list, with nothing picked.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`a list edited to other choices drops the pick from the old one: ${size}`, async () => {
    const p = await f.page(size, {}, { touch: size === 'phone', ios: size === 'phone' })
    const gate = Promise.withResolvers<void>()
    const posted: string[][] = []
    try {
      const thread = await f.demo.kimaki.threads.create({ name: `Select ${size}` })
      const choices = (flip: boolean, caption: string) => ({ content: caption, components: [{ type: 1, components: [{
        type: 3, custom_id: 'colours', placeholder: 'Colour', options: [
          { label: flip ? 'Blue' : 'Red', value: 'one' }, { label: flip ? 'Red' : 'Blue', value: 'two' },
        ],
      }] }] })
      const message = await thread.send(choices(false, 'Original') as never)
      await p.route('**/client/interactions**', async r => {
        posted.push(r.request().postDataJSON().values)
        await gate.promise
        await r.fulfill({ json: { type: 6, acknowledged: true, data: null, interactionId: '30002' } })
      })
      await f.go(p, `#/c/${thread.id}`)
      const row = p.locator(`#m-${message.id}`), field = row.locator('.select-trigger')
      const blue = p.getByRole('option', { name: 'Blue', exact: true })
      await field.click()
      await blue.waitFor()
      await message.edit(choices(false, 'New caption') as never)
      await row.getByText('New caption').waitFor()
      expect(await blue.isVisible()).toBe(true)
      await blue.click()
      await expect.poll(() => posted.length).toBe(1)
      await message.edit(choices(true, 'New choices') as never)
      await row.getByText('New choices').waitFor()
      expect(await field.getAttribute('aria-busy')).toBe('true')
      await field.click()
      expect(await blue.count()).toBe(0)
      gate.resolve()
      await expect.poll(() => field.getAttribute('aria-busy')).toBe('false')
      expect(await field.locator('span').first().textContent()).toBe('Colour')
      for (const count of [2, 3]) {
        await field.click()
        await blue.click()
        await expect.poll(() => posted.length).toBe(count)
        await expect.poll(() => field.getAttribute('aria-busy')).toBe('false')
        expect(await field.locator('span').first().textContent()).toBe('Blue')
      }
      expect(posted).toEqual([['two'], ['one'], ['one']])
    } finally {
      gate.resolve()
      await p.context().close()
    }
  }, 45_000)
}

test.skipIf(!behaviour || engine !== 'chromium')('a pick still on its way as the list changes is not sent as an answer to the new one', async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  const posted: string[][] = []
  try {
    const thread = await f.demo.kimaki.threads.create({ name: 'Select late' })
    const choices = (first: string, second: string, caption: string) => ({ content: caption, components: [{ type: 1, components: [{
      type: 3, custom_id: 'colours', placeholder: 'Colour', options: [{ label: first, value: 'one' }, { label: second, value: 'two' }],
    }] }] })
    const message = await thread.send(choices('Red', 'Blue', 'Original') as never)
    await p.route('**/client/interactions**', async r => {
      posted.push(r.request().postDataJSON().values)
      await r.fulfill({ json: { type: 6, acknowledged: true, data: null, interactionId: '30002' } })
    })
    await f.go(p, `#/c/${thread.id}`)
    const row = p.locator(`#m-${message.id}`)
    await row.locator('.select-trigger').click()
    const blue = p.getByRole('option', { name: 'Blue', exact: true })
    await blue.waitFor()
    await p.waitForTimeout(600)
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Animation.enable')
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.02 })
    await blue.click()
    await message.edit(choices('Blue', 'Red', 'New choices') as never)
    await row.getByText('New choices').waitFor()
    expect(posted).toEqual([])
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 })
    await p.waitForTimeout(800)
    expect(posted).toEqual([])
    expect(await row.locator('.select-trigger span').first().textContent()).toBe('Colour')
  } finally { await p.context().close() }
}, 45_000)
