// The Messages list on a phone, as Discord's iPhone one (his crawl 2130/010, size-phone-discord.md):
// under the title Search, Add Friends and New Message; each row the name and how long ago, then who
// said what last ("You: ..."), kept right as messages come, change and go. A computer's list has
// the quick switcher button, a "Direct messages" head and one-line rows, as Discord's desktop.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { pairedDevice, rewriteState, shownTexts, wholeState } from './helpers.ts'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let owner: Awaited<ReturnType<typeof pairedDevice>>
let dm = ''
let first = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  owner = await pairedDevice(f.hub, 'dm-maker')
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: invite.user.id } })).id
  first = (await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'The **latch** is ordered.' } })).id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const messages = async (p: Page) => {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.rail-item[aria-label="Direct messages"]').first().tap()
  await p.locator('.dm-list').waitFor()
}
const font = (p: Page, selector: string) => p.locator(selector).first().evaluate((el) => getComputedStyle(el).fontSize)

for (const width of [390, 430])
  test.skipIf(!behaviour)(`a phone at ${width}: Discord's Messages head and two-line rows that follow the chat`, async () => {
    const p = await f.page({ width, height: width === 430 ? 932 : 844 }, { theme: 'dark' }, { touch: true })
    try {
      await messages(p)
      const head = p.locator('.side-head')
      expect(await head.getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim()))).toEqual(['Find a conversation', 'Add Friends', 'New message'])
      expect(await p.locator('.dm-list .dm-head').count()).toBe(0)
      expect(await head.getByRole('textbox').count()).toBe(0)
      // Search: the field in the buttons' place, focused; Cancel puts them back.
      await head.getByRole('button', { name: 'Find a conversation' }).tap()
      const field = head.getByRole('textbox', { name: 'Find a conversation' })
      await expect.poll(() => field.evaluate((el) => el === document.activeElement)).toBe(true)
      await field.fill('zzz')
      await p.getByText('No conversations match').waitFor()
      await head.getByRole('button', { name: 'Cancel' }).tap()
      await head.getByRole('button', { name: 'Add Friends' }).waitFor()
      const row = p.locator('.dm-list .dm-row', { hasText: 'robin' })
      await row.waitFor()
      // The row: the name and how long ago on one line, what was said last under it.
      expect(await row.locator('.dm-ago').innerText()).toBe('now')
      expect((await row.locator('.dm-last').innerText()).trim()).toBe('You: The latch is ordered.')
      const rect = (l: typeof row) => l.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect)
      const [name, ago, last, box] = await Promise.all([rect(row.locator('.channel-name')), rect(row.locator('.dm-ago')), rect(row.locator('.dm-last')), rect(row)])
      const avatar = await rect(row.locator('.dm-avatar'))
      expect(avatar.left).toBe((await rect(head.locator('.dm-find'))).left)
      expect(avatar.width).toBe(32)
      expect(last.top).toBeGreaterThanOrEqual(name.bottom - 1)
      expect(Math.abs((ago.top + ago.bottom) / 2 - (name.top + name.bottom) / 2)).toBeLessThan(3)
      expect(box.right - ago.right).toBeLessThanOrEqual(20)
      expect([await font(p, '.dm-row .channel-name'), await font(p, '.dm-row .dm-last'), await font(p, '.dm-row .dm-ago')]).toEqual(['16px', '14px', '12px'])
      // Live: a new message takes the line, an edit changes it, a deletion gives it back to the one before.
      const next = await owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'Fitting it Monday.' } })
      await expect.poll(() => row.locator('.dm-last').innerText()).toBe('You: Fitting it Monday.')
      await owner.json(`/client/channels/${dm}/messages/${next.id}`, { method: 'PATCH', json: { content: 'Fitting it Tuesday.' } })
      await expect.poll(() => row.locator('.dm-last').innerText()).toBe('You: Fitting it Tuesday.')
      expect((await owner.fetch(`/client/channels/${dm}/messages/${next.id}`, { method: 'DELETE' })).status).toBe(204)
      await expect.poll(() => row.locator('.dm-last').innerText()).toBe('You: The latch is ordered.')
      expect(first).toBeTruthy()
    } finally { await p.context().close() }
  }, 90_000)

