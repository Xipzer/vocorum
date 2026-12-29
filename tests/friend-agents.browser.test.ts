// A friend's agents (web/src/friends/FriendAgents.tsx) between two whole hubs and in a real room: their level and a folder
// on the friend's profile, one job from the question in the chat to the files taken over, and the record of it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import fs from 'node:fs'
import type { Locator, Route } from 'playwright-core'
import os from 'node:os'
import path from 'node:path'
import { atRest, ready, startFold, still, type Fold } from './fold-kit.ts'
import { side, type Side } from './connect-kit.ts'
import { fakeRelay } from './pass-kit.ts'
import { roadFolders } from './road-kit.ts'

const folders = roadFolders(), root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-agents-'))), shop = path.join(root, 'shop')
let f: Fold, relay: Awaited<ReturnType<typeof fakeRelay>>, robin: Side, friend = '', chat = ''
beforeAll(async () => {
  if (!ready) return
  relay = await fakeRelay()
  f = await startFold()
  f.hub.options.config.connect = { relays: [relay.url], rooms: true }
  f.hub.friends.program = async () => folders.dir
  await f.hub.friends.start()
  robin = await side('Robin', relay.url, folders.dir)
  robin.hub.options.config.connect!.rooms = true
  fs.mkdirSync(shop); fs.writeFileSync(path.join(shop, 'cart.ts'), 'one\n'); fs.writeFileSync(path.join(shop, '.env'), 'MADE_UP=1')
}, 90_000)
afterAll(async () => { await f?.stop(); await robin?.t.cleanup(); await relay?.stop(); folders.clean(); fs.rmSync(root, { recursive: true, force: true }) })

