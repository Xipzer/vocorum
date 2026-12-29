// The built PWA in headless Chromium: defects found by reading the app beside Discord,
// one test each. Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MessageFlags, type TextChannel } from 'discord.js'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { P } from '../src/access.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, visit, vocorumLook } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: TestDevice
let browser: Browser

// A signed-in page for a device (the owner's unless another is given).
async function open(hash: string, device: TestDevice = owner, login = LOGIN): Promise<Page> {
  const c = await browser.newContext({ viewport: { width: 1584, height: 991 }, extraHTTPHeaders: { 'tailscale-user-login': login }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  await vocorumLook(c)
  const k = device.cookie!.indexOf('=')
  await c.addCookies([{ name: device.cookie!.slice(0, k), value: device.cookie!.slice(k + 1), url: device.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await c.newPage()
  p.setDefaultTimeout(8000)
  await p.goto(`${device.origin}/${hash}`)
  await p.locator('.sidebar .channel').first().waitFor()
  return p
}

const hashOf = (p: Page) => new URL(p.url()).hash

// Every in-app notice the page shows from now on, however briefly.
async function notices(p: Page) {
  await p.evaluate(() => {
    const shown: string[] = ((window as unknown as { shown: string[] }).shown = [])
    new MutationObserver(() => {
      for (const el of document.querySelectorAll('.notice .notice-text')) if (!shown.includes(el.textContent ?? '')) shown.push(el.textContent ?? '')
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  return () => p.evaluate(() => (window as unknown as { shown: string[] }).shown)
}

// Another person on the hub, in one server, with a device of their own.
async function person(username: string, name: string, guildId: string) {
  const login = `${username}@example.com`
  const invite = await owner.json(`/client/guilds/${guildId}/invites`, { method: 'POST', json: { username, global_name: name } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login })
  await t.hub.reload()
  const device = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await device.pair(invite.code)
  return { device, login, id: invite.user.id as string }
}

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub)
  demo = await startDemoBot(t.hub)
  browser = await chromium.launch({ executablePath: chrome })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  await demo?.stop()
  await t?.cleanup()
})

test.skipIf(!ready)('quick switcher, empty box: Enter opens the row picked with the arrows, and the previous channel when none was', async () => {
  const p = await open(`#/c/${demo.kimaki.id}`)
  try {
    await p.locator('.composer textarea').waitFor()
    await visit(p, `${owner.origin}/#/c/${demo.website.id}`)
    await p.locator('.sidebar .channel.active', { hasText: 'website' }).waitFor()
    const state = await owner.json('/client/state')
    const idOf = (label: string) => [...state.channels, ...state.threads].find((c: { name: string }) => c.name === label)?.id as string | undefined

    await p.keyboard.press('Control+k')
    const picked = p.locator('.switcher-item.picked .switcher-label')
    const first = await picked.innerText()
    await p.keyboard.press('ArrowDown')
    await expect.poll(() => picked.innerText()).not.toBe(first)
    // A row that is not where Enter alone would go.
    if ((await picked.innerText()) === 'kimaki') {
      await p.keyboard.press('ArrowDown')
      await expect.poll(() => picked.innerText()).not.toBe('kimaki')
    }
    const label = await picked.innerText()
    const id = idOf(label)
    expect(id).toBeTruthy()
    expect(id).not.toBe(demo.kimaki.id)
    await p.keyboard.press('Enter')
    await p.locator('.switcher').waitFor({ state: 'detached' })
    await expect.poll(() => hashOf(p)).toBe(`#/c/${id}`)

    // Untouched, Enter still goes back to the previous channel.
    await p.keyboard.press('Control+k')
    await p.locator('.switcher input:focus').waitFor()
    await p.keyboard.press('Enter')
    await p.locator('.switcher').waitFor({ state: 'detached' })
    await expect.poll(() => hashOf(p)).toBe(`#/c/${demo.website.id}`)
  } finally {
    await p.context().close()
  }
})

test.skipIf(!ready)("a bot's modal stays open with what was typed when the bot does not answer or the submit fails, and says why", async () => {
  const p = await open(`#/c/${demo.thread.id}`)
  const answering = demo.bot.listeners('interactionCreate') as Array<(...args: unknown[]) => void>
  try {
    await p.locator('.message').getByRole('button', { name: 'Other…' }).click()
    const modal = p.locator('.modal', { hasText: 'Your answer' })
    await modal.locator('textarea').fill('rebase, then squash the fixups')
    const submit = modal.getByRole('button', { name: 'Submit' })

    // The bot is down: nothing acknowledges the submit.
    demo.bot.removeAllListeners('interactionCreate')
    await submit.click()
    await modal.getByRole('alert').filter({ hasText: "The bot didn't answer" }).waitFor()
    expect(await modal.locator('textarea').inputValue()).toBe('rebase, then squash the fixups')

    // The submit never reaches the hub.
    await p.route('**/client/interactions', (route) => route.abort())
    await submit.click()
    await expect.poll(() => modal.getByRole('alert').innerText()).not.toContain("didn't answer")
    expect(await modal.locator('textarea').inputValue()).toBe('rebase, then squash the fixups')
    await p.unroute('**/client/interactions')

    // The bot is back: the same answers go through.
    for (const listener of answering) demo.bot.on('interactionCreate', listener)
    await submit.click()
    await modal.waitFor({ state: 'detached' })
    await p.locator('.message', { hasText: 'You answered: rebase, then squash the fixups' }).waitFor()
  } finally {
    if (!demo.bot.listenerCount('interactionCreate')) for (const listener of answering) demo.bot.on('interactionCreate', listener)
    await p.context().close()
  }
})

test.skipIf(!ready)('forward with a note: when the note fails after the forward landed, Send again sends only the note', async () => {
  const message = await owner.json(`/client/channels/${demo.kimaki.id}/messages`, { method: 'POST', json: { content: 'The release notes are ready' } })
  const p = await open(`#/c/${demo.kimaki.id}`)
  try {
    await p.locator(`#m-${message.id}`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Forward' }).click()
    const dialog = p.getByRole('dialog', { name: 'Forward To' })
    await dialog.getByRole('textbox', { name: 'Search' }).fill('website')
    await dialog.getByRole('option', { name: /website/ }).click()
    await dialog.getByRole('textbox', { name: 'Add an optional message' }).fill('Worth a read')
    // The forward lands; the note after it is refused once.
    let refuse = true
    await p.route(`**/client/channels/${demo.website.id}/messages`, (route) => {
      const note = route.request().method() === 'POST' && !route.request().postDataJSON()?.message_reference
      return refuse && note ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"The hub is restarting"}' }) : route.continue()
    })
    await dialog.getByRole('button', { name: 'Send' }).click()
    await dialog.getByText('The hub is restarting').waitFor()
    refuse = false
    await dialog.getByRole('button', { name: 'Send' }).click()
    await expect.poll(() => dialog.count()).toBe(0)
    const landed = (await owner.json(`/client/channels/${demo.website.id}/messages`)).messages as Array<{ content: string; message_reference?: { type?: number; message_id?: string } }>
    expect(landed.filter((m) => m.message_reference?.type === 1 && m.message_reference.message_id === message.id).length).toBe(1)
    expect(landed.filter((m) => m.content === 'Worth a read').length).toBe(1)
  } finally {
    await p.context().close()
  }
})

test.skipIf(!ready)('a long message has no limit: 200 000 characters send whole from the box with Enter, with no count', async () => {
  const p = await open(`#/c/${demo.website.id}`)
  try {
    const box = p.locator('.composer textarea')
    const long = 'b'.repeat(199_999) + 'c'
    await box.fill(long)
    expect(await p.locator('.composer .char-count').count()).toBe(0)
    await box.press('Enter')
    await expect.poll(() => box.inputValue()).toBe('')
    await expect.poll(async () => ((await owner.json(`/client/channels/${demo.website.id}/messages`)).messages as Array<{ content: string }>).filter((m) => /^b+c$/.test(m.content)).map((m) => m.content.length)).toEqual([200_000])
  } finally {
    await p.context().close()
  }
})

test.skipIf(!ready)("the member list and a message's user and role menus show the channel's own server; a direct message, its two people", async () => {
  const home = t.config.guildId
  const friends = await t.hub.store.addGuild('Friends')
  await t.hub.reload()
  const lounge = (await owner.json(`/client/guilds/${friends.id}/channels`, { method: 'POST', json: { name: 'lounge' } })).id as string
  const robin = await person('robin', 'Robin', friends.id)
  await owner.json(`/client/guilds/${home}/roles`, { method: 'POST', json: { name: 'Builders' } })
  await owner.json(`/client/guilds/${friends.id}/roles`, { method: 'POST', json: { name: 'Gardeners' } })
  await demo.website.send({ content: 'Who takes this?', components: [{ type: 1, components: [{ type: 5, custom_id: 'who', placeholder: 'Pick a person' }] }, { type: 1, components: [{ type: 6, custom_id: 'which', placeholder: 'Pick a role' }] }] })
  const dm = (await owner.json('/client/dms', { method: 'POST', json: { recipient_id: robin.id } })).id as string

  const p = await open(`#/c/${demo.website.id}`)
  try {
    const members = () => p.locator('.members-panel .member .member-line b').allInnerTexts()
    const options = async (placeholder: string) => {
      await p.locator('.message .select-trigger', { hasText: placeholder }).click()
      const list = p.getByRole('listbox', { name: placeholder })
      await list.getByRole('option').first().waitFor()
      const names = await list.locator('.sheet-item-text > span:first-child').allInnerTexts()
      await p.keyboard.press('Escape')
      await list.waitFor({ state: 'detached' })
      return names
    }
    // Home: its people and its role, and nobody who is only in Friends.
    await p.getByRole('button', { name: 'Members', exact: true }).click()
    await p.locator('.members-panel .member').first().waitFor()
    const atHome = await members()
    expect(atHome.length).toBeGreaterThan(1)
    expect(atHome).not.toContain('Robin')
    const people = await options('Pick a person')
    expect(people.length).toBeGreaterThan(1)
    expect(people).not.toContain('Robin')
    expect(await options('Pick a role')).toEqual(['@Builders'])
    // The message box suggests the same people after "@": nobody who cannot read the mention here.
    const suggested = async (typed: string) => {
      const box = p.locator('.composer textarea').first()
      await box.fill(typed)
      await p.locator('.slash-item').first().waitFor()
      const names = await p.locator('.slash-item').allInnerTexts()
      await box.fill('')
      return names.join('\n')
    }
    expect(await suggested('@')).not.toContain('Robin')

    // Friends: the two people in it.
    await visit(p, `${owner.origin}/#/c/${lounge}`)
    await p.locator('.sidebar .channel.active', { hasText: 'lounge' }).waitFor()
    await p.locator('.members-panel .member', { hasText: 'Robin' }).waitFor()
    expect((await members()).length).toBe(2)
    expect(await suggested('@ro')).toContain('Robin')

    // A direct message (the open list follows the chat): you and the other person.
    await visit(p, `${owner.origin}/#/c/${dm}`)
    await p.getByPlaceholder('Message @Robin').waitFor()
    await p.locator('.members-panel .member', { hasText: 'Robin' }).waitFor()
    expect((await members()).length).toBe(2)
    const inDm = await suggested('@')
    expect(inDm).toContain('Robin')
    expect(inDm).not.toContain('Kimaki')
  } finally {
    await p.context().close()
  }
})

test.skipIf(!ready)('a menu of people stays open, with what was picked in it, while someone joins', async () => {
  await demo.website.send({ content: 'Who joins the review?', components: [{ type: 1, components: [{ type: 5, custom_id: 'reviewers', placeholder: 'Pick reviewers', min_values: 1, max_values: 3 }] }] })
  const p = await open(`#/c/${demo.website.id}`)
  try {
    await p.locator('.message .select-trigger', { hasText: 'Pick reviewers' }).click()
    const list = p.getByRole('listbox', { name: 'Pick reviewers' })
    await list.getByRole('option').first().click()
    await list.getByRole('option', { selected: true }).waitFor()
    await list.evaluate((el) => { (el as any).first = true })
    await person('late', 'Late Comer', t.config.guildId)
    await list.getByRole('option', { name: 'Late Comer' }).waitFor()
    expect(await list.evaluate((el) => Boolean((el as any).first)), 'the same open menu').toBe(true)
    expect(await list.getByRole('option', { selected: true }).count()).toBe(1)
  } finally { await p.context().close() }
})

// The app stood behind another window as the question came: his press on its menu brings the window to the front, and the
// New line over it goes.
test.skipIf(!ready)('the first new message is the same one, with its open menu, once the New line over it goes', async () => {
  const room = await demo.website.threads.create({ name: 'Answers' })
  for (let i = 0; i < 4; i++) await room.send(`Before ${i}`)
  const p = await open(`#/c/${room.id}`)
  try {
    await p.getByText('Before 3').waitFor()
    await p.evaluate(() => { const w = window as any; w.front = false; Object.defineProperty(document, 'hasFocus', { value: () => w.front }); window.dispatchEvent(new Event('blur')) })
    const asked = await room.send({ content: 'Which one?', components: [{ type: 1, components: [{ type: 3, custom_id: 'one', placeholder: 'Pick one', options: [{ label: 'First', value: '1' }, { label: 'Second', value: '2' }] }] }] })
    await p.locator('.new-divider').waitFor()
    const row = p.locator(`#m-${asked.id}`)
    await row.evaluate((el) => { (el as any).first = true })
    await row.locator('.select-trigger').click()
    const list = p.getByRole('listbox', { name: 'Pick one' })
    await list.getByRole('option', { name: 'Second' }).waitFor()
    await p.evaluate(() => { (window as any).front = true; window.dispatchEvent(new Event('focus')) })
    await p.locator('.new-divider').waitFor({ state: 'detached' })
    expect(await row.evaluate((el) => Boolean((el as any).first)), 'the same row').toBe(true)
    expect(await list.getByRole('option').count(), 'its menu is open').toBe(2)
  } finally { await p.context().close() }
})

test.skipIf(!ready)('a silent message raises no in-app notice; the next message does', async () => {
  const id = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'quiet-room' } })).id as string
  const room = (await demo.bot.channels.fetch(id)) as TextChannel
  const p = await open(`#/c/${demo.kimaki.id}`)
  try {
    const shown = await notices(p)
    await room.send({ content: `<@${t.config.ownerUserId}> the nightly run finished`, flags: MessageFlags.SuppressNotifications })
    await p.locator(`.sidebar [data-nav="${id}"].unread`).waitFor()
    await room.send(`<@${t.config.ownerUserId}> the deploy needs you`)
    await p.locator('.notice', { hasText: 'the deploy needs you' }).waitFor()
    expect(await shown()).toEqual(['@owner the deploy needs you'])
  } finally {
    await p.context().close()
  }
})

test.skipIf(!ready)('an archived thread: Unarchive is offered only to who may use it, and says why when it fails', async () => {
  const state = await owner.json('/client/state')
  const id = state.threads.find((c: { name: string }) => c.name === 'Add hub PWA').id as string
  const sam = await person('sam', 'Sam', t.config.guildId)
  // The hub's rule: the thread's starter, or Manage Threads.
  expect((await sam.device.fetch(`/client/channels/${id}`, { method: 'PATCH', json: { archived: false } })).status).toBe(403)
  const mine = await open(`#/c/${id}`)
  const theirs = await open(`#/c/${id}`, sam.device, sam.login)
  try {
    // Sam can read it and may not unarchive it: the banner says archived, with no button.
    await theirs.locator('.locked-banner', { hasText: 'This session is archived.' }).waitFor()
    expect(await theirs.locator('.locked-banner').getByRole('button', { name: 'Unarchive' }).count()).toBe(0)

    // The owner may. A refusal is shown, and the next press goes through. (The hub away, a 502,
    // 503 or 504, is not a refusal: the press waits for it, hub-away.browser.test.ts.)
    const unarchive = mine.locator('.locked-banner').getByRole('button', { name: 'Unarchive' })
    await mine.route(`**/client/channels/${id}`, (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"The thread could not be saved"}' }) : route.continue()))
    await unarchive.click()
    await mine.getByRole('alert').filter({ hasText: 'The thread was not unarchived' }).waitFor()
    await mine.unroute(`**/client/channels/${id}`)
    await unarchive.click()
    await mine.locator('.locked-banner').waitFor({ state: 'detached' })
    await mine.locator('.composer textarea').waitFor()
    // The hub's event takes the banner away; the refusal goes with the answer to the press, which can come after it.
    await expect.poll(() => mine.getByRole('alert').count()).toBe(0)
  } finally {
    await mine.context().close()
    await theirs.context().close()
  }
})

test.skipIf(!ready)('sign out clears what the browser kept for the account, and keeps how the device is set up', async () => {
  const device = await pairedDevice(t.hub, 'shared-laptop')
  const p = await open(`#/c/${demo.kimaki.id}`, device)
  try {
    // What using the app leaves behind: read marks, where you were, a draft.
    await p.locator('.composer textarea').fill('half a thought')
    await expect.poll(() => p.evaluate(id => localStorage.getItem(`draft:${localStorage.getItem('input:active')}:${id}`), demo.kimaki.id)).toBe('half a thought')
    const seenKey = `seen:${t.config.botUserId}:${t.config.ownerUserId}`
    const state = await device.json('/client/state')
    const viewer = `${state.bot.id}:${state.device.id}:${state.me.id}`
    await expect.poll(() => p.evaluate(keys => keys.filter(k => localStorage.getItem(k) === null), [seenKey, `recent-channels:${viewer}`, `guild:${viewer}`])).toEqual([])
    // An unsent voice note as the recorder keeps one, a file left in a draft, recent emoji, an open board, a draft from an older build,
    // a text size, and a call's speaker (the device's) and mute (the person's).
    const chosen = ['themeBefore', 'themeGradientBefore', 'chatDots', 'chatGradient', 'linkedList', 'reduce-motion', 'haptics', 'video:playOnOpen', 'photos:quality', 'voice:noise', 'developer-mode', 'send:hold', 'send:join']
    await p.evaluate(
      (chosen) =>
        new Promise<void>((resolve, reject) => {
          for (const key of chosen) localStorage.setItem(key, 'on')
          localStorage.setItem('emoji:recent', '["🔥"]')
          localStorage.setItem('board-open:1:2', 'open')
          localStorage.setItem('chatFont', '18')
          localStorage.setItem('homeIcon', 'paper')
          localStorage.setItem('appIcon', 'onyx')
          localStorage.setItem('voice:output', 'desk-speakers')
          localStorage.setItem('voice:mute', '1')
          sessionStorage.setItem('draft:1', 'an older draft')
          const open = indexedDB.open('vocorum-voice-drafts')
          open.onupgradeneeded = () => ['drafts', 'files'].forEach((name) => open.result.objectStoreNames.contains(name) || open.result.createObjectStore(name, { keyPath: 'key' }))
          open.onerror = () => reject(open.error)
          open.onsuccess = () => {
            const tx = open.result.transaction('drafts', 'readwrite')
            tx.objectStore('drafts').put({ key: 'note', blob: new Blob(['x']), name: 'voice-message.webm' })
            open.result.transaction('files', 'readwrite').objectStore('files').put({ key: 'draft:1', files: [{ key: 'f', name: 'shot.png', description: '', spoiler: false, file: { name: 'shot.png', type: 'image/png', lastModified: 0 }, blob: new Blob(['x']) }] })
            tx.oncomplete = () => (open.result.close(), resolve())
          }
        }),
      chosen,
    )
    await p.locator('.user-panel-me').click()
    const card = p.getByRole('dialog', { name: 'Your profile' })
    const logout = card.getByRole('button', { name: 'Log Out' })
    await logout.waitFor()
    await card.getByRole('button', { name: 'Accent colour' }).click()
    await card.getByRole('button', { name: 'Pink' }).click()
    await logout.click()
    await p.getByRole('alertdialog', { name: /^Log out/ }).getByRole('button', { name: 'Log Out' }).click()
    await p.getByLabel('Pairing code').waitFor()
    // He did it himself: the page does not tell him that this device was signed out.
    expect(await p.locator('.login-card').innerText()).not.toMatch(/signed out|no longer have access/)

    // Every other choice Settings keeps on the device.
    expect(await p.evaluate((keys) => keys.filter((k) => localStorage.getItem(k) === null), [...chosen])).toEqual([])
    const device_only = ['accent', 'accentColour', 'activityColours', 'chatFont', 'groupSpace', 'messageDisplay', 'theme', 'appIcon', 'homeIcon', 'column:rail', 'column:side', 'column:thread', 'voice:output', 'voice:input', 'perf', ...chosen]
    expect(await p.evaluate(() => [localStorage.getItem('homeIcon'), localStorage.getItem('appIcon')])).toEqual(['paper', 'onyx'])
    const left = await p.evaluate(async () => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage), accent: localStorage.getItem('accentColour'), font: localStorage.getItem('chatFont'), speaker: localStorage.getItem('voice:output'), databases: (await indexedDB.databases()).map((d) => d.name) }))
    expect(left.local.filter((key) => !device_only.includes(key))).toEqual([])
    expect(left.session.filter((key) => key !== 'fresh:tried')).toEqual([])
    expect(left.databases).not.toContain('vocorum-voice-drafts')
    expect([left.accent, left.font, left.speaker]).toEqual(['pink', '18', 'desk-speakers'])
  } finally {
    await p.context().close()
  }
})

