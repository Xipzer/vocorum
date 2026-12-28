import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold, watchSockets } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// The only invitation in this fixture is an intercepted request. Never create
// an account, add a member, pair a device, send a message or share a link.
async function fixture(phone = false, thread = false, dm = false, first?: (p: Page) => Promise<unknown>) {
  const p = await f.page(phone ? 'phone' : 'desktop', { theme: phone ? 'dark' : 'vocorum' })
  const id = thread ? f.demo.thread.id : f.demo.kimaki.id
  const guild = snowflake(), primary = f.demo.kimaki.guildId
  const role = { permissions: P.MANAGE_GUILD as bigint | undefined, admin: false, viewer: f.owner, placed: true, visible: true, reply: Promise.resolve() }
  const writes: string[] = []
  const marker = `fixture-${snowflake()}`
  const recipient = { id: snowflake(), username: 'sample_reader' }
  // The hub gives every membership its join time, in the event (+00:00) and
  // the state read (Z). The invitation receipt is pinned to that membership.
  const since = { actor: '2026-01-02T00:00:00.000Z', recipient: '2026-01-03T00:00:00.000Z' }
  let joined = false, joinedAt = since.recipient
  let leaked = false, wrongBody = false
  p.on('request', r => { if (r.url().includes(marker) || r.postData()?.includes(marker)) leaked = true })
  watchSockets(p, { sent: payload => { if (payload.includes(marker)) leaked = true } })
  p.on('console', entry => { if (entry.text().includes(marker)) leaked = true })
  await p.addInitScript(() => {
    const record = async () => { document.body.dataset.shared = 'true' }
    Object.defineProperty(navigator, 'share', { value: record })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: record } })
  })
  await p.route('**/*', async r => {
    const req = r.request(), path = new URL(req.url()).pathname
    if (new URL(req.url()).origin !== f.origin) return r.abort()
    if (req.method() === 'GET' || req.method() === 'HEAD') return r.continue()
    if (path === '/client/read') return r.fulfill({ json: {} })
    if (path === '/client/telemetry') return r.fulfill({ json: { on: true, gen: 1 } })
    // The combined build flushes two more counters on pagehide. Inspect
    // these bodies as well as the regular telemetry before acknowledging.
    if ((path === '/client/perf' && req.method() === 'PUT') || (path === '/client/x/usage/counts' && req.method() === 'POST')) {
      const content = req.postData() ?? ''
      leaked ||= content.includes(marker) || content.includes('sample_reader')
      return r.fulfill({ json: {} })
    }
    // That something is being written, never what: an agent gets ready on it.
    if (/\/channels\/\d+\/soon$/.test(path) && req.postData() === null) return r.fulfill({ json: {} })
    writes.push(`${req.method()} ${path}`)
    if (/\/invites$/.test(path)) {
      const body = req.postDataJSON()
      wrongBody ||= body.username !== 'sample_reader' || Object.keys(body).length !== 1
      await role.reply
      return r.fulfill({ json: { user: recipient, code: marker, expires_at: Date.now() + 60_000 } })
    }
    return r.fulfill({ status: 403, json: { error: 'Fixture blocked this write' } })
  })
  await rewriteState(p, s => ({ ...s, me: { ...s.me, id: role.viewer }, hub_owner: phone, telemetry: phone, telemetry_gen: 1,
    users: [...s.users, { id: '301', username: 'Reader' }, ...(joined ? [recipient] : [])],
    admin_guild_id: role.admin ? guild : undefined,
    guilds: [...s.guilds, { id: guild, name: 'Studio', icon: null, permissions: role.permissions?.toString() }],
    members: { ...s.members, [guild]: [{ user_id: role.viewer, roles: [], joined_at: since.actor }, ...(joined ? [{ user_id: recipient.id, roles: [], joined_at: joinedAt }] : [])] },
    channels: s.channels.map(c => c.id !== f.demo.kimaki.id ? c : dm
      ? { ...c, type: 1, guild_id: undefined, recipients: [{ id: '301', username: 'Reader' }] }
      : { ...c, guild_id: role.placed ? guild : undefined, permissions: role.visible ? c.permissions : String(P.SEND_MESSAGES) }),
    threads: s.threads.map(t => t.id === f.demo.thread.id ? { ...t, guild_id: guild } : t),
  }))
  await first?.(p)
  await f.go(p, `#/c/${id}`)
  const box = p.locator('.composer textarea').first()
  await box.waitFor()
  const card = p.locator('.vcard[aria-label="/invite"]')
  const option = p.locator('.slash-item.vocorum .slash-name', { hasText: /^\/invite$/ })
  const action = card.getByRole('button', { name: /Open members/ })
  const refresh = async () => {
    const read = p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
    await (await read).finished()
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  }
  return { p, box, card, action, option, guild, primary, writes, role, refresh,
    joined: async (read = since.recipient) => {
      joined = true
      joinedAt = read
      f.hub.events.send('GUILD_MEMBER_ADD', { guild_id: guild, user: recipient, roles: [], joined_at: since.recipient.replace('Z', '+00:00') })
      await refresh()
    },
    safe: async () => {
      const outside = await p.evaluate(value => {
        const copy = document.body.cloneNode(true) as HTMLElement
        copy.querySelectorAll('.settings-content .settings-code').forEach(node => node.remove())
        return !!document.body.dataset.shared || copy.innerHTML.includes(value) || location.href.includes(value) ||
          [localStorage, sessionStorage].some(area => Object.values(area).some(x => String(x).includes(value)))
      }, marker)
      expect([wrongBody, leaked, outside]).toEqual([false, false, false])
    } }
}