// batch450: the line never shows a spoiler's words (D1), takes a live message cut by the hub's rule
// (D4), and after deletions shows the message that is really last, without re-reading the list (D2, D5).
test.skipIf(!behaviour)('a phone: the line hides spoilers, cuts live messages as the hub does, and two deletions never bring one back', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true })
  try {
    await messages(p)
    const row = p.locator('.dm-list .dm-row', { hasText: 'robin' })
    await row.waitFor()
    // A line between a deletion and the hub's word on what is last now is empty.
    const said = () => row.locator('.dm-last').innerText({ timeout: 1000 }).catch(() => '')
    const post = (content: string) => owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content } }).then((m: { id: string }) => m.id)
    await post('the code is ||hunter2|| for the gate')
    await expect.poll(said).toBe('You: the code is Spoiler for the gate')
    expect(await p.locator('.dm-list').innerText()).not.toContain('hunter2')
    const long = `${'x'.repeat(190)} <@${f.owner}> after`
    await post(long)
    await expect.poll(said).toBe(`You: ${'x'.repeat(190)}`)
    // Any re-read of the list is answered late, after the second deletion, as on a slow link.
    let reads = 0
    let release!: () => void
    const late = new Promise<void>((r) => { release = r })
    await p.route('**/client/dms', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      reads++
      const answer = await route.fetch()
      await late
      await route.fulfill({ response: answer })
    })
    const kept = await post('A1 kept')
    const second = await post('A2 deleted second')
    const third = await post('A3 deleted first')
    await expect.poll(said).toBe('You: A3 deleted first')
    expect((await owner.fetch(`/client/channels/${dm}/messages/${third}`, { method: 'DELETE' })).status).toBe(204)
    await expect.poll(() => said().then(t => t !== 'You: A3 deleted first')).toBe(true)
    expect((await owner.fetch(`/client/channels/${dm}/messages/${second}`, { method: 'DELETE' })).status).toBe(204)
    await p.waitForTimeout(300)
    release()
    await expect.poll(said).toBe('You: A1 kept')
    await p.waitForTimeout(500)
    expect(await said()).toBe('You: A1 kept')
    expect(reads).toBe(0)
    expect(kept).toBeTruthy()
  } finally { await p.context().close() }
}, 90_000)

// rel385 WebKit red: a state read in flight (a reconnect's resync) answers with the line as it was
// when the hub read it. A message, or an edit, heard before that answer lands is still the line after.
const dropSockets = () => { for (const s of (f.hub.events as unknown as { sockets: Map<{ terminate(): void }, unknown> }).sockets.keys()) s.terminate() }
test.skipIf(!behaviour)('a phone: a message or an edit heard while the state is read stays the line', async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true })
  try {
    await messages(p)
    const row = p.locator('.dm-list .dm-row', { hasText: 'robin' })
    await row.waitFor()
    const said = () => row.locator('.dm-last').innerText({ timeout: 1000 }).catch(() => '')
    const post = (content: string) => owner.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content } }).then((m: { id: string }) => m.id)
    const before = await post('Before the read.')
    await expect.poll(said).toBe('You: Before the read.')
    // Each state read is answered as the hub had it when asked, but only once released.
    for (const step of ['message', 'edit'] as const) {
      let release!: () => void
      const late = new Promise<void>((r) => { release = r })
      let asked = 0
      const answered: Promise<void>[] = []
      await p.route('**/client/state*', (route) => {
        asked++
        answered.push(wholeState(route).then(async (answer) => { await late; await route.fulfill({ response: answer }) }))
      })
      dropSockets()
      await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThan(0)
      let id = before
      if (step === 'message') id = await post('Heard during the read.')
      else await owner.json(`/client/channels/${dm}/messages/${id}`, { method: 'PATCH', json: { content: 'Edited during the read.' } })
      const want = step === 'message' ? 'You: Heard during the read.' : 'You: Edited during the read.'
      await expect.poll(said).toBe(want)
      release()
      await Promise.all(answered)
      await p.unroute('**/client/state*')
      await p.waitForTimeout(800)
      expect(await said()).toBe(want)
      if (step === 'message') {
        expect((await owner.fetch(`/client/channels/${dm}/messages/${id}`, { method: 'DELETE' })).status).toBe(204)
        await expect.poll(said).toBe('You: Before the read.')
      }
    }
    expect((await owner.fetch(`/client/channels/${dm}/messages/${before}`, { method: 'DELETE' })).status).toBe(204)
  } finally { await p.context().close() }
}, 120_000)