test.skipIf(!ready)('a muted direct message raises no in-app notice; one that is not muted does', async () => {
  const dana = await person('dana', 'Dana', t.config.guildId)
  const erin = await person('erin', 'Erin', t.config.guildId)
  const muted = (await owner.json('/client/dms', { method: 'POST', json: { recipient_id: dana.id } })).id as string
  const heard = (await owner.json('/client/dms', { method: 'POST', json: { recipient_id: erin.id } })).id as string
  await owner.json(`/client/notifications/${muted}`, { method: 'PUT', json: { muted_until: Date.now() + 3_600_000 } })
  const p = await open(`#/c/${demo.kimaki.id}`)
  try {
    const shown = await notices(p)
    await dana.device.json(`/client/channels/${muted}/messages`, { method: 'POST', json: { content: 'are you about?' } })
    await erin.device.json(`/client/channels/${heard}/messages`, { method: 'POST', json: { content: 'lunch at one?' } })
    await p.locator('.notice', { hasText: 'lunch at one?' }).waitFor()
    // The one before it came first, on the same line. The rail claims nothing for it either.
    expect(await shown()).toEqual(['lunch at one?'])
    expect(await p.locator('.rail a.rail-item.unread').evaluateAll((all) => all.map((e) => e.getAttribute('title')))).toEqual(['Erin'])
  } finally {
    await p.context().close()
  }
})

