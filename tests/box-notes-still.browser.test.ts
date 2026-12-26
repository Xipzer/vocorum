// The notes over the message box leap nowhere (R231): the question about a key, its form, and the box as it takes words
// and lets them go; at the end of the chat and further up in it.
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { leaps, watchLeaps, type Leap } from './leaps-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 90_000)
afterAll(async () => { if (f) await f.stop() })
const KEY = `ANTHROPIC_KEY=${['sk', 'ant', 'api03'].join('-')}-Q7mZx2Lp9VtR4wYc8NbD1fHs6KjE3gAu0001abcdEFGH`

for (const [name, size, how] of [['computer', 'desktop', {}], ['iPad', { width: 1032, height: 1376 }, { touch: true, ios: true }], ['phone', 'phone', { ios: true }]] as const)
  for (const up of [false, true]) test.skipIf(!behaviour)(`the question about a key leaps nowhere, ${name}, ${up ? 'further up the chat' : 'at its end'}`, async () => {
    const chat = await f.demo.kimaki.threads.create({ name: `Harbour ${name} ${up}` }) as ThreadChannel
    for (let i = 0; i < 40; i++) await chat.send(`Entry ${i} of the harbour log.\n\nThe tide stood at mark ${i}.`)
    const p = await f.page(size as never, {}, { ...how, motion: true } as never)
    try {
      await f.go(p, `#/c/${chat.id}`)
      await p.locator('.chat-history .message').last().waitFor()
      if (up) await p.locator('.chat-history').evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); el.scrollTop -= 900 })
      const box = p.locator('.composer textarea').first(), bar = p.locator('.secret-bar'), found: Record<string, Leap[]> = {}
      const step = async (what: string, act: () => Promise<unknown>) => {
        await p.waitForTimeout(500)
        await watchLeaps(p, '.chat')
        await act()
        await p.waitForTimeout(700)
        const all = (await leaps(p)).found
        if (all.length) found[what] = all
      }
      const send = async () => {
        if (name === 'computer') await box.press('Enter')
        else await p.locator('.composer').getByRole('button', { name: 'Send', exact: true }).click()
        await bar.waitFor()
      }
      await box.click()
      await step('written', () => box.fill(KEY))
      await step('asked', send)
      await step('cancelled', () => bar.getByRole('button', { name: 'Cancel' }).click())
      await step('asked again', send)
      await step('form', () => bar.getByRole('button', { name: 'Move to vault' }).click())
      await step('back', () => bar.getByRole('button', { name: 'Back' }).click())
      await step('cancelled again', () => bar.getByRole('button', { name: 'Cancel' }).click())
      expect(found).toEqual({})
    } finally { await p.context().close() }
  }, 60_000)
