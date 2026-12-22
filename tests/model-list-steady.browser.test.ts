// A thread's model list as long as a real one (12 providers, one with 40 models): the menu beside the
// providers stays in a short window and scrolls, and the search in Browse models stays where it is while the
// list under it goes and comes back shorter.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'
import { kimakiModel, seedThreads } from './kimaki-model-bot.ts'

const check = test.skipIf(!behaviour)
let f: Awaited<ReturnType<typeof startFold>>
let id: string

const makers = ['anthropic', ...Array.from({ length: 11 }, (_, i) => `maker-${i + 1}`)]
const list = makers.flatMap((maker, at) => Array.from({ length: at === 0 ? 40 : 3 }, (_, i) => ({ name: `${maker} · Model ${i + 1} of ${maker}`, value: `${maker}/model-${i + 1}` })))

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await kimakiModel(f.demo)
  id = (await seedThreads(f.demo, [{ name: 'Long model list', model: 'anthropic/model-7' }]))[0]!.id
}, 60_000)
afterAll(async () => f?.stop())

for (const size of ['desktop', 'phone'] as const) check(`${size}: a long model list stays in the window, and its search stays put while typing`, async () => {
  const height = size === 'desktop' ? 560 : 956
  const p = await f.page({ width: size === 'desktop' ? 1280 : 440, height }, { theme: 'dark' }, { touch: size === 'phone' })
  const shots = process.env['HUB_SCREENSHOTS']
  const shot = async (scene: string) => { if (shots) await p.screenshot({ path: `${shots}/${size}-${scene}.png`, animations: 'disabled' }) }
  try {
    await p.route('**/client/autocomplete', async (r) => {
      const { focused, options } = r.request().postDataJSON() as { focused: string; options: Array<{ name: string; value: string }> }
      if (focused !== 'model') return r.fallback()
      const typed = options.find((o) => o.name === 'model')!.value.toLowerCase()
      const choices = typed === ':providers:' ? makers.map((m) => ({ name: m, value: `${m}/` }))
        : typed === ':current:' ? list.filter((m) => m.value === 'anthropic/model-7')
          : list.filter((m) => m.value.includes(typed) || m.name.toLowerCase().includes(typed)).slice(0, 25)
      await new Promise((done) => setTimeout(done, 150))
      await r.fulfill({ json: { choices } })
    })
    await f.go(p, `#/c/${id}`)
    const press = (at: ReturnType<typeof p.locator>) => size === 'phone' ? at.tap() : at.click()
    await press(p.locator('.model-badge .model-name').last())
    const first = p.locator('.sheet-layer .sheet').first()
    await first.getByRole('menuitem', { name: 'maker-11', exact: true }).waitFor()
    const inside = async (scene: string) => {
      await p.waitForTimeout(400)
      await shot(scene)
      for (const panel of await p.locator('.sheet-layer .sheet').all()) {
        const b = (await panel.boundingBox())!
        expect(b.y).toBeGreaterThanOrEqual(0)
        expect(b.y + b.height).toBeLessThanOrEqual(height)
      }
    }
    await inside('providers')
    // Each mark stands level with its name, in line with the other rows' icons.
    const marks = await first.locator('[role=menuitem]').evaluateAll((rows) => rows.map((row) => {
      const a = row.querySelector('svg')!.getBoundingClientRect(), b = row.querySelector('.sheet-item-text')!.getBoundingClientRect()
      return { off: Math.round(a.top + a.height / 2 - b.top - b.height / 2), left: Math.round(a.left), text: Math.round(b.left) }
    }))
    expect(new Set(marks.map((m) => JSON.stringify(m)))).toEqual(new Set([JSON.stringify({ ...marks[0], off: 0 })]))
    if (size === 'desktop') {
      const maker = first.getByRole('menuitem', { name: 'anthropic', exact: true })
      await maker.hover()
      const beside = p.locator('.sheet-layer .sheet').last()
      const last = beside.getByRole('menuitemradio').last()
      await last.waitFor()
      await inside('beside')
      await last.scrollIntoViewIfNeeded()
      const b = (await last.boundingBox())!
      expect(b.y + b.height).toBeLessThanOrEqual(height)
    }
    await press(first.getByRole('menuitem', { name: 'Browse models' }))
    const dialog = p.getByRole('dialog', { name: 'Change model for 1 thread' })
    const search = dialog.getByRole('searchbox', { name: 'Search models' })
    await dialog.getByRole('radio').nth(10).waitFor()
    await p.waitForTimeout(400)
    await shot('browse')
    // Every place the search has in the page while he types, with the list gone, back, short and empty.
    await search.evaluate((el) => {
      const seen = new Set<number>(); (window as never as { seen: Set<number> }).seen = seen
      const look = () => { seen.add(Math.round(el.getBoundingClientRect().top)); requestAnimationFrame(look) }
      look()
    })
    await search.pressSequentially('maker-3', { delay: 60 })
    await expect.poll(() => dialog.getByRole('radio').count()).toBe(3)
    await shot('browse-few')
    await search.pressSequentially(' nothing', { delay: 60 })
    await dialog.getByText('No matching models').waitFor()
    await shot('browse-none')
    expect(await p.evaluate(() => [...(window as never as { seen: Set<number> }).seen])).toHaveLength(1)
  } finally { await p.context().close() }
}, 60_000)
