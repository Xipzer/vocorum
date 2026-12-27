// Share with… (R170), as the owner has it. The hub's half (char-access/share-contract.md) is a stand-in here: it
// answers with made-up people and counts, and writes down what it was asked.
import { ChannelType } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../web/src/perms.ts'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { memberDevice, pairedDevice } from './helpers.ts'
import { allOfIt } from './thread-menu.ts'

const check = test.skipIf(!behaviour)
let f: Fold
let area: { id: string }, benchmarks: { id: string }, accounts: { id: string }, second: { id: string }
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const guild = f.demo.website.guild
  area = await guild.channels.create({ name: 'Local LLM', type: ChannelType.GuildCategory })
  benchmarks = await guild.channels.create({ name: 'benchmarks', type: ChannelType.GuildText, parent: area.id })
  // As Create Channel's Private switch makes one.
  const owner = await pairedDevice(f.hub, 'share-with')
  accounts = await owner.json(`/client/guilds/${guild.id}/channels`, { method: 'POST', json: { name: 'accounts', type: 0, parent_id: area.id, permission_overwrites: [{ id: guild.id, type: 0, allow: '0', deny: String(P.VIEW_CHANNEL) }, { id: f.owner, type: 1, allow: String(P.VIEW_CHANNEL), deny: '0' }] } }) as { id: string }
  second = await f.demo.website.threads.create({ name: 'Second cut' })
}, 120_000)
afterAll(async () => { await f?.stop() })

const SAM = { id: '900000000000000001', name: 'Sam', guest: true, sees: false }, ALEX = { id: '900000000000000002', name: 'Alex', guest: false, sees: true }
type Hub = { people?: object[]; feature?: boolean; owner?: boolean; refused?: boolean; found?: object | null; fails?: boolean; readers?: string[] }
async function open(size: Size, { people = [SAM, ALEX], feature = true, owner = true, refused = false, found = { keys: 2, places: 3, friends: 2, names: ['Robin'] }, fails = false, readers = [] }: Hub = {}) {
  const p = await f.page(size)
  const asked: Array<[string, any]> = [], say = { fails, found, readers, people, lost: false, away: false }
  await p.route('**/client/state*', async (r) => {
    const headers = { ...r.request().headers() }
    delete headers['x-vocorum-state']; delete headers['if-none-match']
    const s = await (await r.fetch({ headers })).json()
    await r.fulfill({ json: { ...s, hub_owner: owner, features: [...s.features ?? [], ...(feature ? ['guests-v1'] : [])], users: s.users.map((u: any) => ({ ...u, ...(u.username === 'Robin' && { guest: true }) })) } })
  })
  await p.route('**/client/shares**', async (r) => {
    const url = new URL(r.request().url()), what = url.pathname.slice('/client/shares'.length), body = r.request().postDataJSON()
    asked.push([`${r.request().method()} ${what}${url.search}`, body])
    if (what === '/readers') return r.fulfill({ json: say.readers.length ? Object.fromEntries([f.demo.thread.id, f.demo.kimaki.id].map((id) => [id, say.readers.map((name, i) => ({ user_id: String(i), name, share: `s${i}` }))])) : {} })
    if (r.request().method() === 'DELETE' && say.fails) return r.fulfill({ status: 500, json: {} })
    if (r.request().method() === 'DELETE') return r.fulfill({ json: { undo: 'u1', undo_ms: 4000 } })
    if (what.startsWith('/undo/')) return r.fulfill({ status: 204 })
    const names: Record<string, string> = { [benchmarks.id]: 'benchmarks', [accounts.id]: 'accounts' }
    const ids: string[] = body?.kind === 'category' ? [benchmarks.id, accounts.id] : body?.ids ?? []
    if (what === '/look' && say.away) return r.abort()
    if (what === '/look') return r.fulfill({ json: { people: say.people, refused: refused ? ids.map((id) => ({ id, why: 'private' })) : [], items: refused ? [] : ids.map((id, i) => ({ id, name: names[id] ?? 'x', threads: body.kind === 'thread' ? null : 41 - 38 * i, messages: 48, files: 9 })) } })
    if (what === '/found') return say.found ? r.fulfill({ json: { items: ids.map((id, i) => ({ id, ...(i ? { keys: 1, places: 0, friends: 0, names: [] } : say.found) })) } }) : r.fulfill({ status: 500, json: {} })
    // The hub did it, and its answer never came.
    if (say.lost) { say.people = [...say.people, { id: '900000000000000009', name: body.new_name, guest: true, sees: true }]; return r.abort() }
    return say.fails ? r.fulfill({ status: 500, json: { message: 'words of an error' } }) : r.fulfill({ json: { shares: ['s1'], ...(body.new_name && { person: { id: '900000000000000009', name: body.new_name, code: 'ABCD-EFGH', expires_at: Date.now() + 86_400_000 } }) } })
  })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  return { p, asked, say, of: (what: string) => asked.filter(([a]) => a === what).map(([, b]) => b) }
}
const share = (p: Page) => p.getByRole('menuitem', { name: 'Share with…', exact: true })
const row = (p: Page, id: string) => p.locator(`.sidebar [data-nav="${id}"]`)
const dialog = (p: Page) => p.getByRole('dialog', { name: /^Share/ })
async function ofThread(p: Page) { await row(p, f.demo.thread.id).click({ button: 'right' }); await share(p).click(); await dialog(p).locator('.modal-footer').waitFor() }

