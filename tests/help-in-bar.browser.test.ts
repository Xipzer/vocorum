// The question mark in the app's title bar, and its switch: Settings, Appearance, Layout.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const app = (size: 'desktop' | { width: number; height: number } = 'desktop', storage: Record<string, string> = {}) => f.page(size, storage, { windows: true })
const keep = (on: boolean) => f.hub.store.setProfile(f.owner, { helpInBar: on })
const sign = (p: Page) => p.locator('.titlebar .help-button')
const toggle = (p: Page) => p.getByRole('switch', { name: 'Help in the top bar' })
const layer = (p: Page) => p.getByRole('dialog', { name: 'Settings' })
const appearance = async (p: Page, phone = false) => {
  if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).or(p.locator('.profile-dock button')).click()
  await layer(p).getByRole('button', { name: /Appearance/ }).first().click()
  await layer(p).getByText('Linked sessions in the channel list').first().waitFor()
}
/** The buttons of the bar from the right end: how far each stands from the one after it, and the last from the end of its place. */
const gaps = (p: Page) => p.evaluate(`(() => {
  const place = document.querySelector('#desktop-alerts'), all = [...place.querySelectorAll('button')].filter((b) => b.checkVisibility()).map((b) => b.getBoundingClientRect())
  return { names: [...place.querySelectorAll('button')].filter((b) => b.checkVisibility()).map((b) => b.className.split(' ').at(-1)), between: all.slice(1).map((r, i) => Math.round(r.left - all[i].right)), end: Math.round(place.getBoundingClientRect().right - all.at(-1).right) }
})()`) as Promise<{ names: string[]; between: number[]; end: number }>

test.skipIf(!behaviour)('there at first; off on one computer it goes from the other too, and the bar closes up', async () => {
  await keep(true)
  const [one, two] = [await app(), await app({ width: 820, height: 640 })]
  for (const p of [one, two]) { await f.go(p, '#/channels'); await sign(p).waitFor() }
  const before = await Promise.all([one, two].map(gaps))
  await appearance(one)
  expect(await toggle(one).getAttribute('aria-checked')).toBe('true')
  await toggle(one).click()
  for (const p of [one, two]) await sign(p).waitFor({ state: 'detached' })
  await expect.poll(() => f.hub.settings.helpInBar(f.owner)).toBe(false)
  const after = await Promise.all([one, two].map(gaps))
  after.forEach((now, i) => {
    const was = before[i]!
    expect(now.names).toEqual(was.names.slice(0, -1))
    expect(now.between).toEqual(was.between.slice(0, -1))
    expect(now.end).toBe(was.end)
  })
  // Help is where it was besides.
  await layer(one).getByRole('button', { name: 'Help', exact: true }).click()
  await one.locator('.help-home').waitFor()
  await f.go(two, '#/x/help/queue')
  await two.locator('.help-words h1').waitFor()
  await appearance(two)
  await toggle(two).click()
  for (const p of [one, two]) await sign(p).waitFor()
  for (const p of [one, two]) await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('off, the next start never draws it, also before the hub has answered', async () => {
  await keep(true)
  const p = await app()
  await f.go(p, '#/channels')
  await appearance(p)
  await toggle(p).click()
  await sign(p).waitFor({ state: 'detached' })
  await expect.poll(() => f.hub.settings.helpInBar(f.owner)).toBe(false)
  await p.waitForTimeout(1500)
  await p.addInitScript(() => {
    const seen = ((window as unknown as { seen: { bar: number; help: number } }).seen = { bar: 0, help: 0 })
    new MutationObserver(() => { if (document.querySelector('.titlebar .inbox-button')) seen.bar++; if (document.querySelector('.titlebar .help-button')) seen.help++ }).observe(document, { subtree: true, childList: true })
  })
  let let_go = () => {}
  const held = new Promise<void>((go) => { let_go = go })
  await p.route('**/client/state*', async (r) => { await held; await r.continue() })
  await p.reload()
  const seen = () => p.evaluate(() => (window as unknown as { seen: { bar: number; help: number } }).seen)
  await expect.poll(async () => (await seen()).bar).toBeGreaterThan(0)
  expect((await seen()).help).toBe(0)
  let_go()
  await p.waitForTimeout(1500)
  expect((await seen()).help).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('not kept by the hub, it comes back and says so', async () => {
  await keep(true)
  const p = await app()
  await f.go(p, '#/channels')
  await appearance(p)
  await p.route('**/client/me', (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status: 500, json: { message: 'no' } }) : r.continue()))
  await toggle(p).click()
  await layer(p).locator('[role=alert]').waitFor()
  expect(await toggle(p).getAttribute('aria-checked')).toBe('true')
  expect(await sign(p).count()).toBe(1)
  await p.context().close()
})

test.skipIf(!behaviour)('no switch where there is no such bar: a browser, a phone, an iPad', async () => {
  await keep(true)
  const windows = [[await f.page('desktop'), false], ...(engine === 'firefox' ? [] : [[await f.page('phone', {}, { ios: true }), true], [await f.page({ width: 1024, height: 768 }, {}, { touch: true, ios: true }), false]] as const)] as const
  for (const [p, phone] of windows) {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await appearance(p, phone)
    expect(await toggle(p).count()).toBe(0)
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('its row reads as those beside it in every theme', async () => {
  await keep(true)
  for (const theme of ['vocorum', 'light', 'ash', 'dark', 'onyx']) {
    const p = await app('desktop', { theme })
    await f.go(p, '#/channels')
    await appearance(p)
    const look = await p.evaluate(() => {
      const rows = [...document.querySelectorAll('.settings-layer .settings-item')], of = (words: string) => rows.find((r) => r.textContent!.startsWith(words))!
      const say = (row: Element) => { const s = getComputedStyle(row.querySelector('.settings-item-text')!); return [s.color, s.fontSize, row.getBoundingClientRect().left] }
      return [say(of('Help in the top bar')), say(of('Column widths'))]
    })
    expect(look[0], theme).toEqual(look[1])
    await p.context().close()
  }
}, 90_000)
