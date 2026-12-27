import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { snowflake } from '../src/config.ts'
import { ready, shots, stage, startFold, type Fold, watchSockets } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// Only intercepted invitations. Never create an account, add a person or share a link.
type Prompts = { prompts: Array<(ok: boolean) => void> }
async function scene(phone: boolean, holdActions = false, motion?: true) {
  const p = await f.page(phone ? 'phone' : 'desktop', { theme: phone ? 'dark' : 'vocorum' }, { motion })
  const guild = snowflake(), primary = f.demo.kimaki.guildId, candidate = snowflake()
  const access = { viewer: f.owner, permissions: P.MANAGE_GUILD as bigint | undefined, admin: false, joined: false, owner: false, pending: false }
  const recipient = snowflake()
  const membership = { actor: '2026-01-01T00:00:00.000Z', recipient: null as string | null }
  const writes: Array<{ path: string; body: unknown }> = []
  const held = Promise.withResolvers<void>()
  const marker = `fixture-${snowflake()}`
  let leaked = false
  p.on('request', r => { if (r.url().includes(marker) || r.postData()?.includes(marker)) leaked = true })
  watchSockets(p, { sent: payload => { if (payload.includes(marker)) leaked = true } })
  p.on('console', entry => { if (entry.text().includes(marker)) leaked = true })
  await p.addInitScript(hold => {
    const prompts: Prompts['prompts'] = []
    if (hold) Object.assign(window, { prompts })
    const record = async () => {
      if (!hold) { document.body.dataset.shared = 'true'; return }
      if (!await new Promise<boolean>(resolve => prompts.push(resolve))) throw new Error('Refused')
    }
    Object.defineProperty(navigator, 'share', { value: record })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: record } })
  }, holdActions)
  await p.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), path = url.pathname
    if (url.origin !== f.origin) return r.abort()
    if (req.method() === 'GET' || req.method() === 'HEAD') return r.continue()
    if (path === '/client/read' || path === '/client/telemetry') return r.fulfill({ json: {} })
    if (path === `/client/users/${candidate}/welcome` && req.method() === 'POST') {
      writes.push({ path, body: req.postDataJSON() })
      await held.promise
      return r.fulfill({ json: { code: marker, expires_at: Date.now() + 60_000 } })
    }
    if (!path.endsWith('/invites') || req.method() !== 'POST') return r.abort()
    const body = req.postDataJSON()
    writes.push({ path, body })
    const n = writes.length
    if (n === 1) await held.promise
    if (body.user_id) access.joined = true
    return r.fulfill({ json: { user: { id: body.user_id ?? (n === 1 ? recipient : snowflake()), username: body.username ?? 'Casey' },
      code: body.user_id ? null : `${marker}-${n}`, expires_at: Date.now() + 60_000 } })
  })
  await rewriteState(p, s => ({ ...s, me: { ...s.me, id: access.viewer }, hub_owner: access.owner,
    admin_guild_id: access.admin ? guild : undefined,
    users: [...s.users, { id: candidate, username: 'Casey', pending: access.pending }, ...(membership.recipient ? [{ id: recipient, username: 'fixture_reader' }] : [])],
    guilds: [...s.guilds, { id: guild, name: 'Studio', icon: null, permissions: access.permissions?.toString() }],
    members: { ...s.members, [guild]: [{ user_id: access.viewer, roles: [], joined_at: membership.actor }, ...(membership.recipient ? [{ user_id: recipient, roles: [], joined_at: membership.recipient }] : []), ...(access.joined ? [{ user_id: candidate, roles: [] }] : [])] },
    channels: s.channels.map(c => c.id === f.demo.kimaki.id ? { ...c, guild_id: guild } : c),
  }))
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const members = p.locator('.settings-content'), invite = members.getByRole('button', { name: 'Invite a person', exact: true })
  const name = members.getByRole('textbox', { name: 'Username' })
  const display = members.getByRole('textbox', { name: 'Display name' })
  const create = members.getByRole('button', { name: 'Create invite' })
  const existing = members.getByLabel('Add someone already on the hub')
  const code = members.locator('.settings-code code')
  const settle = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  // `form`: the way in opens the form; keep it, with what was typed before.
  const open = async (form = false) => {
    if (phone) {
      if (!await p.locator('.sidebar.open').count()) await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.thread-search-tools').getByRole('button', { name: 'Invite people' }).tap()
      if (form) return name.waitFor()
      await members.getByRole('button', { name: 'Cancel', exact: true }).tap()
    } else {
      await p.locator('.side-title').click()
      await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
      await p.locator('.settings-nav-item', { hasText: /^Members$/ }).click()
    }
    await invite.waitFor()
  }
  const move = (id: string) => p.evaluate(value => {
    localStorage.setItem(Object.keys(localStorage).find(k => k.startsWith('guild:'))!, value)
  }, id)
  const refresh = async () => {
    const read = p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
    await (await read).finished()
    await settle()
  }
  // The event socket's HELLO calls store.resync without an ACCESS_CHANGED.
  const resync = async () => {
    const read = p.waitForResponse('**/client/state')
    f.hub.events.send('HELLO', {})
    await (await read).finished()
    await settle()
  }
  const release = async () => {
    const reply = p.waitForResponse(r => r.url().endsWith('/invites') || r.url().endsWith('/welcome'))
    held.resolve()
    await (await reply).finished()
    await settle()
  }
  const proof = async (label: string) => {
    await settle()
    if (stage) await p.screenshot({ path: `${shots}/${stage}-${phone ? 'phone' : 'desktop'}-${label}.png`, mask: [members.locator('.settings-code')] })
    const outside = await p.evaluate(value => {
      const copy = document.body.cloneNode(true) as HTMLElement
      copy.querySelectorAll('.settings-content .settings-code').forEach(node => node.remove())
      return !!document.body.dataset.shared || copy.innerHTML.includes(value) || location.href.includes(value) ||
        [localStorage, sessionStorage].some(area => Object.values(area).some(x => String(x).includes(value)))
    }, marker)
    expect([leaked, outside]).toEqual([false, false])
  }
  const answer = async (index: number, ok: boolean) => {
    await p.evaluate(([i, pass]) => (window as unknown as Prompts).prompts[i]!(pass), [index, ok] as const)
    await settle()
  }
  const close = async () => { held.resolve(); await p.context().close() }
  await open()
  return { p, guild, primary, candidate, recipient, membership, resync, access, invite, name, display, create, existing, code, writes, refresh, move, release, settle, open, proof, close, answer,
    path: `/client/guilds/${guild}/invites`, result: async (n: number) => (await code.textContent()) === `${marker}-${n}` }
}