// An iPad's list is the phone's, as Discord's iPad one (DI/ipad/005): the same head and two-line rows.
test.skipIf(!behaviour)('an iPad: the Messages list has Discord\'s head and two-line rows', async () => {
  const p = await f.page({ width: 1180, height: 820 }, { theme: 'dark' }, { touch: true })
  try {
    await f.go(p, `#/c/${dm}`)
    const row = p.locator('.dm-list .dm-row', { hasText: 'robin' })
    await row.waitFor()
    const head = p.locator('.side-head')
    expect(await head.getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim()))).toEqual(['Find a conversation', 'Add Friends', 'New message'])
    expect(await head.locator('.side-title').innerText()).toMatch(/^Messages\s*$/)
    const panel = (await head.boundingBox())!
    const find = (await head.locator('.dm-find').boundingBox())!
    const start = (await head.locator('.dm-start').boundingBox())!
    expect([find.x - panel.x, find.y - panel.y, panel.x + panel.width - start.x - start.width]).toEqual([16, 49, 16])
    expect(await font(p, '.side-title')).toBe('20px')
    // Its glyphs and his bar's, solid as Discord's (2130/010): a person with a plus 20, the glass 18 with a 1.5 line, the bell 14 by 16.5.
    const glyph = (sel: string) => p.locator(`${sel} svg`).first().evaluate((el) => [el.getBoundingClientRect().width, el.getAttribute('fill') === 'none' ? Number(el.getAttribute('stroke-width')) * el.getBoundingClientRect().width / 24 : 'solid'])
    expect([await glyph('.dm-add'), await glyph('.dm-find'), await glyph('.agents-button'), await glyph('.machines-button'), await glyph('.inbox-button')])
      .toEqual([[20, 'solid'], [18, 1.5], [18, 'solid'], [18, 'solid'], [18, 'solid']])
    await head.locator('.dm-find').tap()
    await head.getByRole('textbox').fill('zzz')
    await p.getByText('No conversations match').waitFor()
    await head.getByRole('button', { name: 'Cancel' }).tap()
    await row.waitFor()
    await expect.poll(() => row.locator('.dm-last').innerText()).toMatch(/^You: /)
    expect(await row.locator('.dm-ago').count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: the list keeps its finder, its head and one-line rows', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${dm}`)
    await p.locator('.dm-list .dm-row', { hasText: 'robin' }).waitFor()
    expect(await p.locator('.side-head').getByRole('button', { name: 'Find or start a conversation' }).count()).toBe(1)
    expect(await p.locator('.dm-list .dm-head').count()).toBe(1)
    expect(await p.locator('.dm-list .dm-last, .dm-list .dm-ago').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour)(`desktop DM finder opens the switcher without losing the draft, ${theme}`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      await f.go(p, `#/c/${dm}`)
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Keep my draft')
      const find = p.getByRole('button', { name: 'Find or start a conversation' })
      expect(await find.count()).toBe(1)
      expect((await find.boundingBox())?.height).toBe(32)
      await find.click()
      const box = p.locator('.switcher input:focus')
      await box.fill('zzz-nothing')
      await p.getByText('Nothing matches.').waitFor()
      await box.press('Escape')
      await p.locator('.switcher').waitFor({ state: 'detached' })
      expect(await draft.inputValue()).toBe('Keep my draft')
      expect(new URL(p.url()).hash).toBe(`#/c/${dm}`)
      await find.press('Enter')
      await box.fill('#kimaki')
      await box.press('Enter')
      await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${f.demo.kimaki.id}`)
    } finally { await p.context().close() }
  }, 45_000)

  test.skipIf(!behaviour)(`Ctrl+K finds a conversation by display name and handle, ${theme}`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      await rewriteState(p, state => {
        const person = { username: 'robin', global_name: 'Pine Tree' }
        for (const u of state.users) if (u.username === person.username) Object.assign(u, person)
        for (const c of state.private_channels ?? []) {
          if (c.id === dm) for (const u of c.recipients ?? []) if (u.username === person.username) Object.assign(u, person)
        }
        return state
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.keyboard.press('Control+k')
      const box = p.locator('.switcher input:focus')
      const labels = p.locator('.switcher-label')
      for (const query of ['Pine Tree', 'robin', '@robin']) {
        await box.fill(query)
        expect(await shownTexts(labels)).toEqual(['Pine Tree'])
      }
      await box.fill('robin')
      await box.press('Enter')
      await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${dm}`)
    } finally { await p.context().close() }
  }, 45_000)
}

test.skipIf(!behaviour)('a plain name starts a new DM only on selection, including a retry', async () => {
  const invite = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'willowfern' } })
  const p = await f.page('desktop')
  let attempts = 0
  try {
    await p.route('**/client/dms', route => {
      if (route.request().method() !== 'POST') return route.continue()
      return ++attempts === 1 ? route.fulfill({ status: 503, json: { message: 'Unavailable' } }) : route.continue()
    })
    await f.go(p, `#/c/${dm}`)
    const find = p.getByRole('button', { name: 'Find or start a conversation' })
    const search = async () => {
      await find.click()
      await p.locator('.switcher input:focus').fill(invite.user.username)
      await p.getByRole('option', { name: /willowfern/ }).waitFor()
    }
    await search()
    await p.keyboard.press('Escape')
    await p.locator('.switcher').waitFor({ state: 'detached' })
    expect(attempts).toBe(0)
    await search()
    await p.keyboard.press('Enter')
    const error = p.getByRole('alert').filter({ hasText: 'Could not open the conversation' })
    await error.waitFor()
    expect(attempts).toBe(1)
    expect(new URL(p.url()).hash).toBe(`#/c/${dm}`)
    await search()
    await p.getByRole('option', { name: /willowfern/ }).click()
    await p.locator('.dm-row.active', { hasText: 'willowfern' }).waitFor()
    expect(await error.count()).toBe(0)
    expect(attempts).toBe(2)
  } finally { await p.context().close() }
}, 45_000)
