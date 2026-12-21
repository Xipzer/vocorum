import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const [exit, outcome] of [['Back', 'refused'], ['Escape', 'accepted'], ['Escape', 'wrong receipt'], ['switch', 'refused'], ['switch', 'accepted']] as const) {
  test.skipIf(!behaviour)(`thread role pending on ${exit}: ${outcome}`, async () => {
    const switching = exit === 'switch'
    const retry = outcome !== 'accepted'
    const submitted = exit === 'Escape' && !retry ? 'Triage   notes' : 'Triage notes'
    const thread = await f.demo.kimaki.threads.create({ name: `Notes ${exit} ${outcome}` })
    const p = await f.page('desktop', { theme: switching ? 'dark' : 'vocorum' })
    const other = snowflake()
    const endpoint = `**/client/channels/${thread.id}`
    const held = Promise.withResolvers<void>()
    const writes: unknown[] = []
    let second = false
    let saved = 'Initial role'
    let row: object = {}
    const layer = p.getByRole('dialog', { name: 'Channel settings' })
    const role = layer.getByRole('textbox', { name: 'Role', exact: true })
    const save = layer.getByRole('button', { name: 'Save', exact: true })
    const open = async () => {
      await p.locator('.chat-header button[aria-label="More"]').click()
      await p.locator('.sheet-item', { hasText: 'Edit Thread' }).click()
      await role.waitFor()
    }
    const changeViewer = async (next: boolean) => {
      second = next
      f.hub.events.send('ACCESS_CHANGED', { guild_id: thread.guildId })
      await expect.poll(() => p.locator('.user-panel-me .user-panel-line').textContent()).toContain(next ? 'Second' : 'First')
      await p.evaluate(id => { location.hash = `#/c/${id}` }, thread.id)
      await p.locator('.chat-header .chat-title', { hasText: thread.name }).waitFor()
    }
    try {
      await rewriteState(p, s => {
        const person = s.users.find(u => u.id === s.me.id)!
        if (second) s.me.id = other
        Object.assign(person, { id: s.me.id, global_name: second ? 'Second' : 'First' })
        const item = s.threads.find(t => t.id === thread.id)!
        Object.assign(item, { role_line: second ? 'Second role' : saved })
        // The starter can edit the role even without Manage Threads.
        if (exit === 'Escape') Object.assign(item, { owner_id: s.me.id, permissions: '66560' })
        if (!second) row = { ...item }
        return s
      })
      await p.route(endpoint, async r => {
        if (r.request().method() !== 'PATCH') return r.fallback()
        const first = !writes.length
        writes.push({ second, body: r.request().postDataJSON() })
        if (first) await held.promise
        if (first && outcome === 'refused') return r.fulfill({ status: 403, json: { error: 'First edit refused' } })
        if (first && outcome === 'wrong receipt') return r.fulfill({ json: row })
        saved = 'Triage notes'
        return r.fulfill({ json: { ...row, role_line: saved } })
      })
      await f.go(p, `#/c/${thread.id}`)
      await open()
      expect(await role.inputValue()).toBe(saved)
      if (exit === 'Escape') expect(await layer.getByRole('textbox', { name: 'Thread name' }).isDisabled()).toBe(true)
      await role.fill(submitted)
      await role.press('Enter')
      await expect.poll(() => writes.length).toBe(1)
      if (exit === 'Back') await p.evaluate(() => history.back())
      else await p.keyboard.press('Escape')
      await layer.waitFor({ state: 'detached' })
      if (switching) {
        await changeViewer(true)
        await open()
        expect(await role.inputValue()).toBe('Second role')
        await role.fill('Second draft')
      } else if (!retry) {
        f.hub.events.send('THREAD_UPDATE', { ...row, name: 'Newer title' })
        await p.locator('.chat-header .chat-title', { hasText: 'Newer title' }).waitFor()
      }
      const reply = p.waitForResponse(endpoint)
      held.resolve()
      const response = await reply
      expect(response.status()).toBe(outcome === 'refused' ? 403 : 200)
      await response.finished()
      await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      if (switching) {
        expect(await role.inputValue()).toBe('Second draft')
        expect(await layer.getByRole('alert').count()).toBe(0)
        await role.fill('Second role')
        expect(await save.count()).toBe(0)
        await changeViewer(false)
        await layer.waitFor({ state: 'detached' })
      }
      expect(await layer.count()).toBe(0)
      await open()
      expect(await role.inputValue()).toBe('Triage notes')
      expect(await save.count()).toBe(retry ? 1 : 0)
      if (retry) {
        await p.keyboard.press('Escape')
        await layer.waitFor({ state: 'detached' })
        await open()
        expect(await role.inputValue()).toBe('Triage notes')
        expect(writes).toHaveLength(1)
        const retried = p.waitForResponse(endpoint)
        await save.click()
        expect((await retried).status()).toBe(200)
        await expect.poll(() => p.locator(`.sidebar [data-nav="${thread.id}"] .channel-role`).first().textContent()).toBe('Triage notes')
        await p.keyboard.press('Escape')
        await layer.waitFor({ state: 'detached' })
        await open()
        expect(await role.inputValue()).toBe(saved)
        expect(await save.count()).toBe(0)
      } else if (!switching) {
        expect(await layer.getByRole('textbox', { name: 'Thread name' }).inputValue()).toBe('Newer title')
      }
      expect(writes).toEqual(Array(retry ? 2 : 1).fill({ second: false, body: { role_line: submitted } }))
    } finally {
      held.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  })
}

// Read the live header as well as the editor: a recoverable local draft can
// legitimately differ from the role confirmed by another window.
for (const scenario of ['manager', 'clear', 'conflict', 'starter regrant', 'replace viewer', 'reopen pending'] as const) {
  test.skipIf(!behaviour)(`thread role boundary: ${scenario}`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Role ${scenario}` })
    const starter = scenario === 'starter regrant'
    const p = await f.page('desktop', { theme: starter || scenario === 'conflict' ? 'dark' : 'vocorum' })
    const other = snowflake()
    const endpoint = `**/client/channels/${thread.id}`
    const writes: unknown[] = []
    const held = Promise.withResolvers<void>()
    const stateGate = Promise.withResolvers<'resume' | 'abort'>()
    let access: 'initial' | 'lost' | 'back' | 'replacement' = 'initial'
    let first: object | undefined
    const layer = p.getByRole('dialog', { name: 'Channel settings' })
    const role = layer.getByRole('textbox', { name: 'Role', exact: true })
    const name = layer.getByRole('textbox', { name: 'Thread name' })
    const save = layer.getByRole('button', { name: 'Save', exact: true })
    const live = p.locator('.chat-header .sub-role')
    const open = async () => {
      await p.locator('.chat-header button[aria-label="More"]').click()
      await p.locator('.sheet-item', { hasText: 'Edit Thread' }).click()
      await role.waitFor()
    }
    const close = async () => {
      await p.keyboard.press('Escape')
      await layer.waitFor({ state: 'detached' })
    }
    const settle = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const refresh = () => f.hub.events.send('ACCESS_CHANGED', { guild_id: thread.guildId })
    const input = scenario === 'clear' ? '   ' : scenario === 'manager' ? '  Morning   shift  ' : 'Earlier edit'
    const result = scenario === 'clear' ? null : scenario === 'manager' ? 'Morning shift' : 'Earlier edit'
    try {
      await rewriteState(p, s => {
        const item = s.threads.find(t => t.id === thread.id)!
        if (access === 'replacement') {
          s.users.push({ ...s.users.find(u => u.id === s.me.id)!, id: other, global_name: 'Second reviewer' })
          s.me.id = other
        }
        Object.assign(item, {
          permissions: starter ? '66560' : '17179935744',
          owner_id: starter && access !== 'lost' ? s.me.id : thread.ownerId,
          name: access === 'initial' ? thread.name : `Title ${access}`,
          role_line: access === 'replacement' ? 'Replacement role' : 'Original role',
        })
        first ??= { ...item }
        return s
      })
      await p.route(endpoint, async route => {
        if (route.request().method() !== 'PATCH') return route.fallback()
        const body = route.request().postDataJSON()
        writes.push({ access, body })
        if (writes.length === 1) await held.promise
        await route.fulfill({ json: { ...first, role_line: body.role_line === 'Morning   shift' ? 'Morning shift' : body.role_line } })
      })
      await f.go(p, `#/c/${thread.id}`)
      await open()
      expect(await name.isDisabled()).toBe(starter)
      expect(await role.isEnabled()).toBe(true)
      expect(await role.inputValue()).toBe('Original role')
      await role.fill(input)
      await role.press('Enter')
      await expect.poll(() => writes.length).toBe(1)
      if (starter) {
        await role.fill('Queued before loss')
        await role.press('Enter')
        await p.route('**/client/state', async r => (await stateGate.promise) === 'resume' ? r.fallback() : r.abort(), { times: 1 })
        access = 'lost'
        const requested = p.waitForRequest('**/client/state')
        refresh()
        await requested
        expect(await role.isDisabled()).toBe(true)
        stateGate.resolve('resume')
        await expect.poll(() => name.inputValue()).toBe('Title lost')
        expect(await role.isDisabled()).toBe(true)
        access = 'back'
        refresh()
        await expect.poll(() => name.inputValue()).toBe('Title back')
        await expect.poll(() => role.isEnabled()).toBe(true)
        expect(await name.isDisabled()).toBe(true)
      } else if (scenario === 'replace viewer') {
        await role.fill('Private unsent draft')
        access = 'replacement'
        refresh()
        await layer.waitFor({ state: 'detached' })
        await p.evaluate(id => { location.hash = `#/c/${id}` }, thread.id)
        await expect.poll(() => live.textContent()).toBe('Replacement role')
        await open()
        expect(await role.inputValue()).toBe('Replacement role')
      } else if (scenario === 'reopen pending') {
        await close()
        await open()
        expect(await role.inputValue()).toBe(input)
        await role.press('Enter')
      } else {
        await role.press('Enter')
        f.hub.events.send('THREAD_UPDATE', { ...first, name: 'Independent title',
          role_line: scenario === 'conflict' ? 'Newer edit' : 'Original role' })
        await expect.poll(() => name.inputValue()).toBe('Independent title')
        if (scenario === 'conflict') await expect.poll(() => live.textContent()).toBe('Newer edit')
      }
      const reply = p.waitForResponse(endpoint)
      held.resolve()
      await (await reply).finished()
      await settle()
      const conflict = scenario === 'conflict' || starter
      const current = starter ? 'Original role' : scenario === 'conflict' ? 'Newer edit' : scenario === 'replace viewer' ? 'Replacement role' : result
      const title = starter ? 'Title back' : scenario === 'replace viewer' ? 'Title replacement' : scenario === 'reopen pending' ? thread.name : 'Independent title'
      const draft = conflict ? starter ? 'Queued before loss' : input : current ?? ''
      if (conflict) await layer.getByRole('alert').waitFor()
      else expect(await layer.getByRole('alert').count()).toBe(0)
      if (current === null) await live.waitFor({ state: 'detached' })
      else await expect.poll(() => live.textContent()).toBe(current)
      expect(await name.inputValue()).toBe(title)
      expect(await role.inputValue()).toBe(draft)
      await close()
      await open()
      expect(await name.inputValue()).toBe(title)
      expect(await role.inputValue()).toBe(draft)
      expect(await save.count()).toBe(conflict ? 1 : 0)
      expect(writes).toEqual([{ access: 'initial', body: { role_line: input.trim() || null } }])
    } finally {
      stateGate.resolve('abort')
      held.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  })
}
