import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function scene(theme: string) {
  const p = await f.page('desktop', { theme })
  p.setDefaultTimeout(2900)
  const guild = f.demo.website.guildId, other = snowflake()
  const item = (name: string, type: number, position: number, parent_id: string | null = null) => ({
    id: snowflake(), name, type, guild_id: guild, position, parent_id, permissions: '16', topic: 'Field notes', permission_overwrites: [],
  })
  const source = item('Orchard', 4, 0), target = item('Garden', 4, 1), third = item('Market', 4, 2)
  const fruit = item('apples', 0, 0, source.id), peer = item('pears', 0, 1, source.id)
  type Row = typeof fruit
  let rows = [source, target, third, fruit, peer]
  const writes: Array<{ path: string; body: unknown }> = []
  const receipt = Promise.withResolvers<unknown>()
  const read = Promise.withResolvers<void>()
  let blocked = false
  await p.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), path = url.pathname
    if (url.origin !== f.origin) return r.abort()
    if (path === '/client/state') {
      const response = await r.fetch({ headers: { ...(await req.allHeaders()), 'x-vocorum-state': '' } })
      const state = await response.json()
      if (blocked) await read.promise
      delete state.checkpoint
      state.guilds.push({ id: other, name: 'Other', permissions: '8', icon: null })
      state.channels.push(...rows)
      return r.fulfill({ response, json: state })
    }
    if (req.method() === 'GET' || req.method() === 'HEAD') return r.continue()
    if (path === '/client/read' || path === '/client/telemetry') return r.fulfill({ json: {} })
    if (req.method() !== 'PATCH') return r.abort()
    const body = req.postDataJSON()
    writes.push({ path, body })
    return r.fulfill({ json: writes.length === 1 ? await receipt.promise : { ...fruit, ...body } })
  })
  await f.go(p, `#/c/${f.demo.website.id}`)
  const button = (name: string) => p.locator('.settings-layer').getByRole('button', { name, exact: true })
  const openList = async () => {
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server settings', exact: true }).click()
    await button('Channels').click()
  }
  await openList()
  const settle = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const open = async (name = 'apples') => {
    await button(`Edit ${name}`).click()
    await p.getByRole('dialog', { name: 'Channel settings' }).waitFor()
  }
  const refresh = async (permissions: string, hold = false) => {
    rows = rows.map(c => c.id === fruit.id ? { ...c, permissions } : c)
    blocked = hold
    const pending = hold ? p.waitForRequest('**/client/state') : p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
    await pending
    await settle()
  }
  const send = async (c: Row, type = 'CHANNEL_UPDATE') => {
    rows = rows.filter(row => row.id !== c.id)
    if (type !== 'CHANNEL_DELETE') rows.push(c)
    f.hub.events.send(type, c)
    await f.hub.events.flush()
    await settle()
  }
  const finish = async (value: unknown) => {
    const done = p.waitForResponse(r => r.request().method() === 'PATCH')
    receipt.resolve(value)
    await (await done).finished()
    await settle()
  }
  const shot = async (step: string) => {
    await settle()
    if (stage) await p.screenshot({ path: `${shots}/${stage}-${theme}-${step}.png` })
  }
  return { p, guild, other, source, target, third, fruit, peer, button, open, openList, refresh, send, writes, finish, shot,
    topic: p.getByRole('textbox', { name: 'Topic', exact: true }), category: p.getByLabel('Category', { exact: true }),
    name: p.getByRole('textbox', { name: 'Channel name' }), sent: () => expect.poll(() => writes.length).toBe(1),
    close: async () => { read.resolve(); receipt.resolve(fruit); await p.context().close() } }
}

