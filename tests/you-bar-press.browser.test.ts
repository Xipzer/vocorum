// Discord's You Bar on a phone (its FAQ, 4 Jun 2026): "Long-press your avatar to jump straight into
// Settings"; a long press elsewhere on the bar is the status menu (nav-batch4). NAV0200.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, shots, stage, startFold, type Fold, engine, watchSockets } from './fold-kit.ts'
import { wholeState } from './helpers.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('voice presence leaves with membership only in its own server', async () => {
  const p = await f.page('desktop')
  const guild_id = f.demo.website.guildId
  const user = { id: '71001', username: 'Listener' }
  const channel = { id: '71002', guild_id, name: 'Listening room', type: 2, permissions: '8' }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.user-panel-me .system-light.green').waitFor()
    f.hub.events.send('CHANNEL_CREATE', channel)
    f.hub.events.send('GUILD_MEMBER_ADD', { guild_id, user, roles: [] })
    f.hub.events.send('VOICE_STATE_UPDATE', { channel_id: channel.id, user_id: user.id, self_mute: true })
    const person = p.locator('.voice-person', { hasText: user.username })
    await person.getByRole('img', { name: 'Muted' }).waitFor()
    f.hub.events.send('GUILD_MEMBER_REMOVE', { guild_id: 'other', user })
    f.hub.events.send('USER_UPDATE', { ...user, username: 'Listener two' })
    await person.getByText('Listener two').waitFor()
    f.hub.events.send('GUILD_MEMBER_REMOVE', { guild_id, user })
    await person.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('tablet settings keep the wide Keybinds selection across a narrow split view', async () => {
  const wide = { width: 834, height: 1194 }
  const p = await f.page(wide, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.user-panel-me').tap()
    // An iPad's own profile is a form card: Settings at its foot.
    await p.locator('.profile-dock button').tap()
    const keys = p.locator('.settings-nav-item', { hasText: 'Keybinds' })
    await keys.tap()
    await p.setViewportSize({ width: 704, height: 834 })
    await p.locator('.settings-phone-row', { hasText: 'My Account' }).first().waitFor()
    expect(await p.locator('.settings-content').getByText('Keyboard shortcuts', { exact: true }).count()).toBe(0)
    await p.setViewportSize(wide)
    await expect.poll(() => keys.getAttribute('aria-current')).toBe('page')
  } finally { await p.context().close() }
})

