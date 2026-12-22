// A command option whose choices the bot finds: a slow bot shows it is being asked, one that does not
// answer says so and can be asked again, and neither looks like "nothing to choose from".
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
  await f.demo.bot.application!.commands.create({ name: 'pick-one', description: 'Pick', options: [{ type: 3, name: 'item', description: 'Which', required: true, autocomplete: true }] }, f.hub.options.config.guildId)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: choices on their way, not answered, asked again`, async () => {
  const p = await f.page(size, { theme: size === 'phone' ? 'dark' : 'vocorum' })
  let answer: Record<string, unknown> | null = null, asked = 0
  const held = Promise.withResolvers<void>()
  try {
    await p.route('**/client/autocomplete', async r => {
      asked++
      if (asked === 1) await held.promise
      await r.fulfill({ json: answer })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    const box = p.locator('.composer textarea').first(), list = p.locator('.slash-choices')
    await box.fill('/pick-one')
    await p.getByRole('listbox', { name: 'Commands' }).locator('.slash-item').first().click()
    await p.getByRole('status', { name: 'Loading options' }).waitFor()
    answer = { choices: [], unanswered: true }
    held.resolve()
    const note = list.getByRole('alert')
    await note.waitFor()
    expect(await note.locator('.error-note-text').innerText()).toBe('Couldn’t load the options.')
    if (process.env['WALK_OUT']) { fs.mkdirSync(process.env['WALK_OUT'], { recursive: true }); await p.screenshot({ path: `${process.env['WALK_OUT']}/asking-${size}.png` }) }
    answer = { choices: [{ name: 'First', value: '1' }, { name: 'Second', value: '2' }] }
    await note.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => list.getByRole('option').allTextContents()).toEqual(['First', 'Second'])
    expect(await box.evaluate((el) => document.activeElement === el)).toBe(true)
    expect(asked).toBe(2)
  } finally { held.resolve(); await p.context().close() }
}, 60_000)