test.skipIf(!ready).each(['phone', 'desktop'] as const)('on a %s: a level, a folder, a job, and its files', async (size) => {
  const phone = size === 'phone', p = await f.page(size, { theme: 'dark' }, { ...(phone && { ios: true, touch: true }) })
  const press = async (name: string | RegExp) => { const b = p.getByRole('button', { name, exact: typeof name === 'string' }).last(); await (phone ? b.tap() : b.click()) }
  const shot = async (what: string) => { await atRest(p); await still(p, `${size}-agents-${what}`) }
  const [first, second] = phone ? ['Delete the old pictures', 'Build the shop and run its tests'] : ['Move the old films', 'Check the shop once more']
  const jobs = robin.hub.friends.jobs, there = () => robin.friend()
  const ask = async (what: string) => {
    const j = await jobs.begin(there(), (await jobs.folders(there())).folders.find((x) => x.name === 'shop')!, what)
    return j
  }
  const card = (what: string) => p.locator('.approval').filter({ hasText: what })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (!friend) {
      const { link } = await robin.device.json('/client/friends/link', { method: 'POST', json: {} })
      const made = await p.evaluate(async (link) => (await fetch('/client/friends', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link }) })).json(), link)
      friend = made.user_id; chat = made.channel_id
      await robin.device.json(`/client/friends/${there().id}/work/level`, { method: 'POST', json: { level: 'normal' } })
      await robin.say('Does the shop still build?')
    }
    await f.go(p, `#/c/${chat}`)
    await p.getByText('Does the shop still build?').first().waitFor()
    const face = p.locator('.message .avatar').first()
    const profile = async () => {
      const b = p.locator('.profile-body').getByRole('button', { name: /^Agents: / })
      // The chat has just come: what still loads in it can close a card.
      await expect.poll(async () => { await (phone ? face.tap() : face.click()); return b.waitFor({ timeout: 1500 }).then(() => true, () => false) }, { timeout: 15_000 }).toBe(true)
      await (phone ? b.tap() : b.click()) }
    await profile()
    const box = p.getByRole('dialog', { name: 'Robin’s agents' })
    await box.waitFor()
    if (size === 'phone') {
      await shot('off')
      await box.getByText('Normal').tap()
      await box.getByText('None yet. Without one they can do nothing here.').waitFor()
      await p.evaluate(async ([id, folder]) => { await fetch(`/client/friends/${id}/work/folders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folder, name: 'shop' }) }) }, [friend, shop])
    }
    await box.getByText('shop', { exact: true }).waitFor()
    expect(await box.getByRole('radio', { name: 'Normal' }).isChecked()).toBe(true)
    await shot('normal')
    await press('Hidden files of shop')
    const hidden = p.getByRole('dialog', { name: 'Hidden in shop' })
    expect(await hidden.getByRole('checkbox', { name: '.env' }).isChecked()).toBe(true)
    await shot('hidden')
    await p.keyboard.press('Escape'); await hidden.waitFor({ state: 'detached' })
    await p.keyboard.press('Escape'); await box.waitFor({ state: 'detached' })
    await p.locator('.profile-body').waitFor({ state: 'detached' })

    const no = await ask(first)
    await card(first).getByRole('button', { name: 'No' }).waitFor()
    await (phone ? card(first).getByRole('button', { name: 'No' }).tap() : card(first).getByRole('button', { name: 'No' }).click())
    await card(first).getByText('You said no').waitFor()
    expect((await jobs.look(there(), no.id)).state).toBe('refused')

    const j = await ask(second)
    const mine = card(second)
    await mine.getByRole('button', { name: 'Yes, this once' }).waitFor()
    expect(await p.locator('.message .author').last().innerText()).toBe('Robin’s agent')
    await shot('asks')
    await press('Yes, this once')
    await mine.getByRole('button', { name: 'Stop' }).waitFor({ timeout: 30_000 })
    await jobs.look(there(), j.id)
    await jobs.command(there(), j.id, `echo two-${size} >> cart.ts; echo x > new-${size}.txt; echo '{}' > package.json`)
    await mine.getByText('1 command').waitFor()
    await shot('works')
    // Each command with how it ended, while it works: the next one comes by itself, and its end.
    await press('What it does')
    const does = p.getByRole('dialog', { name: 'What it does' }), rows = does.locator('.friend-record > li').filter({ has: p.locator('code') })
    await expect.poll(() => rows.locator('small').allInnerTexts()).toEqual(['Done'])
    const next = jobs.command(there(), j.id, 'sleep 3; exit 3')
    await rows.nth(1).getByText('sleep 3; exit 3').waitFor()
    await rows.nth(1).getByRole('img', { name: 'At work' }).waitFor()
    await shot('does')
    await next
    await expect.poll(() => rows.locator('small').allInnerTexts(), { timeout: 10_000 }).toEqual(['Done', 'Failed (3)'])
    await p.keyboard.press('Escape'); await does.waitFor({ state: 'detached' })
    await press('Stop')
    await mine.getByText('Changed 3 files. Your folder is as it was.').waitFor({ timeout: 30_000 })
    expect(fs.existsSync(path.join(shop, `new-${size}.txt`))).toBe(false)
    await shot('ended')
    await press('Look')
    const look = p.getByRole('dialog', { name: 'What was changed' })
    await look.getByText('Look at these first').waitFor()
    // What starts something is never ticked for him.
    expect(await look.getByRole('checkbox', { name: /package\.json/ }).isChecked()).toBe(false)
    await look.getByRole('button', { name: 'Read cart.ts' }).click()
    await look.getByText(`+two-${size}`).waitFor()
    await shot('look')
    expect(await mine.locator('.approval').or(mine).first().getAttribute('data-edge')).toBe('waiting')
    await press('Take 2 files')
    await look.waitFor({ state: 'detached' })
    await mine.getByText('Part of it is in your folder, 1 file left.').waitFor()
    expect(fs.readFileSync(path.join(shop, 'cart.ts'), 'utf8')).toContain(`two-${size}`)
    expect(fs.existsSync(path.join(shop, 'package.json'))).toBe(false)
    await shot('taken')
    await press('Look')
    await press('Throw all away')
    await mine.getByText('What you took is in your folder.').waitFor()
    await press('Put back')
    await mine.getByText('The room is closed and empty.').waitFor()
    expect(await mine.locator('.approval').or(mine).first().getAttribute('data-edge')).toBeNull()
    expect(fs.readFileSync(path.join(shop, 'cart.ts'), 'utf8')).toBe('one\n')
    expect(fs.existsSync(path.join(shop, `new-${size}.txt`))).toBe(false)

    // Over and done, both stay cards while he looks on. When he comes again each is one line, and a press opens the card.
    expect(await card(first).count()).toBe(1)
    await f.go(p, `#/c/${f.demo.website.id}`); await p.locator('.composer').waitFor(); await f.go(p, `#/c/${chat}`)
    const line = (what: string) => p.locator('.steps').filter({ hasText: what })
    await line(second).waitFor()
    expect(await p.locator('.message .approval').count()).toBe(0)
    expect((await line(first).innerText()).replace(/\s+/g, ' ').trim()).toBe(`Robin’s agent You said no: ${first}`)
    expect((await line(second).innerText()).replace(/\s+/g, ' ').trim()).toBe(`Robin’s agent You stopped it: ${second}`)
    await shot('over')
    await line(second).getByRole('button').click({ position: { x: 6, y: 8 } })
    await card(second).getByText('The room is closed and empty.').waitFor()
    await shot('over-opened')

    await profile()
    await press('What was done')
    await p.getByRole('dialog', { name: 'What was done' }).getByText(/Taken over: cart\.ts/).first().waitFor()
    await shot('record')
  } finally { await p.context().close() }
}, 180_000)

test.skipIf(!ready).each(['phone', 'desktop'] as const)('on a %s: Remove by a wrong press has Undo, and asks first where their agent is at work', async (size) => {
  const phone = size === 'phone', p = await f.page(size, { theme: 'dark' }, { ...(phone && { ios: true, touch: true }) }), jobs = robin.hub.friends.jobs, there = robin.friend()
  const tap = (b: Locator) => (phone ? b.tap() : b.click()), shot = async (what: string) => { await atRest(p); await still(p, `${size}-agents-${what}`) }
  const names = async () => (await jobs.folders(there)).folders.map((x) => x.name)
  try {
    await f.go(p, `#/c/${chat}`)
    await p.getByText('Does the shop still build?').first().waitFor()
    await p.evaluate(async ([id, folder]) => { await fetch(`/client/friends/${id}/work/folders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folder, name: 'shop' }) }) }, [friend, shop])
    await atRest(p)
    await tap(p.locator('.message .avatar').first())
    await tap(p.locator('.profile-body').getByRole('button', { name: /^Agents: / }))
    const box = p.getByRole('dialog', { name: 'Robin’s agents' }), remove = box.getByRole('button', { name: 'Remove shop' })
    await tap(remove)
    await box.getByText('None yet. Without one they can do nothing here.').waitFor()
    expect(await names()).toEqual([])
    await p.getByText('Folder removed').waitFor()
    await shot('removed')
    await tap(p.getByRole('button', { name: 'Undo', exact: true }))
    await remove.waitFor()
    expect(await names()).toEqual(['shop'])

    const what = `Sweep the shop on a ${size}`, j = await jobs.begin(there, (await jobs.folders(there)).folders[0]!, what)
    await tap(remove)
    const sure = p.getByText('What Robin’s agent does or asks there ends at once.')
    await sure.waitFor()
    await shot('remove-asks')
    await p.keyboard.press('Escape')
    await sure.waitFor({ state: 'detached' })
    await box.waitFor()
    expect((await jobs.look(there, j.id)).state).toBe('asked')
    await tap(remove)
    await sure.waitFor()
    await atRest(p)
    await tap(p.getByRole('alertdialog').getByRole('button', { name: 'Remove', exact: true }))
    await box.getByText('None yet. Without one they can do nothing here.').waitFor()
    await expect.poll(async () => (await jobs.look(there, j.id)).state).not.toBe('asked')
    expect(await names()).toEqual([])
    await p.evaluate(async ([id, folder]) => { await fetch(`/client/friends/${id}/work/folders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folder, name: 'shop' }) }) }, [friend, shop])
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!ready)('a folder from the list of projects, Trusted, and a file both have changed', async () => {
  const p = await f.page('desktop', { theme: 'dark' }), jobs = robin.hub.friends.jobs, field = path.join(root, 'field')
  const shot = async (what: string) => { await atRest(p); await still(p, `desktop-agents-${what}`) }
  const button = (name: string) => p.getByRole('button', { name, exact: true }).last()
  fs.mkdirSync(field); fs.writeFileSync(path.join(field, 'a.txt'), 'one\n'); fs.writeFileSync(path.join(field, 'b.txt'), 'one\n')
  try {
    // A computer whose Kimaki makes rooms and knows its projects. The room itself is made by the hub's own.
    let shared: Record<string, unknown> = {}, said = field
    await p.route('**/client/overview', async (r) => {
      const res = await r.fetch(), json = await res.json()
      await r.fulfill({ response: res, json: { ...json, machines: [{ name: 'laptop', online: true, waiting: 0, running: 0, failed: 0, features: ['projects', 'friend-rooms'] }] } })
    })
    await p.route('**/client/machines/laptop/projects', (r) => r.fulfill({ json: { root: null, projects: [{ channel_id: '1', name: 'field', directory: said }], candidates: [] } }))
    const named = async (r: Route, more: { postData?: string } = {}) => { const res = await r.fetch(more); await r.fulfill({ response: res, body: (await res.text()).replace(/("name":"field"[^}]*"machine":)null/g, '$1"laptop"') }) }
    await p.route('**/client/friends/*/work/**', (r) => named(r))
    await p.route('**/client/friends', (r) => named(r))
    await p.route('**/client/friends/*/work/folders', async (r) => { shared = r.request().postDataJSON(); await named(r, { postData: JSON.stringify({ ...shared, machine: '' }) }) })
    await f.go(p, `#/c/${chat}`)
    await p.getByText('Does the shop still build?').first().waitFor()
    await atRest(p)
    await p.locator('.message .avatar').first().click()
    await p.locator('.profile-body').getByRole('button', { name: /^Agents: / }).click()
    await button('Add a folder').click()
    await button('Add field').waitFor()
    await shot('projects')
    await button('Add field').click()
    // Nothing in it is hidden, so he is back at once. What holds a key he learns of when it matters.
    const box = p.getByRole('dialog', { name: 'Robin’s agents' })
    await box.getByText('field', { exact: true }).waitFor()
    expect(shared).toEqual({ machine: 'laptop', folder: field, name: 'field' })
    fs.writeFileSync(path.join(field, 'keys.ts'), `const key = 'ghp_${'a1B2'.repeat(9)}'\n`)
    // His Kimaki says it with ~ for his home, the hub with the whole path: it is the same folder.
    said = '~/field'
    await button('Add a folder').click()
    await p.getByRole('dialog', { name: 'Add a folder' }).getByText('Added', { exact: true }).waitFor()
    await p.keyboard.press('Escape')
    await box.waitFor()
    await box.getByText('Trusted', { exact: true }).click()
    await expect.poll(() => f.hub.friends.jobs.level(f.hub.friends.byId(friend)!)).toBe('trusted')
    await p.keyboard.press('Escape')
    await box.waitFor({ state: 'detached' })

    const there = robin.friend(), j = await jobs.begin(there, (await jobs.folders(there)).folders.find((x) => x.name === 'field')!, 'Tidy the field')
    const card = p.locator('.approval').filter({ hasText: 'Tidy the field' })
    // Without him: one line that says it is at work, and Stop in it.
    const line = p.locator('.steps').filter({ hasText: 'Tidy the field' })
    await line.getByRole('img', { name: 'At work' }).waitFor()
    expect(await card.count()).toBe(0)
    await line.getByRole('button').click({ position: { x: 6, y: 8 } })
    await button('Stop').waitFor()
    await jobs.command(there, j.id, 'echo theirs >> a.txt; echo theirs >> b.txt; echo theirs >> keys.ts')
    fs.appendFileSync(path.join(field, 'b.txt'), 'mine\n')
    await jobs.finish(there, j.id)
    // The ordinary one is in the folder by itself; the one he changed too waits, on a card that says why.
    await card.getByText('1 file waits: you changed it too').waitFor()
    expect(fs.readFileSync(path.join(field, 'a.txt'), 'utf8')).toBe('one\ntheirs\n')
    expect(fs.readFileSync(path.join(field, 'b.txt'), 'utf8')).toBe('one\nmine\n')
    expect(await card.getByRole('button', { name: /^Take/ }).count()).toBe(0)
    await button('Look').click()
    const look = p.getByRole('dialog', { name: 'What was changed' })
    await look.getByText('You changed it too').waitFor()
    await look.getByText('Hidden from them').waitFor()
    expect(await look.getByRole('checkbox', { name: /keys\.ts/ }).count()).toBe(0)
    expect(await look.getByRole('checkbox', { name: /b\.txt/ }).isChecked()).toBe(false)
    await look.getByRole('button', { name: 'Read b.txt' }).click()
    await look.getByText('-mine').waitFor()
    await shot('yours')
    await look.getByRole('checkbox', { name: /b\.txt/ }).check({ force: true })
    await button('Take 1 file').click()
    await look.waitFor({ state: 'detached' })
    await card.getByText('What you took is in your folder.').waitFor()
    expect(fs.readFileSync(path.join(field, 'b.txt'), 'utf8')).toBe('one\ntheirs\n')
    expect(fs.readFileSync(path.join(field, 'keys.ts'), 'utf8')).toContain('ghp_')
    await button('Put back').click()
    await card.getByText('The room is closed and empty.').waitFor()
    expect(fs.readFileSync(path.join(field, 'a.txt'), 'utf8')).toBe('one\n')
    expect(fs.readFileSync(path.join(field, 'b.txt'), 'utf8')).toBe('one\nmine\n')
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!ready)('a chat is shared to read: found by its name, asked for on a card, with nothing to take', async () => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true, touch: true }), jobs = robin.hub.friends.jobs
  const shot = async (what: string) => { await atRest(p); await still(p, `phone-agents-${what}`) }
  const press = (name: string | RegExp) => p.getByRole('button', { name, exact: typeof name === 'string' }).last().tap()
  try {
    await f.go(p, `#/c/${chat}`)
    await p.getByText('Does the shop still build?').first().waitFor()
    await atRest(p)
    await p.locator('.message .avatar').first().tap()
    await p.locator('.profile-body').getByRole('button', { name: /^Agents: / }).tap()
    const box = p.getByRole('dialog', { name: 'Robin’s agents' })
    await box.getByText('Normal', { exact: true }).tap()
    await press('Add a chat')
    const add = p.getByRole('dialog', { name: 'Add a chat' }), list = add.getByRole('radiogroup', { name: 'Your chats' })
    await list.getByRole('radio').first().waitFor()
    expect(await add.getByRole('button', { name: 'Add', exact: true }).isDisabled()).toBe(true)
    // Threads alone: no channel, no direct message.
    expect(await list.locator('.dm-avatar, .avatar').count()).toBe(0)
    const name = (await list.locator('.forward-label').first().textContent())!
    await add.getByRole('textbox', { name: 'Search' }).fill(name)
    await list.getByRole('radio').first().tap()
    await shot('add-chat')
    await press('Add')
    await add.waitFor({ state: 'detached' })
    await box.getByText('Chat, to read').waitFor()
    expect(await box.getByText('Hidden', { exact: true }).count()).toBe((await box.locator('.friend-folder').count()) - 1)
    await shot('chat-shared')
    // Once shared it is not offered again.
    await press('Add a chat')
    await list.getByRole('radio').first().waitFor()
    expect(await list.locator('.forward-label').allTextContents()).not.toContain(name)
    await p.keyboard.press('Escape'); await add.waitFor({ state: 'detached' })
    await p.keyboard.press('Escape'); await box.waitFor({ state: 'detached' })

    const there = robin.friend(), share = (await jobs.folders(there)).folders.find((x) => x.name === name)!
    const j = await jobs.begin(there, share, 'Read how the rounding was settled'), card = p.locator('.approval').filter({ hasText: 'how the rounding' })
    await card.getByText(`Wants to read “${name}”`).waitFor()
    await shot('chat-asks')
    await press('Yes, this once')
    await card.getByText(`Reads “${name}”`).waitFor()
    await jobs.finish(there, j.id)
    await card.getByText('The room is closed and empty.').waitFor()
    // Nothing to take, only what it did.
    expect(await card.getByRole('button').allInnerTexts()).toEqual(['What it did'])
    await shot('chat-ended')
    // Not shared any more, an old card still knows it was a chat.
    const again = await jobs.begin(there, share, 'Read it once more'), old = p.locator('.approval').filter({ hasText: 'Read it once more' })
    await old.getByText(`Wants to read “${name}”`).waitFor()
    await f.hub.friends.jobs.client(f.hub.friends.byId(friend)!, 'DELETE', ['folders', share.id], new URL('http://hub'), async () => ({}))
    await old.getByText(`Wanted to read “${name}”`).waitFor()
    expect((await jobs.look(there, again.id))!.state).toBe('refused')
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!ready).each(['phone', 'desktop'] as const)('a question on a %s: his agent writes, he sends it changed; his own words; none; and on Trusted', async (size) => {
  const phone = size === 'phone', p = await f.page(size, { theme: 'dark' }, { ...(phone && { ios: true, touch: true }) }), jobs = robin.hub.friends.jobs, mine = f.hub.friends.jobs, there = robin.friend()
  const shot = async (what: string) => { await atRest(p); await still(p, `${size}-agents-${what}`) }
  const level = (level: string) => f.hub.friends.jobs.client(f.hub.friends.byId(friend)!, 'POST', ['level'], new URL('http://hub'), async () => ({ level }))
  const share = (await jobs.folders(there)).folders.find((x) => x.name === 'shop')!
  const card = (what: string) => p.locator('.approval').filter({ hasText: what })
  const ask = async (what: string) => { const j = await jobs.begin(there, share, what, null, true); await card(what.split('\n')[0]!).waitFor(); return j }
  const heard = async (id: string) => { const j = await jobs.look(there, id); return [j!.state, j!.answer] }
  const press = async (c: ReturnType<typeof card>, name: string) => { const b = c.getByRole('button', { name, exact: true }); await (phone ? b.tap() : b.click()) }
  // An agent of his: what it comes to is given by the test.
  const was = { where: mine.helper.where, ask: mine.helper.ask }
  let says: (got: { text: string } | { why: string }) => void = () => {}
  try {
    await f.go(p, `#/c/${chat}`)
    await p.getByText('Does the shop still build?').first().waitFor()
    // Without an agent that can, only he answers.
    const alone = await ask(`Which way do you round, ${size}?`), first = card('Which way do you round').filter({ hasText: size })
    await first.getByRole('button', { name: 'Answer', exact: true }).waitFor()
    expect(await first.getByRole('button', { name: 'Let my agent answer' }).count()).toBe(0)
    await press(first, 'Answer')
    const box = first.getByRole('textbox', { name: 'Your answer to Robin’s agent' })
    expect(await box.evaluate((e) => e === document.activeElement)).toBe(true)
    expect(await first.getByRole('button', { name: 'Send to Robin' }).isDisabled()).toBe(true)
    await box.fill('Up, from five')
    // Out of the chat and back: what he wrote is still there.
    await f.go(p, `#/c/${f.demo.website.id}`); await f.go(p, `#/c/${chat}`)
    expect(await box.inputValue()).toBe('Up, from five')
    await shot('answer-myself')
    expect(await heard(alone.id)).toEqual(['asked', null])
    await press(first, 'Send to Robin')
    await first.getByText('Answered', { exact: true }).waitFor()
    await first.getByText('Up, from five').waitFor()
    await expect.poll(() => heard(alone.id)).toEqual(['ended', 'Up, from five'])

    mine.helper.where = () => 'desk'
    mine.helper.ask = () => new Promise((done) => { says = done })
    await level('normal')
    const j = await ask(`Where is a price rounded, ${size}?\nAnd is it tested?`), second = card('Where is a price rounded').filter({ hasText: size })
    await second.getByText('Your agent would see only “shop”.').waitFor()
    // The three stand in one line, also on a phone.
    const lines = async () => { const tops = await second.locator('.approval-actions .button').evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().top))); return [tops.length, new Set(tops).size] }
    expect(await lines()).toEqual([3, 1])
    if (phone) {
      const { width, height } = p.viewportSize()!
      await p.setViewportSize({ width: 375, height }); expect(await lines()).toEqual([3, 1])
      await p.setViewportSize({ width, height })
    }
    await shot('question')
    await press(second, 'Let my agent answer')
    await second.getByText('Your agent is looking, for five minutes at most').waitFor()
    await second.getByText('It sees only “shop”.').waitFor()
    await second.getByRole('button', { name: 'Stop' }).waitFor()
    await shot('looking')
    says({ text: 'In cart.ts, line by line. There is a test for it.' })
    await second.getByText('Your agent wrote this. Robin has not seen it yet.').waitFor()
    expect(await heard(j.id)).toEqual(['open', null])
    await shot('draft')
    const draft = second.getByRole('textbox')
    expect(await draft.inputValue()).toBe('In cart.ts, line by line. There is a test for it.')
    await draft.fill('In cart.ts, line by line.')
    await press(second, 'Send to Robin')
    await second.getByText('Answered', { exact: true }).waitFor()
    await expect.poll(() => heard(j.id)).toEqual(['ended', 'In cart.ts, line by line.'])
    expect(await second.getByRole('button').count()).toBe(0)
    await shot('answered')

    // It found none: he is told why, and the box is his.
    const n = await ask(`Who wrote it, ${size}?`), third = card('Who wrote it').filter({ hasText: size })
    await press(third, 'Let my agent answer')
    await third.getByText('Your agent is looking').waitFor()
    says({ why: 'It did not answer' })
    await third.getByText('Your agent has no answer: It did not answer.').waitFor()
    expect(await third.getByRole('textbox').inputValue()).toBe('')
    await shot('no-answer')
    await press(third, 'No')
    await third.getByText('You said no').waitFor()
    await expect.poll(() => heard(n.id)).toEqual(['refused', null])

    // Trusted: it goes by itself, and is one line.
    await level('trusted')
    const t = await jobs.begin(there, share, `Is it in use, ${size}?`, null, true), fourth = p.locator('.steps').last()
    await fourth.getByText(`Is it in use, ${size}?`).waitFor()
    await fourth.getByRole('img', { name: 'At work' }).waitFor()
    says({ text: 'Every day.' })
    await fourth.getByText('Every day.').waitFor()
    expect(await card(`Is it in use, ${size}?`).count()).toBe(0)
    await expect.poll(() => heard(t.id)).toEqual(['ended', 'Every day.'])
  } finally { Object.assign(mine.helper, was); await level('normal'); await p.context().close() }
}, 120_000)
