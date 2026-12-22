import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })
afterEach(() => { vi.restoreAllMocks() })

// Two registrations share a name and a directory. Neither machine is real.
// The app never sees the switch via the fleet unless explicitly sent below.
const a = 'registration-a', b = 'registration-b'
const machine = 'workstation', root = { path: '/synthetic', how: 'chosen' }
const directory = `${root.path}/notes`
const route = '**/client/machines/*/projects**'

// Make the hub's periodic fleet update and the browser's overview agree.
// Otherwise the real demo registration can interrupt a simulated swap.
function fleet(registration_id: string | undefined) {
  const row = { name: machine, registration_id, features: ['projects'], online: true, running: 0, waiting: 0, failed: 0 }
  vi.spyOn(f.hub.sessions, 'machines').mockResolvedValue([row])
  return row
}

// Real owner API and demo responder. Only the create reply is dropped.
// No filesystem operation: the synthetic project names an existing demo channel.
test.skipIf(!behaviour)('project registration: lost reply through the guarded hub', async () => {
  const { hub, demo } = f
  const call = (path: string, body: unknown) => fetch(hub.localUrl + path, {
    method: path === '/hub/hello' ? 'POST' : 'PUT',
    headers: { authorization: `Bot ${demo.credential}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const operations: string[] = []
  const channel_id = demo.website.id
  demo.bot.on('raw', async packet => {
    if (packet.t !== 'PROJECTS') return
    const { request, op } = packet.d
    operations.push(op)
    const projects = operations.includes('create') ? [{ name: 'notes', channel_id, directory }] : []
    const body = op === 'list' ? { root, projects, candidates: [] } : { channel_id, directory }
    await call(`/hub/projects/answers/${request}`, { status: 200, body: { ...body, registration_id: 'ignored' } })
  })
  expect((await call('/hub/hello', { features: ['projects'] })).status).toBe(200)
  const registration = (await hub.sessions.machines()).find(m => m.name === machine)?.registration_id
  expect(typeof registration).toBe('string')
  const p = await f.page('desktop', {}, { windows: true })
  try {
    const here = `#/c/${demo.kimaki.id}`
    const sent: unknown[] = [], received: unknown[] = []
    await p.route(route, async r => {
      const post = r.request().method() === 'POST'
      sent.push(post ? r.request().postDataJSON().expected_registration : new URL(r.request().url()).searchParams.get('expected_registration'))
      const response = await r.fetch()
      received.push((await response.json()).registration_id)
      return post ? r.abort('failed') : r.fulfill({ response })
    })
    await f.go(p, here)
    await p.getByRole('button', { name: 'New project on workstation' }).click()
    const form = p.getByRole('dialog', { name: 'New project' })
    await form.getByLabel('Project name').fill('Notes')
    await expect.poll(() => form.locator('code').innerText()).toBe(directory)
    await form.getByRole('button', { name: 'Create project' }).click()
    const open = form.getByRole('button', { name: 'Open project' })
    await open.waitFor()
    expect(new URL(p.url()).hash).toBe(here)
    expect(operations).toEqual(['list', 'create', 'list'])
    expect(sent).toEqual([registration, registration, registration])
    expect(received).toEqual(sent)
    await open.click()
    await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${channel_id}`)
  } finally { await p.context().close() }
}, 30_000)

for (const scenario of ['legacy timeout', 'no summary identity', 'different preview', 'different create', 'changed before create',
  'changed at lookup', 'changed at connect', 'fleet changed', 'stable reconnect'] as const) {
  test.skipIf(!behaviour)(`project registration: ${scenario}`, async () => {
    const { hub, demo } = f
    const p = await f.page('desktop', {}, { windows: true })
    try {
      const legacy = scenario === 'legacy timeout'
      const here = `#/c/${demo.kimaki.id}`
      const channel_id = demo.website.id
      const id = legacy || scenario === 'no summary identity' ? undefined : a
      const row = fleet(id)
      await rewriteState(p, s => ({ ...s, features: legacy ? [] : ['project-registration'], machine_bots: {}, machines: [machine] }))
      await p.route('**/client/overview', r => r.fulfill({ json: { machines: [row], sessions: [] } }))
      const reads: (string | null)[] = [], writes: unknown[] = []
      await p.route(route, async r => {
        const request = r.request()
        const changed = () => r.fulfill({ status: 409, json: { reason: 'registration-changed' } })
        if (request.method() === 'GET') {
          reads.push(new URL(request.url()).searchParams.get('expected_registration'))
          if (reads.length > 1 && scenario === 'changed at lookup') return changed()
          return r.fulfill({ json: { registration_id: scenario === 'different preview' ? b : id, root,
            projects: reads.length > 1 ? [{ channel_id, directory, name: 'notes' }] : [],
            candidates: [{ path: directory, name: 'notes', kind: 'git', under_root: true }] } })
        }
        writes.push(request.postDataJSON())
        if (scenario === 'changed before create') return changed()
        if (scenario === 'different create' || scenario === 'changed at connect') {
          return r.fulfill({ json: { registration_id: b, channel_id, directory } })
        }
        return r.fulfill({ status: 504, json: {} })
      })
      await f.go(p, here)
      // Under the open dialog the page is out of reach, for a name too: the button is found as it stands in the page.
      const entry = p.locator('button[aria-label="New project on workstation"]')
      await entry.click()
      const form = p.getByRole('dialog', { name: 'New project' })
      const field = form.getByLabel('Project name')
      const alert = p.getByRole('dialog').getByRole('alert').filter({ hasText: /original computer/ })
      const noPreview = scenario === 'different preview' || scenario === 'no summary identity'
      const connect = scenario === 'changed at connect'
      const update = (online: boolean, registration_id = a) =>
        hub.events.send('MACHINES_UPDATE', [{ ...row, registration_id, online }], { hubOwner: true })
      if (!noPreview) {
        await field.fill('Notes')
        await expect.poll(() => form.locator('code').innerText()).toBe(directory)
        if (connect) {
          await form.getByRole('button', { name: /Add a folder/ }).click()
          await p.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true }).click()
        } else if (scenario === 'fleet changed') {
          update(true, b)
          await alert.waitFor()
          update(true)
        } else {
          if (scenario === 'stable reconnect') {
            update(false)
            await entry.waitFor({ state: 'detached' })
            expect(writes).toEqual([])
            update(true)
            await entry.waitFor()
            expect(writes).toEqual([])
          }
          await form.getByRole('button', { name: 'Create project' }).click()
        }
      }
      if (scenario === 'stable reconnect') {
        const open = form.getByRole('button', { name: 'Open project' })
        await open.waitFor()
        expect(new URL(p.url()).hash).toBe(here)
        await open.click()
        await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${channel_id}`)
      } else {
        await alert.waitFor()
        if (!connect) {
          expect(await form.locator('button[type=submit]').count()).toBe(0)
          await field.press('Enter')
          if (!noPreview) expect(await field.inputValue()).toBe('Notes')
        }
        expect(await p.getByRole('dialog').getByRole('button', { name: /^Open/ }).count()).toBe(0)
        expect(new URL(p.url()).hash).toBe(here)
      }
      const twice = connect || scenario === 'changed at lookup' || scenario === 'stable reconnect'
      expect(reads).toEqual(scenario === 'no summary identity' ? [] : Array(twice ? 2 : 1).fill(id ?? null))
      if (noPreview || scenario === 'fleet changed') expect(writes).toEqual([])
      else if (connect) expect(writes).toEqual([{ expected_registration: a, path: directory, move: false }])
      else expect(writes).toEqual([legacy ? { name: 'Notes' } : { name: 'Notes', expected_registration: a }])
    } finally { await p.context().close() }
  }, 30_000)
}

for (const scenario of ['late replacement', 'missing identity', 'hidden reply', 'revoked offer', 'regrant during lookup', 'regrant during create'] as const) {
  test.skipIf(!behaviour)(`project registration: ${scenario}`, async () => {
    const { hub, demo } = f
    const p = await f.page('desktop', {}, { windows: true })
    const release = Promise.withResolvers<void>(), held = Promise.withResolvers<void>()
    try {
      const here = `#/c/${demo.kimaki.id}`
      const channel_id = demo.website.id
      let visible = true
      await rewriteState(p, s => ({ ...s, features: ['project-registration'], machine_bots: {}, machines: [machine],
        channels: s.channels.filter(c => visible || c.id !== channel_id) }))
      const row = fleet(a)
      await p.route('**/client/overview', r => r.fulfill({ json: { machines: [row], sessions: [] } }))
      const paint = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      const show = async (allow: boolean) => {
        visible = allow
        const read = p.waitForResponse('**/client/state')
        hub.events.send('ACCESS_CHANGED', { guild_id: hub.options.config.guildId })
        const state = await (await read).json()
        expect(state.channels.some((c: { id: string }) => c.id === channel_id)).toBe(allow)
        await entry.waitFor()
        await paint()
      }
      const duringCreate = scenario === 'regrant during create'
      const replace = scenario === 'late replacement' || scenario === 'missing identity'
      let reads = 0, writes = 0, responder: string | undefined = a
      const sent: unknown[] = []
      await p.route(route, async r => {
        const create = r.request().method() !== 'GET'
        sent.push(create ? r.request().postDataJSON() : new URL(r.request().url()).searchParams.get('expected_registration'))
        if (create) {
          writes++
          if (!duringCreate) return r.fulfill({ status: 504, json: {} })
        } else reads++
        const registration_id = responder
        const projects = reads === 1 || (replace && reads === 2) ? [] : [{ channel_id, directory, name: 'notes' }]
        if (create || (reads === (replace ? 3 : 2) && scenario !== 'revoked offer')) {
          held.resolve()
          await release.promise
        }
        return r.fulfill({ json: create ? { registration_id, directory, channel_id } : { registration_id, root, projects, candidates: [] } })
      })
      await f.go(p, here)
      // Under the open dialog the page is out of reach, for a name too: the button is found as it stands in the page.
      const entry = p.locator('button[aria-label="New project on workstation"]')
      await entry.click()
      const form = p.getByRole('dialog', { name: 'New project' })
      const field = form.getByLabel('Project name')
      const submit = form.locator('button[type=submit]')
      const again = form.getByRole('button', { name: 'Check again' })
      const open = form.getByRole('button', { name: 'Open project' })
      await field.fill('Notes')
      await expect.poll(() => form.locator('code').innerText()).toBe(directory)
      await submit.click()
      if (replace) {
        await again.waitFor()
        responder = scenario === 'late replacement' ? b : undefined
        await again.click()
      }
      if (scenario === 'revoked offer') await open.waitFor()
      else await held.promise
      if (!replace) {
        await show(false)
        expect(await open.count()).toBe(0)
        if (scenario !== 'hidden reply') await show(true)
      }
      if (scenario !== 'revoked offer') {
        responder = a
        const reply = p.waitForResponse(route)
        release.resolve()
        await (await reply).finished()
        await paint()
      }
      if (scenario === 'hidden reply') await show(true)
      expect(new URL(p.url()).hash).toBe(here)
      expect(await open.count()).toBe(0)
      expect(await field.inputValue()).toBe('Notes')
      if (replace) {
        await form.getByRole('alert').waitFor()
        expect(await submit.count()).toBe(0)
        await field.press('Enter')
        await paint()
        expect(reads).toBe(3)
      } else {
        // A regrant cannot revive a result. Require a new authorised read.
        await again.click()
        await open.waitFor()
        expect(reads).toBe(duringCreate ? 2 : 3)
        expect(new URL(p.url()).hash).toBe(here)
        await open.click()
        await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${channel_id}`)
      }
      expect(writes).toBe(1)
      expect(sent).toEqual([a, { name: 'Notes', expected_registration: a }, ...Array(reads - 1).fill(a)])
    } finally {
      release.resolve()
      await p.context().close()
    }
  }, 30_000)
}