test.skipIf(!ready)('@everyone and @here from someone else count as mentions at once and as the hub counts them: not your own, muted or not, after a reload and after Mark unread', async () => {
  const make = async (name: string) => (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id as string
  const hall = await make('all-hands')
  const quiet = await make('all-hands-muted')
  await owner.json(`/client/notifications/${quiet}`, { method: 'PUT', json: { muted_until: Date.now() + 3_600_000 } })
  const pat = await person('pat', 'Pat', t.config.guildId)
  const say = async (who: TestDevice, channel: string, content: string) => (await who.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })) as { id: string; mention_everyone: boolean }
  const onHub = async () => {
    await t.hub.search.flush()
    const { mentions } = (await owner.json('/client/state')) as { mentions: Record<string, number> }
    return [mentions[hall] ?? 0, mentions[quiet] ?? 0]
  }
  const p = await open(`#/c/${demo.kimaki.id}`)
  try {
    const badge = (id: string) => p.locator(`.sidebar [data-nav="${id}"] .badge`)
    const count = (id: string) => badge(id).count().then((n) => (n ? badge(id).innerText() : ''))
    // The app has the hub's state and has caught up after its socket opened: from here a message is news.
    await p.waitForLoadState('networkidle')
    expect((await say(pat.device, hall, '@everyone lunch is here')).mention_everyone).toBe(true)
    await expect.poll(() => count(hall)).toBe('1')
    // A muted channel counts it too, as the hub does.
    await say(pat.device, quiet, '@everyone lunch is here')
    await expect.poll(() => count(quiet)).toBe('1')
    const second = await say(pat.device, hall, '@here second call')
    await expect.poll(() => count(hall)).toBe('2')
    // The person's own does not count for them, nor does the word inside code.
    expect((await say(owner, hall, '@everyone thanks')).mention_everyone).toBe(true)
    expect((await say(pat.device, hall, 'type `@everyone` to call the room')).mention_everyone).toBe(false)
    const third = await say(pat.device, hall, '@everyone third call')
    await expect.poll(() => count(hall)).toBe('3')
    expect(await onHub()).toEqual([3, 1])

    // After a reload the hub's own count is the same.
    await p.reload()
    await expect.poll(() => count(hall)).toBe('3')
    await expect.poll(() => count(quiet)).toBe('1')

    // Read to the end, then Mark unread at the second call: it and the third are unread mentions again.
    await visit(p, `${owner.origin}/#/c/${hall}`)
    await p.locator(`#m-${third.id}`).waitFor()
    await expect.poll(() => count(hall), { timeout: 15_000 }).toBe('')
    await p.locator(`#m-${second.id}`).click({ button: 'right' })
    await p.locator('.sheet-item', { hasText: 'Mark unread' }).click()
    await expect.poll(() => count(hall)).toBe('2')
    await expect.poll(onHub, { timeout: 15_000 }).toEqual([2, 1])
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)('where only mentions notify, the word @everyone inside code raises no notice; a message that mentions everyone does', async () => {
  const id = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'mentions-only' } })).id as string
  await owner.json(`/client/notifications/${id}`, { method: 'PUT', json: { level: 'mentions' } })
  const lee = await person('lee', 'Lee', t.config.guildId)
  const say = (content: string) => lee.device.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content } })
  const p = await open(`#/c/${demo.kimaki.id}`)
  try {
    const shown = await notices(p)
    expect((await say('type `@everyone` to call the room')).mention_everyone).toBe(false)
    await p.locator(`.sidebar [data-nav="${id}"].unread`).waitFor()
    expect((await say('@here the room is called')).mention_everyone).toBe(true)
    await p.locator('.notice', { hasText: 'the room is called' }).waitFor()
    expect(await shown()).toEqual(['@here the room is called'])
  } finally {
    await p.context().close()
  }
})

