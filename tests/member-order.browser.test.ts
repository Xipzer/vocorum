// A machine can have a very different display name from the bot that reports
// for it. Find it by the name on the row, among the other online members.
import { snowflake } from '../src/config.ts'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { rewriteState, wholeState } from './helpers.ts'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready)('role mention shows only current holders and closes on deletion', async () => {
  const id = snowflake()
  const guild = f.demo.kimaki.guildId
  await f.demo.kimaki.send(`Review <@&${id}>`)
  for (const theme of ['vocorum', 'dark']) {
    const p = await f.page('desktop', { theme })
    try {
      await p.route('**/client/state', async r => {
        const response = await wholeState(r)
        const state = await response.json()
        if (state.members?.[guild]) {
          state.roles[guild].push({ id, name: 'Reviewers', permissions: '0', position: 2, color: 1234 })
          state.users.push({ id: '401', username: 'Casey' })
          state.members[guild].push({ user_id: '401', roles: [id] })
        }
        await r.fulfill({ response, json: state })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: '@Reviewers', exact: true }).press('Enter')
      const holder = p.getByRole('menuitem', { name: 'Casey' })
      await holder.waitFor()
      if (stage) await p.screenshot({ path: `${shots}/${stage}-role-${theme}.png`, animations: 'disabled' })
      f.hub.events.send('GUILD_ROLE_DELETE', { guild_id: guild, role_id: id })
      await holder.waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  }
})

test.skipIf(!ready)('a forum draft survives loss of posting access and drops a removed tag', async () => {
  const p = await f.page('phone')
  const id = f.demo.website.id
  let allowed = true
  const sent: unknown[] = []
  try {
    await p.route('**/client/state', async r => {
      const response = await wholeState(r)
      const state = await response.json()
      for (const c of state.channels ?? []) if (c.id === id) Object.assign(c, { type: 15, permissions: allowed ? '3072' : '1024', available_tags: allowed ? [{ id: '301', name: 'Ideas' }] : [] })
      await r.fulfill({ response, json: state })
    })
    await p.route(`**/client/channels/${id}/threads`, async r => {
      sent.push(r.request().postDataJSON())
      await r.fulfill({ status: 503, json: { error: 'Try later' } })
    })
    await f.go(p, `#/c/${id}`)
    await p.getByRole('button', { name: 'New post' }).click()
    const form = p.locator('.forum-new')
    await form.getByRole('textbox', { name: 'Post title' }).fill('First idea')
    const text = form.getByRole('textbox', { name: 'First message' })
    await text.fill('Keep the notes')
    await form.getByRole('button', { name: 'Ideas' }).click()
    allowed = false
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await form.getByRole('button', { name: 'Ideas' }).waitFor({ state: 'detached' })
    expect(await form.count()).toBe(1)
    expect(await form.getByRole('button', { name: 'Post', exact: true }).isDisabled()).toBe(true)
    allowed = true
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await form.getByRole('button', { name: 'Ideas' }).waitFor()
    expect(await text.inputValue()).toBe('Keep the notes')
    await form.getByRole('button', { name: 'Post', exact: true }).click()
    await form.getByText('Try later').waitFor()
    // `attempt`: the press's own mark, so a repeat of it makes no second post.
    expect(sent).toEqual([{ name: 'First idea', content: 'Keep the notes', attempt: expect.any(String) }])
    expect(await text.inputValue()).toBe('Keep the notes')
  } finally { await p.context().close() }
})

for (const size of ['desktop', 'phone', 'tablet'] as const) for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`a delayed profile action respects later navigation, ${size} ${theme}`, async () => {
    const p = await f.page(size === 'tablet' ? { width: 1024, height: 768 } : size, { theme }, { touch: size !== 'desktop' })
    const wait = Promise.withResolvers<void>()
    try {
      const person = { id: '302', username: 'Sample' }
      await p.route('**/client/state', async r => {
        const response = await wholeState(r)
        const state = await response.json()
        if (state.members?.[f.demo.kimaki.guildId]) {
          state.users.push(person)
          state.members[f.demo.kimaki.guildId].push({ user_id: person.id, roles: [] })
        }
        await r.fulfill({ response, json: state })
      })
      await p.route('**/client/dms', async r => {
        if (r.request().method() !== 'POST') return r.continue()
        await wait.promise
        await r.fulfill({ json: { id: '303', type: 1, recipients: [person] } })
      })
      // Sample was added to the server, not to a thread's participant list.
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'desktop') await p.getByRole('button', { name: 'Members', exact: true }).click()
      else await p.locator('.chat-header .chat-title').tap()
      await p.locator('.member', { hasText: 'Sample' }).first().click()
      const card = p.locator('.sheet.profile-sheet')
      await card.waitFor()
      expect(await card.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 })).toBe(true)
      const sent = p.waitForRequest('**/client/dms')
      // A computer's card ends in Discord's message field; a phone's keeps the Message button.
      if (size === 'desktop') {
        await card.getByRole('textbox', { name: 'Message @Sample' }).fill('hello')
        await card.getByRole('textbox').press('Enter')
      } else await card.getByRole('button', { name: 'Message', exact: true }).click()
      await sent
      await p.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.website.id)
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Keep this here')
      const done = p.waitForResponse('**/client/dms')
      wait.resolve()
      await (await done).finished()
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      if (stage) await p.screenshot({ path: `${shots}/${stage}-dm-${size}-${theme}.png`, animations: 'disabled' })
      expect(await p.evaluate(() => location.hash)).toBe(`#/c/${f.demo.website.id}`)
      expect(await draft.inputValue()).toBe('Keep this here')
    } finally { wait.resolve(); await p.context().close() }
  })
}

