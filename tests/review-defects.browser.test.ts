// The built PWA in headless Chromium: defects found by reading the app beside Discord,
// one test each. Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MessageFlags, type TextChannel } from 'discord.js'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { MESSAGE_MAX } from '../src/limits.ts'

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
    await modal.locator('.error', { hasText: "The bot didn't answer" }).waitFor()
    expect(await modal.locator('textarea').inputValue()).toBe('rebase, then squash the fixups')

    // The submit never reaches the hub.
    await p.route('**/client/interactions', (route) => route.abort())
    await submit.click()
    await expect.poll(() => modal.locator('.error').innerText()).not.toContain("didn't answer")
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

test.skipIf(!ready)('a long message sends whole up to the limit and not at all past it: the count shows for the last 200 and Send is off', async () => {
  const p = await open(`#/c/${demo.website.id}`)
  try {
    const box = p.locator('.composer textarea')
    const count = p.locator('.composer .char-count')
    const send = p.getByRole('button', { name: 'Send', exact: true })
    await box.fill('b'.repeat(MESSAGE_MAX - 200))
    await expect.poll(() => count.innerText()).toBe('200')
    await box.fill('b'.repeat(MESSAGE_MAX - 201))
    await expect.poll(() => count.count()).toBe(0)
    expect(await send.isEnabled()).toBe(true)

    await box.fill('b'.repeat(MESSAGE_MAX + 1))
    await expect.poll(() => count.innerText()).toBe('-1')
    await box.press('Enter')
    await expect.poll(() => send.isDisabled()).toBe(true)
    // One character fewer and it goes, every character of it.
    await box.press('End')
    await box.press('Backspace')
    await expect.poll(() => count.innerText()).toBe('0')
    await send.click()
    await expect.poll(() => box.inputValue()).toBe('')
    await expect.poll(async () => ((await owner.json(`/client/channels/${demo.website.id}/messages`)).messages as Array<{ content: string }>).filter((m) => /^b+$/.test(m.content)).map((m) => m.content.length)).toEqual([4000])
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

    // Friends: the two people in it.
    await visit(p, `${owner.origin}/#/c/${lounge}`)
    await p.locator('.sidebar .channel.active', { hasText: 'lounge' }).waitFor()
    await p.locator('.members-panel .member', { hasText: 'Robin' }).waitFor()
    expect((await members()).length).toBe(2)

    // A direct message (the open list follows the chat): you and the other person.
    await visit(p, `${owner.origin}/#/c/${dm}`)
    await p.getByPlaceholder('Message @Robin').waitFor()
    await p.locator('.members-panel .member', { hasText: 'Robin' }).waitFor()
    expect((await members()).length).toBe(2)
  } finally {
    await p.context().close()
  }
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
    // Sam can read it and may not unarchive it: the bar says archived, with no button.
    await theirs.locator('.archived-bar', { hasText: 'This session is archived.' }).waitFor()
    expect(await theirs.locator('.archived-bar').getByRole('button', { name: 'Unarchive' }).count()).toBe(0)

    // The owner may. A refusal is shown, and the next press goes through.
    const unarchive = mine.locator('.archived-bar').getByRole('button', { name: 'Unarchive' })
    await mine.route(`**/client/channels/${id}`, (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"The hub is restarting"}' }) : route.continue()))
    await unarchive.click()
    await mine.locator('.archived-bar [role=alert]', { hasText: 'The hub is restarting' }).waitFor()
    await mine.unroute(`**/client/channels/${id}`)
    await unarchive.click()
    await mine.locator('.composer textarea').waitFor()
    expect(await mine.locator('[role=alert]').count()).toBe(0)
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
    await expect.poll(() => p.evaluate((key) => localStorage.getItem(key), `draft:${demo.kimaki.id}`)).toBe('half a thought')
    await expect.poll(() => p.evaluate(() => ['seen', 'recent-channels', 'guild'].filter((key) => localStorage.getItem(key) === null))).toEqual([])
    // An unsent voice note as the recorder keeps one, a file left in a draft, recent emoji, an open board, a draft from an older build,
    // a text size, and a call's speaker (the device's) and mute (the person's).
    await p.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          localStorage.setItem('emoji:recent', '["🔥"]')
          localStorage.setItem('board-open:1:2', 'open')
          localStorage.setItem('chatFont', '18')
          localStorage.setItem('voice:output', 'desk-speakers')
          localStorage.setItem('voice:mute', '1')
          sessionStorage.setItem('draft:1', 'an older draft')
          const open = indexedDB.open('vocorum-voice-drafts', 2)
          open.onupgradeneeded = () => ['drafts', 'files'].forEach((name) => open.result.objectStoreNames.contains(name) || open.result.createObjectStore(name, { keyPath: 'key' }))
          open.onerror = () => reject(open.error)
          open.onsuccess = () => {
            const tx = open.result.transaction('drafts', 'readwrite')
            tx.objectStore('drafts').put({ key: 'note', blob: new Blob(['x']), name: 'voice-message.webm' })
            open.result.transaction('files', 'readwrite').objectStore('files').put({ key: 'draft:1', files: [{ key: 'f', name: 'shot.png', description: '', spoiler: false, file: { name: 'shot.png', type: 'image/png', lastModified: 0 }, blob: new Blob(['x']) }] })
            tx.oncomplete = () => (open.result.close(), resolve())
          }
        }),
    )
    await p.locator('.user-panel-me').click()
    await p.locator('.menu-pop').getByRole('button', { name: 'Hyper pink' }).click()
    await p.locator('.menu-pop').getByRole('button', { name: 'Sign out' }).click()
    await p.getByLabel('Pairing code').waitFor()

    const device_only = ['accent', 'chatFont', 'groupSpace', 'messageDisplay', 'theme', 'column:rail', 'column:side', 'voice:output', 'voice:input', 'perf']
    const left = await p.evaluate(async () => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage), accent: localStorage.getItem('accent'), font: localStorage.getItem('chatFont'), speaker: localStorage.getItem('voice:output'), databases: (await indexedDB.databases()).map((d) => d.name) }))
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
    // It arrived: the server rail shows the unread conversation.
    await p.locator('.rail a.rail-item.unread[title="Dana"]').waitFor()
    await erin.device.json(`/client/channels/${heard}/messages`, { method: 'POST', json: { content: 'lunch at one?' } })
    await p.locator('.notice', { hasText: 'lunch at one?' }).waitFor()
    expect(await shown()).toEqual(['lunch at one?'])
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
