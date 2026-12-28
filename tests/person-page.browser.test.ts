// Somebody's own page (R170), as the owner has it. The hub's half (char-access/share-contract.md, 8) is a stand-in here:
// it keeps made-up shares, answers and says the event, and writes down what it was asked.
import type { Locator } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { PersonShares } from '../web/src/guests/person.ts'
import { ready, startFold, still, type Fold, type Size } from './fold-kit.ts'
import { friendly } from './friends-kit.ts'

const check = test.skipIf(!ready)
let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const DAY = 86_400_000, SAM = '900000000000000001'
const share = (id: string, over: object) => ({ id, kind: 'thread', guild_id: '1', name: id, in: null, count: null, of: null, from: Date.now(), files: false, ...over }) as PersonShares['shares'][number]
const sam = (): PersonShares => ({
  id: SAM, name: 'Sam', guest: true, devices: [{}], last_seen: Date.now() - 60_000,
  shares: [
    share('s1', { kind: 'category', name: 'Garden', count: 2, of: 3 }),
    share('s2', { kind: 'channel', name: 'lanterns', from: Date.now() - 40 * DAY }),
    share('s3', { name: 'Wick orders', in: 'shop' }),
    share('s4', { name: '3 threads', in: 'pictures', from: null, files: true, items: [{ id: 't1', name: 'Autumn labels' }, { id: 't2', name: 'Winter labels' }, { id: 't3', name: 'Spring labels' }] }),
  ],
  later: [],
})
async function open(size: Size, person: PersonShares | null, { undo_ms = 4000, on = true, fails = [] as string[], ios = false } = {}) {
  const p = await f.page(size, process.env['FOLD_LIGHT'] ? { theme: 'light' } : {}, size === 'phone' ? { touch: true, ios } : {})
  const hub = await friendly(p, on ? ['guests-v1'] : [], { hub_owner: true })
  const asked: string[] = [], say = { person, fails: new Set(fails) }
  const taken = new Map<string, PersonShares>()
  await p.route(/\/client\/(people|shares)\//, async (r) => {
    const url = new URL(r.request().url()), what = `${r.request().method()} ${url.pathname.replace('/client/', '')}${url.search}`, now = say.person
    if (what.endsWith('/readers')) return r.fulfill({ json: { [f.demo.thread.id]: [{ user_id: SAM, name: 'Sam', share: 's3' }] } })
    asked.push(what + (r.request().postData() ?? ''))
    if (say.fails.has(what)) return r.fulfill({ status: 500, json: {} })
    if (!now) return r.fulfill({ status: 404, json: {} })
    const tell = () => hub.say('PERSON_SHARES', { user_id: now.id })
    if (what.startsWith('DELETE')) {
      const id = url.pathname.split('/').at(-1)!, only = url.searchParams.get('only')
      taken.set('u1', structuredClone(now))
      if (!now.shares.some((s) => s.id === id)) return r.fulfill({ status: 404, json: {} })
      // As the hub: one thread that is left gives the line its name, and with the last one the line is gone.
      const less = (s: PersonShares['shares'][number]) => { const items = s.items!.filter((i) => i.id !== only); return items.length ? [{ ...s, items, name: items.length > 1 ? `${items.length} threads` : items[0]!.name }] : [] }
      now.shares = now.shares.flatMap((s) => (s.id !== id ? [s] : only ? less(s) : []))
      await r.fulfill({ json: { undo: 'u1', undo_ms } })
      return tell()
    }
    if (url.pathname.includes('/shares/undo/')) { say.person = taken.get('u1')!; await r.fulfill({ status: 204 }); return tell() }
    if (what.endsWith('/later')) {
      const { yes, no } = r.request().postDataJSON() as { yes: string[]; no: string[] }
      now.shares.push(...now.later.filter((l) => yes.includes(l.id)).map((l) => share(l.id, { name: l.name, in: l.in, kind: l.kind })))
      now.later = now.later.filter((l) => !yes.includes(l.id) && !no.includes(l.id))
      return r.fulfill({ json: {} })
    }
    if (what.endsWith('/end')) return r.fulfill({ json: { id: now.id, name: now.name, already: false, undo_ms: 4000, from_discord: false, added: [], since: null, missing: [], tailscale: true, steps: [{ step: 'sign-out', ok: true, count: 1 }, { step: 'servers', ok: true, count: 4 }, { step: 'account', ok: true }, { step: 'runs', ok: true }] } })
    if (what.endsWith('/end/undo')) return r.fulfill({ status: 204 })
    return r.fulfill({ json: now })
  })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  if (!on) return { p, hub, asked, say, page: p.locator('.person-page') }
  // From where the name stands: his face in the head of a shared chat.
  const press = (l: Locator) => (size === 'phone' ? l.tap() : l.click())
  await press(p.getByRole('button', { name: 'Sam reads this' }))
  await press(p.getByRole('menuitem').filter({ hasNotText: 'Stop' }).first())
  const page = p.locator('.person-page')
  await page.waitFor()
  return { p, hub, asked, say, page }
}
const row = (page: Locator, name: string) => page.locator('.person-row').filter({ has: page.page().locator('b', { hasText: new RegExp(`^${name}$`) }) })
const names = (page: Locator) => page.locator('.person-shares > li > .person-row b').allInnerTexts()

