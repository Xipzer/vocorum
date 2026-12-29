// What he has seen once stands there when he opens it again, also when the hub now refuses to say it: nothing leaps as the
// refusal comes, and it is told in a quiet line, not in the red pill of something he did that failed. Every surface is walked
// twice in one page: as ever, then with each read refused, a little later than the page is drawn.
// All of it takes about twenty minutes (settings on a phone the longest, two): a round takes one part of it in turn, the night all. By hand: SURFACES= and SCREENS= are regexes.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, behaviour, startFold, type Fold } from './fold-kit.ts'
import { inTurn } from './helpers.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'
import { fillSurfaces, SCREENS, SURFACES, type Filled, type Screen, type Surface, type Walk } from './surfaces-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => { if (!behaviour) return; f = await startFold({ motion: true }); s = await fillSurfaces(f) }, 180_000)
afterAll(async () => { await f?.stop() })

// Each part holds one that reads at every opening (the inbox, a profile, …): some only send, and refuse nothing.
const PARTS = [/^(agents|passes)$/, /^(inbox|direct messages|forum)$/, /^(machines|usage and terminal|a reader)$/, /^settings$/, /^(server settings|channel settings|friends)$/, /^(share|profile|channels)$/, /^(page of a thread|workspace)$/, /^(his own card|add a computer)$/]
/** His own press moves these: the box for his answer opens, and the buttons under it stand in another order. */
const HIS = /^Chat, his own answer to it$/
/** What waits for an answer it cannot have is not walked further. */
const ENDS = /^add a computer$/
const asked = (name: string) => new RegExp(process.env[name] || '.')
const CASES = (['phone', 'computer', 'iPad'] as const).filter((screen) => asked('SCREENS').test(screen)).flatMap((screen) => PARTS.map((part, i) => ({ screen, name: `${screen}, ${i + 1} of ${PARTS.length}`, surfaces: SURFACES.filter((one) => part.test(one.name) && asked('SURFACES').test(one.name) && (!one.on || one.on.includes(screen))) }))).filter((one) => one.surfaces.length)

/** The second walk uses the page as the first one made it: what it answers with, and what it was opened with, stand already. */
const again = (p: Page) => new Proxy(p, { get: (page, key) => {
  if (key === 'route' || key === 'addInitScript') return async () => {}
  const it = page[key as keyof Page] as unknown
  return typeof it === 'function' ? (it as (...a: unknown[]) => unknown).bind(page) : it
} })

/** It goes on in the same page, as he does. In WebKit an address opened that is open already loads the page anew, and what it
 *  knew is gone. */
const stays = () => Object.create(f, { go: { value: async (p: Page, hash: string) => {
  await p.evaluate((to) => { location.hash = to }, hash)
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
} } }) as Fold

async function walkTwice(one: Surface, screen: Screen) {
  const touch = screen !== 'computer', p = await f.page(SCREENS[screen], { theme: 'dark', ...one.kept }, { touch, ios: touch && !one.browser })
  p.setDefaultTimeout(15_000)
  const wrong: string[] = []
  let refuses = false, last = 'its start', refused = 0
  const press: Walk['press'] = async (at) => { await at.waitFor(); await atRest(p); await (touch ? at.tap() : at.click()); if (!touch) await p.mouse.move(SCREENS[screen].width / 2, 2) }
  const look = async (where: string) => {
    last = where
    await atRest(p, '.app, .sheet, [role="dialog"], .side-panel, .wait-panel')
    if (!refuses) return
    // As long as a refusal takes, and what is drawn for it.
    await p.waitForTimeout(1300)
    if (!HIS.test(where)) for (const l of (await leaps(p)).found) wrong.push(`${where}: leaps by ${Math.round(l.x)}, ${Math.round(l.y)}: ${l.what.slice(0, 160)}`)
    for (const words of await p.locator('.error-pill').allInnerTexts()) wrong.push(`${where}: a red pill for a read: ${words.replace(/\s+/g, ' ')}`)
    await watchLeaps(p)
  }
  try {
    await one.walk({ p, f, s, screen, touch, press, look })
    // Back to where a walk begins, with nothing over it. On a phone Back leads to the chat before when one was opened by its
    // address from another: the chat the walk begins in is opened from the list.
    const from = /^(friends|share)$/.test(one.name) ? f.demo.thread.id : f.demo.website.id
    for (let i = 0; i < 3; i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(250) }
    if (!(await p.locator('.sidebar .channel').count())) await press(p.locator('.rail [data-server]').first())
    await stays().go(p, `#/c/${from}`)
    if (screen === 'phone') {
      for (let i = 0; i < 8 && !(await p.locator('.sidebar.open').count()); i++) { await p.getByRole('button', { name: 'Channels' }).first().tap(); await p.waitForTimeout(700) }
      await p.locator(`.sidebar [data-nav="${from}"]`).first().tap()
      await p.waitForTimeout(700)
    }
    await p.route((url) => /\/client\//.test(url.pathname) && !/\/client\/(state|events|auth|messages)/.test(url.pathname) && !/\/channels\/\d+\/messages/.test(url.pathname), async (r) => {
      if (r.request().method() !== 'GET') return r.fallback()
      refused++
      await new Promise((done) => setTimeout(done, 700))
      await r.fulfill({ status: 500, json: { error: 'Refused' } }).catch(() => {})
    })
    refuses = true
    await watchLeaps(p)
    await one.walk({ p: again(p), f: stays(), s, screen, touch, press, look }).catch((e: unknown) => { if (!ENDS.test(one.name)) throw e })
  } catch (e) { wrong.push(`${one.name}, ${refuses ? 'the second time' : 'the first time'}, after ${last}: ${String(e).split('\n').slice(0, 5).join(' ')}`) } finally { await p.context().close() }
  return { wrong, refused }
}

for (const { name, screen, surfaces } of inTurn(CASES, 1)) test.skipIf(!behaviour)(`${name}: opened again while the hub refuses, all stands and is told quietly`, async () => {
  const wrong: string[] = []
  let refused = 0
  for (const one of surfaces) { const got = await walkTwice(one, screen); wrong.push(...got.wrong); refused += got.refused }
  expect(wrong).toEqual([])
  // How many depends on the part, and on what the page still knows: one is enough to have seen something.
  if (!process.env['SURFACES']) expect(refused, 'nothing was refused, so nothing was seen').toBeGreaterThan(0)
}, 1_200_000)
