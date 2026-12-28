// Add a device and Invite a person: a code for as many as he says, who came in by it, and its end.
import type { IncomingMessage } from 'node:http'
import { expect, test } from 'vitest'
import { behaviour, engine, ready, shots, startFold } from './fold-kit.ts'

const LINK = (code: string) => `http://hub.example.test:47080/?code=${code}&h=hub.example.test&p=47443&fp=${'ab'.repeat(32)}`
for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`a code for three devices and an invite for five (${size})`, async () => {
  const f = await startFold(), phone = size === 'phone'
  try {
    const p = await f.page(size, {}, { ios: phone }), asked: string[] = []
    const codes = new Map<string, any>()
    const made = (kind: string, places: number) => {
      const it = { id: kind, until: Date.now() + (kind === 'device' ? 600_000 : 86_400_000), places, taken: [] as any[], open: true }
      codes.set(kind, it)
      return it
    }
    await p.route('**/client/devices/pair', (r) => {
      const it = made('device', r.request().postDataJSON().places)
      return r.fulfill({ json: { ...it, code: 'ABCDEF', expires_at: it.until, qr: LINK('ABCDEFGHJK'), hub: { name: 'hub.example.test', short: 'desk' }, app_link: null } })
    })
    await p.route('**/client/guilds/*/invites', (r) => {
      if (r.request().method() === 'GET') return r.fulfill({ json: [...codes.values()].filter((c) => c.id !== 'device' && c.open) })
      const it = made('invite', r.request().postDataJSON().places)
      return r.fulfill({ json: { ...it, code: '878WV48HVT', expires_at: it.until, ways: { hub: { name: 'hub.example.test', short: 'desk' }, link: LINK('878WV48HVT') } } })
    })
    await p.route('**/client/codes/*', (r) => {
      const id = r.request().url().split('/').pop()!, it = codes.get(id)
      if (r.request().method() === 'DELETE') { asked.push(`end ${id}`); it.open = false }
      return r.fulfill({ json: it })
    })
    const page = p.locator('.settings-layer')
    const shoot = async (name: string) => { if (shots) await p.screenshot({ path: `${shots}/${name}-${size}.png`, animations: 'disabled' }) }
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const open = async (at: string) => {
      if (phone) {
        await p.getByRole('button', { name: 'Channels' }).first().tap()
        await p.locator('.user-panel-me').tap()
        await p.locator('.profile-dock button').tap()
      } else if (at === 'Members') {
        await p.locator('.side-title').first().click()
        await p.getByRole('menuitem', { name: /Server Settings/ }).click()
      } else {
        await p.getByRole('button', { name: 'Settings', exact: true }).click()
        await p.getByRole('button', { name: 'User settings' }).click()
      }
      await page.locator('.settings-phone-row, .settings-nav-item', { hasText: new RegExp(`^${at}$`) }).first().click()
    }
    // As a new start: Settings is closed.
    const again = async () => { await p.goto('about:blank'); await f.go(p, `#/c/${f.demo.kimaki.id}`) }
    await open('Devices')
    if (phone) await page.getByRole('button', { name: 'Add a device' }).tap()
    await page.getByRole('button', { name: 'Make a code' }).waitFor()
    for (let n = 0; n < 2; n++) await page.getByRole('button', { name: 'One more' }).click()
    await page.getByRole('button', { name: 'Make a code' }).click()
    await page.getByRole('img', { name: 'Pairing QR code' }).waitFor()
    expect(await page.getByText('For 3 devices').count()).toBe(1)
    // It signs in as him: nothing here sends it.
    expect(await page.getByRole('button', { name: /link/i }).count()).toBe(0)
    codes.get('device').taken.push({ id: 'a', name: 'Kitchen iPad' })
    await page.getByText('1 of 3: Kitchen iPad').waitFor()
    await shoot('device')
    await page.getByRole('button', { name: 'End code' }).click()
    await page.getByText('Kitchen iPad was added.').waitFor()
    expect(asked).toEqual(['end device'])

    await again()
    await open('Members')
    await page.locator('.settings-content').getByRole('button', { name: 'Invite a person' }).click()
    for (let n = 0; n < 4; n++) await page.getByRole('button', { name: 'One more' }).click()
    expect(await page.getByRole('textbox', { name: 'Username' }).count()).toBe(0)
    await shoot('invite-five')
    await page.getByRole('button', { name: 'Create Invite' }).click()
    await page.getByRole('img', { name: 'QR code of the link' }).waitFor()
    codes.get('invite').taken.push({ id: '1', name: 'Mia' }, { id: '2', name: 'Noah' }, { id: '3', name: 'Lena' })
    await page.getByText('3 of 5: Mia, Noah and Lena').waitFor()
    await shoot('invite')
    // The page opened again: no code any more, but who came and its end.
    await again()
    await open('Members')
    await page.getByText('3 of 5: Mia, Noah and Lena').waitFor()
    expect(await page.getByRole('img', { name: 'QR code of the link' }).count()).toBe(0)
    await page.getByRole('button', { name: 'End link' }).click()
    await expect.poll(() => page.getByText('3 of 5').count()).toBe(0)
    expect(asked).toEqual(['end device', 'end invite'])
  } finally { await f.stop() }
}, 120_000)