for (const size of ['desktop', 'phone'] as const) check(`one list of all that is shared, whatever its size, and who he is (${size})`, async () => {
  const { p, page, asked } = await open(size, sam())
  await page.getByText(/^Guest · signed in on 1 device · last here\s\d/).waitFor()
  expect(await names(page)).toEqual(['Garden', 'lanterns', 'Wick orders', '3 threads'])
  expect(await row(page, 'Garden').locator('small').innerText()).toBe('2 of 3 channels · from today on · no files')
  expect(await row(page, 'lanterns').locator('small').innerText()).toMatch(/^From \d+ \w+ on · no files$|^From \w+ \d+ on · no files$/)
  expect(await row(page, 'Wick orders').locator('small').innerText()).toBe('In shop · from today on · no files')
  expect(await row(page, '3 threads').locator('small').innerText()).toBe('In pictures · everything so far · with files')
  expect(asked).toEqual([`GET people/${SAM}/shares`])
  // End access is in sight without a scroll, and nothing is wider than the page.
  expect(await page.getByRole('button', { name: 'End access' }).evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })).toBe(true)
  expect(await page.locator('.modal-body').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await p.waitForTimeout(500)
  await still(p, `person-${size}`)
  await p.context().close()
}, 60_000)

check('Stop sharing: one press, Undo in its place, and the line goes when its time is over', async () => {
  const { p, page, asked } = await open('desktop', sam())
  await page.getByRole('button', { name: 'Stop sharing: lanterns' }).click()
  const undo = page.getByRole('button', { name: 'Undo: lanterns' })
  await undo.waitFor()
  expect(asked.filter((a) => a.startsWith('DELETE'))).toEqual(['DELETE shares/s2'])
  await row(page, 'lanterns').getByText('No longer shared').waitFor()
  // It stands where it stood, though the hub names it no more, and the keyboard is on Undo.
  await expect.poll(() => asked.filter((a) => a.startsWith('GET')).length).toBe(2)
  expect(await names(page)).toEqual(['Garden', 'lanterns', 'Wick orders', '3 threads'])
  expect(await undo.evaluate((el) => el === document.activeElement)).toBe(true)
  await still(p, 'person-stopped')
  await undo.click()
  await page.getByRole('button', { name: 'Stop sharing: lanterns' }).waitFor()
  expect(asked).toContain('POST shares/undo/u1{}')
  expect(await names(page)).toEqual(['Garden', 'lanterns', 'Wick orders', '3 threads'])
  // Not undone: it goes by itself.
  await page.getByRole('button', { name: 'Stop sharing: Garden' }).click()
  await page.getByRole('button', { name: 'Undo: Garden' }).waitFor()
  await expect.poll(() => names(page), { timeout: 12_000 }).toEqual(['lanterns', 'Wick orders', '3 threads'])
  await p.context().close()
}, 60_000)

