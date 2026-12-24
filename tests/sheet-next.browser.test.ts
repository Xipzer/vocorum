// A sheet's row that leads to another layer (a dialog, a question, a card, Settings): the one takes the other's place, and
// the chat behind them stays dark. The first fell away whole and the chat stood there bright before the next came (R179).
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel, seedThreads } from './kimaki-model-bot.ts'

let f: Fold, id: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  await kimakiModel(f.demo)
  id = (await seedThreads(f.demo, [{ name: 'One after the other', model: 'anthropic/claude-opus-5-5', level: 'high' }]))[0]!.id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

type Frame = { t: number; dark: number; top: number; layers: string }
/** Every frame from now: how dark the chat is behind what lies over it, and how high the highest of that stands. */
const film = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { __film: Frame[] }, began = performance.now()
  type Frame = { t: number; dark: number; top: number; layers: string }
  w.__film = []
  const alpha = (color: string) => { const m = /rgba?\(([^)]*)\)/.exec(color); if (!m) return 0; const parts = m[1]!.split(/[\s,/]+/).filter(Boolean); return parts.length > 3 ? Number(parts[3]) : 1 }
  const look = () => {
    let light = 1, top = innerHeight
    const layers = [...document.querySelectorAll<HTMLElement>('.sheet-layer, .overlay, .settings-layer, .app > .side-panel')].filter((el) => getComputedStyle(el).visibility !== 'hidden')
    for (const el of layers) {
      const own = getComputedStyle(el), dim = getComputedStyle(el, '::before'), all = Number(own.opacity)
      if (!el.matches('.settings-layer, .side-panel')) light *= (1 - alpha(own.backgroundColor) * all) * (dim.content === 'none' ? 1 : 1 - alpha(dim.backgroundColor) * Number(dim.opacity) * all)
      const card = el.matches('.settings-layer, .side-panel') ? el : el.querySelector('.sheet, .modal')
      if (card) top = Math.min(top, card.getBoundingClientRect().top)
    }
    w.__film.push({ t: Math.round(performance.now() - began), dark: Math.round((1 - light) * 100) / 100, top: Math.round(top), layers: layers.map((el) => el.className.split(' ')[0]).join('+') })
    requestAnimationFrame(look)
  }
  look()
})
const filmed = (p: Page) => p.evaluate(() => (window as unknown as { __film: Frame[] }).__film)
const send = (p: Page) => p.getByRole('button', { name: 'Send' }).filter({ visible: true }).last()
const said = async (p: Page) => {
  const row = p.locator('.message', { hasText: 'Snuff it' }).last()
  if (!(await row.count())) { await p.locator('.composer textarea').first().fill('Snuff it'); await send(p).tap() }
  await row.click({ button: 'right' })
}
// What is opened first, the row that leads on, and what comes.
const WAYS: Array<[row: string, open: (p: Page) => Promise<void>, next: (p: Page) => Locator]> = [
  ['Pick a time', async (p) => { await p.locator('.composer textarea').first().fill('Trim the wick'); await send(p).click({ button: 'right' }) }, (p) => p.getByRole('dialog', { name: 'Schedule message' })],
  ['Browse models', (p) => p.getByRole('button', { name: /^Change model/ }).filter({ visible: true }).last().tap(), (p) => p.locator('.overlay [role=dialog]')],
  ['Forward', said, (p) => p.getByRole('dialog', { name: /^Forward/ })],
  ['Delete Message', said, (p) => p.locator('.sheet.confirm')],
]
for (const [device, size] of [['phone', 'phone'], ['iPad', { width: 1032, height: 1376 }]] as const) for (const [name, open, next] of WAYS)
  test.skipIf(!behaviour)(`${device}: ${name}: the chat stays dark from the menu to what its row opens, and Back closes that alone`, async () => {
    const p = await f.page(size, {}, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${id}`)
      await open(p)
      const row = p.locator('.sheet-layer .sheet').getByRole('menuitem', { name, exact: true })
      await row.scrollIntoViewIfNeeded()
      await atRest(p)
      await film(p)
      await row.tap()
      await next(p).waitFor()
      await atRest(p)
      const frames = await filmed(p)
      // A menu that floats beside its button has no dim (iPad): there it is bright before, and only grows dark.
      expect(Math.min(...frames.map((x) => x.dark)), JSON.stringify(frames.filter((x, i) => x.dark !== frames[i - 1]?.dark))).toBeGreaterThanOrEqual(frames[0]!.dark - 0.11)
      await p.goBack()
      await next(p).waitFor({ state: 'detached' })
      await atRest(p)
      expect(await p.locator('.sheet-layer, .overlay').count()).toBe(0)
      expect(p.url()).toContain(id)
    } finally { await p.context().close() }
  }, 60_000)

// A page a row opens on a phone, Settings or a channel's threads, rises as its menu falls: the list never stands bare
// between the two, which was a wait of the menu's whole way out before anything answered the tap.
const list = async (p: Page) => { await p.locator('.chat-header .menu').first().tap(); await p.locator('.sidebar.open').waitFor(); await atRest(p) }
const channel = async (p: Page) => { await list(p); await p.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"]`).first().click({ button: 'right' }) }
const server = async (p: Page) => { await list(p); await p.locator('.sidebar .side-title').tap() }
const settings = (p: Page) => p.locator('.settings-layer')
const PAGES: Array<[row: string, open: (p: Page) => Promise<void>, next: (p: Page) => Locator]> = [
  ['Edit Channel', channel, settings],
  ['Create Text Channel', channel, (p) => p.locator('.overlay [role=dialog]')],
  ['Threads', channel, (p) => p.locator('.threads-panel')],
  ['Server Settings', server, settings],
  ['Edit Thread', async (p) => { await p.locator('.chat-header .chat-title').first().tap(); await atRest(p); await p.getByRole('button', { name: 'More options' }).tap() }, settings],
]
for (const [name, open, next] of PAGES)
  test.skipIf(!behaviour)(`phone: ${name}: what the row opens is on its way before the menu has gone, and Back leaves nothing behind`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${id}`)
      await open(p)
      const menu = p.locator('.sheet-layer .sheet:not(.panel-sheet)'), row = menu.getByRole('menuitem', { name, exact: true })
      await row.scrollIntoViewIfNeeded()
      await atRest(p)
      const under = await p.locator('.sheet-layer').count() - 1
      await film(p)
      await row.tap()
      await next(p).waitFor()
      await atRest(p)
      // Both at once for a while: the one had not to be gone for the other to come.
      const frames = await filmed(p)
      expect(frames.filter((x) => x.layers.split('+').filter(Boolean).length > under + 1).length, JSON.stringify(frames.filter((x, i) => x.layers !== frames[i - 1]?.layers))).toBeGreaterThan(0)
      expect(frames.filter((x) => x.layers === '').length, JSON.stringify(frames.filter((x, i) => x.layers !== frames[i - 1]?.layers))).toBe(0)
      expect(await menu.count()).toBe(0)
      await p.goBack()
      await next(p).waitFor({ state: 'detached' })
      await atRest(p)
      expect(await p.locator('.sheet-layer, .overlay, .settings-layer, .app > .side-panel').count()).toBe(under)
    } finally { await p.context().close() }
  }, 60_000)
