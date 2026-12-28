import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// A synthetic file, two servers and a delayed first response. All mutations
// are intercepted, including any unexpected write to the second server.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2fSwAAAAASUVORK5CYII=', 'base64')
async function overview(theme: string) {
  const p = await f.page('desktop', { theme })
  const guild = f.demo.website.guildId, garden = snowflake(), owner = snowflake()
  const original = { id: guild, name: 'Orchard', icon: 'base' as string | null }
  const other = { id: garden, name: 'Garden', icon: 'garden' }
  const state = { server: original, viewer: f.owner, manage: true }
  const writes: Array<{ path: string; method: string; value: string }> = []
  const response = Promise.withResolvers<typeof original>()
  const access = Promise.withResolvers<void>()
  let paused = false
  // WebKit does not tell an intercepted request's body when it is a picked file (postDataBuffer is
  // null there), so what was sent is read where the page hands it over.
  await p.addInitScript(() => {
    const send = window.fetch, sent: Array<Promise<string>> = []
    Object.assign(window, { sentFiles: sent })
    window.fetch = (input, init) => {
      if (init?.body instanceof Blob) sent.push(init.body.arrayBuffer().then(b => btoa(String.fromCharCode(...new Uint8Array(b)))))
      return send(input, init)
    }
  })
  const file = async () => await p.evaluate(() => (window as unknown as { sentFiles: Array<Promise<string>> }).sentFiles.shift()) === png.toString('base64')
  await p.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), path = url.pathname
    if (url.origin !== f.origin) return r.abort()
    if (path === '/client/state') {
      const res = await r.fetch({ headers: { ...(await req.allHeaders()), 'x-vocorum-state': '' } })
      const s = await res.json()
      if (paused) await access.promise
      delete s.checkpoint
      s.me.id = state.viewer
      s.hub_owner = false
      s.guild = state.server
      s.guilds = [state.server, other].map(g => ({ ...g, owner_id: owner, permissions: state.manage ? '32' : '0' }))
      return r.fulfill({ response: res, json: s })
    }
    if (path.startsWith('/client/guild-icons/')) return r.fulfill({ contentType: 'image/png', body: png })
    if (req.method() === 'GET' || req.method() === 'HEAD') return r.continue()
    if (path === '/client/read' || path === '/client/telemetry') return r.fulfill({ json: {} })
    if (!path.startsWith('/client/guilds/')) return r.abort()
    const method = req.method()
    const first = writes.push({ path, method, value: method === 'PATCH' ? req.postDataJSON().name : method === 'PUT' ? String(await file()) : '' }) === 1
    return r.fulfill({ json: first ? await response.promise : { ...original, icon: 'second' } })
  })
  const settle = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const layer = p.getByRole('dialog', { name: 'Server settings' })
  const name = layer.getByRole('textbox', { name: 'Server name' })
  const open = async () => {
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
    await name.waitFor()
  }
  await f.go(p, `#/c/${f.demo.website.id}`)
  await open()
  const sent = () => expect.poll(() => writes.length).toBe(1)
  const rename = async () => { await name.fill('Local rename'); await name.press('Enter'); await sent() }
  const upload = () => layer.locator('.settings-server input[type=file]').setInputFiles({ name: 'studio.png', mimeType: 'image/png', buffer: png })
  const remove = async () => {
    await layer.getByRole('button', { name: 'Change Icon' }).click()
    await p.getByRole('menuitem', { name: 'Remove Icon' }).click()
  }
  const finish = async (reply: typeof original) => {
    const answered = p.waitForResponse(r => r.request().method() !== 'GET' && r.url().includes('/client/guilds/'))
    response.resolve(reply)
    await (await answered).finished()
    await settle()
  }
  const icon = () => layer.locator('.settings-server-icon img').evaluateAll(images => images[0]?.getAttribute('src') ?? '')
  const update = async (server: typeof original) => {
    if (server.id === guild) state.server = server
    f.hub.events.send('GUILD_UPDATE', server)
    await f.hub.events.flush()
    await settle()
  }
  const refresh = async (pause = false) => {
    paused = pause
    const load = pause ? p.waitForRequest('**/client/state') : p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
    await load
    await settle()
  }
  const select = async (id: string) => {
    await p.evaluate(value => localStorage.setItem(Object.keys(localStorage).find(k => k.startsWith('guild:'))!, value), id)
    await update(other)
  }
  const shot = async (label: string) => {
    await settle()
    if (stage) await p.screenshot({ path: `${shots}/${stage}-${theme}-${label}.png` })
  }
  const close = async () => { response.resolve(original); access.resolve(); await p.context().close() }
  return { p, layer, original, guild, garden, other, state, writes, name, open, sent, rename, upload, remove, finish, icon, update, refresh, select, shot, close }
}