check('the last line stopped keeps its Undo; after it the page says that nothing is shared', async () => {
  const { p, page } = await open('desktop', { ...sam(), shares: [share('s2', { kind: 'channel', name: 'lanterns' })] })
  await page.getByRole('button', { name: 'Stop sharing: lanterns' }).click()
  await page.getByRole('button', { name: 'Undo: lanterns' }).waitFor()
  await p.waitForTimeout(300)
  expect(await page.getByText('Nothing is shared with Sam.', { exact: false }).count()).toBe(0)
  await page.getByText('Nothing is shared with Sam.', { exact: false }).waitFor({ timeout: 12_000 })
  await p.context().close()
}, 60_000)

check('a stop that failed says that it is still shared', async () => {
  const { p, page, say } = await open('desktop', sam(), { fails: ['DELETE shares/s3'] })
  await page.getByRole('button', { name: 'Stop sharing: Wick orders' }).click()
  await page.getByText('Wick orders is still shared. Try again.').waitFor()
  expect(await page.getByRole('button', { name: /^Undo/ }).count()).toBe(0)
  say.fails.clear()
  await page.getByRole('button', { name: 'Stop sharing: Wick orders' }).click()
  await page.getByRole('button', { name: 'Undo: Wick orders' }).waitFor()
  expect(await page.getByText('is still shared').count()).toBe(0)
  await p.context().close()
}, 60_000)

check('several threads are one line, and each can go alone', async () => {
  const { p, page, asked } = await open('phone', sam())
  await row(page, '3 threads').getByRole('button', { expanded: false }).tap()
  await page.getByRole('button', { name: 'Stop sharing: Winter labels' }).tap()
  await page.getByRole('button', { name: 'Undo: Winter labels' }).waitFor()
  expect(asked).toContain('DELETE shares/s4?only=t2')
  await p.waitForTimeout(300)
  await still(p, 'person-several')
  await expect.poll(() => page.locator('.person-items b').allInnerTexts(), { timeout: 12_000 }).toEqual(['Autumn labels', 'Spring labels'])
  expect(await names(page)).toHaveLength(4)
  await p.context().close()
}, 60_000)

check('two threads, one after the other: each keeps its Undo, also when one is left', async () => {
  const { p, page, asked } = await open('desktop', { ...sam(), shares: [share('s4', { name: '2 threads', items: [{ id: 't1', name: 'Autumn labels' }, { id: 't2', name: 'Winter labels' }] })] }, { undo_ms: 4000 })
  await row(page, '2 threads').getByRole('button', { expanded: false }).click()
  await page.getByRole('button', { name: 'Stop sharing: Autumn labels' }).click()
  await page.getByRole('button', { name: 'Undo: Autumn labels' }).waitFor()
  await expect.poll(() => names(page)).toEqual(['Winter labels'])
  expect(await page.getByRole('button', { name: 'Undo: Autumn labels' }).count()).toBe(1)
  // The last one is the whole line, and that has an Undo too.
  await page.locator('.person-items').getByRole('button', { name: 'Stop sharing: Winter labels' }).click()
  await page.getByRole('button', { name: 'Undo: Winter labels' }).waitFor()
  expect(asked.filter((a) => a.startsWith('DELETE'))).toEqual(['DELETE shares/s4?only=t1', 'DELETE shares/s4'])
  await p.context().close()
}, 60_000)

check('stopped in another window, and no word of it came: a press reads the page anew and says nothing false', async () => {
  const { p, page, say } = await open('desktop', sam())
  say.person!.shares = say.person!.shares.filter((s) => s.id !== 's3')
  await page.getByRole('button', { name: 'Stop sharing: Wick orders' }).click()
  await expect.poll(() => names(page)).toEqual(['Garden', 'lanterns', '3 threads'])
  expect(await page.getByText('is still shared').count()).toBe(0)
  await p.context().close()
}, 60_000)

