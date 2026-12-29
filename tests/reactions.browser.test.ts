// Who reacted, in the built PWA: the reaction's tooltip names the people, the message menu's
// Reactions dialog lists them under each emoji, and a long press on a phone opens that list.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, rewriteState, startTestHub, TestDevice, visit } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((p) => fs.existsSync(p)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
const memberLogin = 'reader@example.test'
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser, owner: TestDevice, reader: TestDevice, channel: string, message: string, botAuth: string
const contexts: BrowserContext[] = []

async function view(phone = false): Promise<Page> {
  const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: phone ? { width: 390, height: 844 } : { width: 1584, height: 991 }, isMobile: phone, hasTouch: phone })
  contexts.push(context)
  const p = await context.newPage()
  p.setDefaultTimeout(6000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await p.goto(owner.origin)
  await p.getByLabel('Pairing code').fill(await t.hub.store.createPairing('reactions browser'))
  await p.getByText('Pair this device', { exact: true }).click()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await visit(p, `${owner.origin}/#/c/${channel}`)
  await p.locator(`#m-${message} .reaction`).first().waitFor()
  return p
}

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub({ extensions: [] })
  await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub, 'desktop')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: memberLogin }); await t.hub.refreshLogins()
  reader = new TestDevice(t.hub, { 'tailscale-user-login': memberLogin }); await reader.pair(invite.code)
  const bot = await t.hub.store.addBot('builder')
  botAuth = `Bot ${bot.clientId}:${bot.secret}`
  await t.hub.reload()
  channel = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'release' } })).id
  message = (await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'Release notes are ready for review.' } })).id
  const react = (emoji: string) => `/client/channels/${channel}/messages/${message}/reactions/${encodeURIComponent(emoji)}`
  await owner.json(react('👍'), { method: 'PUT' })
  await reader.json(react('👍'), { method: 'PUT' })
  await fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/messages/${message}/reactions/${encodeURIComponent('👍')}/@me`, { method: 'PUT', headers: { authorization: `Bot ${bot.clientId}:${bot.secret}` } })
  await owner.json(react('🎉'), { method: 'PUT' })
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterEach(async () => { await Promise.all(contexts.splice(0).map((c) => c.close())) })
afterAll(async () => { await browser?.close(); await t?.cleanup() })

check('a removal cut off by a reload is said when its message is drawn again, and retries only the intended direction', async () => {
  const p = await view()
  const methods: string[] = []
  await p.route(`**/messages/${message}/reactions/*`, route => {
    methods.push(route.request().method())
    // The first never gets its answer: the page goes before.
    return methods.length === 1 ? undefined : route.fulfill({ status: methods.length === 2 ? 503 : 204 })
  })
  const row = p.locator(`#m-${message}`)
  await row.locator('.reaction', { has: p.locator('img[alt="👍"]') }).click()
  await expect.poll(() => methods).toEqual(['DELETE'])
  await p.reload()
  await row.waitFor()
  const retry = p.locator('.snackbar.bad:not([data-gone])', { hasText: '👍 was not removed' }).getByRole('button', { name: 'Retry' })
  await retry.waitFor()
  expect(methods).toEqual(['DELETE'])
  // Refused once more, it is said once more.
  await retry.click()
  await expect.poll(() => methods).toEqual(['DELETE', 'DELETE'])
  await retry.click()
  await expect.poll(() => methods).toEqual(['DELETE', 'DELETE', 'DELETE'])
  await retry.waitFor({ state: 'detached' })
})

check('a kept reaction of more than a day ago goes without a word, one of an hour ago is said', async () => {
  const p = await view()
  const asked: string[] = []
  await p.route(`**/messages/${message}/reactions/*`, route => { asked.push(route.request().method()); return route.fulfill({ status: 503 }) })
  const row = p.locator(`#m-${message}`), thumb = row.locator('.reaction', { has: p.locator('img[alt="👍"]') })
  // Kept as the app itself keeps one, then made older.
  const keptSince = async (hours: number) => {
    await p.evaluate((of) => { for (const key of Object.keys(localStorage)) if (key.startsWith('outbox:react:') && key.endsWith(of)) localStorage.removeItem(key) }, message)
    const key = await p.evaluate(async (of) => {
      const set = Storage.prototype.setItem
      return new Promise<string>((done) => {
        Storage.prototype.setItem = function (key, value) { set.call(this, key, value); if (key.startsWith('outbox:react:') && key.endsWith(of)) { Storage.prototype.setItem = set; done(key) } }
        document.querySelector<HTMLElement>(`#m-${of} .reaction:has(img[alt="👍"])`)!.click()
      })
    }, message)
    await expect.poll(() => p.evaluate((key) => localStorage.getItem(key), key)).toBeNull()
    await p.evaluate(([key, hours]) => localStorage.setItem(key, JSON.stringify([{ emoji: '👍', on: false, nonce: String((BigInt(Date.now() - hours * 3_600_000) - 1420070400000n) << 22n) }])), [key, hours] as const)
    asked.length = 0
    await p.reload()
    await thumb.waitFor()
    return key
  }
  const said = p.locator('.snackbar.bad:not([data-gone])')
  const old = await keptSince(25)
  await expect.poll(() => p.evaluate((key) => localStorage.getItem(key), old)).toBeNull()
  await p.waitForTimeout(500)
  expect([await said.count(), asked]).toEqual([0, []])
  await keptSince(1)
  await said.getByText('👍 was not removed').waitFor()
  expect(asked).toEqual([])
})

for (const theme of ['vocorum', 'dark']) check(`installed reaction retries stay with their viewer and latest direction ${theme}`, async () => {
  const p = await view()
  const methods: string[] = []
  await p.route(`**/messages/${message}/reactions/*`, route => {
    methods.push(`${route.request().method()} ${decodeURIComponent(route.request().url().split('/').at(-1)!)}`)
    return route.fulfill({ status: methods.length === 1 ? 503 : 204 })
  })
  const { old, current, foreign, other } = await p.evaluate(({ guild, channel, message, theme }) => {
    localStorage.setItem('theme', theme)
    const owner = localStorage.getItem('input:active')!, me = owner.split(':')[1]!
    const key = (who: string) => `outbox:react:${who}:${channel}:${message}`
    const old = key(`${guild}:${me}`), current = key(owner)
    const foreign = [key(`0:${me}`), key(`${guild}:0`), key(`0.${guild}:${me}`), `${old}0`, `outbox:react:${guild}:${me}:0:${message}`]
    const other = JSON.stringify([{ emoji: '🔥', on: true, nonce: '100' }])
    for (const k of foreign) localStorage.setItem(k, other)
    localStorage.setItem(old, JSON.stringify([{ emoji: '👍', on: false, nonce: '101' }, { emoji: '🎉', on: false, nonce: '102' }]))
    return { old, current, foreign, other }
  }, { guild: t.config.guildId, channel, message, theme })
  await p.reload()
  const said = (words: string) => p.locator('.snackbar.bad', { hasText: words })
  const read = (keys: string[]) => p.evaluate(keys => keys.map(k => localStorage.getItem(k)), keys)
  // Both are said in one pill, and kept no longer.
  await said('2 reactions were not changed').waitFor()
  await expect.poll(() => read([old, current])).toEqual([null, null])
  expect(methods).toEqual([])
  // Another window has turned the thumb round since: as it is on the hub already, only the other is said.
  await p.evaluate(({ old, current }) => {
    localStorage.setItem(old, JSON.stringify([{ emoji: '👍', on: false, nonce: '104' }, { emoji: '🎉', on: false, nonce: '105' }]))
    localStorage.setItem(current, JSON.stringify([{ emoji: '👍', on: true, nonce: '106' }]))
  }, { old, current })
  await p.reload()
  const party = said('🎉 was not removed').getByRole('button', { name: 'Retry' })
  await party.click()
  await expect.poll(() => methods).toEqual(['DELETE 🎉'])
  // Refused again, it is said again.
  await party.click()
  await expect.poll(() => methods).toEqual(['DELETE 🎉', 'DELETE 🎉'])
  await said('was not').waitFor({ state: 'detached' })
  await expect.poll(() => read([old, current])).toEqual([null, null])
  expect(await read(foreign)).toEqual(foreign.map(() => other))
})

check('hovering a reaction names who reacted; the message menu lists them under each emoji', async () => {
  const p = await view()
  const pill = p.locator(`#m-${message} .reaction`, { has: p.locator('img[alt="👍"]') })
  await pill.hover()
  const tip = p.locator('.reaction-tip')
  await expect.poll(() => tip.innerText()).toMatch(/^(?=.*owner)(?=.*reader).+, .+ and .+ reacted with :thumbs_up:$/)
  await p.screenshot({ path: path.join(shots, 'reactions-tooltip-desktop.png') })

  await p.mouse.move(0, 0)
  await p.locator(`#m-${message} .markdown, #m-${message} .message-body`).first().click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Reactions', exact: true }).click()
  const dialog = p.getByRole('dialog', { name: 'Reactions' })
  const names = async () => (await dialog.locator('.reactions-name').allInnerTexts()).sort()
  await dialog.getByRole('tab', { name: /👍/ }).click()
  await expect.poll(names).toEqual(['Kimaki', 'owner', 'reader'])
  expect(await dialog.locator('.reactions-user', { hasText: 'Kimaki' }).locator('.bot-tag').innerText()).toBe('BOT')
  await p.screenshot({ path: path.join(shots, 'reactions-dialog-desktop.png') })
  await dialog.getByRole('tab', { name: /🎉/ }).click()
  await expect.poll(names).toEqual(['owner'])
  await p.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
})

check('a bot that two computers share reacts under its own name, not as one of the two', async () => {
  const id = await post('Seen by a shared bot.')
  await botReact(id, '🎉')
  const p = await view(), pill = p.locator(`#m-${id} .reaction:not(.add)`), tip = p.locator('.reaction-tip')
  await rewriteState(p, (s) => {
    const bot = s.users.find((u) => u.bot && (u.global_name ?? u.username) === 'Kimaki')!, as = (name: string) => ({ discord_user_id: bot.id, name })
    return { ...s, machine_bots: { attic: as('Attic'), cellar: as('Cellar') } } as never
  })
  await p.reload()
  await pill.hover()
  await expect.poll(() => tip.innerText().catch(() => '')).toMatch(/^Kimaki reacted with :party_popper:$/)
})

check('a long press on a reaction opens the list as a sheet on a phone', async () => {
  const p = await view(true)
  const pill = p.locator(`#m-${message} .reaction`, { has: p.locator('img[alt="👍"]') })
  // The first greeting retires pending presses. A visible pill can also still
  // be below the viewport while history settles at the end of the chat. The light
  // itself stays amber here: the hub lists the test's 'builder' bot as a machine
  // that never connects (sessions.ts machines(), b96347ed), so wait for the hub's
  // own connection and settled presence instead of green.
  await p.locator('.system-light:not([aria-label^="Connected, refreshing"])', { has: p.locator('.sys-row', { hasText: 'Hub connected' }) }).first().waitFor({ state: 'attached' })
  const cdp = await p.context().newCDPSession(p)
  await pill.tap({ trial: true })
  const box = (await pill.boundingBox())!
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
  const sheet = p.getByRole('dialog', { name: 'Reactions' })
  await sheet.waitFor()
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  const names = async () => (await sheet.locator('.reactions-name').allInnerTexts()).sort()
  await expect.poll(names).toEqual(['Kimaki', 'owner', 'reader'])
  expect(await sheet.getByRole('tab', { selected: true }).innerText()).toContain('3')
  await p.screenshot({ path: path.join(shots, 'reactions-sheet-phone.png') })
  await sheet.getByRole('tab', { name: /🎉/ }).tap()
  await expect.poll(names).toEqual(['owner'])
})

const reactPath = (id: string, emoji: string) => `/client/channels/${channel}/messages/${id}/reactions/${encodeURIComponent(emoji)}`
const post = async (content: string) => (await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })).id as string
const botReact = (id: string, emoji: string) => fetch(`${t.hub.localUrl}/api/v10/channels/${channel}/messages/${id}/reactions/${encodeURIComponent(emoji)}/@me`, { method: 'PUT', headers: { authorization: botAuth } })

check('a custom reaction is announced by its name, and keyboard focus shows who reacted', async () => {
  const id = await post('Named for screen readers.')
  await owner.json(reactPath(id, '<:party:123456789012345678>'), { method: 'PUT' })
  const p = await view()
  const pill = p.locator(`#m-${id} .reaction:not(.add)`)
  expect(await pill.getAttribute('aria-label')).toBe(':party:, 1 reaction, including yours')
  // Tab first: the focus shows only while the person moves with the keyboard (last-input.ts).
  await p.keyboard.press('Tab')
  await pill.focus()
  // Its own line under the emoji, which shows as its name while the picture is unknown.
  await expect.poll(() => p.locator('.reaction-tip').innerText().catch(() => '')).toMatch(/(^|\n)owner reacted with :party:$/)
  await pill.blur()
  await p.locator('.reaction-tip').waitFor({ state: 'detached' })
})

check('the tooltip names who reacts now when one person leaves and another joins', async () => {
  const id = await post('Who is in.')
  await owner.json(reactPath(id, '🎉'), { method: 'PUT' })
  await reader.json(reactPath(id, '🎉'), { method: 'PUT' })
  const p = await view()
  const pill = p.locator(`#m-${id} .reaction:not(.add)`), tip = p.locator('.reaction-tip')
  await pill.hover()
  await expect.poll(() => tip.innerText().catch(() => '')).toMatch(/^(?=.*owner)(?=.*reader).+ and .+ reacted with :party_popper:$/)
  await p.mouse.move(0, 0)
  await tip.waitFor({ state: 'detached' })
  await reader.json(reactPath(id, '🎉'), { method: 'DELETE' })
  await pill.locator('.num', { hasText: /^1$/ }).waitFor()
  await botReact(id, '🎉')
  await pill.locator('.num', { hasText: /^2$/ }).waitFor()
  await pill.hover()
  await expect.poll(() => tip.innerText().catch(() => '')).toMatch(/^(?=.*owner)(?=.*Kimaki).+ and .+ reacted with :party_popper:$/)
})

for (const theme of ['vocorum','dark']) check(`a returning reaction cannot reclaim selection after removal ${theme}`, async () => {
  const id = await post(`Selection ${theme}`)
  await reader.json(reactPath(id, '👍'), {method:'PUT'})
  await owner.json(reactPath(id, '🎉'), {method:'PUT'})
  const p = await view()
  await p.evaluate(theme => { document.documentElement.dataset['theme'] = theme }, theme)
  const box = p.locator('.composer textarea')
  await box.fill('keep this draft')
  await p.locator(`#m-${id} .markdown`).first().click({button:'right'})
  await p.getByRole('menuitem',{name:'Reactions',exact:true}).click()
  const panel = p.getByRole('dialog',{name:'Reactions'})
  const tab = panel.getByRole('tab',{name:/🎉/})
  await tab.click()
  await expect.poll(() => panel.locator('.reactions-name').allInnerTexts()).toEqual(['owner'])
  await owner.json(reactPath(id,'🎉'),{method:'DELETE'})
  await expect.poll(() => panel.locator('.reactions-name').allInnerTexts()).toEqual(['reader'])
  await owner.json(reactPath(id,'🎉'),{method:'PUT'})
  await tab.waitFor()
  await p.screenshot({path:path.join(shots, `selection-${theme}.png`)})
  expect(await tab.getAttribute('aria-selected')).toBe('false')
  expect(await panel.locator('.reactions-name').allInnerTexts()).toEqual(['reader'])
  await owner.json(reactPath(id,'🎉'),{method:'DELETE'})
  await reader.json(reactPath(id,'👍'),{method:'DELETE'})
  await panel.getByText('No reactions left').waitFor()
  await p.keyboard.press('Escape')
  expect(await box.inputValue()).toBe('keep this draft')
})

check('the Reactions list follows live reactions, says it is loading, and offers a retry when it fails', async () => {
  const id = await post('Live list.')
  await owner.json(reactPath(id, '🎉'), { method: 'PUT' })
  await reader.json(reactPath(id, '🎉'), { method: 'PUT' })
  const p = await view()
  let release = () => {}, mode: 'hold' | 'fail' | 'pass' = 'hold'
  const held = new Promise<void>((resolve) => { release = resolve })
  await p.route(`**/messages/${id}/reactions/**`, async (route) => {
    if (route.request().method() !== 'GET' || mode === 'pass') return route.continue()
    if (mode === 'fail') return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'The hub is busy' }) })
    await held
    await route.continue()
  })
  await p.locator(`#m-${id} .markdown, #m-${id} .message-body`).first().click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Reactions', exact: true }).click()
  const dialog = p.getByRole('dialog', { name: 'Reactions' })
  const names = async () => (await dialog.locator('.reactions-name').allInnerTexts()).sort()
  await dialog.getByRole('status').filter({ hasText: 'Loading' }).waitFor()
  mode = 'pass'; release()
  await expect.poll(names).toEqual(['owner', 'reader'])

  await reader.json(reactPath(id, '🎉'), { method: 'DELETE' })
  await expect.poll(names).toEqual(['owner'])
  expect(await dialog.getByRole('tab', { selected: true }).innerText()).toContain('1')
  await botReact(id, '🚀')
  await dialog.getByRole('tab', { name: /🚀/ }).waitFor()

  mode = 'fail'
  await dialog.getByRole('tab', { name: /🚀/ }).click()
  await dialog.getByRole('alert').filter({ hasText: "Couldn't load who reacted." }).waitFor()
  mode = 'pass'
  await dialog.getByRole('button', { name: 'Retry' }).click()
  await expect.poll(names).toEqual(['Kimaki'])
})