check('a thread: who, from now on and no files is where it starts, and that is what the hub is told', async () => {
  const { p, of } = await open('desktop')
  await ofThread(p)
  const d = dialog(p), send = d.locator('button[type="submit"]')
  expect(await d.locator('h2').innerText()).toBe('Share “Fix footer on short turns”')
  // The guest is chosen, so with him it is two presses.
  expect(await d.getByRole('radio', { name: 'Sam' }).isChecked()).toBe(true)
  expect(await send.isDisabled()).toBe(false)
  // Who sees everything here anyway is no choice.
  expect(await d.getByText('Alex').count()).toBe(0)
  expect(await d.getByRole('radio', { name: 'From now on' }).isChecked()).toBe(true)
  expect(await d.getByRole('switch', { name: 'Files and pictures' }).getAttribute('aria-checked')).toBe('false')
  await send.click()
  await d.waitFor({ state: 'detached' })
  expect(of('POST ')).toEqual([{ user_id: SAM.id, kind: 'thread', ids: [f.demo.thread.id], from: 'now', files: false }])
  expect(of('POST /found'), 'nothing is searched for what stays hidden').toEqual([])
  await p.context().close()
})

check('everything so far: looked through first, once, and what was found stands there before he shares', async () => {
  const { p, of, say } = await open('desktop', { people: [SAM], found: null })
  await ofThread(p)
  const d = dialog(p), send = d.locator('button[type="submit"]')
  expect(await d.getByRole('radio', { name: 'Sam' }).isChecked(), 'the only one is chosen').toBe(true)
  await d.getByRole('radio', { name: 'Everything so far' }).check()
  await d.getByText('It could not be looked through.').waitFor()
  say.found = { keys: 2, places: 1, friends: 2, names: ['Robin'] }
  await d.getByRole('button', { name: 'Try again' }).click()
  await d.getByText('Sam gets all 48 messages, with 1 address and Robin by name. 2 keys stay covered.').waitFor()
  await d.getByRole('switch', { name: 'Files and pictures' }).click()
  await d.getByRole('button', { name: 'Look' }).click()
  const look = p.getByRole('dialog', { name: 'What is in Fix footer on short turns' })
  expect((await look.locator('.share-row').allInnerTexts()).map((t) => t.trim().replace(/\s*\n\s*/g, ' | '))).toEqual([
    'Keys and passwords | 2 places | Covered', 'Addresses, phone and email | 1 place | Sam will see these', 'Friends by name | 2 places · Robin | Sam will see these', 'Files and pictures | 9 files | Sam will see these'])
  await look.getByRole('button', { name: 'Done' }).click()
  await look.waitFor({ state: 'detached' })
  await d.getByRole('radio', { name: 'From now on' }).check()
  await d.getByRole('radio', { name: 'Everything so far' }).check()
  await send.click()
  await d.waitFor({ state: 'detached' })
  expect(of('POST /found')).toHaveLength(2)
  expect(of('POST ')).toEqual([{ user_id: SAM.id, kind: 'thread', ids: [f.demo.thread.id], from: 'start', files: true }])
  await p.context().close()
})