test.skipIf(!ready)('switching servers clears the previous member list and its details', async () => {
  await f.hub.store.addGuild('Garden')
  await f.hub.reload()
  for (const theme of ['vocorum', 'dark']) {
    const p = await f.page('desktop', { theme })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const members = p.getByRole('button', { name: 'Members', exact: true })
      await members.click()
      const panel = p.locator('.members-panel')
      const machine = panel.locator('.member', { hasText: 'Workstation' }).first()
      await machine.click()
      await p.locator('.profile-sheet').waitFor()
      await p.keyboard.press('Escape')
      await p.getByRole('navigation', { name: 'Servers' }).getByRole('button', { name: /Garden/ }).click()
      await p.locator('.chat-title', { hasText: 'general' }).waitFor()
      if (!await panel.isVisible()) await members.click()
      await panel.locator('.member').first().waitFor()
      expect(await machine.count()).toBe(0)
      expect(await p.locator('.profile-sheet').count()).toBe(0)
    } finally { await p.context().close() }
  }
})

for (const size of ['phone', 'desktop'] as const) for (const theme of ['vocorum', 'dark'] as const) {
  test.skipIf(!ready)(`open profile follows the server member, ${size} ${theme}`, async () => {
    const p = await f.page(size, { theme })
    let name = 'Aster'
    const guild = f.demo.kimaki.guildId
    try {
      await p.route('**/client/state', async r => {
        const response = await wholeState(r)
        const state = await response.json()
        if (state.members?.[guild]) {
          state.users.push({ id: '301', username: 'sample', global_name: name })
          if (name) state.members[guild].push({ user_id: '301', roles: [] })
        }
        await r.fulfill({ response, json: state })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.locator('.chat-header .chat-title').tap()
      else await p.getByRole('button', { name: 'Members', exact: true }).click()
      const panel = p.locator(size === 'phone' ? '.channel-panel' : '.members-panel')
      await panel.locator('.member', { hasText: name }).click()
      const card = p.locator('.sheet.profile-sheet')
      await card.waitFor()
      name = 'Nova'
      f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
      await panel.locator('.member', { hasText: name }).waitFor()
      expect.soft(await card.innerText()).toContain(name)
      name = ''
      f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
      // The list is held back while access is checked; the card goes once the check finds her gone.
      await panel.locator('.member', { hasText: 'Nova' }).waitFor({ state: 'detached' })
      await expect.poll(() => card.count()).toBe(0)
    } finally { await p.context().close() }
  })
}

for (const [name, size, mode] of [
  ['phone', { width: 440, height: 956 }, { touch: true }],
  ['phone-app', { width: 440, height: 956 }, { touch: true, ios: true }],
  ['tablet', { width: 1376, height: 1032 }, { touch: true }],
  ['tablet-app', { width: 1376, height: 1032 }, { touch: true, ios: true }],
  ['desktop', { width: 1600, height: 1000 }, { touch: false }],
] as const) test.skipIf(!ready)(`${name}: find a member in order and open their profile`, async () => {
  for (const theme of stage ? ['vocorum', 'dark'] : ['dark']) {
    const p = await f.page(size, { theme }, mode)
    try {
      await rewriteState(p, s => ({ ...s, users: s.users.map(u => u.id === f.owner ? { ...u, global_name: 'Alice' } : u) }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (mode.touch) await p.locator('.chat-header .chat-title').tap()
      else await p.getByRole('button', { name: 'Members', exact: true }).click()
      const panel = p.locator(mode.touch ? '.channel-panel' : '.members-panel')
      const online = panel.locator('.member:not(.away)')
      const names = online.locator('.member-line b')
      await names.filter({ hasText: /^Alice$/ }).first().waitFor()
      await online.filter({ hasText: 'Workstation' }).first().waitFor()
      if (stage) await panel.screenshot({ path: `${shots}/${stage}-${name}-${theme}.png` })
      if (stage === 'before') continue
      const labels = await names.allInnerTexts()
      expect(labels.indexOf('Workstation')).toBeGreaterThanOrEqual(0)
      expect(labels.indexOf('Alice')).toBeGreaterThanOrEqual(0)
      expect(labels.indexOf('Alice')).toBeLessThan(labels.indexOf('Workstation'))
      const self = online.filter({ hasText: 'Alice' })
      if (name.startsWith('phone')) expect(await self.locator('.member-note:visible').count()).toBe(0)
      else await self.locator('.member-note').waitFor()
      if (mode.touch) {
        await self.tap()
        await p.locator('.sheet.profile-sheet').waitFor()
        expect(await p.locator('.sheet.profile-sheet').innerText()).toContain('Alice')
      }
    } finally { await p.context().close() }
  }
}, 60_000)
