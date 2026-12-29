// The line that says who else has full access to the hub's computer, and the press that ends it (helper-access-contract.md).
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, still, type Fold } from './fold-kit.ts'
import { friendly } from './friends-kit.ts'
import type { EndedAccess, FullAccess } from '../web/src/api.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const SAM: FullAccess = { id: '900000000000000001', name: 'Sam', devices: 2 }
const KIM: FullAccess = { id: '900000000000000002', name: 'Kim', devices: 0 }
const done = (over: Partial<EndedAccess> = {}): EndedAccess => ({
  id: SAM.id, name: 'Sam', already: false, undo_ms: null, from_discord: false, added: [], since: null, missing: [],
  steps: [{ step: 'sign-out', ok: true, count: 2 }, { step: 'servers', ok: true, count: 3 }, { step: 'account', ok: true }, { step: 'runs', ok: true, count: 1 }], ...over,
})
const line = (p: Page) => p.locator('.access-line')
async function open(people: FullAccess[], { size = 'desktop', owner = true, features = ['full-access-v1'] }: { size?: 'desktop' | 'phone'; owner?: boolean; features?: string[] } = {}) {
  const p = await f.page(size, process.env['FOLD_LIGHT'] ? { theme: 'light' } : {})
  const hub = await friendly(p, features, { full_access: people, hub_owner: owner })
  const asked: string[] = []
  const answers: { status?: number; json?: unknown }[] = []
  await p.route('**/client/people/**', (r) => {
    asked.push(new URL(r.request().url()).pathname + (r.request().postData() ?? ''))
    const a = answers.shift() ?? { status: 500, json: { error: 'no answer set' } }
    return r.fulfill({ status: a.status ?? 200, json: a.json ?? {} })
  })
  await f.go(p, size === 'phone' ? '#/dms' : `#/c/${f.demo.thread.id}`)
  return { p, hub, asked, answers, say: (now: FullAccess[]) => hub.say('FULL_ACCESS', { full_access: now }, { full_access: now }) }
}

