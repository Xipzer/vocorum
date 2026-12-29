// A backup brought back on the first page of a new hub (web/src/BringBack.tsx), on desktop and phone: the first step with the
// page's one green button where one was found, a quiet row where not, its key, the last question, and the other hub in its place.
// The hub's half is tests/bring-back.test.ts.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { BackView } from '../src/bring-back-types.ts'
import { behaviour, ready, startEmptyFold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Awaited<ReturnType<typeof startEmptyFold>>, home: string
beforeAll(async () => {
  if (!ready) return
  f = await startEmptyFold()
  home = (await f.hub.twin.prisma.channel.findFirstOrThrow({ where: { name: 'general', type: 0 } })).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const NIGHT = +new Date('2030-01-31T03:32:00'), DRIVE = { name: 'Sam’s drive', folder: '/media/sam/drive', at: NIGHT }
const NONE: BackView = { offered: true, found: [], looking: false }, ONE: BackView = { ...NONE, found: [DRIVE] }
const NOT_IT = 'That key does not open this backup.'

async function hub(p: Page, now: { say: BackView }) {
  const asked: string[] = []
  await p.route(/\/client\/backup\/back(\?again)?$/, async (r) => {
    const method = r.request().method(), body = JSON.parse(r.request().postData() ?? '{}') as { key?: string; go?: boolean }, again = r.request().url().endsWith('again')
    if (method !== 'GET' || again) asked.push(again ? 'again' : body.go ? 'go' : body.key ?? method)
    if (again) now.say = NONE
    if (body.key === 'wrong') now.say = { ...now.say, failed: NOT_IT }
    else if (body.key) now.say = { ...now.say, failed: undefined, stage: 'asks', at: NIGHT, beside: 'old-desk' }
    if (body.go) now.say = now.say.saves ? { ...now.say, stage: 'saving' } : { ...now.say, stage: 'starting', port: 47123 }
    if (method === 'DELETE') now.say = { ...NONE, found: now.say.found }
    await r.fulfill({ json: now.say })
  })
  await rewriteState(p, (s) => ({ ...s, first_steps: true, first_days: true }))
  return asked
}
const shot = async (p: Page, name: string) => { if (process.env['BACK_SHOTS']) { await p.waitForTimeout(400); await p.screenshot({ path: `${process.env['BACK_SHOTS']}/${name}.png` }) } }

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}: one was found: its key, the last question, and the wait for the other hub`, async () => {
    const p = await f.page(size, { theme: 'dark' }), now = { say: ONE }, broke: string[] = []
    p.on('pageerror', (error) => broke.push(error.message))
    try {
      const asked = await hub(p, now)
      await f.go(p, `#/c/${home}`)
      const step = p.locator('.welcome-step', { hasText: 'Backup found on Sam’s drive' })
      await step.waitFor()
      expect(await p.locator('.welcome-steps .button.success').allTextContents()).toEqual(['Bring it back'])
      expect(await p.locator('.welcome-steps > *').first().textContent()).toContain('Backup found')
      // At the right of its row and in the middle of it, on a phone too: the words wrap instead.
      const at = await step.evaluate((el) => {
        const card = el.getBoundingClientRect(), words = el.querySelector('.welcome-text')!.getBoundingClientRect(), press = el.querySelector('.button')!.getBoundingClientRect()
        return { beside: press.left >= words.right, off: Math.abs((press.top + press.bottom) / 2 - (card.top + card.bottom) / 2), height: press.height }
      })
      expect(at.beside).toBe(true)
      expect(at.off).toBeLessThan(1)
      expect(at.height).toBe(32)
      await shot(p, `${size}-1-found`)
      await step.getByRole('button', { name: 'Bring it back' }).click()
      const sheet = p.getByRole('dialog', { name: 'Bring back a backup' }), key = sheet.getByLabel('Its key'), open = sheet.getByRole('button', { name: 'Open' })
      await key.fill('wrong')
      await open.click()
      await p.getByRole('alert').getByText(NOT_IT.slice(0, -1)).waitFor()
      await shot(p, `${size}-2-wrong`)
      await key.fill('ABCDE-FGH1K')
      await open.click()
      const last = p.getByRole('dialog', { name: 'Bring it back?' })
      await last.getByText('It stops there.').waitFor()
      expect(await last.locator('.modal-body').textContent()).toMatch(/^It is from .*3:32.*\. What came after that is not in it\. Your hub still runs on Old-desk\. It stops there\.$/)
      await shot(p, `${size}-3-asks`)
      // One that can save once more says that instead; where it then could not, he is asked again.
      now.say = { ...now.say, saves: true }
      await p.reload()
      await step.getByRole('button', { name: 'Bring it back' }).click()
      await last.getByText('It saves once more and stops.').waitFor()
      expect(await last.locator('.modal-body').textContent()).toBe('Your hub still runs on Old-desk. It saves once more and stops.')
      await shot(p, `${size}-3-saves`)
      await last.getByRole('button', { name: 'Bring it back' }).click()
      await p.getByRole('dialog', { name: 'Bringing it back' }).getByText('Old-desk saves once more').waitFor()
      now.say = { ...now.say, stage: 'asks', saves: false }
      await last.getByText('Old-desk could not save once more.').waitFor()
      await shot(p, `${size}-3-cannot`)
      asked.splice(2)
      // Left there, nothing of it stays; asked again, it goes on.
      await last.getByRole('button', { name: 'Cancel' }).click()
      await last.waitFor({ state: 'detached' })
      await expect.poll(() => asked).toEqual(['wrong', 'ABCDE-FGH1K', 'DELETE'])
      await step.getByRole('button', { name: 'Bring it back' }).click()
      await key.fill('ABCDE-FGH1K')
      await open.click()
      await last.getByRole('button', { name: 'Bring it back' }).click()
      const wait = p.getByRole('dialog', { name: 'Bringing it back' })
      await wait.waitFor()
      await shot(p, `${size}-4-starting`)
      expect(await wait.getByRole('link').count()).toBe(0)
      // This hub has ended, and the other answers elsewhere.
      await p.route(/\/client\/backup\/back$/, (r) => r.abort())
      expect(await wait.getByRole('link', { name: 'Open Vocorum' }).getAttribute('href')).toMatch(/:47123\/$/)
      // The page is another hub's by then, and its first steps go with all that is open there.
      await p.evaluate(() => { location.hash = '#/channels' })
      await wait.waitFor({ state: 'detached' })
      expect(broke).toEqual([])
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!behaviour)(`${size}: the hub in its place wants a sign-in, or is new itself: the page begins anew`, async () => {
    for (const then of [(p: Page) => p.route(/\/client\/backup\/back$/, (r) => r.fulfill({ status: 403, json: { error: 'no' } })), async () => {}]) {
      const p = await f.page(size), now = { say: { ...ONE, stage: 'starting' } as BackView }
      try {
        await hub(p, now)
        await f.go(p, `#/c/${home}`)
        await p.locator('.welcome-step', { hasText: 'Backup found' }).getByRole('button', { name: 'Bring it back' }).click()
        await p.getByRole('dialog', { name: 'Bringing it back' }).waitFor()
        await p.route(/\/client\/backup\/back$/, (r) => r.abort())
        await p.waitForTimeout(3500)
        const anew = p.waitForEvent('load', { timeout: 15_000 })
        now.say = NONE
        await p.unroute(/\/client\/backup\/back$/)
        await then(p)
        await anew
      } finally { await p.context().close() }
    }
  }, 90_000)

  test.skipIf(!behaviour)(`${size}: none was found: a quiet row, and the folder can be typed`, async () => {
    const p = await f.page(size, { theme: 'dark' }), now = { say: NONE }
    try {
      const asked = await hub(p, now)
      await f.go(p, `#/c/${home}`)
      const row = p.locator('.welcome-step', { hasText: 'Bring back a backup' }), more = p.locator('.welcome-more')
      await more.waitFor()
      if (await more.getAttribute('aria-expanded') === 'false') await more.click()
      await row.click()
      const sheet = p.getByRole('dialog', { name: 'Bring back a backup' }), open = sheet.getByRole('button', { name: 'Open' })
      expect(await open.isDisabled()).toBe(true)
      await sheet.getByLabel('Its folder on this computer').fill('/media/sam/drive')
      await expect.poll(() => open.isEnabled()).toBe(true)
      expect(asked).toEqual(['again'])
      await shot(p, `${size}-5-none`)
    } finally { await p.context().close() }
  }, 60_000)
}