test.skipIf(!behaviour)('what a device set up by hand needs has a page of its own on a phone, and folds back on a computer; a name for it makes another code', async () => {
  const f = await startFold()
  try {
    for (const size of ['phone', 'desktop'] as const) {
      const phone = size === 'phone', p = await f.page(size), named: string[] = []
      let refuses = false, open = true
      await p.route('**/client/devices/pair', (r) => {
        if (refuses) return r.fulfill({ status: 429, json: { error: 'Too many codes. Wait a minute.' } })
        const code = `ABCDE${named.push(r.request().postDataJSON().name ?? '')}`
        return r.fulfill({ json: { id: 'device', until: Date.now() + 600_000, places: 1, taken: [], open: true, code, expires_at: Date.now() + 600_000, qr: LINK(code), hub: { name: 'hub.example.test', short: 'desk' }, app_link: null } })
      })
      await p.route('**/client/codes/*', (r) => r.fulfill({ json: { id: 'device', until: Date.now() + 600_000, places: 1, taken: open ? [] : [{ id: 'a', name: 'Kitchen iPad' }], open } }))
      await f.go(p, '#/settings/add-device')
      const page = p.locator('.settings-content').last(), over = p.locator('.settings-behind > .behind', { has: p.getByRole('heading', { name: 'Advanced setup' }) })
      const more = p.getByRole('button', { name: 'Advanced setup' }), field = p.getByRole('textbox', { name: 'Device name' }), use = p.getByRole('button', { name: 'Use this name' })
      await page.getByText('ABC DE1').waitFor()
      expect(await field.count()).toBe(0)
      await more.click()
      await field.waitFor()
      if (phone) await over.waitFor()
      else expect(await more.getAttribute('aria-expanded')).toBe('true')
      const all = p.locator('.settings-add-more')
      for (const fact of ['hub.example.test (hub.example.test)', '47443', '47080', Array(32).fill('AB').join(':')]) expect(await all.getByText(fact, { exact: true }).count(), fact).toBe(1)
      expect((await field.boundingBox())!.width / (await all.boundingBox())!.width, 'the field has the width that the button leaves').toBeGreaterThan(phone ? 0.6 : 0.25)
      if (shots) await p.screenshot({ path: `${shots}/advanced-${size}.png`, animations: 'disabled' })
      // Refused: why stands where he pressed.
      refuses = true
      await field.fill('Kitchen iPad'); await use.click()
      await (phone ? over : page).getByText('Too many codes. Wait a minute.').waitFor()
      refuses = false
      await use.click()
      if (phone) await over.waitFor({ state: 'detached' })
      await page.getByText('ABC DE2').waitFor()
      await page.getByText('For Kitchen iPad').waitFor()
      expect(named).toEqual(['', 'Kitchen iPad'])
      if (phone) {
        // Come in, the code is over, and its page with it. The next one does not bring it back.
        await more.click(); await over.waitFor()
        open = false
        await over.waitFor({ state: 'detached' })
      } else {
        await more.click()
        await field.waitFor({ state: 'detached' })
        expect(await more.getAttribute('aria-expanded')).toBe('false')
        await more.click(); await field.waitFor()
        open = false
      }
      await page.getByText('Kitchen iPad was added.').waitFor()
      open = true
      await page.getByRole('button', { name: 'Make a code' }).click()
      await page.getByText('ABC DE3').waitFor()
      expect(await field.count()).toBe(phone ? 0 : 1)
      await p.context().close()
    }
  } finally { await f.stop() }
}, 120_000)