// With nobody left to add, the page opens with that heading alone, which stands closer to what follows than a card under it does.
for (const phone of [false, true]) test.skipIf(!ready)(`Members ${phone ? 'phone' : 'desktop'}: the form to invite opens and closes, and the members under it go along in one move`, async () => {
  const x = await scene(phone, false, true)
  try {
    x.access.joined = true
    await x.refresh()
    await expect.poll(() => x.existing.count()).toBe(0)
    for (const button of [x.invite, x.p.locator('.settings-create').getByRole('button', { name: 'Cancel', exact: true })]) {
      await x.p.waitForTimeout(500)
      await watchLeaps(x.p)
      await (phone ? button.tap() : button.click())
      await x.p.waitForTimeout(900)
      expect((await leaps(x.p)).found).toEqual([])
    }
  } finally { await x.close() }
}, 60_000)

for (const phone of [false, true]) {
  const size = phone ? 'phone' : 'desktop'
  for (const change of ['fresh absence', 'absent then rejoin', 'explicit removal', 'older read'] as const) {
    test.skipIf(!ready)(`Members ${size}: postcommit invitation, ${change}`, async () => {
      const x = await scene(phone)
      const gate = Promise.withResolvers<void>()
      try {
        await x.invite.click()
        await x.name.fill('fixture_reader')
        await x.create.click()
        await expect.poll(() => x.writes.length).toBe(1)
        await x.name.fill('next_reader')
        let older: Promise<void> | undefined
        if (change === 'older read') {
          const started = Promise.withResolvers<void>()
          await x.p.route('**/client/state', async route => {
            started.resolve()
            await gate.promise
            await route.fallback()
          }, { times: 1 })
          older = x.resync()
          await started.promise
        }
        await x.release()
        await x.code.waitFor()
        if (older) {
          gate.resolve()
          await older
          expect(await x.result(1)).toBe(true)
        } else if (change === 'explicit removal') {
          f.hub.events.send('GUILD_MEMBER_REMOVE', { guild_id: x.guild, user: { id: x.recipient, username: 'fixture_reader' } })
          await f.hub.events.flush()
          await x.settle()
        } else await x.resync()
        if (change !== 'fresh absence') {
          x.membership.recipient = '2026-01-03T00:00:00.000Z'
          await x.resync()
        }
        if (older) expect(await x.result(1)).toBe(true)
        else {
          if (await x.code.count()) {
            for (const name of ['Copy', 'Copy link', 'Share invite']) await x.p.locator('.settings-code').getByRole('button', { name, exact: true }).click()
          }
          expect.soft(await x.code.count()).toBe(0)
          expect(await x.p.evaluate(() => !!document.body.dataset.shared)).toBe(false)
        }
        expect(await x.name.inputValue()).toBe('next_reader')
        expect(x.writes.length).toBe(1)
      } finally { gate.resolve(); await x.close() }
    }, 30_000)
  }

  for (const change of ['late rejoin', 'visible rejoin', 'actor replacement', 'visible actor', 'unversioned removal', 'unversioned rejoin', 'unchanged', 'reply first'] as const) {
    test.skipIf(!ready)(`Members ${size}: receipt resync, ${change}`, async () => {
      const x = await scene(phone)
      try {
        await x.invite.click()
        await x.name.fill('fixture_reader')
        await x.create.click()
        await expect.poll(() => x.writes.length).toBe(1)
        await x.name.fill('next_reader')
        const first = change === 'reply first'
        if (first) { await x.release(); await x.code.waitFor() }
        x.membership.recipient = '2026-01-02T00:00:00.123Z'
        if (change.startsWith('unversioned')) await x.resync()
        else {
          f.hub.events.send('GUILD_MEMBER_ADD', { guild_id: x.guild, user: { id: x.recipient, username: 'fixture_reader' }, roles: [], joined_at: x.membership.recipient.replace('Z', '+00:00') })
          await x.refresh()
        }
        const late = change === 'late rejoin' || change === 'actor replacement' || change === 'unversioned rejoin'
        if (!late && !first) { await x.release(); await x.code.waitFor() }
        if (change === 'unversioned removal') x.membership.recipient = null
        if (change === 'actor replacement' || change === 'visible actor') x.membership.actor = '2026-01-03T00:00:00.000Z'
        if (change.endsWith('rejoin')) x.membership.recipient = '2026-01-02T00:00:00.124Z'
        await x.resync()
        if (late) await x.release()
        expect(await x.name.inputValue()).toBe('next_reader')
        if (first || change === 'unchanged') expect(await x.result(1)).toBe(true)
        else {
          expect.soft(await x.code.count()).toBe(0)
          if (await x.code.count()) {
            for (const name of ['Copy', 'Copy link', 'Share invite']) await x.p.locator('.settings-code').getByRole('button', { name, exact: true }).click()
          }
          expect(await x.p.evaluate(() => !!document.body.dataset.shared)).toBe(false)
          x.membership.recipient = '2026-01-02T00:00:00.123Z'
          await x.resync()
          expect(await x.code.count()).toBe(0)
        }
        await x.proof(`resync-${change}`)
      } finally { await x.close() }
    }, 30_000)
  }

  for (const timing of ['pending', 'visible'] as const) {
    test.skipIf(!ready)(`Members ${size}: owner loss retires a ${timing} Welcome code`, async () => {
      const x = await scene(phone)
      try {
        x.access.joined = x.access.owner = x.access.pending = true
        await x.refresh()
        const welcome = x.p.getByRole('button', { name: 'Welcome', exact: true })
        await welcome.click()
        await expect.poll(() => x.writes.length).toBe(1)
        if (timing === 'visible') {
          await x.release()
          await x.code.waitFor()
        }
        x.access.owner = false
        await x.refresh()
        if (timing === 'pending') await x.release()
        expect(await x.code.count()).toBe(0)
        x.access.owner = true
        await x.refresh()
        await welcome.waitFor()
        expect(await x.code.count()).toBe(0)
        await x.proof('welcome-loss')
      } finally { await x.close() }
    }, 30_000)
  }

  for (const outcome of ['Back', 'permission loss', 'newer attempt'] as const) {
    test.skipIf(!ready)(`Members ${size}: late invitation feedback after ${outcome}`, async () => {
      const x = await scene(phone, true)
      const press = (name: string) => x.p.locator('.settings-code').getByRole('button', { name, exact: true }).click()
      const notice = x.p.locator('.copy-notice')
      const failure = x.p.getByText('Could not share the invite. Try Copy link.', { exact: true })
      try {
        await x.invite.click()
        await x.name.fill('first_reader')
        await x.create.click()
        await expect.poll(() => x.writes.length).toBe(1)
        await x.release()
        await x.code.waitFor()
        await press('Share invite')
        await press('Copy link')
        if (outcome === 'Back') {
          await x.p.evaluate(() => history.back())
          await x.code.waitFor({ state: 'detached' })
          await x.invite.click()
          await x.name.fill('next_reader')
        } else if (outcome === 'permission loss') {
          x.access.permissions = undefined
          await x.refresh()
          await x.code.waitFor({ state: 'detached' })
        } else {
          await press('Copy')
          await x.answer(2, true)
          expect(await notice.allInnerTexts()).toEqual(['Code copied'])
        }
        await x.answer(0, false)
        await x.answer(1, outcome === 'Back')
        expect.soft(await failure.count()).toBe(0)
        expect.soft(await notice.allInnerTexts()).toEqual(outcome === 'newer attempt' ? ['Code copied'] : [])
        if (outcome === 'Back') {
          expect(await x.name.inputValue()).toBe('next_reader')
          expect(await x.name.evaluate(el => el === document.activeElement)).toBe(true)
        } else if (outcome === 'newer attempt') {
          await press('Copy link')
          await x.answer(3, false)
          expect(await notice.allInnerTexts()).toEqual(['Could not copy. Try again.'])
          await press('Share invite')
          await press('Share invite')
          await x.answer(5, true)
          await x.answer(4, false)
          expect(await failure.count()).toBe(0)
          await press('Share invite')
          await x.answer(6, false)
          expect(await failure.count()).toBe(1)
        }
        await x.proof(`late-${outcome}`)
      } finally { await x.close() }
    }, 30_000)
  }

  test.skipIf(!ready)(`Members ${size}: a different window cannot redirect an unfinished invitation`, async () => {
    const x = await scene(phone)
    try {
      await x.invite.click()
      await x.name.fill('studio_reader')
      await x.display.fill('Studio reader')
      await x.move(x.primary)
      await x.refresh()
      if (await x.create.isVisible()) await x.create.click()
      await x.proof('moved')
      expect(x.writes).toEqual([])
      expect(await x.name.count()).toBe(0)
      await x.move(x.guild)
      await x.refresh()
      if (!await x.invite.isVisible()) await x.open(true)
      if (await x.invite.isVisible()) await x.invite.click()
      expect(await x.name.inputValue()).toBe('studio_reader')
      expect(await x.display.inputValue()).toBe('Studio reader')
    } finally { await x.close() }
  }, 30_000)

  test.skipIf(!ready)(`Members ${size}: stale existing-person choice cannot be sent before a refresh`, async () => {
    const x = await scene(phone)
    try {
      await x.move(x.primary)
      await x.existing.evaluate((el, id) => {
        ;(el as HTMLSelectElement).value = id
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }, x.candidate)
      await x.proof('stale-person')
      expect(x.writes).toEqual([])
    } finally { await x.close() }
  }, 30_000)

  test.skipIf(!ready)(`Members ${size}: existing-person addition is single-flight and checks the actual server`, async () => {
    const x = await scene(phone)
    try {
      await x.existing.evaluate((el, id) => {
        for (let i = 0; i < 2; i++) {
          ;(el as HTMLSelectElement).value = id
          el.dispatchEvent(new Event('change', { bubbles: true }))
        }
      }, x.candidate)
      await expect.poll(() => x.writes.length).toBeGreaterThan(0)
      await x.release()
      await x.p.locator('.settings-member', { hasText: 'Casey' }).waitFor()
      await x.proof('added')
      expect(x.writes).toEqual([{ path: x.path, body: { user_id: x.candidate } }])
      expect(await x.code.count()).toBe(0)
    } finally { await x.close() }
  }, 30_000)

  test.skipIf(!ready)(`Members ${size}: duplicate submit and delayed success preserve newer typing`, async () => {
    const x = await scene(phone)
    try {
      await x.invite.click()
      await x.name.fill('first_reader')
      await x.display.fill('First reader')
      await x.create.evaluate(el => {
        const form = el.closest('form')!
        form.requestSubmit()
        form.requestSubmit()
      })
      await expect.poll(() => x.writes.length).toBeGreaterThan(0)
      await x.name.fill('second_reader')
      await x.release()
      await x.proof('repeat')
      expect(x.writes).toEqual([{ path: x.path, body: { username: 'first_reader', global_name: 'First reader' } }])
      expect(await x.name.inputValue()).toBe('second_reader')
      expect(await x.result(1)).toBe(true)
      x.access.permissions = undefined
      await x.refresh()
      expect(await x.code.count()).toBe(0)
      expect(await x.invite.count()).toBe(0)
    } finally { await x.close() }
  }, 30_000)

  test.skipIf(!ready)(`Members ${size}: Back retires the old reply; a fresh invite owns its own result`, async () => {
    const x = await scene(phone)
    try {
      await x.invite.click()
      await x.name.fill('early_reader')
      await x.create.click()
      await expect.poll(() => x.writes.length).toBe(1)
      await x.p.evaluate(() => history.back())
      await x.name.waitFor({ state: 'detached' })
      if (!await x.invite.isVisible()) await x.open()
      await x.invite.click()
      await x.name.fill('later_reader')
      await x.create.click()
      await x.code.waitFor()
      await x.release()
      await x.proof('reentry')
      expect(await x.result(2)).toBe(true)
      expect(x.writes).toEqual(['early_reader', 'later_reader'].map(username => ({ path: x.path, body: { username } })))
      await x.move(x.primary)
      await x.refresh()
      await x.proof('old-result')
      expect(await x.code.count()).toBe(0)
    } finally { await x.close() }
  }, 30_000)

  test.skipIf(!ready)(`Members ${size}: revoked access and a new viewer cannot inherit unsent names`, async () => {
    const x = await scene(phone)
    try {
      await x.invite.click()
      await x.name.fill('keep_local')
      x.access.permissions = P.CREATE_INSTANT_INVITE
      await x.refresh()
      await x.proof('revoked')
      expect(await x.name.count()).toBe(0)
      x.access.permissions = P.ADMINISTRATOR
      await x.refresh()
      if (!await x.invite.isVisible()) await x.open()
      await x.invite.click()
      expect(await x.name.inputValue()).toBe('keep_local')
      await x.create.click()
      await expect.poll(() => x.writes.length).toBe(1)
      x.access.viewer = snowflake()
      await x.refresh()
      await x.release()
      await x.proof('replacement')
      expect(await x.name.count()).toBe(0)
      expect(await x.code.count()).toBe(0)
      expect(x.writes).toEqual([{ path: x.path, body: { username: 'keep_local' } }])
    } finally { await x.close() }
  }, 30_000)

  test.skipIf(!ready)(`Members ${size}: storage event closes the private result without waiting for a server event`, async () => {
    const x = await scene(phone)
    try {
      await x.invite.click()
      await x.name.fill('reader')
      await x.create.click()
      await expect.poll(() => x.writes.length).toBe(1)
      await x.release()
      expect(await x.result(1)).toBe(true)
      const second = await x.p.context().newPage()
      await second.route('**/*', r => r.fulfill({ contentType: 'text/html', body: '<title>Selection</title>' }))
      await second.goto(f.origin)
      await second.evaluate(id => localStorage.setItem(Object.keys(localStorage).find(k => k.startsWith('guild:'))!, id), x.primary)
      await x.proof('storage')
      expect(await x.code.count()).toBe(0)
      expect(x.writes).toEqual([{ path: x.path, body: { username: 'reader' } }])
    } finally { await x.close() }
  }, 30_000)
}