for (const early of [false, true]) test.skipIf(!behaviour)(`/invite: the membership echo ${early ? 'before' : 'after'} the reply keeps the intended result only`, async () => {
  const { p, box, option, action, writes, guild, role, joined, safe, refresh } = await fixture()
  const barrier = Promise.withResolvers<void>()
  try {
    if (early) role.reply = barrier.promise
    await box.fill('/invite')
    await option.click()
    await action.click()
    const members = p.locator('.settings-content')
    await members.getByRole('button', { name: 'Invite a person', exact: true }).click()
    await members.getByRole('textbox', { name: 'Username' }).fill('sample_reader')
    const request = p.waitForRequest('**/invites')
    await members.getByRole('button', { name: 'Create invite' }).click()
    await request
    const copy = members.getByRole('button', { name: /^(Copy|Share) Link$/ })
    if (!early) await copy.waitFor()
    await joined()
    barrier.resolve()
    await copy.waitFor({ timeout: 3500 })
    await members.locator('.settings-member', { hasText: 'sample_reader' }).waitFor()
    await safe()
    role.permissions = 0n
    await refresh()
    expect(await p.locator('.settings-code').count()).toBe(0)
    role.permissions = P.MANAGE_GUILD
    await refresh()
    expect(await p.locator('.settings-code').count()).toBe(0)
    expect(writes).toEqual([`POST /client/guilds/${guild}/invites`])
    await safe()
  } finally { barrier.resolve(); await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('/invite: a read showing a different join withholds the code', async () => {
  const { p, box, option, action, joined, safe } = await fixture()
  try {
    await box.fill('/invite')
    await option.click()
    await action.click()
    const members = p.locator('.settings-content')
    await members.getByRole('button', { name: 'Invite a person', exact: true }).click()
    await members.getByRole('textbox', { name: 'Username' }).fill('sample_reader')
    await members.getByRole('button', { name: 'Create invite' }).click()
    await members.getByRole('button', { name: /^(Copy|Share) Link$/ }).waitFor()
    // The read disagrees with the echo: a later membership, not this invitation's.
    await joined('2026-01-04T00:00:00.000Z')
    await members.locator('.settings-code').waitFor({ state: 'detached', timeout: 3500 })
    await safe()
  } finally { await p.context().close() }
}, 30_000)

for (const phone of [false, true]) test.skipIf(!behaviour)(`/invite: local handoff to the precise server, ${phone ? 'phone thread' : 'desktop channel'}`, async () => {
  const { p, box, option, action, card, writes, guild, safe } = await fixture(phone, phone)
  try {
    await box.fill('/')
    await p.locator('.slash-item.vocorum', { hasText: '/add-device' }).waitFor()
    expect(await option.count()).toBe(1)
    await box.fill('/invite')
    if (phone) await option.tap()
    else await box.press('Enter')
    await action.waitFor()
    expect(await card.innerText()).toContain('Studio')
    expect(await card.locator('code,.settings-qr').count()).toBe(0)
    expect(await box.inputValue()).toBe('')
    expect(writes).toEqual([])
    if (phone) await action.tap()
    else await action.click()
    const members = p.locator('.settings-content')
    await members.getByRole('button', { name: 'Invite a person', exact: true }).click()
    const username = members.getByRole('textbox', { name: 'Username' })
    expect(await username.inputValue()).toBe('')
    expect(writes).toEqual([])
    await username.fill('sample_reader')
    await members.getByRole('button', { name: 'Create invite' }).click()
    await members.getByRole('button', { name: /^(Copy|Share) Link$/ }).waitFor()
    if (phone) {
      // Verify an actual activity batch while the private result is visible.
      const batch = p.waitForRequest('**/client/telemetry')
      await p.evaluate(() => window.dispatchEvent(new Event('pagehide')))
      expect((await batch).postDataJSON().events.length).toBeGreaterThan(0)
    }
    expect(writes).toEqual([`POST /client/guilds/${guild}/invites`])
    await safe()
    await p.keyboard.press('Escape')
    await members.locator('.settings-code').waitFor({ state: 'detached' })
    expect(await members.getByRole('button', { name: 'Invite a person', exact: true }).isVisible()).toBe(true)
    await p.keyboard.press('Escape')
    if (phone) {
      await members.getByRole('button', { name: 'Invite a person', exact: true }).waitFor({ state: 'hidden' })
      await p.keyboard.press('Escape')
    }
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    expect(await card.count()).toBe(0)
    await safe()
  } finally { await p.context().close() }
}, 30_000)

for (const phone of [false, true]) test.skipIf(!behaviour)(`/invite: offered, open and pressed while the hub restarts, ${phone ? 'phone' : 'computer'}`, async () => {
  let hub!: Awaited<ReturnType<typeof hubGap>>
  const { p, box, option, action, card, writes } = await fixture(phone, false, false, async (page) => { hub = await hubGap(f, page) })
  try {
    await box.fill('/')
    await option.waitFor()
    expect(await hub.restart('.slash-item .slash-name'), 'the list of commands').toHaveLength(1)
    await box.fill('/invite')
    await hub.away({ update: true })
    await box.press('Enter')
    await action.waitFor()
    await hub.back()
    expect(await hub.restart('.vcard[aria-label="/invite"]'), 'the open invitation').toHaveLength(1)
    expect(await card.innerText()).toContain('Studio')
    expect(await p.getByText('You can’t invite people from this chat.').count()).toBe(0)
    expect(writes).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('/invite: revocation removes the action, no grant or chat fallback, regrant needs a new choice', async () => {
  const { p, box, option, action, card, writes, role, refresh } = await fixture()
  try {
    await box.fill('/invite')
    await option.waitFor()
    await box.press('Enter')
    await action.waitFor()
    role.permissions = P.CREATE_INSTANT_INVITE
    await refresh()
    expect(await card.count()).toBe(0)
    await box.fill('/invite')
    expect(await option.count()).toBe(0)
    await box.press('Enter')
    await p.getByText('You can’t invite people from this chat.').first().waitFor()
    await box.fill('/invite unused-argument')
    await box.press('Enter')
    await box.fill('/invite')
    role.permissions = undefined
    await refresh()
    expect(await option.count()).toBe(0)
    role.permissions = P.ADMINISTRATOR
    role.admin = true
    await refresh()
    expect(await option.count()).toBe(0)
    role.admin = false
    role.visible = false
    await refresh()
    expect(await option.count()).toBe(0)
    role.visible = true
    role.placed = false
    await refresh()
    expect(await option.count()).toBe(0)
    role.placed = true
    await refresh()
    await option.waitFor()
    expect(await card.count()).toBe(0)
    await option.click()
    await action.waitFor()
    role.viewer = snowflake()
    await refresh()
    await card.waitFor({ state: 'detached' })
    expect(await p.locator('.settings-layer').count()).toBe(0)
    expect(writes).toEqual([])
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('/invite: a change of selected server in another window cannot redirect the card', async () => {
  const { p, box, option, action, primary, writes } = await fixture()
  try {
    await box.fill('/invite')
    await option.waitFor()
    await box.press('Enter')
    await action.waitFor()
    await p.evaluate(id => {
      const key = Object.keys(localStorage).find(k => k.startsWith('guild:'))!
      localStorage.setItem(key, id)
    }, primary)
    await action.click()
    expect(await p.locator('.settings-layer').count()).toBe(0)
    expect(writes).toEqual([])
  } finally { await p.context().close() }
}, 20_000)

test.skipIf(!behaviour)('/invite: DM keeps Add device but cannot post an invitation or its arguments', async () => {
  const { p, box, option, card, writes } = await fixture(false, false, true)
  try {
    await box.fill('/')
    await p.locator('.slash-item.vocorum', { hasText: '/add-device' }).waitFor()
    expect(await option.count()).toBe(0)
    for (const text of ['/invite', '/invite test', '@silent /Invite test']) {
      await box.fill(text)
      await box.press('Enter')
      expect(await box.inputValue()).toBe(text)
    }
    await p.getByRole('button', { name: 'Add to message' }).click()
    await p.getByRole('menuitem', { name: 'Upload a file' }).waitFor()
    expect(await p.getByRole('menuitem', { name: /Schedule Message|Upload Your Message as a File/ }).count()).toBe(0)
    expect(await card.count()).toBe(0)
    expect(writes).toEqual([])
  } finally { await p.context().close() }
}, 20_000)

test.skipIf(!behaviour)('/invite: a stale existing-person selection cannot add a member to either server', async () => {
  const { p, box, action, option, card, primary, writes } = await fixture()
  try {
    await box.fill('/invite')
    await option.click()
    await action.click()
    const select = p.getByRole('combobox', { name: 'Add someone already on the hub' })
    await select.evaluate((element, id) => {
      const list = element as HTMLSelectElement
      list.value = '301'
      if (list.value !== '301') throw new Error('Missing fixture member')
      localStorage.setItem(Object.keys(localStorage).find(k => k.startsWith('guild:'))!, id)
      list.dispatchEvent(new Event('change', { bubbles: true }))
    }, primary)
    await card.waitFor({ state: 'detached' })
    expect(writes).toEqual([])
  } finally { await p.context().close() }
}, 20_000)

for (const change of ['server', 'viewer']) test.skipIf(!behaviour)(`/invite: a ${change} change just before submit retires the open form`, async () => {
  const { p, box, action, card, primary, writes } = await fixture()
  try {
    await box.fill('/invite unused-argument')
    await box.press('Enter')
    await action.click()
    const members = p.locator('.settings-content')
    await members.getByRole('button', { name: 'Invite a person', exact: true }).click()
    const username = members.getByRole('textbox', { name: 'Username' })
    expect(await username.inputValue()).toBe('')
    await username.fill('sample_reader')
    // Submit in the same turn, before a storage event could reach this tab.
    await members.locator('form[aria-label="Invite a person"]').evaluate((form, { change, primary }) => {
      if (change === 'server') localStorage.setItem(Object.keys(localStorage).find(k => k.startsWith('guild:'))!, primary)
      else localStorage.setItem('input:active', 'other-viewer')
      ;(form as HTMLFormElement).requestSubmit()
    }, { change, primary })
    await card.waitFor({ state: 'detached' })
    expect(await p.locator('.settings-layer').count()).toBe(0)
    expect(writes).toEqual([])
  } finally { await p.context().close() }
}, 20_000)

test.skipIf(!behaviour)('/invite: a pending check closes Members and withholds the choice even before the hub responds', async () => {
  const { p, box, action, card, option, guild, writes } = await fixture()
  const reading = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  try {
    await box.fill('/invite')
    await option.click()
    await action.click()
    await p.locator('.settings-content').getByRole('button', { name: 'Invite a person' }).click()
    await p.route('**/client/state', async r => {
      reading.resolve()
      await release.promise
      await r.fallback()
    }, { times: 1 })
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
    await reading.promise
    await card.waitFor({ state: 'detached' })
    expect(await p.locator('.settings-layer').count()).toBe(0)
    await box.fill('/invite')
    expect(await option.count()).toBe(0)
    release.resolve()
    await option.waitFor()
    expect(await card.count()).toBe(0)
    expect(writes).toEqual([])
  } finally { release.resolve(); await p.context().close() }
}, 20_000)

test.skipIf(!behaviour)('/invite: a late private result cannot cross to a replacement viewer', async () => {
  const { p, box, action, option, role, refresh, writes, safe, guild } = await fixture()
  const held = Promise.withResolvers<void>()
  try {
    role.reply = held.promise
    await box.fill('/invite')
    await option.click()
    await action.click()
    const members = p.locator('.settings-content')
    await members.getByRole('button', { name: 'Invite a person', exact: true }).click()
    await members.getByRole('textbox', { name: 'Username' }).fill('sample_reader')
    const started = p.waitForRequest('**/invites')
    await members.getByRole('button', { name: 'Create invite' }).click()
    await started
    role.viewer = snowflake()
    await refresh()
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    const done = p.waitForResponse('**/invites')
    held.resolve()
    await (await done).finished()
    await safe()
    // A new viewer starts at home. Return to the same channel without reloading.
    await p.evaluate(id => { location.hash = `#/c/${id}` }, f.demo.kimaki.id)
    await box.fill('/invite')
    await option.click()
    await action.click()
    await members.getByRole('button', { name: 'Invite a person', exact: true }).waitFor()
    expect(await members.locator('.settings-code').count()).toBe(0)
    expect(writes).toEqual([`POST /client/guilds/${guild}/invites`])
    await safe()
  } finally { held.resolve(); await p.context().close() }
}, 30_000)