test.skipIf(!ready)('nobody has such access: no line and no room for it; it appears in the open window, and goes', async () => {
  const { p, say } = await open([])
  const foot = () => p.locator('.side-main').evaluate((el) => getComputedStyle(el).paddingBottom)
  const before = await foot()
  expect(await line(p).count()).toBe(0)
  await say([SAM])
  await line(p).getByText('Sam has full access to this computer').waitFor()
  expect(await foot()).not.toBe(before)
  // Above his own card, and over nothing of it.
  const [box, card] = [(await line(p).boundingBox())!, (await p.locator('.user-panel').boundingBox())!]
  expect(card.y - (box.y + box.height)).toBeCloseTo(8, 0)
  expect(await line(p).getByRole('button', { name: /close|dismiss|mute/i }).count()).toBe(0)
  await still(p, 'access-line')
  // The longest name a person can have: the line still says what he has, inside its card.
  await say([{ ...SAM, name: 'Maximiliane Wolkenstein-Bergmann' }])
  const words = line(p).locator('.access-line-who > span')
  await words.getByText('Maximiliane', { exact: false }).waitFor()
  // Three lines at most, and over them the room for the marks of tall letters (--marks). Where the name alone fills a line depends on
  // the engine: WebKit needs the third.
  const [said, inside] = await Promise.all([words.boundingBox(), line(p).boundingBox()])
  expect(said!.height).toBeLessThanOrEqual(3 * 16 + 4)
  expect(said!.y).toBeGreaterThanOrEqual(inside!.y)
  expect(said!.y + said!.height).toBeLessThanOrEqual(inside!.y + inside!.height)
  expect((await line(p).boundingBox())!.height).toBe(56)
  await still(p, 'access-long')
  await say([{ ...SAM, devices: 0 }])
  await line(p).getByText('Sam will have full access once signed in').waitFor()
  await say([])
  await line(p).waitFor({ state: 'detached' })
  expect(await foot()).toBe(before)
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('it is there in every server and in the direct messages, with the list folded too, and is the owner’s alone', async () => {
  const { p } = await open([SAM])
  await line(p).waitFor()
  await p.evaluate(() => { location.hash = '#/dms' })
  await p.waitForTimeout(300)
  expect(await line(p).isVisible()).toBe(true)
  await p.evaluate(() => { document.documentElement.dataset['sideCollapsed'] = 'true' })
  await line(p).getByRole('button', { name: /Sam has full access/ }).or(p.locator('.access-line-who')).first().click()
  await p.getByRole('dialog', { name: 'Full access' }).getByText('Signed in on 2 devices').waitFor()
  await p.context().close()
  for (const how of [{ owner: false }, { features: [] }]) {
    const other = await open([SAM], how)
    expect(await line(other.p).count()).toBe(0)
    await other.p.context().close()
  }
}, 90_000)

test.skipIf(!ready)('one press ends it, and says what happened and what only he can do', async () => {
  const { p, asked, answers, say } = await open([SAM])
  answers.push({ json: done({ undo_ms: 6000, from_discord: true, since: Date.UTC(2026, 11, 3, 12), missing: ['routine'], added: [{ kind: 'device', id: '6', name: 'Blue laptop', guild_id: null, at: 1 }, { kind: 'bot', id: '7', name: 'Helper bot', guild_id: null, at: 1 }, { kind: 'role', id: '8', name: 'Kimaki', guild_id: '1', at: 1 }] }) }, { status: 500 }, { status: 204 })
  await line(p).getByRole('button', { name: 'End access' }).click()
  await say([])
  const sheet = p.getByRole('dialog', { name: 'Sam is out' })
  await sheet.getByText('Signed out on 2 devices, taken out of 3 servers.').waitFor()
  expect(asked).toEqual([`/client/people/${SAM.id}/end{}`])
  await sheet.getByText('Two things only you can do').waitFor()
  await sheet.getByText('Take the role away on Discord too').waitFor()
  await sheet.getByText('Ask your agent to look.', { exact: false }).waitFor()
  await sheet.getByText('Device signed in as you').waitFor()
  await sheet.getByText(/Since .*2026\. Earlier is not known\. Routines could not be checked\./).waitFor()
  await sheet.getByRole('button', { name: 'Undo' }).waitFor()
  await still(p, 'access-ended')
  // Undo is offered for its time only.
  await sheet.getByRole('button', { name: 'Undo' }).waitFor({ state: 'detached', timeout: 12_000 })
  // What he takes away goes from the list when it is gone, not before.
  const bot = sheet.locator('li', { hasText: 'Helper bot' })
  await bot.getByRole('button', { name: 'Remove' }).click()
  await sheet.getByText('Helper bot was not removed. Try again.').waitFor()
  await bot.getByRole('button', { name: 'Remove' }).click()
  await bot.waitFor({ state: 'detached' })
  expect(asked.at(-1)).toBe(`/client/people/${SAM.id}/end/remove{"kind":"bot","id":"7"}`)
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('it never says out before the person is: a step that failed is named, and can be tried again', async () => {
  const { p, asked, answers, say } = await open([SAM])
  const half = done({ steps: [{ step: 'sign-out', ok: true, count: 2 }, { step: 'servers', ok: false }, { step: 'account', ok: true }, { step: 'runs', ok: false, failed: ['Tower'] }] })
  answers.push({ status: 503 }, { json: half }, { json: { ...half, undo_ms: 8000 } }, { json: done({ already: true }) })
  await line(p).getByRole('button', { name: 'End access' }).click()
  const maybe = p.getByRole('dialog', { name: 'Sam may still have access' })
  await maybe.getByText('The hub did not say that it ended.').waitFor()
  await maybe.getByRole('button', { name: 'Try again' }).click()
  await maybe.getByText('Not done: taking out of the servers, stopping what still runs (Tower).').waitFor()
  expect(await p.getByText('is out').count()).toBe(0)
  await still(p, 'access-half')
  await maybe.getByRole('button', { name: 'Try again' }).click()
  await maybe.getByRole('button', { name: 'Undo' }).waitFor()
  await maybe.getByRole('button', { name: 'Try again' }).click()
  await say([])
  await p.getByRole('dialog', { name: 'Sam is out' }).getByText('Sam was out already.').waitFor()
  expect(asked).toHaveLength(4)
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('undone within its time: the servers are back, the devices are not', async () => {
  const { p, asked, answers } = await open([SAM])
  answers.push({ json: done({ undo_ms: 10_000 }) }, { status: 500 }, { status: 204 })
  await line(p).getByRole('button', { name: 'End access' }).click()
  const sheet = p.getByRole('dialog', { name: 'Sam is out' })
  await sheet.getByRole('button', { name: 'Undo' }).click()
  await sheet.getByText('That was not undone. Try again.').waitFor()
  await sheet.getByRole('button', { name: 'Undo' }).click()
  await p.getByRole('dialog', { name: 'Sam is back in your servers' }).getByText('their devices stay signed out', { exact: false }).waitFor()
  expect(asked.at(-1)).toBe(`/client/people/${SAM.id}/end/undo{}`)
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('two people: how many, and one End for each (phone)', async () => {
  const { p, asked, answers, say } = await open([SAM, KIM], { size: 'phone' })
  await p.getByRole('button', { name: /back|menu|channels/i }).first().tap()
  await line(p).getByText('2 people have full access').waitFor()
  await p.waitForTimeout(500)
  await still(p, 'access-phone')
  await line(p).getByRole('button', { name: 'Show' }).tap()
  const sheet = p.getByRole('dialog', { name: 'Full access' })
  await sheet.getByText('Not signed in yet').waitFor()
  await sheet.getByText('change Vocorum itself, this line included', { exact: false }).waitFor()
  await p.waitForTimeout(400)
  await still(p, 'access-people')
  answers.push({ json: done({ id: KIM.id, name: 'Kim' }) })
  await sheet.locator('li', { hasText: 'Kim' }).getByRole('button', { name: 'End access' }).tap()
  await say([SAM])
  await p.getByRole('dialog', { name: 'Kim is out' }).waitFor()
  expect(asked).toEqual([`/client/people/${KIM.id}/end{}`])
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('by keyboard alone, and told to a screen reader', async () => {
  const { p, answers, say } = await open([])
  // The mark a reader listens to is there before the line is.
  const told = p.locator('.sidebar [role=status]', { hasText: 'has full access' })
  await say([SAM])
  await told.waitFor()
  answers.push({ json: done() })
  const end = line(p).getByRole('button', { name: 'End access' })
  await p.locator('.access-line-who').focus()
  await p.keyboard.press('Tab')
  expect(await end.evaluate((el) => el === document.activeElement)).toBe(true)
  await p.keyboard.press('Enter')
  const sheet = p.getByRole('dialog', { name: 'Sam is out' })
  await sheet.waitFor()
  await expect.poll(() => sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  await say([])
  await p.keyboard.press('Escape')
  await sheet.waitFor({ state: 'detached' })
  await p.context().close()
}, 60_000)