// The menu it was opened from is still on its way out on a busy phone: the dialog stands over it, and what the dialog opens over both.
check('what a dialog opens lies over it, also once the menu both came from is gone', async () => {
  const { p } = await open('desktop')
  await p.evaluate(() => { const menu = document.createElement('div'); menu.className = 'sheet-layer'; menu.id = 'slow-menu'; menu.style.display = 'none'; document.body.append(menu) })
  await ofThread(p)
  const d = dialog(p)
  await p.evaluate(() => document.getElementById('slow-menu')!.remove())
  await d.getByRole('radio', { name: 'Everything so far' }).check()
  await d.getByRole('button', { name: 'Look' }).click()
  const look = p.getByRole('dialog', { name: /^What is in/ }), done = look.getByRole('button', { name: 'Done' })
  await expect.poll(() => done.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) })).toBe(true)
  await done.click()
  await look.waitFor({ state: 'detached' })
  expect(await d.count()).toBe(1)
  await p.context().close()
})

check('someone new: made in the same press as the share, and the code stands there to send', async () => {
  const { p, of, say } = await open('desktop', { fails: true })
  await ofThread(p)
  const d = dialog(p), send = d.locator('button[type="submit"]'), name = d.getByLabel('Name')
  await d.getByRole('radio', { name: 'Someone new' }).check()
  expect(await send.isDisabled()).toBe(true)
  // The name of somebody who is here would make a second one of him.
  await name.fill('sam')
  await d.getByText('sam is here already.').waitFor()
  expect(await send.isDisabled()).toBe(true)
  await name.fill(' Robin ')
  expect(await send.innerText()).toBe('Share with Robin')
  await send.click()
  await d.getByText('Not shared. Try again.').waitFor()
  expect(await name.inputValue()).toBe(' Robin ')
  say.fails = false
  await d.getByRole('button', { name: 'Share with Robin' }).click()
  const code = p.getByRole('dialog', { name: 'Code for Robin' })
  await code.getByLabel('Pairing code').waitFor()
  expect(await code.getByLabel('Pairing code').innerText()).toBe('ABCD-EFGH')
  await code.getByRole('button', { name: 'Done' }).click()
  await code.waitFor({ state: 'detached' })
  expect(of('POST ').at(-1)).toEqual({ new_name: 'Robin', kind: 'thread', ids: [f.demo.thread.id], from: 'now', files: false })
  await p.context().close()
  // Nobody is here yet: then it is somebody new.
  const none = await open('desktop', { people: [] })
  await ofThread(none.p)
  expect(await dialog(none.p).getByRole('radio', { name: 'Someone new' }).isChecked()).toBe(true)
  await none.p.context().close()
})

check('someone new whose answer was lost is not made a second time: he is there, and gets a new code', async () => {
  for (const works of [true, false]) {
    const { p, of, say } = await open('desktop', { people: [] })
    await p.route('**/client/users/900000000000000009/welcome', (r) => works ? r.fulfill({ json: { code: 'WXYZ-1234', expires_at: Date.now() + 86_400_000 } }) : r.abort())
    await ofThread(p)
    const d = dialog(p)
    await d.getByLabel('Name').fill('Robin')
    say.lost = true
    await d.getByRole('button', { name: 'Share with Robin' }).click()
    if (works) expect(await p.getByRole('dialog', { name: 'Code for Robin' }).getByLabel('Pairing code').innerText()).toBe('WXYZ-1234')
    else {
      await d.getByText('Robin is here already.').waitFor()
      expect(await d.locator('button[type="submit"]').isDisabled()).toBe(true)
      expect(await d.getByText('Not shared').count()).toBe(0)
    }
    expect(of('POST ')).toHaveLength(1)
    await p.context().close()
  }
})