test.skipIf(!ready)('@ offers the roles a person may mention here, and a role mention from someone else counts at once for who holds the role', async () => {
  const guild = t.config.guildId
  const room = (await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name: 'role-calls', permission_overwrites: [{ id: guild, type: 0, allow: '0', deny: String(P.MENTION_EVERYONE) }] } })).id as string
  const crew = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Crew', color: 0xf59e0b, mentionable: true } })).id as string
  const leads = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Leads' } })).id as string
  await owner.json(`/client/guilds/${guild}/members/${t.config.ownerUserId}/roles`, { method: 'PUT', json: { roles: [crew] } })
  const lee = await person('rowan', 'Rowan', guild)
  const offered = async (p: Page, typed: string) => {
    const box = p.locator('.composer textarea').first()
    await box.fill(typed)
    await p.locator('.slash-item').first().waitFor()
    return p.locator('.slash-item .slash-name').allInnerTexts()
  }
  const p = await open(`#/c/${room}`)
  const theirs = await open(`#/c/${room}`, lee.device, lee.login)
  try {
    // The owner may mention any role; Lee, without Mention Everyone here, only the mentionable one.
    expect(await offered(p, '@lead')).toEqual(['Leads'])
    expect(await offered(p, '@cre')).toEqual(['Crew'])
    await p.locator('.composer textarea').first().fill('')
    // With nothing typed yet, people, a role and @everyone all have a row.
    const bare = await offered(theirs, '@')
    expect(bare).toEqual(expect.arrayContaining(['Crew', 'everyone', 'here']))
    expect(bare.length).toBeLessThanOrEqual(10)
    expect(bare).not.toContain('Leads')
    expect(await offered(theirs, '@cr')).toEqual(['Crew'])
    // Picked, it stands in the box as the role's name, as in Discord, and goes out as its mention.
    await theirs.keyboard.press('Enter')
    const box = theirs.locator('.composer textarea').first()
    expect(await box.inputValue()).toBe('@Crew ')
    await box.pressSequentially('the build is red')
    await p.goto(`${owner.origin}/#/c/${demo.kimaki.id}`)
    await p.waitForLoadState('networkidle')
    await theirs.keyboard.press('Enter')
    await theirs.locator('.message .mention', { hasText: '@Crew' }).waitFor()
    // The owner holds Crew: the channel's badge counts it at once, and after a reload as the hub counts it.
    const badge = p.locator(`.sidebar [data-nav="${room}"] .badge`)
    await expect.poll(() => badge.count().then((n) => (n ? badge.innerText() : ''))).toBe('1')
    await t.hub.search.flush()
    await p.reload()
    await expect.poll(() => badge.count().then((n) => (n ? badge.innerText() : ''))).toBe('1')
  } finally {
    await p.context().close()
    await theirs.context().close()
  }
}, 60_000)

