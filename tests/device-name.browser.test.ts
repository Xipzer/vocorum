import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

const cases = [
  'account to list', 'list to account', 'cancel', 'sibling', 'continue typing', 'reopen explicit',
  'refused', 'wrong row', 'wrong name', 'wrong current', 'duplicate', 'list mismatch',
  'wrong row after matching state', 'stale refresh', 'newer snapshot wins', 'older snapshot loses',
  'phone queued', 'phone refused', 'phone closed', 'replace during Back',
] as const

for (const step of cases) test.skipIf(!behaviour)(`device rename: ${step}`, async () => {
  const phone = step.startsWith('phone') || step === 'replace during Back'
  const p = await f.page(phone ? 'phone' : 'desktop', { theme: phone ? 'dark' : 'vocorum' }, { ios: phone })
  const layer = p.locator('.settings-layer')
  const field = p.getByRole('textbox', { name: 'Device name', exact: true })
  const row = layer.locator('.settings-field', { has: field })
  const save = row.getByRole('button', { name: 'Save' })
  const alert = row.getByRole('alert')
  const profile = layer.locator('.settings-profile-name'), told = p.locator('.user-panel-me small')
  const account = layer.locator('.settings-nav-item', { hasText: /^My Account$/ })
  const devices = layer.locator('.settings-nav-item', { hasText: /^Devices$/ })
  const list = layer.locator('.settings-phone-row', { hasText: /^My Account$/ })
  const rows = layer.locator('.settings-list-row')
  const rename = (index = 0) => rows.nth(index).getByRole('button', { name: 'Rename' }).click()
  const cancel = () => layer.locator('.settings-list-edit').getByRole('button', { name: 'Cancel' }).click()
  const frames = () => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  const settled = () => p.waitForFunction(() => document.querySelector('.settings-layer')?.getAnimations({ subtree: true }).length === 0)
  const reopen = async () => {
    await p.keyboard.press('Escape')
    await layer.waitFor({ state: 'detached' })
    await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
    await field.waitFor()
    await frames()
  }
  const first = Promise.withResolvers<void>(), read = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<void>()
  const names = { desk: 'Desk', phone: 'Phone' }
  type Id = keyof typeof names
  let active: Id = 'desk', holdRead = false, snapshot: string | undefined
  const item = (id: Id) => ({ id, current: id === active, name: names[id], online: true, push: false, created_at: 100, last_seen_at: 100 })
  const writes: unknown[] = []
  const patch = (name: string, id: Id = 'desk') => [`/client/devices/${id}`, { name }]
  const release = async () => {
    const reply = p.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith('/client/devices/desk'))
    first.resolve()
    await (await reply).finished()
    await frames()
  }
  const refresh = async () => {
    const response = p.waitForResponse('**/client/state')
    f.hub.events.send('GUILD_CREATE', { id: f.demo.website.guildId })
    await (await response).finished()
    await frames()
  }
  const start = async () => {
    await field.fill('First')
    await field.press('Enter')
    await expect.poll(() => writes).toEqual([patch('First')])
  }
  const done = async (name: string) => {
    await (phone ? expect.poll(() => field.inputValue()).toBe(name) : told.filter({ hasText: name }).waitFor())
    // The app can say the name already, from a read before this save: Save goes when the save is confirmed.
    await expect.poll(() => save.count()).toBe(0)
    await frames()
    expect(await field.inputValue()).toBe(name)
    expect(await alert.count()).toBe(0)
    // Save shows that it is under way, and goes with the hub's answer.
    await save.waitFor({ state: 'detached' })
  }
  try {
    await rewriteState(p, s => {
      const name = snapshot ?? names[active]
      snapshot = undefined
      return { ...s, device: { id: active, name } }
    })
    await p.route('**/client/state', async r => {
      if (holdRead) {
        holdRead = false
        const before = names[active]
        reading.resolve()
        await read.promise
        snapshot = before
      }
      await r.fallback()
    })
    await p.route('**/client/devices', r => r.fulfill({ json: { devices: [item('desk'), item('phone')] } }))
    await p.route('**/client/devices/*', async r => {
      const req = r.request(), path = new URL(req.url()).pathname
      if (req.method() !== 'PATCH') return r.abort()
      const id = path.split('/').pop() as Id
      const body = req.postDataJSON()
      const initial = writes.push([path, body]) === 1
      const refused = initial && ['refused', 'phone refused', 'phone closed', 'cancel'].includes(step)
      // Apply writes in arrival order. Delay only the first response.
      if (!refused && (!initial || !['wrong row', 'wrong name', 'wrong current', 'duplicate', 'list mismatch', 'stale refresh'].includes(step))) names[id] = body.name
      const target = { ...item(id), name: body.name }
      let result = [target, item(id === 'desk' ? 'phone' : 'desk')]
      if (initial) {
        if (step === 'wrong row' || step === 'wrong row after matching state' || step === 'list mismatch') result = [{ ...item('phone'), name: body.name }]
        if (step === 'wrong name') target.name = 'Other'
        if (step === 'wrong current') target.current = false
        if (step === 'duplicate') result.push(target)
        await first.promise
      }
      if (refused) return r.fulfill({ status: 403, json: { error: 'First refused' } })
      await r.fulfill({ json: { devices: result } })
    })
    if (phone) await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (phone) {
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel-me').tap()
      await p.locator('.profile-dock button').tap()
      await list.waitFor()
      await settled()
      await list.tap()
      await field.waitFor()
      await settled()
      await start()
      if (step !== 'phone closed') await field.fill('Queued')
      await layer.locator('.settings-push.page .settings-phone-head').getByRole('button', { name: 'Back' }).tap()
      if (step === 'replace during Back') {
        const count = await p.evaluate(() => {
          const moves = document.querySelector('.settings-push.page.off')?.getAnimations() ?? []
          for (const a of moves) a.pause()
          return moves.length
        })
        expect(count).toBeGreaterThan(0)
        active = 'phone'
        await refresh()
        await layer.waitFor({ state: 'detached' })
        await release()
        expect(await p.locator('.user-panel-me small').innerText()).toBe('Phone')
        expect(writes).toEqual([patch('First')])
        return
      }
      await layer.locator('.settings-push.page').waitFor({ state: 'detached' })
      if (step === 'phone closed') await release()
      await list.tap()
      await field.waitFor()
      await settled()
      if (step === 'phone closed') {
        expect(await field.inputValue()).toBe('First')
        expect(writes).toEqual([patch('First')])
        await save.tap()
        await done('First')
        expect(writes).toEqual([patch('First'), patch('First')])
        return
      }
      expect(await field.inputValue()).toBe('Queued')
      await field.fill('Newest')
      await profile.tap()
      await frames()
      expect(writes).toEqual([patch('First')])
      await release()
      await done('Newest')
      expect(writes).toEqual([patch('First'), patch('Newest')])
      return
    }
    await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
    await field.waitFor()
    if (['list to account', 'sibling', 'continue typing', 'reopen explicit', 'list mismatch'].includes(step)) {
      await devices.click()
      await rename()
    }
    if (step === 'older snapshot loses') {
      holdRead = true
      f.hub.events.send('GUILD_CREATE', { id: f.demo.website.guildId })
      await reading.promise
    }
    await start()
    if (step === 'sibling') {
      await rename(1)
      await field.fill('Other device')
      await save.click()
      await rows.nth(1).filter({ hasText: 'Other device' }).waitFor()
      expect(writes).toEqual([patch('First'), patch('Other device', 'phone')])
      await release()
      await rows.first().filter({ hasText: 'First' }).waitFor()
      expect(await rows.nth(1).innerText()).toContain('Other device')
      return
    }
    if (step === 'continue typing' || step === 'reopen explicit') {
      if (step === 'reopen explicit') { await cancel(); await rename() }
      await field.fill('Second')
      await field.evaluate(el => (el as HTMLInputElement).setSelectionRange(1, 4))
      await release()
      await expect.poll(() => p.locator('.user-panel-me small').innerText()).toBe('First')
      await frames()
      expect(await field.inputValue()).toBe('Second')
      expect(await field.evaluate(el => [el === document.activeElement, (el as HTMLInputElement).selectionStart, (el as HTMLInputElement).selectionEnd])).toEqual([true, 1, 4])
      await cancel()
      await rows.first().filter({ hasText: 'First' }).waitFor()
      expect(writes).toEqual([patch('First')])
      return
    }
    if (step === 'account to list' || step === 'list to account') {
      if (step === 'account to list') {
        await field.fill('Queued')
        await devices.click()
        await rename()
      } else await account.click()
      await field.fill('Newest')
      await save.click()
      await frames()
      expect(writes).toEqual([patch('First')])
      await release()
      if (step === 'account to list') {
        await rows.first().filter({ hasText: 'Newest' }).waitFor()
        await account.click()
      }
      await done('Newest')
      expect(writes).toEqual([patch('First'), patch('Newest')])
      return
    }
    if (step === 'wrong row after matching state') {
      await refresh()
      await told.filter({ hasText: 'First' }).waitFor()
    }
    if (step === 'newer snapshot wins') holdRead = true
    await release()
    if (step === 'older snapshot loses' || step === 'newer snapshot wins') {
      if (step === 'older snapshot loses') await done('First')
      else {
        await reading.promise
        names.desk = 'Remote'
        await refresh()
        await told.filter({ hasText: 'Remote' }).waitFor()
      }
      const delayed = p.waitForResponse('**/client/state')
      read.resolve()
      await (await delayed).finished()
      await frames()
      if (step === 'older snapshot loses') {
        await done('First')
        expect(writes).toEqual([patch('First')])
        return
      }
      expect(await told.innerText()).toBe('Remote')
    }
    await alert.waitFor()
    expect(await field.inputValue()).toBe('First')
    expect(await save.count()).toBe(1)
    if (step === 'list mismatch') {
      await cancel()
      await rename()
      expect(await field.inputValue()).toBe('Desk')
      expect(writes).toEqual([patch('First')])
      return
    }
    if (step === 'cancel') {
      await devices.click()
      await rename()
      await field.fill('Discard')
      await cancel()
      await account.click()
    } else await reopen()
    expect(await field.inputValue()).toBe('First')
    expect(writes).toEqual([patch('First')])
    await save.click()
    await expect.poll(() => writes).toEqual([patch('First'), patch('First')])
    await done('First')
  } finally {
    first.resolve()
    read.resolve()
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
}, 30_000)
