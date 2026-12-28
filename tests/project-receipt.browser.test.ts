import fs from 'node:fs'
import path from 'node:path'
import { ChannelType } from 'discord-api-types/v10'
import { expect, test } from 'vitest'
import { initHub } from '../src/config.ts'
import { behaviour, startFold, stepsOpen, NEW_PROJECT } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

test.skipIf(!behaviour)('an ambiguous or hidden project is never opened and closing stops a late lookup', async () => {
  const f = await startFold()
  await stepsOpen(f)
  const release = Promise.withResolvers<void>()
  try {
    const p = await f.page('desktop', {}, { windows: true })
    const { demo, hub } = f
    await rewriteState(p, s => ({ ...s, features: ['project-registration'] }))
    const machines = (await hub.sessions.machines()).map(m => ({ ...m, features: ['projects'], registration_id: 'first' }))
    await p.route('**/client/overview', r => r.fulfill({ json: { machines, sessions: [] } }))
    let reads = 0
    let writes = 0
    const project = (channel_id: string) => ({ channel_id, name: 'notes', directory: '/projects/notes' })
    await p.route('**/client/machines/workstation/projects*', async r => {
      if (r.request().method() === 'POST') {
        writes++
        return r.fulfill({ status: 504, json: {} })
      }
      const n = ++reads
      if (n === 4) await release.promise
      const projects = n === 1 ? [] : n === 2 ? [project(demo.kimaki.id), project(demo.website.id)]
        : n === 3 ? [project('140000000000000099')] : [project(demo.website.id)]
      return r.fulfill({ json: { registration_id: 'first', root: n > 4 ? null : { path: '/projects/', how: 'chosen' }, projects, candidates: [] } })
    })
    const here = `#/c/${demo.kimaki.id}`
    await f.go(p, here)
    await p.getByRole('button', { name: 'New project on workstation' }).click()
    const form = p.getByRole('dialog', { name: 'New project' })
    await form.getByLabel('Project name').fill('Notes')
    await expect.poll(() => form.locator('.new-project-folder').textContent()).toBe('/projects/notes')
    await form.getByRole('button', { name: 'Create project' }).click()
    const again = form.getByRole('button', { name: 'Check again' })
    await again.click()
    await expect.poll(() => reads).toBe(3)
    await again.click()
    await expect.poll(() => reads).toBe(4)
    await form.getByRole('button', { name: 'Cancel' }).click()
    await form.waitFor({ state: 'detached' })
    const done = p.waitForResponse('**/client/machines/workstation/projects*')
    release.resolve()
    await (await done).finished()
    expect(writes).toBe(1)
    expect(new URL(p.url()).hash).toBe(here)
    expect(await form.count()).toBe(0)
    // Without a preview, even a matching name cannot identify the folder.
    await p.getByRole('button', { name: 'New project on workstation' }).click()
    await expect.poll(() => reads).toBe(5)
    await form.getByLabel('Project name').fill('Notes')
    await form.getByRole('button', { name: 'Create project' }).click()
    await form.getByRole('alert').filter({ hasText: /no folder preview/ }).waitFor()
    expect(await form.locator('button[type=submit]').count()).toBe(0)
    await form.getByLabel('Project name').press('Enter')
    expect([reads, writes]).toEqual([5, 2])
    expect(new URL(p.url()).hash).toBe(here)
  } finally { release.resolve(); await f.stop() }
}, 40_000)

// The machine made the folder and channel and the hub answered. Only the
// answer to the app is lost. A retry should check the result without writing.
for (const phone of [false, true]) {
  test.skipIf(!behaviour)(`lost project reply on ${phone ? 'phone' : 'desktop'}: check the exact folder before offering Open`, async () => {
    const f = await startFold()
    await stepsOpen(f)
    try {
      const { hub, demo } = f
      const machine = 'workstation'
      const root = path.join(hub.options.paths.root, 'Projects')
      const slug = 'my-notes'
      const directory = path.join(root, slug)
      const home = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: hub.options.config.guildId, name: 'general', type: 0 } })
      initHub(hub.options.paths, { generalAgent: { channelId: home.id, machine } })
      await hub.reload()
      const call = (url: string, body: unknown) => fetch(hub.localUrl + url, {
        method: url === '/hub/hello' ? 'POST' : 'PUT',
        headers: { authorization: `Bot ${demo.credential}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect((await call('/hub/hello', { features: ['projects'] })).status).toBe(200)
      let created = ''
      let writes = 0
      let reads = 0
      let listed = !phone
      demo.bot.on('raw', async packet => {
        if (packet.t !== 'PROJECTS') return
        const { op, request } = packet.d
        const answer = (status: number, body: unknown) => call(`/hub/projects/answers/${request}`, { status, body })
        if (op === 'list') {
          reads++
          const projects = [{ name: slug, directory: path.join(root, 'other', slug), channel_id: demo.website.id }]
          if (created && listed) projects.push({ name: slug, directory, channel_id: created })
          return void await answer(200, { root: { path: root, how: 'chosen' }, projects, candidates: [] })
        }
        writes++
        if (op !== 'create' || packet.d.slug !== slug) return void await answer(400, {})
        if (fs.existsSync(directory)) return void await answer(409, {})
        fs.mkdirSync(directory, { recursive: true })
        const channel = await demo.kimaki.guild.channels.create({ name: slug, type: ChannelType.GuildText, parent: demo.kimaki.parentId })
        created = channel.id
        await answer(200, { channel_id: created, directory })
      })
      const p = await f.page(phone ? 'phone' : 'desktop', {}, phone ? { ios: true } : { windows: true })
      const replies: number[] = []
      await p.route('**/client/machines/workstation/projects', async r => {
        if (r.request().method() === 'GET') return r.fallback()
        const response = await r.fetch()
        replies.push(response.status())
        if (replies.length === 1) return r.abort('failed')
        return r.fulfill({ response })
      })
      const here = `#/c/${home.id}`
      await f.go(p, here)
      const box = p.locator('.composer textarea')
      await box.fill('Unsent in Home')
      await p.locator(NEW_PROJECT).click()
      const form = p.getByRole('dialog', { name: 'New project' })
      const field = form.getByLabel('Project name')
      await field.fill('My Notes!')
      await expect.poll(() => form.locator('.new-project-folder').textContent()).toBe(directory)
      await form.getByRole('button', { name: 'Create project' }).click()
      await expect.poll(() => replies).toEqual([200])
      const submit = form.locator('button[type=submit]')
      await expect.poll(() => submit.isEnabled()).toBe(true)
      expect(await field.inputValue()).toBe('My Notes!')
      expect(new URL(p.url()).hash).toBe(here)
      if (phone) {
        expect(await submit.innerText()).toBe('Check again')
        listed = true
        await submit.click()
      }
      await expect.poll(() => submit.innerText(), { timeout: 3000 }).toBe('Open project')
      expect(new URL(p.url()).hash).toBe(here)
      await submit.click()
      await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${created}`)
      await p.getByText('Welcome to #my-notes!').waitFor()
      expect(await box.inputValue()).toBe('')
      await p.evaluate(hash => { location.hash = hash }, here)
      await expect.poll(() => box.inputValue()).toBe('Unsent in Home')
      expect(replies).toEqual([200])
      expect(writes).toBe(1)
      expect(reads).toBe(phone ? 3 : 2)
      expect(fs.readdirSync(root)).toEqual([slug])
      expect(await hub.twin.prisma.channel.count({ where: { name: slug } })).toBe(1)
    } finally { await f.stop() }
  }, 50_000)
}