check('someone new, while the hub is away for longer: no press makes a second one', async () => {
  const { p, of, say } = await open('desktop', { people: [SAM] })
  await ofThread(p)
  const d = dialog(p), press = d.getByRole('button', { name: 'Share with Robin' })
  await d.getByRole('radio', { name: 'Someone new' }).check()
  await d.getByLabel('Name').fill('Robin')
  say.lost = say.away = true
  await press.click()
  await d.getByText('Not shared. Try again.').waitFor()
  await press.click()
  await expect.poll(() => press.isEnabled()).toBe(true)
  expect(of('POST ')).toHaveLength(1)
  // Somebody who is there already is shared with all the same.
  say.lost = false
  await d.getByRole('radio', { name: 'Sam' }).check()
  await d.getByRole('button', { name: 'Share with Sam' }).click()
  await d.waitFor({ state: 'detached' })
  expect(of('POST ').map((b: any) => b.new_name ?? b.user_id)).toEqual(['Robin', SAM.id])
  await p.context().close()
})

check('someone new, and the hub is back: the next press finds him', async () => {
  const { p, of, say } = await open('desktop', { people: [] })
  await p.route('**/client/users/900000000000000009/welcome', (r) => r.fulfill({ json: { code: 'WXYZ-1234', expires_at: Date.now() + 86_400_000 } }))
  await ofThread(p)
  const d = dialog(p), press = d.getByRole('button', { name: 'Share with Robin' })
  await d.getByLabel('Name').fill('Robin')
  say.lost = say.away = true
  await press.click()
  await d.getByText('Not shared. Try again.').waitFor()
  say.away = false
  await press.click()
  expect(await p.getByRole('dialog', { name: 'Code for Robin' }).getByLabel('Pairing code').innerText()).toBe('WXYZ-1234')
  expect(of('POST ')).toHaveLength(1)
  await p.context().close()
})

check('from the open chat too: its own More offers it, on a computer and on a phone, for a thread and a channel', async () => {
  for (const size of ['desktop', 'phone'] as const) for (const [id, kind] of [[f.demo.thread.id, 'thread'], [benchmarks.id, 'channel']]) {
    const { p, of } = await open(size)
    await p.goto(`${f.origin}/#/c/${id}`)
    if (size === 'phone') {
      await p.locator('.chat-header .chat-title').tap()
      await p.getByRole('button', { name: 'More Options', exact: true }).tap()
    } else await p.locator('.chat-header').getByRole('button', { name: 'More', exact: true }).click()
    await share(p).click()
    await dialog(p).locator('button[type="submit"]').click()
    await dialog(p).waitFor({ state: 'detached' })
    expect(of('POST ')).toMatchObject([{ user_id: SAM.id, kind, ids: [id] }])
    await p.context().close()
  }
  const off = await open('desktop', { feature: false })
  await off.p.locator('.chat-header').getByRole('button', { name: 'More', exact: true }).click()
  await off.p.getByRole('menuitem', { name: 'Copy Link' }).waitFor()
  expect(await share(off.p).count()).toBe(0)
  await off.p.context().close()
})

check('a whole category: a private channel in it is not ticked, and only what is ticked is shared', async () => {
  const { p, of } = await open('desktop', { people: [SAM] })
  await p.locator('.sidebar .category-name').filter({ hasText: 'Local LLM' }).click({ button: 'right' })
  await share(p).click()
  const d = dialog(p), tick = (name: string) => d.getByRole('checkbox', { name: new RegExp(`^# ${name}`) })
  await tick('benchmarks').waitFor()
  expect([await tick('benchmarks').isChecked(), await tick('accounts').isChecked()]).toEqual([true, false])
  await d.getByText('Channels and threads added later stay hidden until you say yes.').waitFor()
  await d.getByRole('button', { name: 'Share 1 channel', exact: true }).waitFor()
  await tick('accounts').check()
  await d.getByRole('radio', { name: 'Everything so far' }).check()
  await d.getByText('1 key found').waitFor()
  await d.getByText(/^Sam gets all 96 messages.* 3 keys stay covered\.$/).waitFor()
  await tick('accounts').uncheck()
  await d.getByText(/^Sam gets all 48 messages.* 2 keys stay covered\.$/).waitFor()
  await d.getByRole('button', { name: 'Share 1 channel', exact: true }).click()
  await d.waitFor({ state: 'detached' })
  expect(of('POST /look').at(-1)).toEqual({ kind: 'category', ids: [area.id] })
  expect(of('POST ')).toEqual([{ user_id: SAM.id, kind: 'channel', ids: [benchmarks.id], category_id: area.id, from: 'start', files: false }])
  await p.context().close()
})