check('what is new waits here: yes and no, one or all, and it shows nothing before', async () => {
  const later = [{ id: 'l1', kind: 'thread' as const, name: 'Second cut', in: 'lanterns' }, { id: 'l2', kind: 'channel' as const, name: 'seeds', in: 'Garden' }, { id: 'l3', kind: 'thread' as const, name: 'Wicks again', in: 'shop' }]
  const { p, page, asked, say } = await open('phone', { ...sam(), later })
  await page.getByRole('heading', { name: '3 new since then' }).waitFor()
  await p.waitForTimeout(400)
  await still(p, 'person-new')
  await page.getByRole('button', { name: 'Share: Second cut' }).tap()
  await page.getByRole('heading', { name: '2 new since then' }).waitFor()
  expect(asked).toContain(`POST people/${SAM}/later{"yes":["l1"],"no":[]}`)
  expect(await names(page)).toContain('Second cut')
  say.fails.add(`POST people/${SAM}/later`)
  await page.getByRole('button', { name: 'None' }).tap()
  await page.getByText('That was not saved. Try again.').waitFor()
  say.fails.clear()
  await page.getByRole('button', { name: 'None' }).tap()
  await page.locator('.person-new').waitFor({ state: 'detached' })
  expect(asked.at(-2)).toBe(`POST people/${SAM}/later{"yes":[],"no":["l2","l3"]}`)
  await p.context().close()
}, 60_000)

check('End access of a guest: out, how much was closed, and Undo until he leaves it', async () => {
  const { p, page, asked } = await open('desktop', sam())
  await page.getByRole('button', { name: 'End access' }).click()
  const sheet = p.getByRole('dialog', { name: 'Sam is out' })
  await sheet.getByText('Signed out on 1 device. 4 shares closed.').waitFor()
  await sheet.getByText('Stop sharing in Tailscale too').waitFor()
  // What is said of somebody with full access would frighten him about one who only read.
  expect(await sheet.getByText(/Added while|Programs or keys|server/).count()).toBe(0)
  await still(p, 'person-ended')
  await sheet.getByRole('button', { name: 'Undo' }).click()
  await p.getByRole('dialog', { name: 'Sam is back' }).getByText('Everything is shared again as it was.', { exact: false }).waitFor()
  expect(asked.slice(-2)).toEqual([`POST people/${SAM}/end{}`, `POST people/${SAM}/end/undo{}`])
  await p.context().close()
}, 60_000)

check('in the app, before View as: the hub hears that he looks at no chat, or its alerts stayed away meanwhile', async () => {
  const { p, page } = await open('phone', sam(), { ios: true })
  const said: string[] = []
  p.on('console', (m) => { if (m.text().startsWith('focus ')) said.push(m.text().slice(6)) })
  await p.evaluate(() => {
    const app = (window as any).__TAURI_INTERNALS__, real = app.invoke
    app.invoke = (cmd: string, args: any, how: unknown) => { if (cmd === 'set_focus') console.log(`focus ${JSON.stringify(args.focus)}`); return real(cmd, args, how) }
  })
  await page.getByRole('button', { name: 'View as Sam' }).tap()
  await p.waitForURL(/[?&]view=/)
  expect(said.at(-1)).toBe('{"channel_id":null,"visible":false}')
  await p.context().close()
}, 60_000)