for (const theme of ['vocorum', 'dark']) {
  for (const change of ['icon', 'both', 'echo'] as const) test.skipIf(!ready)(`server name receipt after a newer ${change}, ${theme}`, async () => {
    const x = await overview(theme)
    try {
      await x.rename()
      const newer = { ...x.original, icon: 'fresh', name: change === 'both' ? 'Remote rename' : change === 'echo' ? 'Local rename' : x.original.name }
      await x.update(newer)
      await x.finish({ ...x.original, name: 'Local rename' })
      await x.shot(`rename-${change}`)
      expect.soft(await x.icon()).toContain('v=fresh')
      expect(await x.p.locator('.side-title').innerText()).toContain(change === 'both' ? 'Remote rename' : 'Local rename')
      expect(x.writes).toEqual([{ method: 'PATCH', path: `/client/guilds/${x.guild}`, value: 'Local rename' }])
    } finally { await x.close() }
  })

  for (const mode of ['upload', 'remove', 'changed', 'viewer', 'revoked', 'switch', 'second'] as const) test.skipIf(!ready)(`server icon: ${mode} interrupted by a newer change, ${theme}`, async () => {
    const x = await overview(theme)
    try {
      if (mode === 'remove') await x.remove()
      else await x.upload()
      await x.sent()
      const newer = { ...x.original, name: 'Remote rename', icon: mode === 'changed' || mode === 'remove' || mode === 'switch' ? 'fresh' : 'base' }
      if (mode === 'viewer' || mode === 'revoked') {
        if (mode === 'viewer') x.state.viewer = snowflake()
        else x.state.manage = false
        await x.refresh()
        if (mode === 'viewer') { await x.layer.waitFor({ state: 'detached' }); await x.open() }
      } else if (mode === 'second') {
        // The button opens nothing while the first is under way. With the settings opened anew another can be picked.
        expect(await x.layer.getByRole('button', { name: 'Change Icon' }).getAttribute('aria-disabled')).toBe('true')
        await x.p.keyboard.press('Escape')
        await x.layer.waitFor({ state: 'detached' })
        await x.open()
        await x.upload()
        await expect.poll(x.icon).toContain('v=second')
      } else {
        if (mode === 'switch') await x.select(x.garden)
        await x.update(newer)
      }
      await x.finish({ ...x.original, icon: mode === 'remove' ? null : 'first' })
      if (mode === 'switch') {
        expect(await x.name.inputValue()).toBe('Garden')
        await x.select(x.guild)
      }
      await x.shot(`icon-${mode}`)
      const expected = mode === 'second' ? 'second' : mode === 'viewer' || mode === 'revoked' ? 'base' : mode === 'upload' ? 'first' : 'fresh'
      expect.soft(await x.icon()).toContain(`v=${expected}`)
      expect(await x.name.inputValue()).toBe(['viewer', 'revoked', 'second'].includes(mode) ? 'Orchard' : 'Remote rename')
      expect(x.writes).toHaveLength(mode === 'second' ? 2 : 1)
      for (const w of x.writes) expect(w).toEqual({ method: mode === 'remove' ? 'DELETE' : 'PUT', path: `/client/guilds/${x.guild}/icon`, value: mode === 'remove' ? '' : 'true' })
    } finally { await x.close() }
  })

  test.skipIf(!ready)(`server overview: a pending access check blocks both controls, ${theme}`, async () => {
    const x = await overview(theme)
    try {
      await x.refresh(true)
      await x.shot('pending')
      expect(await x.name.isDisabled()).toBe(true)
      expect(await x.layer.getByRole('button', { name: 'Change Icon' }).isDisabled()).toBe(true)
      expect(x.writes).toEqual([])
    } finally { await x.close() }
  })

  test.skipIf(!ready)(`server overview: a revoked name draft stays with its server through re-entry, ${theme}`, async () => {
    const x = await overview(theme)
    try {
      await x.name.fill('Keep for Orchard')
      x.state.manage = false
      await x.refresh()
      await expect.poll(() => x.name.isDisabled()).toBe(true)
      await x.select(x.garden)
      expect(await x.name.inputValue()).toBe('Garden')
      x.state.manage = true
      await x.select(x.guild)
      await x.refresh()
      await x.shot('draft')
      expect(await x.name.inputValue()).toBe('Keep for Orchard')
      expect(x.writes).toEqual([])
      await x.name.fill('Orchard')
    } finally { await x.close() }
  })
}