test.skipIf(!behaviour)('who came by an invite for several is asked for a name, once', async () => {
  const f = await startFold()
  try {
    const p = await f.page('phone'), sent: unknown[] = []
    let nameless = true
    await p.route('**/client/state*', async (r) => { const response = await r.fetch(); await r.fulfill({ response, json: { ...await response.json(), ...(nameless && { nameless }) } }) })
    await p.route('**/client/me', async (r) => { sent.push(r.request().postDataJSON()); nameless = false; await r.continue() })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const ask = p.getByRole('dialog', { name: 'Your name' })
    await ask.getByRole('textbox', { name: 'Display Name' }).fill('Mia')
    if (shots) await p.screenshot({ path: `${shots}/name-phone.png`, animations: 'disabled' })
    await ask.getByRole('button', { name: 'Save' }).click()
    await ask.waitFor({ state: 'detached' })
    expect(sent).toEqual([{ global_name: 'Mia' }])
    await p.reload()
    await p.locator('.rail, .chat, .home').first().waitFor()
    expect(await ask.count()).toBe(0)
  } finally { await f.stop() }
}, 60_000)

// Nothing here is stood in for: the invite made on his page, a new browser that comes in by it, and the name it gives.
test.skipIf(!behaviour || engine !== 'chromium')('one invite for two: a new browser comes in, gives its name, and his page says who it is', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop'), page = p.locator('.settings-content')
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.side-title').first().click()
    await p.getByRole('menuitem', { name: /Server Settings/ }).click()
    await p.locator('.settings-nav-item', { hasText: /^Members$/ }).first().click()
    await page.getByRole('button', { name: 'Invite a person' }).click()
    await page.getByRole('button', { name: 'One more' }).click()
    await page.getByRole('button', { name: 'Create Invite' }).click()
    const code = (await page.getByLabel('Pairing code').textContent())!
    await page.getByText('For 2 people').waitFor()

    // As the private network says it of an account nobody here has yet.
    const MIA = 'mia@example.test', hub = f.hub as any, account = hub.checkAccount.bind(hub)
    hub.checkAccount = async (req: IncomingMessage, at: string) => (req.headers['tailscale-user-login'] === MIA && !hub.tailscaleLogins.has(MIA) ? void hub.firstPairings.set(req, MIA) : account(req, at))
    const context = await f.browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': MIA }, serviceWorkers: 'block', viewport: { width: 1280, height: 800 } }), hers = await context.newPage()
    hers.setDefaultTimeout(10_000)
    const cdp = await context.newCDPSession(hers)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
    await hers.goto(f.origin)
    await hers.getByLabel('Pairing code').fill(code)
    await hers.getByText('Pair this device', { exact: true }).click()
    const ask = hers.getByRole('dialog', { name: 'Your name' })
    await ask.getByRole('textbox', { name: 'Display Name' }).fill('Mia')
    if (shots) await hers.screenshot({ path: `${shots}/name-desktop.png`, animations: 'disabled' })
    await ask.getByRole('button', { name: 'Save' }).click()
    await ask.waitFor({ state: 'detached' })
    await page.getByText('1 of 2: Mia').waitFor()
    await hers.reload()
    await hers.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
    expect(await ask.count()).toBe(0)
    // He ends what is left: the code lets nobody in any more, and she stays.
    await page.getByRole('button', { name: 'End link' }).click()
    await expect.poll(() => page.getByText('1 of 2').count()).toBe(0)
    await page.locator('.settings-member', { hasText: 'Mia' }).waitFor()
    await context.close()
  } finally { await f.stop() }
}, 120_000)