for (const theme of ['vocorum', 'dark']) {
  for (const change of ['independent', 'moved', 'wrong guild', 'wrong parent', 'destination gone', 'newer choice', 'access lost'] as const) {
    test.skipIf(!ready)(`category selector: ${change}, ${theme}`, async () => {
      const x = await scene(theme)
      try {
        await x.open()
        await x.category.selectOption(x.target.id)
        await x.sent()
        const receipt = { ...x.fruit, parent_id: x.target.id, permissions: '8', topic: 'Unrelated', name: 'unrelated' }
        if (change === 'independent') await x.send({ ...x.fruit, name: 'cider', topic: 'Fresh notes' })
        if (change === 'moved') await x.send({ ...x.fruit, parent_id: x.third.id })
        if (change === 'wrong guild') receipt.guild_id = x.other
        if (change === 'wrong parent') receipt.parent_id = x.third.id
        if (change === 'destination gone') await x.send(x.target, 'CHANNEL_DELETE')
        if (change === 'access lost') await x.refresh('0')
        if (change === 'newer choice') {
          await x.category.selectOption(x.third.id)
          await expect.poll(() => x.category.inputValue()).toBe(x.third.id)
        }
        await x.finish(receipt)
        await x.shot(`select-${change.replaceAll(' ', '-')}`)
        expect.soft(await x.category.inputValue()).toBe(change === 'independent' ? x.target.id : change === 'moved' || change === 'newer choice' ? x.third.id : x.source.id)
        expect.soft(await x.topic.inputValue()).toBe(change === 'independent' ? 'Fresh notes' : 'Field notes')
        expect.soft(await x.name.inputValue()).toBe(change === 'independent' ? 'cider' : 'apples')
        expect(await x.category.isDisabled()).toBe(change === 'access lost')
        expect(await x.button('Permissions').count()).toBe(0)
        expect(x.writes.map(w => w.path)).toEqual(Array(x.writes.length).fill(`/client/channels/${x.fruit.id}/settings`))
        expect(x.writes.map(w => w.body)).toEqual([{ parent_id: x.target.id }, ...(change === 'newer choice' ? [{ parent_id: x.third.id }] : [])])
      } finally { await x.close() }
    })
  }

  for (const change of ['moved', 'replaced', 'deleted', 'revoked', 'foreign receipt'] as const) {
    test.skipIf(!ready)(`channel topic in flight: ${change}, ${theme}`, async () => {
      const x = await scene(theme)
      try {
        await x.open()
        await x.topic.fill('Local notes')
        await x.topic.press('Control+Enter')
        await x.sent()
        const reply = { ...x.fruit, topic: 'Local notes' }
        if (change === 'moved') await x.send({ ...x.fruit, parent_id: x.target.id, name: 'cider' })
        if (change === 'replaced') {
          await x.topic.fill('Private draft')
          await x.topic.press('Control+Enter')
          await x.send({ ...x.fruit, guild_id: x.other, name: 'other' })
        }
        if (change === 'deleted') await x.send(x.fruit, 'CHANNEL_DELETE')
        if (change === 'revoked') await x.refresh('0')
        if (change === 'foreign receipt') reply.guild_id = x.other
        await x.finish(reply)
        await x.shot(`topic-${change.replaceAll(' ', '-')}`)
        expect.soft(x.writes).toEqual([{ path: `/client/channels/${x.fruit.id}/settings`, body: { topic: 'Local notes' } }])
        if (change === 'replaced' || change === 'deleted') expect(await x.topic.count()).toBe(0)
        else if (change === 'moved') {
          expect(await x.name.inputValue()).toBe('cider')
          expect(await x.category.inputValue()).toBe(x.target.id)
          expect(await x.topic.inputValue()).toBe('Local notes')
        } else {
          expect(await x.topic.inputValue()).toBe('Local notes')
          expect(await x.p.locator('.settings-field .settings-feedback.bad').count()).toBe(1)
        }
      } finally { await x.close() }
    })
  }

  test.skipIf(!ready)(`category rename cannot settle into a deleted and recreated row, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      await x.open('Garden')
      const input = x.p.getByRole('textbox', { name: 'Category name' })
      await input.fill('My garden')
      await input.press('Enter')
      await x.sent()
      await x.send(x.target, 'CHANNEL_DELETE')
      await input.waitFor({ state: 'detached' })
      await x.send(x.target, 'CHANNEL_CREATE')
      await x.finish({ ...x.target, name: 'My garden' })
      await x.openList()
      await x.shot('category-recreated')
      expect(await x.button('Edit Garden').count()).toBe(1)
      await x.open('Garden')
      expect(await input.inputValue()).toBe('Garden')
      expect(x.writes).toEqual([{ path: `/client/channels/${x.target.id}/settings`, body: { name: 'My garden' } }])
    } finally { await x.close() }
  })

  test.skipIf(!ready)(`a revoked topic is recoverable on its own channel only, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      await x.open()
      await x.topic.fill('Keep this edit')
      await x.refresh('0')
      await expect.poll(() => x.topic.isDisabled()).toBe(true)
      await x.p.keyboard.press('Escape')
      await x.topic.waitFor({ state: 'detached' })
      await x.refresh('16')
      await x.openList()
      await x.open('pears')
      expect(await x.topic.inputValue()).toBe('Field notes')
      await x.p.keyboard.press('Escape')
      await x.topic.waitFor({ state: 'detached' })
      await x.openList()
      await x.open()
      await x.shot('topic-retry')
      expect(await x.topic.inputValue()).toBe('Keep this edit')
      expect(x.writes).toEqual([])
      await x.topic.fill('Field notes')
    } finally { await x.close() }
  })

  test.skipIf(!ready)(`normalised name after a category move retains the live topic, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      await x.open()
      await x.name.fill('New Apples')
      await x.name.press('Enter')
      await x.sent()
      await x.send({ ...x.fruit, topic: 'Fresh', parent_id: x.target.id })
      await x.finish({ ...x.fruit, name: 'new-apples', permissions: '8' })
      await x.shot('name-moved')
      expect(await x.name.inputValue()).toBe('new-apples')
      expect(await x.topic.inputValue()).toBe('Fresh')
      expect(await x.category.inputValue()).toBe(x.target.id)
      expect(await x.button('Permissions').count()).toBe(0)
      expect(x.writes).toEqual([{ path: `/client/channels/${x.fruit.id}/settings`, body: { name: 'New Apples' } }])
    } finally { await x.close() }
  })

  test.skipIf(!ready)(`pending channel authority blocks changes and keeps the unsent name, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      await x.open()
      await x.name.fill('Local title')
      await x.refresh('0', true)
      await x.shot('pending')
      expect(await x.name.isDisabled()).toBe(true)
      expect(await x.category.isDisabled()).toBe(true)
      expect(await x.name.inputValue()).toBe('Local title')
      expect(x.writes).toEqual([])
    } finally { await x.close() }
  })

  for (const kind of ['category', 'channel']) test.skipIf(!ready)(`a stale ${kind} order receipt cannot restore a deleted row, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      const a = kind === 'category' ? x.source : x.fruit
      const b = kind === 'category' ? x.target : x.peer
      await x.button(`Move ${a.name} down`).click()
      await x.sent()
      await x.send(b, 'CHANNEL_DELETE')
      await x.send({ ...a, name: 'latest' })
      await x.finish({ channels: [{ ...a, position: 1 }, { ...b, position: 0 }] })
      await x.shot(`order-${kind}`)
      expect.soft(await x.button(`Edit ${b.name}`).count()).toBe(0)
      expect(await x.button('Edit latest').count()).toBe(1)
      expect(x.writes).toHaveLength(1)
      expect(x.writes[0]!.path).toContain(`/client/guilds/${x.guild}/`)
    } finally { await x.close() }
  })
}