test.skipIf(!ready)('a role shown separately heads its own group of the member list, and the profile card lists the roles a person holds', async () => {
  const guild = t.config.guildId
  const captains = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Captains', color: 0xf59e0b, hoist: true } })).id as string
  const deck = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Deckhands' } })).id as string
  const kit = await person('kit', 'Kit', guild)
  await owner.json(`/client/guilds/${guild}/members/${t.config.ownerUserId}/roles`, { method: 'PUT', json: { roles: [captains, deck] } })
  await owner.json(`/client/guilds/${guild}/members/${kit.id}/roles`, { method: 'PUT', json: { roles: [captains] } })
  const p = await open(`#/c/${demo.website.id}`)
  try {
    await p.getByRole('button', { name: 'Members', exact: true }).click()
    const list = p.locator('.members-panel .panel-body')
    await list.locator('.member').first().waitFor()
    // Sections in Discord's order: the role, then everyone else who is online, then offline.
    const sections = (await list.locator('.panel-section').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim())
    expect(sections[0]).toBe('Captains — 1')
    expect(sections[1]).toMatch(/^Online — \d+$/)
    expect(sections.at(-1)).toMatch(/^Offline — \d+$/)
    if (process.env['HEAD_SHOTS']) for (const theme of ['vocorum', 'og']) {
      await p.evaluate((t) => { if (t === 'og') document.documentElement.dataset['theme'] = 'og'; else delete document.documentElement.dataset['theme'] }, theme)
      await p.waitForTimeout(200)
      await p.locator('.members-panel').screenshot({ path: `${process.env['HEAD_SHOTS']}/members-heads-${theme}.png` })
    }
    await p.evaluate(() => { delete document.documentElement.dataset['theme'] })
    // Each row with the heading it sits under: the owner under the role, Kit (never online) under Offline.
    const under = await list.evaluate((el) => {
      const out: Record<string, string> = {}
      let section = ''
      for (const child of el.children) {
        if (child.classList.contains('panel-section')) section = child.firstChild?.textContent?.replace(/\s*—\s*$/, '').trim() ?? ''
        else if (child.classList.contains('member')) out[child.querySelector('.member-line b')?.textContent ?? ''] = section
      }
      return out
    })
    expect(under['owner']).toBe('Captains')
    expect(under['Kit']).toBe('Offline')
    const mine = list.locator('.member', { hasText: 'owner' }).first()
    // The card lists the roles a person holds here, highest first, as Discord's.
    await mine.click()
    const card = p.locator('.profile-sheet')
    const order = ((await owner.json('/client/state')).roles[guild] as Array<{ id: string; name: string; position: number }>).filter((r) => [captains, deck].includes(r.id)).sort((x, y) => y.position - x.position).map((r) => r.name)
    expect(order.length).toBe(2)
    expect(await card.getByRole('list', { name: 'Roles' }).getByRole('listitem').allInnerTexts()).toEqual(order)
    await p.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })
    // No longer shown separately: back under Online.
    await owner.json(`/client/guilds/${guild}/roles/${captains}`, { method: 'PATCH', json: { hoist: false } })
    await expect.poll(async () => (await list.locator('.panel-section').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim())[0]).toMatch(/^Online — \d+$/)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!ready)("a name takes the colour of the person's highest coloured role in the chat and the member list, as on Discord, and their own colour when no role has one", async () => {
  const guild = t.config.guildId
  const room = (await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name: 'colours' } })).id as string
  // Made in this order, so the later one stands lower: the hub puts a new role just under its maker's.
  const plain = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Plain' } })).id as string
  const green = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Green', color: 0x22c55e } })).id as string
  const purple = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Purple', color: 0xa855f7 } })).id as string
  const order = ((await owner.json('/client/state')).roles[guild] as Array<{ id: string; position: number; color: number }>).filter((r) => [green, purple].includes(r.id)).sort((a, b) => b.position - a.position)
  const top = `rgb(${(order[0]!.color >> 16) & 255}, ${(order[0]!.color >> 8) & 255}, ${order[0]!.color & 255})`
  const ada = await person('ada', 'Ada', guild)
  const bo = await person('bo', 'Bo', guild)
  await owner.json(`/client/guilds/${guild}/members/${ada.id}/roles`, { method: 'PUT', json: { roles: [plain, green, purple] } })
  await owner.json(`/client/guilds/${guild}/members/${bo.id}/roles`, { method: 'PUT', json: { roles: [plain] } })
  const say = async (who: TestDevice, content: string) => ((await who.json(`/client/channels/${room}/messages`, { method: 'POST', json: { content } })) as { id: string }).id
  const [fromAda, fromBo] = [await say(ada.device, 'zz-colour from Ada'), await say(bo.device, 'zz-colour from Bo')]
  const p = await open(`#/c/${room}`)
  try {
    const head = (id: string) => p.locator(`#m-${id} .message-head .author`).evaluate((el) => getComputedStyle(el).color)
    await p.locator(`#m-${fromBo}`).waitFor()
    const usual = await head(fromBo)
    // The highest coloured role, not the highest role (Plain has none) nor the lower coloured one.
    expect(await head(fromAda)).toBe(top)
    expect(usual).not.toBe(top)
    await p.getByRole('button', { name: 'Members', exact: true }).click()
    const listed = (name: string) => p.locator('.members-panel .member-line b', { hasText: new RegExp(`^${name}$`) }).first().evaluate((el) => getComputedStyle(el).color)
    await p.locator('.members-panel .member', { hasText: 'Ada' }).first().waitFor()
    expect(await listed('Ada')).toBe(top)
    // The colour follows the roles at once: without them, the name is as anyone's.
    await owner.json(`/client/guilds/${guild}/members/${ada.id}/roles`, { method: 'PUT', json: { roles: [plain] } })
    await expect.poll(() => head(fromAda), { timeout: 5000 }).toBe(usual)
    await owner.json(`/client/guilds/${guild}/members/${ada.id}/roles`, { method: 'PUT', json: { roles: [green] } })
    await expect.poll(() => head(fromAda), { timeout: 5000 }).toBe('rgb(34, 197, 94)')
    if (process.env['SHOTS']) await p.screenshot({ path: `${process.env['SHOTS']}/role-colours.png` })
    // No coloured role: the colour the person chose for themselves, as before; a role's colour comes first.
    await bo.device.json('/client/me', { method: 'PATCH', json: { color: 0xf59e0b } })
    await ada.device.json('/client/me', { method: 'PATCH', json: { color: 0xf59e0b } })
    await expect.poll(() => head(fromBo), { timeout: 5000 }).toBe('rgb(245, 158, 11)')
    expect(await head(fromAda)).toBe('rgb(34, 197, 94)')
    expect(await listed('Bo')).toBe('rgb(245, 158, 11)')
  } finally {
    await p.context().close()
  }
}, 60_000)


