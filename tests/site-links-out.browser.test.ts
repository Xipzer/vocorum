// A web app in the Workspace whose links lead out of it: to another page, to mail and telephone, to a sign-in at somebody else's.
// The app may frame no other address, so such a link opens outside as a link of a chat does, and the web app stays where it was.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { dayApp } from './day-app.ts'
import { publishSite } from './site-kit.ts'

let f: Fold, day: Awaited<ReturnType<typeof dayApp>>, chat: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  day = await dayApp()
  const thread = await f.demo.kimaki.threads.create({ name: 'Market' })
  await thread.send('Hello')
  chat = thread.id
  await publishSite(f, chat, 'market', day)
}, 120_000)
afterAll(async () => { day?.stop(); await f?.stop() })

const pop = (p: Page) => p.locator('.workspace-pop'), inside = (p: Page) => p.frameLocator('.wss-frame')
const links = async (size: 'phone' | 'desktop') => {
  const p = await f.page(size)
  await f.go(p, `#/c/${chat}?w=market`)
  await inside(p).locator('.row').first().waitFor()
  await inside(p).getByRole('link', { name: 'Links' }).click()
  await inside(p).locator('#outside').waitFor()
  await inside(p).locator('body').evaluate((body) => { body.style.height = '3000px'; addEventListener('click', () => { (window as any).same = scrollY }, true) })
  return p
}
const same = (p: Page) => inside(p).locator('body').evaluate(() => [location.pathname, scrollY === (window as any).same])

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: a link out opens outside, and the web app stays as it is`, async () => {
  const p = await links(size)
  try {
    for (const id of ['outside', 'strict', 'signin']) {
      const opens = p.context().waitForEvent('page')
      await inside(p).locator(`#${id}`).click()
      const other = await opens
      await other.getByRole('heading', { name: 'Sign in elsewhere' }).waitFor()
      // It knows nothing of who opened it.
      expect(await other.evaluate(() => window.opener)).toBe(null)
      await other.close()
      expect(await same(p)).toEqual(['/links', true])
    }
    for (const id of ['mail', 'call']) {
      await inside(p).locator(`#${id}`).click()
      await p.waitForTimeout(400)
      expect(await same(p)).toEqual(['/links', true])
    }
    // The link is as its page made it.
    expect(await inside(p).locator('#outside').evaluate((a: HTMLAnchorElement) => [a.target, a.rel])).toEqual(['', ''])
    // Back leads to what was before it in the web app.
    await pop(p).getByRole('button', { name: 'Back', exact: true }).click()
    await inside(p).locator('.row').first().waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour || engine === 'webkit')('a page that goes out by its own script after a press opens outside too', async () => {
  const p = await links('desktop')
  try {
    await inside(p).locator('body').evaluate((body, to) => { const b = document.createElement('button'); b.id = 'go'; b.textContent = 'Go'; b.onclick = () => { location.href = to }; body.prepend(b) }, `${day.other}/plain`)
    const opens = p.context().waitForEvent('page')
    await inside(p).locator('#go').click()
    await (await opens).getByRole('heading', { name: 'Sign in elsewhere' }).waitFor()
    expect(await same(p)).toEqual(['/links', true])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('what stands in place of the web app and hears nothing is left by Back and by Reload, to where he was', async () => {
  const p = await links('desktop')
  try {
    for (const name of ['Back', 'Reload the site']) {
      await inside(p).locator('body').evaluate(() => { setTimeout(() => { location.href = '/silent' }) })
      await inside(p).getByRole('heading', { name: 'Another place' }).waitFor()
      await p.waitForTimeout(1200)
      await pop(p).getByRole('button', { name, exact: true }).click()
      await inside(p).locator('#outside').waitFor()
      expect((await same(p))[0]).toBe('/links')
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a frame the web app has in its own page goes where its links lead', async () => {
  const p = await links('desktop')
  try {
    await inside(p).locator('body').evaluate((body) => { const frame = document.createElement('iframe'); frame.id = 'own-frame'; frame.src = '/links'; body.prepend(frame) })
    const own = inside(p).frameLocator('#own-frame')
    await own.locator('#outside').click()
    await own.getByRole('heading', { name: 'Sign in elsewhere' }).waitFor()
    expect((await same(p))[0]).toBe('/links')
  } finally { await p.context().close() }
}, 60_000)