for (const theme of ['vocorum', 'dark']) {
  // The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
  test.skipIf(!ready || engine !== 'chromium')(`a held status picker follows a later choice, ${theme}`, async () => {
    const p = await f.page('phone', { theme }, { ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      const trigger = p.locator('.user-panel-me')
      const name = (await trigger.locator('.user-panel-name').boundingBox())!
      const cdp = await p.context().newCDPSession(p)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: name.x + 20, y: name.y + name.height / 2 }] })
      await p.waitForTimeout(700)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      const idle = p.getByRole('menuitemradio', { name: 'Idle' })
      await idle.waitFor()
      f.hub.events.send('USER_SETTINGS_UPDATE', { status: 'idle', custom_status: null })
      await expect.poll(() => trigger.locator('small').textContent()).toBe('Idle')
      if (stage) await p.screenshot({ path: `${shots}/${stage}-picker-${theme}.png`, animations: 'disabled' })
      expect(await idle.getAttribute('aria-checked')).toBe('true')
      await p.keyboard.press('Escape')
      await idle.waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  })

  test.skipIf(!ready)(`tablet device draft keeps focus through rotation and remote rename, ${theme}`, async () => {
    const p = await f.page({ width: 834, height: 1194 }, { theme }, { touch: true, ios: true })
    let name = 'First device'
    try {
      await p.route('**/client/state', async r => {
        const response = await wholeState(r)
        const state = await response.json()
        state.device.name = name
        await r.fulfill({ response, json: state })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.user-panel-me').tap()
      // An iPad's own profile is a form card: Settings at its foot.
      await p.locator('.profile-dock button').tap()
      const field = p.getByRole('textbox', { name: 'Device name' })
      await field.fill('Pending rename')
      await field.evaluate(el => (el as HTMLInputElement).setSelectionRange(2, 7))
      name = 'Remote name'
      const told = p.waitForResponse('**/client/state')
      f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
      await (await told).finished()
      for (const [width, height] of [[1194, 834], [834, 1194]] as const) {
        await p.setViewportSize({ width, height })
        await expect.poll(() => p.evaluate(() => innerWidth)).toBe(width)
        expect(await field.inputValue()).toBe('Pending rename')
        expect(await field.evaluate(el => [document.activeElement === el, (el as HTMLInputElement).selectionStart, (el as HTMLInputElement).selectionEnd])).toEqual([true, 2, 7])
        if (stage) await p.screenshot({ path: `${shots}/${stage}-device-${width}-${theme}.png`, animations: 'disabled' })
      }
    } finally { await p.context().close() }
  })
}

for (const theme of ['vocorum', 'dark']) for (const mode of ['desktop', 'tablet'] as const) {
  test.skipIf(!ready)(`interrupted custom status keeps newer typing and duration, ${mode} ${theme}`, async () => {
    const tablet = mode === 'tablet'
    const p = await f.page(tablet ? { width: 834, height: 1194 } : 'desktop', { theme }, { touch: tablet, ios: tablet })
    const wait = Promise.withResolvers<void>()
    const writes: string[] = []
    try {
      await p.route('**/client/me', async r => {
        if (r.request().method() !== 'PATCH') return r.continue()
        const custom = r.request().postDataJSON().custom_status
        writes.push(custom.text)
        await wait.promise
        await r.fulfill({ json: { user_status: { status: 'online', custom_status: custom } } })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const trigger = p.locator('.user-panel-me')
      await trigger.click()
      // A computer's card opens its status list from a row; an iPad's own profile (a form card) has the
      // custom status at once.
      if (tablet) await p.locator('.self-sheet .profile-bubble').click()
      else {
        await p.getByRole('button', { name: /^Status:/ }).click()
        await p.getByRole('menuitem', { name: 'Set Custom Status' }).click()
      }
      const modal = p.getByRole('dialog', { name: 'Set Custom Status' })
      const text = modal.getByRole('textbox')
      await text.fill('First status')
      await text.press('Enter')
      await expect.poll(() => writes.length).toBe(1)
      await text.press('Enter')
      await text.fill('Unsaved status')
      await modal.getByRole('combobox').selectOption({ label: '30 minutes' })
      await text.focus()
      await text.evaluate(el => (el as HTMLInputElement).setSelectionRange(2, 5))
      if (tablet) await p.setViewportSize({ width: 1194, height: 834 })
      f.hub.events.send('USER_SETTINGS_UPDATE', { status: 'idle', custom_status: null })
      await expect.poll(() => trigger.locator('small').textContent()).toBe('Idle')
      const response = p.waitForResponse('**/client/me')
      wait.resolve()
      await (await response).finished()
      await p.waitForTimeout(200) // beyond the dialog exit animation
      if (stage) await p.screenshot({ path: `${shots}/${stage}-status-${mode}-${theme}.png`, animations: 'disabled' })
      expect.soft(writes).toEqual(['First status'])
      expect.soft(await trigger.locator('small').textContent()).toBe('Idle')
      expect(await modal.count()).toBe(1)
      expect(await text.inputValue()).toBe('Unsaved status')
      expect(await text.evaluate(el => [document.activeElement === el, (el as HTMLInputElement).selectionStart, (el as HTMLInputElement).selectionEnd])).toEqual([true, 2, 5])
      expect(await modal.locator('option:checked').innerText()).toBe('30 minutes')
      await text.press('Escape')
      await modal.waitFor({ state: 'detached' })
      expect(writes.length).toBe(1)
    } finally { wait.resolve(); await p.context().close() }
  })
}

test.skipIf(!ready)('reconnect and server switch keep the current device and status', async () => {
  await f.hub.store.addGuild('Garden')
  await f.hub.reload()
  for (const theme of ['vocorum', 'dark']) {
    const p = await f.page('desktop', { theme })
    try {
      let restored = false
      const socket = Promise.withResolvers<() => Promise<void>>()
      let hellos = 0
      watchSockets(p, { received: frame => { if (JSON.parse(frame).t === 'HELLO') hellos++ } })
      await p.routeWebSocket('**/client/events', ws => {
        ws.connectToServer()
        socket.resolve(() => ws.close())
      })
      await p.route('**/client/state', async route => {
        const response = await wholeState(route)
        const state = await response.json()
        state.device.name = restored ? 'Studio' : 'Desk'
        await route.fulfill({ response, json: state })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const line = p.locator('.user-panel-me small')
      await expect.poll(() => line.innerText()).toBe('Desk')
      restored = true
      await (await socket.promise)()
      // Back on a new socket (the hub has greeted it) before the status is sent: the first socket's own
      // state read can already say Studio (it may land after the flag), and an event sent between the
      // two sockets is lost.
      await expect.poll(() => hellos).toBe(2)
      await expect.poll(() => line.innerText()).toBe('Studio')
      await p.getByRole('navigation', { name: 'Servers' }).getByRole('button', { name: /Garden/ }).click()
      await p.locator('.chat-title', { hasText: 'general' }).waitFor()
      expect(await line.innerText()).toBe('Studio')
      f.hub.events.send('USER_SETTINGS_UPDATE', { status: 'idle', custom_status: null })
      await expect.poll(() => line.innerText()).toBe('Idle')
      if (stage) await p.screenshot({ path: `${shots}/${stage}-reconnect-${theme}.png`, animations: 'disabled' })
    } finally { await p.context().close() }
  }
})

for (const phone of [true, false]) for (const theme of ['vocorum', 'dark']) {
  const mode = phone ? 'phone' : 'desktop'
  test.skipIf(!ready)(`profile survives a long device rename and a slow avatar, ${mode} ${theme}`, async () => {
    const p = await f.page(phone ? 'phone' : 'desktop', { theme }, { ios: phone, windows: !phone })
    const image = Promise.withResolvers<void>()
    let device = 'Desk'
    const name = 'Avalon'.repeat(5)
    const capture = async (step: string) => {
      if (stage) await p.screenshot({ path: `${shots}/${stage}-${mode}-${theme}-${step}.png`, animations: 'disabled' })
    }
    try {
      await p.route('**/client/state', async r => {
        const response = await wholeState(r)
        const state = await response.json()
        state.device.name = device
        for (const user of state.users ?? []) if (user.id === f.owner) Object.assign(user, { global_name: name, avatar: 'slow' })
        await r.fulfill({ response, json: state })
      })
      await p.route(`**/client/avatars/${f.owner}*`, async r => {
        await image.promise
        await r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><circle cx="24" cy="24" r="24" fill="teal"/></svg>' })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (phone) await p.getByRole('button', { name: 'Channels' }).first().tap()
      const trigger = p.locator('.user-panel-me')
      await trigger.waitFor()
      device = 'Studio'.repeat(10)
      f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.kimaki.guildId })
      await expect.poll(() => trigger.locator('small').textContent()).toBe(device)
      await capture('waiting')
      // It is slower than anyone would wait for: a colour stands in for it.
      await expect.poll(() => trigger.locator('.member-avatar .avatar.plain').count(), { timeout: 8_000 }).toBe(1)
      await trigger.click()
      const card = p.locator(phone ? '.self-sheet' : '.self-card')
      await card.waitFor()
      expect.soft(await trigger.getAttribute('aria-expanded')).toBe('true')
      expect.soft(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      image.resolve()
      await expect.poll(() => trigger.locator('img.avatar').evaluateAll(images => images.some(i => (i as HTMLImageElement).naturalWidth > 0))).toBe(true)
      f.hub.events.send('USER_SETTINGS_UPDATE', { status: 'dnd', custom_status: null })
      await expect.poll(() => trigger.locator('small').textContent()).toMatch(/Do Not Disturb/i)
      await capture('profile')
      if (phone) {
        await card.locator('.profile-dock button').tap()
        await p.locator('.settings-phone-row', { hasText: /^My Account$/i }).tap()
      } else await p.getByRole('button', { name: 'User settings' }).click()
      const account = p.locator('.settings-profile')
      await account.waitFor()
      await expect.poll(() => account.locator('img').evaluateAll(images => images.some(i => i instanceof HTMLImageElement && i.naturalWidth > 0 && !i.hidden))).toBe(true)
      expect.soft(await account.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await capture('account')
      let attempts = 0
      await p.route('**/client/me/avatar', r => r.fulfill(++attempts === 1 ? { status: 503, json: { error: 'Retry picture' } } : { json: { user: { id: f.owner, global_name: name, avatar: 'updated' } } }))
      const file = { name: 'sample.png', mimeType: 'image/png', buffer: await account.screenshot() }
      // On a phone it is chosen on the page behind his picture.
      if (phone) await account.getByRole('button').tap()
      const picker = p.locator('.settings-layer input[type=file]').first()
      await picker.setInputFiles(file)
      await p.getByText('Retry picture').waitFor()
      await picker.setInputFiles(file)
      await p.getByText('Avatar updated.').waitFor()
      expect(attempts).toBe(2)
      await expect.poll(() => account.locator('img').getAttribute('src')).toContain('v=updated')
      await expect.poll(() => trigger.locator('img').getAttribute('src')).toContain('v=updated')
    } finally { image.resolve(); await p.context().close() }
  })
}

// The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
test.skipIf(!behaviour || engine !== 'chromium')('phone: a long press on his avatar in the user panel opens Settings, not his status or his card', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    const face = (await p.locator('.user-panel-me .member-avatar').boundingBox())!
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: face.x + face.width / 2, y: face.y + face.height / 2 }] })
    await p.waitForTimeout(700)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await p.locator('.settings-layer').waitFor()
    await p.waitForTimeout(300)
    expect(await p.locator('.self-sheet').count()).toBe(0)
    expect(await p.locator('.sheet-layer .sheet', { hasText: 'Do Not Disturb' }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a computer: the hub\'s own, which nobody named, says Online whole in the bar; a name he gave stands there', async () => {
  let device = 'This computer'
  const p = await f.page({ width: 1280, height: 820 }, { theme: 'dark' })
  try {
    await p.route('**/client/state', async (r) => {
      const response = await wholeState(r), state = await response.json()
      state.device.name = device
      await r.fulfill({ response, json: state })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const line = p.locator('.user-panel-name small')
    await expect.poll(() => line.innerText()).toBe('Online')
    expect(await line.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
    if (stage) await p.locator('.user-panel').screenshot({ path: `${shots}/${stage}-own-computer.png` })
    device = 'Studio'
    await p.reload()
    await expect.poll(() => line.innerText()).toBe('Studio')
  } finally { await p.context().close() }
})