test.skipIf(!ready)("a message that mentions you carries Discord's highlight in the chat: a gold tint and left bar, for your name, a role of yours and @everyone, and nothing else moves", async () => {
  const guild = t.config.guildId
  const room = (await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name: 'highlights' } })).id as string
  const pilots = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Pilots', mentionable: true } })).id as string
  const others = (await owner.json(`/client/guilds/${guild}/roles`, { method: 'POST', json: { name: 'Ground crew', mentionable: true } })).id as string
  const mine = ((await owner.json('/client/state')).members[guild] as Array<{ user_id: string; roles: string[] }>).find((m) => m.user_id === t.config.ownerUserId)!.roles
  await owner.json(`/client/guilds/${guild}/members/${t.config.ownerUserId}/roles`, { method: 'PUT', json: { roles: [...mine, pilots] } })
  const noor = await person('noor', 'Noor', guild)
  const say = async (who: TestDevice, content: string) => ((await who.json(`/client/channels/${room}/messages`, { method: 'POST', json: { content } })) as { id: string }).id
  const plain = await say(noor.device, 'zz-hl nothing for anyone')
  const named = await say(noor.device, `zz-hl <@${t.config.ownerUserId}> can you look?`)
  await say(owner, 'zz-hl looking now')
  const byRole = await say(noor.device, `zz-hl <@&${pilots}> briefing at nine`)
  const notMine = await say(noor.device, `zz-hl <@&${others}> fuel is here`)
  await say(owner, 'zz-hl thanks')
  const everyone = await say(noor.device, 'zz-hl @everyone lunch')
  const own = await say(owner, 'zz-hl @everyone on my way')
  const footer = await say(noor.device, `-# *project ⋅ main ⋅ 26s ⋅ 19% ⋅ some-model* <@${t.config.ownerUserId}>`)
  const p = await open(`#/c/${room}`)
  try {
    await p.locator(`#m-${footer}`).waitFor()
    const marked = (id: string) => p.locator(`#m-${id}`).evaluate((el) => el.classList.contains('mentioned'))
    expect(await Promise.all([plain, named, byRole, notMine, everyone, own, footer].map(marked))).toEqual([false, true, true, false, true, false, false])
    // Gold, not the accent: the bar is the warning colour, the tint a tenth of it.
    const look = (id: string) => p.locator(`#m-${id}`).evaluate((el) => { const s = getComputedStyle(el); return { bar: s.boxShadow, tint: s.backgroundColor, pad: [s.paddingTop, s.paddingBottom, s.paddingLeft], height: Math.round(el.getBoundingClientRect().height), text: Math.round(el.querySelector('.markdown')!.getBoundingClientRect().left) } })
    const [gold, quiet] = [await look(named), await look(plain)]
    expect(gold.bar).toBe('rgb(229, 165, 10) 2px 0px 0px 0px inset')
    expect(gold.tint).toMatch(/^(rgba\(229, 165, 10, 0\.1\)|color\(srgb 0\.89\d* 0\.64\d* 0\.03\d* \/ 0\.1\))$/)
    expect(quiet.bar).toBe('none')
    // The row is the row it was: same padding, same height, the words in the same column, for a
    // row that starts a run (the role's) and one that continues it (the name's).
    const [head, follows] = [await look(byRole), await look(notMine)]
    expect([head.pad, head.height, head.text]).toEqual([quiet.pad, quiet.height, quiet.text])
    expect([gold.pad, gold.height, gold.text]).toEqual([follows.pad, follows.height, follows.text])
    // Under the pointer it keeps its gold.
    await p.locator(`#m-${named}`).hover()
    expect((await look(named)).tint).toBe(gold.tint)
    if (process.env['SHOTS']) await p.screenshot({ path: `${process.env['SHOTS']}/mention-highlight.png` })
  } finally {
    await p.context().close()
  }
  // A phone: the same gold, in the row the phone draws for anyone: the words' column and the avatar's place, for a row
  // that starts a run and one that continues it. Its edges are seen, so they stand 4px clear of what is in it.
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  await vocorumLook(c)
  const k = owner.cookie!.indexOf('=')
  await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const phone = await c.newPage()
  try {
    await phone.goto(`${owner.origin}/#/c/${room}`)
    await phone.locator(`#m-${footer}`).waitFor()
    const row = (id: string) => phone.locator(`#m-${id}`).evaluate((el) => {
      const s = getComputedStyle(el), box = el.getBoundingClientRect()
      const at = (q: string) => { const e = el.querySelector(q); return e ? Math.round(e.getBoundingClientRect().left - box.left) : null }
      return { marked: el.classList.contains('mentioned'), bar: s.boxShadow, pad: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft], margin: [s.marginTop, s.marginBottom], left: Math.round(box.left), width: Math.round(box.width), height: Math.round(box.height), text: at('.markdown'), avatar: at('.author-avatar') }
    })
    const same = (a: Awaited<ReturnType<typeof row>>, b: Awaited<ReturnType<typeof row>>) => expect([a.pad, a.margin, a.left, a.width, a.text, a.avatar]).toEqual([['4px', b.pad[1], '4px', b.pad[3]], b.margin, b.left, b.width, b.text, b.avatar])
    const [headGold, headPlain, nextGold, nextPlain] = [await row(byRole), await row(plain), await row(named), await row(notMine)]
    expect([headGold.marked, headPlain.marked, nextGold.marked, nextPlain.marked]).toEqual([true, false, true, false])
    expect(headGold.bar).toBe('rgb(229, 165, 10) 2px 0px 0px 0px inset')
    same(headGold, headPlain)
    same(nextGold, nextPlain)
    // The bar starts at the screen's left edge, where the row does.
    expect(headGold.left).toBe(0)
    if (process.env['SHOTS']) await phone.screenshot({ path: `${process.env['SHOTS']}/mention-highlight-phone.png` })
  } finally {
    await c.close()
  }
}, 60_000)
