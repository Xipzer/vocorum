// What an app names is there to press: a picture from elsewhere is opened, not copied or saved (which the browser
// refuses each time), and a page that needs a reload, or a chat that must be read again, has the button or does it.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const AWAY = 'https://images-ext-1.discordapp.net/external/harbour.png'
let f: Fold, picture = ''
const mine: string[] = []
// The picture stands in the chat of every test here.
const page = async (...how: Parameters<Fold['page']>) => {
  const p = await f.page(...how)
  await p.route('https://images-ext-1.discordapp.net/**', (r) => r.fulfill({ contentType: 'image/png', body: PNG }))
  return p
}
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const m = await f.demo.website.send('The harbour at noon')
  const embeds = [{ type: 'image', url: AWAY, thumbnail: { url: AWAY, width: 640, height: 480 } }]
  await f.hub.twin.prisma.message.update({ where: { id: m.id }, data: { embeds: JSON.stringify(embeds) } })
  picture = m.id
  for (const content of ['First tide note', 'Second tide note']) mine.push((await f.hub.twin.simulateUserMessage({ channelId: f.demo.website.id, userId: f.owner, content })).id)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const labels = (p: Page) => p.locator('.lightbox-bar').locator('a, button').evaluateAll((all) => all.filter((e) => e.checkVisibility()).map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim()))

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: a picture from elsewhere offers what works for it`, async () => {
  const p = await page(size, {}, size === 'phone' ? { touch: true } : {})
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const shown = p.locator(`#m-${picture} .embeds img`).first()
    await shown.waitFor()
    await shown.click()
    await p.locator('.lightbox img').first().waitFor()
    const bar = await labels(p)
    // On a phone, as on an iPad, the way to it is in the picture's menu.
    if (size === 'desktop') expect(bar).toContain('Open in Browser')
    expect(bar).not.toContain('Download')
    expect(bar).not.toContain('Copy Image')
    if (size === 'desktop') expect(await p.locator('.lightbox-bar').getByRole('link', { name: 'Open in browser' }).getAttribute('href')).toBe(AWAY)
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/outside-${size}.png`, animations: 'disabled' })
    if (size === 'phone') await p.locator('.lightbox-bar').getByRole('button', { name: 'Image actions' }).tap()
    else await p.locator('.lightbox img').first().click({ button: 'right' })
    const menu = p.locator(size === 'phone' ? '.sheet .sheet-item' : '.media-menu .sheet-item')
    await menu.first().waitFor()
    expect((await menu.allInnerTexts()).map((s) => s.trim())).toEqual(['Copy Media Link', 'Open Media Link'])
  } finally { await p.context().close() }
}, 60_000)

const bookmark = async (p: Page) => {
  await p.locator(`#m-${mine[0]}`).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Bookmark Message' }).click()
}
for (const who of ['the hub', 'the page'] as const) test.skipIf(!behaviour)(`another account is signed in here, said by ${who}: Reload is there to press`, async () => {
  const p = await page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator(`#m-${mine[0]}`).waitFor()
    if (who === 'the page') await p.evaluate(() => localStorage.setItem('input:active', 'another:account'))
    else await p.route('**/client/bookmarks**', (r) => (r.request().method() === 'GET' ? r.continue() : r.continue({ headers: { ...r.request().headers(), 'x-vocorum-input': 'another:account' } })))
    await bookmark(p)
    const said = p.locator('.notice-slot')
    await expect.poll(() => said.innerText()).toContain('Another account is signed in here now.')
    const reload = said.getByRole('button', { name: 'Reload' })
    await reload.waitFor({ timeout: 15_000 })
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/account-${who.replace(' ', '-')}.png`, animations: 'disabled' })
    await Promise.all([p.waitForEvent('load'), reload.click()])
    await p.unroute('**/client/bookmarks**')
    await p.locator(`#m-${mine[0]}`).waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('another account is signed in here: a refused delete is no changed chat, and nothing is read as that account', async () => {
  const p = await page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator(`#m-${mine[1]}`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Select Messages' }).click()
    await p.evaluate(() => localStorage.setItem('input:active', 'another:account'))
    const reads: string[] = []
    p.on('request', (r) => { if (r.url().includes(`/channels/${f.demo.website.id}/messages`)) reads.push(r.url()) })
    await p.getByRole('region', { name: 'Message selection' }).getByRole('button', { name: 'Delete', exact: true }).click()
    await p.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click()
    await p.getByRole('region', { name: 'Message selection' }).getByRole('alert').filter({ hasText: 'Another account is signed in here now.' }).waitFor()
    await p.waitForTimeout(500)
    expect(reads).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('messages that are gone on the hub leave the selection by themselves', async () => {
  const p = await page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator(`#m-${mine[1]}`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Select Messages' }).click()
    await p.locator(`[data-pick-id="${mine[0]}"]`).click()
    const reads: string[] = []
    p.on('request', (r) => { if (r.method() === 'GET' && r.url().includes(`/channels/${f.demo.website.id}/messages`)) reads.push(r.url()) })
    // Gone behind the page's back: no event tells it.
    await f.hub.twin.prisma.message.delete({ where: { id: mine[1]! } })
    await p.getByRole('region', { name: 'Message selection' }).getByRole('button', { name: 'Delete', exact: true }).click()
    await p.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click()
    await expect.poll(() => reads.length).toBeGreaterThan(0)
    await p.locator(`[data-pick-id="${mine[1]}"]`).waitFor({ state: 'detached' })
    await p.getByRole('region', { name: 'Message selection' }).getByRole('alert').filter({ hasText: 'The selection changed. Review the remaining messages.' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)
