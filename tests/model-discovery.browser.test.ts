import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel, seedThreads } from './kimaki-model-bot.ts'

let f: Fold, id: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await kimakiModel(f.demo)
  const [thread] = await seedThreads(f.demo, [{ name: 'Cold model list', model: 'anthropic/claude-opus-5-5' }])
  id = thread!.id
}, 60_000)
afterAll(async () => { await f?.stop() })

for (const size of ['phone', 'desktop'] as const) for (const grows of [true, false]) {
  test.skipIf(!behaviour)(`${size}: the open Model sheet ${grows ? 'recovers after a short page' : 'keeps a genuinely small list'}`, async () => {
    const phone = size === 'phone'
    const theme = grows === phone ? 'vocorum' : 'dark'
    const p = await f.page(size, { theme }, { ios: phone })
    const choices = [{ name: 'Anthropic · Claude Opus 5.5', value: 'anthropic/claude-opus-5-5' }]
    const extra = { name: 'Local · Fast', value: 'local/fast' }
    let reads = 0, writes = 0
    p.setDefaultTimeout(4500)
    try {
      await f.go(p, `#/c/${id}`)
      const chip = p.locator('.model-badge .model-name').last()
      await chip.waitFor()
      await p.route('**/client/commands', r => { writes++; return r.abort() })
      await p.route('**/client/autocomplete', async r => {
        const { channelId, focused, options } = r.request().postDataJSON()
        if (channelId !== id || focused !== 'model' || options[0]?.value !== '') return r.continue()
        reads++
        return r.fulfill({ json: { choices: grows && reads > 1 ? [...choices, extra] : choices } })
      })
      if (phone) await chip.tap(); else await chip.click()
      const sheet = p.locator('.sheet-layer .sheet').last()
      const shown = await sheet.elementHandle()
      await sheet.getByRole('menuitem', { name: 'Anthropic', exact: true }).waitFor()
      const local = sheet.getByRole('menuitem', { name: 'Local', exact: true })
      if (grows) await local.waitFor()
      expect(await local.count()).toBe(grows ? 1 : 0)
      expect(await shown!.evaluate(el => el.isConnected)).toBe(true)
      expect(reads).toBe(2)
      expect(writes).toBe(0)
      const shots = process.env['HUB_SCREENSHOTS']
      if (shots) await p.screenshot({ path: `${shots}/${size}-${theme}-discovery.png`, animations: 'disabled' })
      await sheet.getByRole('menuitem', { name: 'Anthropic', exact: true }).click()
      await p.getByRole('menuitemradio', { name: /Claude Opus/, checked: true }).waitFor()
    } finally { await p.context().close() }
  })
}