check('nothing shared, no code used yet, nobody there, no answer: each says so', async () => {
  const none = await open('desktop', { ...sam(), shares: [], devices: [], last_seen: null, code: { expires_at: Date.now() + DAY } })
  await none.page.getByText('Guest · not signed in yet').waitFor()
  await none.page.getByText('Nothing is shared with Sam. Share with… is in the menu of a thread or channel.').waitFor()
  await still(none.p, 'person-empty')
  // Changed in another window of his: it is read again.
  none.say.person = sam()
  none.hub.say('PERSON_SHARES', { user_id: SAM })
  await row(none.page, 'Garden').waitFor()
  await none.p.context().close()
  const gone = await open('desktop', null)
  await gone.page.getByText('This person is no longer here.').waitFor()
  await gone.p.context().close()
  const silent = await open('desktop', sam(), { fails: [`GET people/${SAM}/shares`] })
  await silent.page.getByText('Couldn’t load what is shared.').waitFor()
  silent.say.fails.clear()
  await silent.page.getByRole('button', { name: 'Retry' }).click()
  await row(silent.page, 'Garden').waitFor()
  await silent.p.context().close()
  // Without a press, once he or the hub is back; and what was stopped elsewhere meanwhile is seen then too.
  const back = await open('desktop', sam(), { fails: [`GET people/${SAM}/shares`] }), again = () => back.p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
  await back.page.getByText('Couldn’t load what is shared.').waitFor()
  back.say.fails.clear()
  await again()
  await row(back.page, 'Garden').waitFor()
  back.say.person = { ...sam(), shares: [] }
  await again()
  await row(back.page, 'Garden').waitFor({ state: 'detached' })
  await back.p.context().close()
}, 60_000)

check('a hub that has guests switched off shows nothing of it and asks nothing', async () => {
  const { p, page, asked } = await open('desktop', sam(), { on: false })
  await p.waitForTimeout(500)
  expect([await page.count(), await p.locator('.readers-mark').count(), asked]).toEqual([0, 0, []])
  await p.context().close()
}, 60_000)

check('nobody has signed in yet: a new code in one press, to send', async () => {
  const { p, page } = await open('desktop', { ...sam(), devices: [], last_seen: null, code: { expires_at: Date.now() - DAY } })
  let up = false, asked = 0
  await p.route(`**/client/users/${SAM}/welcome`, (r) => { asked++; return up ? r.fulfill({ json: { code: 'KITE-MOSS-42', expires_at: Date.now() + DAY } }) : r.fulfill({ status: 500, json: {} }) })
  await page.getByText('Guest · the code has run out').waitFor()
  await page.getByRole('button', { name: 'New code' }).click()
  await page.getByText('There is no new code. Try again.').waitFor()
  up = true
  await page.getByRole('button', { name: 'New code' }).click()
  const code = p.getByRole('dialog', { name: 'Code for Sam' })
  await code.getByText('KITE-MOSS-42').first().waitFor()
  expect(asked).toBe(2)
  await still(p, 'person-code')
  await code.getByRole('button', { name: 'Done' }).click()
  await page.getByText('Guest · the code has run out').waitFor()
  await p.context().close()
}, 60_000)

check('signed in, a new code asks first: it signs his devices out; also when he signed in only now', async () => {
  for (const devices of [[{ id: 'd1', name: 'Phone', last_seen: null }], []]) {
    const { p, page } = await open(devices.length ? 'phone' : 'desktop', { ...sam(), devices })
    const asked: unknown[] = []
    await p.route(`**/client/users/${SAM}/welcome`, (r) => {
      const { again } = r.request().postDataJSON() as { again: boolean }
      asked.push(again)
      return again ? r.fulfill({ json: { code: 'KITE-MOSS-42', expires_at: Date.now() + DAY } }) : r.fulfill({ status: 409, json: { error: 'signed in', reason: 'signed-in', devices: 1 } })
    })
    const press = page.locator('.person-does').getByRole('button', { name: 'New code' }), question = p.getByRole('alertdialog', { name: 'New code for Sam?' })
    await press.click()
    await question.waitFor()
    if (devices.length) await still(p, 'person-code-asks')
    await p.keyboard.press('Escape')
    await question.waitFor({ state: 'detached' })
    await press.click()
    // The second press of a double one does not answer.
    await p.waitForTimeout(600)
    await question.getByRole('button', { name: 'New code' }).click()
    await p.getByRole('dialog', { name: 'Code for Sam' }).getByText('KITE-MOSS-42').first().waitFor()
    expect(asked).toEqual(devices.length ? [true] : [false, false, true])
    await p.context().close()
  }
}, 60_000)