check('picked threads are one act; a private one is refused with one sentence', async () => {
  const { p, of } = await open('desktop', { people: [SAM] })
  await row(p, f.demo.thread.id).click({ modifiers: ['Control'] })
  await row(p, second.id).click({ modifiers: ['Control'] })
  await row(p, second.id).click({ button: 'right' })
  await share(p).click()
  const d = dialog(p)
  await d.getByRole('button', { name: 'Share with Sam' }).waitFor()
  expect(await d.locator('h2').innerText()).toBe('Share 2 threads')
  await d.getByRole('button', { name: 'Share with Sam' }).click()
  await d.waitFor({ state: 'detached' })
  expect(new Set(of('POST ')[0].ids)).toEqual(new Set([f.demo.thread.id, second.id]))
  await p.context().close()
  const no = await open('desktop', { refused: true })
  await ofThread(no.p)
  await dialog(no.p).getByText('A private thread cannot be shared.').waitFor()
  expect(await dialog(no.p).getByRole('radio').count()).toBe(0)
  await no.p.context().close()
})

check('not shared: said in our words, and all he chose stays', async () => {
  const { p, say, of } = await open('phone', { people: [SAM], fails: true })
  await f.go(p, '')
  await row(p, f.demo.thread.id).dispatchEvent('contextmenu')
  await allOfIt(p)
  await p.getByText('Share with…', { exact: true }).click()
  const d = dialog(p), send = d.locator('button[type="submit"]')
  await d.getByRole('switch', { name: 'Files and pictures' }).click()
  await send.click()
  await d.getByText('Not shared. Try again.').waitFor()
  expect(await d.innerText()).not.toContain('words of an error')
  say.fails = false
  await send.click()
  await d.waitFor({ state: 'detached' })
  expect(of('POST ').map((b) => b.files)).toEqual([true, true])
  await p.context().close()
})

check('who reads this chat: a face by the bell, one press more ends it for this thread alone, and Undo for as long as the hub takes it', async () => {
  const { p, say, asked } = await open('desktop', { readers: ['Sam'] })
  const face = p.locator('.chat-header .readers-mark'), told = () => f.hub.events.send('PERSON_SHARES', { user_id: SAM.id }, { userId: f.owner })
  const stop = async (row = 'Stop Sharing with Sam') => { await face.click(); await p.locator('.sheet').getByText(row, { exact: true }).click() }
  await p.getByRole('button', { name: 'Sam reads this' }).waitFor()
  const act = (what: string) => asked.filter(([a]) => a === what).length
  say.fails = true
  await stop()
  await p.getByText('Sam still reads this. Try again.').waitFor()
  expect(await face.count()).toBe(1)
  say.fails = false
  await stop()
  await p.getByText('Sam no longer reads this').waitFor()
  say.readers = []; told()
  await face.waitFor({ state: 'detached' })
  await p.getByRole('button', { name: 'Undo' }).click()
  say.readers = ['Sam']; told()
  await face.waitFor()
  expect([act(`DELETE /s0?only=${f.demo.thread.id}`), act('POST /undo/u1')]).toEqual([2, 1])
  await stop()
  await p.getByRole('button', { name: 'Undo' }).waitFor()
  // Its time is over: nothing is left to press.
  await p.getByRole('button', { name: 'Undo' }).waitFor({ state: 'detached' })
  // Several: each press names whom it means.
  say.readers = ['Sam', 'Robin', 'Kim']; told()
  await p.getByRole('button', { name: 'Sam and 2 others read this' }).waitFor()
  await stop('Stop Sharing with Robin')
  await expect.poll(() => act(`DELETE /s1?only=${f.demo.thread.id}`)).toBe(1)
  await f.go(p, `#/c/${f.demo.website.id}`)
  expect(await face.count()).toBe(0)
  await p.context().close()
})

check('among the members a guest is named as one, and Edit Channel says who reads a chat', async () => {
  await memberDevice(f.hub, 'Robin')
  const { p } = await open('desktop', { readers: ['Robin'] })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Members', exact: true }).click()
  await p.locator('.side-panel .member', { hasText: 'Robin' }).getByText('GUEST').waitFor()
  expect(await p.locator('.side-panel .guest-tag').count()).toBe(1)
  for (const id of [f.demo.kimaki.id, f.demo.thread.id]) {
    await row(p, id).click({ button: 'right' })
    await p.getByRole('menuitem', { name: id === f.demo.thread.id ? 'Edit Thread' : 'Edit Channel', exact: true }).click()
    await p.getByRole('button', { name: 'Permissions', exact: true }).click()
    await p.locator('.readers-rows').getByText('Robin reads this').waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.readers-rows').waitFor({ state: 'detached' })
  }
  await p.context().close()
})

