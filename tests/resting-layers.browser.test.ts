// What the system lays together for a screen that rests, in the engine of the iPhone, iPad and Mac apps: how many layers, how much
// they cover beside the screen's own size, and which of them need a pass of their own (a filter, a mask). Every picture the system
// draws while anything moves over the page (a finger, the app switcher, an agent's dots) pays for all of it.
// LAYERS_OUT=<file> writes what was found.
import fs from 'node:fs'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, type Fold } from './fold-kit.ts'
import { foldsWithScenes, NOW, SCENES, SIZES, type Seed } from './scenes-kit.ts'

type Rect = { x: number; y: number; width: number; height: number }
type Session = { send(method: string, params?: object): Promise<any> }
type Layer = { name: string; box: Rect; own: Rect; pass: string }

/** iOS gives every pane that scrolls a layer of its own, and this engine on Linux does not: so do these, and what lies over them. */
const asOnApple = (p: Page) => p.evaluate(() => {
  for (const el of document.querySelectorAll<HTMLElement>('body *')) {
    const { overflowX, overflowY } = getComputedStyle(el)
    if ((/auto|scroll/.test(overflowY) && el.scrollHeight > el.clientHeight) || (/auto|scroll/.test(overflowX) && el.scrollWidth > el.clientWidth)) el.style.willChange = 'transform'
  }
})

async function layersOf(p: Page): Promise<Layer[]> {
  const session = (p as unknown as { _connection: { toImpl(p: Page): { delegate: { _session: Session } } } })._connection.toImpl(p).delegate._session
  await session.send('LayerTree.enable').catch(() => {})
  const { root } = await session.send('DOM.getDocument')
  const { layers } = await session.send('LayerTree.layersForNode', { nodeId: root.nodeId })
  const found: Layer[] = []
  for (const { nodeId, compositedBounds: box, pseudoElement } of layers as Array<{ nodeId: number; compositedBounds: Rect; pseudoElement?: string }>) {
    const { object } = await session.send('DOM.resolveNode', { nodeId })
    const { result } = await session.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true, functionDeclaration: `function () {
      const el = this.nodeType === 9 ? this.documentElement : this, c = getComputedStyle(el), r = el.getBoundingClientRect()
      const pass = [c.filter !== 'none' && 'filter', c.backdropFilter && c.backdropFilter !== 'none' && 'backdrop', c.maskImage !== 'none' && 'mask'].filter(Boolean).join(' ')
      return { name: el.tagName.toLowerCase() + [...el.classList].map((c) => '.' + c).join(''), own: { x: r.x, y: r.y, width: r.width, height: r.height }, pass }
    }` })
    found.push({ ...result.value, name: result.value.name + (pseudoElement ? `::${pseudoElement}` : ''), box })
  }
  return found
}

const size = SIZES.find((s) => s.id === 'phone-390')!, screen = size.width * size.height
const area = (r: Rect) => r.width * r.height / screen
// As they are now, a little room for a sign more. A number that goes up is paid at every picture: cure it, or say here what it buys.
const MOST: Record<string, { layers: number; screens: number; passes?: string[] }> = {
  'channel-list': { layers: 15, screens: 4 },
  'chat': { layers: 20, screens: 5.1 },
  'chat-working': { layers: 23, screens: 5.1 },
  'chat-media': { layers: 24, screens: 5.8 },
  'message-menu': { layers: 22, screens: 7.1 },
  'inbox': { layers: 17, screens: 6 },
  // The card under this one stands a step back and dimmed.
  'settings': { layers: 19, screens: 7.9, passes: ['div.sheet.profile-sheet.self-sheet.whole.footed: filter'] },
}

let fold: { f: Fold; s: Seed } | undefined
const on = ready && engine === 'webkit'
beforeAll(async () => { if (on) fold = (await foldsWithScenes(1))[0] }, 300_000)
afterAll(async () => { await fold?.f.stop() })

for (const [name, most] of Object.entries(MOST)) test.skipIf(!on)(`${name}: few layers, none larger than what is in it`, async () => {
  const { f, s } = fold!, scene = SCENES.find((x) => x.name === name)!
  const p = await f.page({ width: size.width, height: size.height }, scene.storage ?? {}, { touch: true, motion: true })
  try {
    p.setDefaultTimeout(20_000)
    await p.clock.setFixedTime(NOW)
    await scene.run({ p, cdp: { send: async () => ({}) } as never, f, s, size, phone: true, touch: true })
    await asOnApple(p)
    await p.waitForTimeout(1500)
    const all = await layersOf(p), screens = all.reduce((sum, l) => sum + area(l.box), 0), passes = [...new Set(all.filter((l) => l.pass).map((l) => `${l.name}: ${l.pass}`))].sort()
    const told = `${all.length} layers, ${screens.toFixed(2)} screens; ${all.filter((l) => area(l.box) > 0.1).map((l) => `${l.name} ${l.box.width}x${l.box.height}`).join(', ')}`
    if (process.env['LAYERS_OUT']) fs.appendFileSync(process.env['LAYERS_OUT'], JSON.stringify({ name, told, passes }) + '\n')
    // A box cut across only that holds something placed has no foot for WebKit: its layer is as large as the screen.
    expect(all.filter((l) => area(l.box) > 0.5 && area(l.box) > 2 * area(l.own)).map((l) => `${l.name} ${l.box.width}x${l.box.height} for ${Math.round(l.own.width)}x${Math.round(l.own.height)}`), told).toEqual([])
    expect(passes, told).toEqual(most.passes ?? [])
    expect(all.length, told).toBeLessThanOrEqual(most.layers)
    expect(screens, told).toBeLessThanOrEqual(most.screens)
  } finally {
    await p.context().close()
  }
}, 120_000)