check('switched off, or not his hub: no menu has it and the hub is asked nothing', async () => {
  await memberDevice(f.hub, 'Robin').catch(() => {})
  for (const how of [{ feature: false }, { owner: false }]) {
    const { p, asked } = await open('desktop', { ...how, readers: ['Robin'] })
    await row(p, f.demo.thread.id).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Copy Link' }).waitFor()
    expect(await share(p).count()).toBe(0)
    await p.keyboard.press('Escape')
    // Closed for good: its step back in the history would take the list opened next away.
    await expect.poll(() => p.getByRole('menuitem').count()).toBe(0)
    // Nor a face in the head, nor the word at a name.
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Members', exact: true }).click()
    await p.locator('.side-panel .member', { hasText: 'Robin' }).first().waitFor()
    expect(await p.locator('.guest-tag, .readers-mark').count()).toBe(0)
    expect(asked).toEqual([])
    await p.context().close()
  }
})

test.skipIf(!stills)('pictures', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const { p } = await open(size, { readers: ['Sam'] })
    await p.locator('.readers-mark').waitFor()
    await p.locator('.readers-mark').click()
    await p.getByText('Stop Sharing with Sam', { exact: true }).waitFor()
    await still(p, `share-face-${size}`)
    await p.keyboard.press('Escape')
    if (size === 'phone') await f.go(p, '')
    if (size === 'phone') { await row(p, f.demo.thread.id).dispatchEvent('contextmenu'); await allOfIt(p) } else await row(p, f.demo.thread.id).click({ button: 'right' })
    await p.getByText('Share with…', { exact: true }).waitFor()
    await still(p, `share-menu-${size}`)
    await p.getByText('Share with…', { exact: true }).click()
    const d = dialog(p)
    await d.locator('.share-people').waitFor()
    await still(p, `share-who-${size}`)
    await d.getByRole('radio', { name: 'Someone new' }).check()
    await d.getByLabel('Name').fill('Robin')
    await still(p, `share-new-${size}`)
    await d.getByRole('radio', { name: 'Sam' }).check()
    await still(p, `share-now-${size}`)
    await d.getByRole('radio', { name: 'Everything so far' }).check()
    await d.getByRole('button', { name: 'Look' }).click()
    await still(p, `share-look-${size}`)
    await p.getByRole('button', { name: 'Done' }).click()
    await p.getByRole('dialog', { name: /^What is in/ }).waitFor({ state: 'detached' })
    await still(p, `share-all-${size}`)
    await p.keyboard.press('Escape')
    await d.waitFor({ state: 'detached' })
    const name = p.locator('.sidebar .category-name').filter({ hasText: 'Local LLM' })
    if (size === 'phone') await name.dispatchEvent('contextmenu'); else await name.click({ button: 'right' })
    await p.getByText('Share with…', { exact: true }).click()
    await d.getByRole('radio', { name: 'Sam' }).check()
    await still(p, `share-area-${size}`)
    await d.getByRole('radio', { name: 'Someone new' }).check()
    await d.getByLabel('Name').fill('Robin')
    await d.locator('button[type="submit"]').click()
    await p.getByRole('dialog', { name: 'Code for Robin' }).waitFor()
    await still(p, `share-code-${size}`)
    await p.getByRole('button', { name: 'Done' }).click()
    if (size === 'desktop') {
      await memberDevice(f.hub, 'Robin').catch(() => {})
      await p.reload()
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Members', exact: true }).click()
      await p.locator('.guest-tag').waitFor()
      await still(p, 'share-members-desktop')
      await row(p, f.demo.kimaki.id).click({ button: 'right' })
      await p.getByRole('menuitem', { name: 'Edit Channel', exact: true }).click()
      await p.getByRole('button', { name: 'Permissions', exact: true }).click()
      await p.locator('.readers-rows').waitFor()
      await still(p, 'share-edit-desktop')
    }
    await p.context().close()
  }
})
