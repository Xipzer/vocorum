// The chat on a phone next to Discord's iPhone app (a 440pt-wide capture at 3x, 1pt = 1 CSS px):
// rows, replies, pictures, link previews, reactions, day lines and the typing line.
// PHONE_SHOTS=<prefix> takes stills of the scene into $HUB_SCREENSHOTS.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { chromium, type Browser, type Page } from 'playwright-core'
import { AttachmentBuilder, type Message } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const shots = process.env['HUB_SCREENSHOTS'] ?? os.tmpdir()
const prefix = process.env['PHONE_SHOTS']
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
const phone = { width: 440, height: 956 }

function png(width: number, height: number, [r, g, b]: [number, number, number]) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.alloc(1 + width * 3); for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3)
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}
const picture = (name: string, colour: [number, number, number], w = 800, h = 800) => new AttachmentBuilder(png(w, h, colour), { name })

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let browser: Browser
const m: Record<string, Message | { id: string }> = {}
let thread: { id: string }

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub, 'iphone'); demo = await startDemoBot(t.hub); browser = await chromium.launch({ executablePath: chrome })
  const ch = demo.website, me = t.hub.options.config.ownerUserId
  const say = (content: string, extra: Record<string, unknown> = {}) => t.hub.twin.simulateUserMessage({ channelId: ch.id, userId: me, content, ...extra })
  m.first = await say('Can you check the oven log and tell me how many loaves the corner shop bakes?')
  m.second = await say('The order list is in the recipes folder now.')
  m.answer = await ch.send('The corner shop bakes **about 62 loaves a day**, not 90. The summer weeks ran at 75 a day, so the oven has room for 15.\n\nI saved the chart next to the order list.\n-# *master ⋅ 2m 05s ⋅ 20% ⋅ claude-opus-5-5*')
  m.reply = await say('Good. Which weekdays are busiest now?', { messageReference: { message_id: m.answer.id, channel_id: ch.id } })
  m.pictures = await ch.send({ content: 'The three charts:', files: [picture('a.png', [40, 110, 170]), picture('b.png', [170, 80, 40]), picture('c.png', [50, 150, 80])] })
  m.link = await ch.send({ content: 'https://docs.example/guide', embeds: [{ title: 'Setting up the hub', url: 'https://docs.example/guide', description: 'How to set up the hub on one computer, then add phones and laptops over the private network.', color: 0x3ba55d }] })
  m.reacted = await ch.send('Fridays and Saturdays are the busiest, both above 80 a day.')
  m.quiet = await ch.send('-# prompt cache miss: 5k of 140k tokens cached, 20m 10s after the last request')
  m.quoted = await say('Thanks, that is clear.', { messageReference: { message_id: m.answer.id, channel_id: ch.id } })
  m.plain = await ch.send('-# Queued message sent\n-# The summer weeks ran at 75 a day and the winter ones at about 62, so the oven can take another 15 a day at most.\nNoted. I will put the chart in the baking plan and tell you when it is done.')
  const starter = await say('Loaf counts for the baking plan')
  const created = await ch.threads.create({ name: 'Little rolls and tins of fruit, trays for a big market', startMessage: starter.id })
  await created.send('The counts are in the baking plan.')
  thread = created
  const react = (id: string, emoji: string) => owner.json(`/client/channels/${ch.id}/messages/${id}/reactions/${encodeURIComponent(emoji)}`, { method: 'PUT' })
  await react(m.reacted.id, '👍'); await react(m.reacted.id, '👀')
}, 90_000)

afterAll(async () => { if (ready) { await browser.close(); await demo.stop(); await t.cleanup() } })

async function open(hash = `#/c/${demo.website.id}`, desktop = false, touch = phone): Promise<Page> {
  const ctx = await browser.newContext({ viewport: desktop ? { width: 1440, height: 900 } : touch, isMobile: !desktop, hasTouch: !desktop, deviceScaleFactor: desktop ? 1 : 3, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const k = owner.cookie!.indexOf('='); await ctx.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/${hash}`)
  await page.locator('.chat-history .message').first().waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('.messages img')].every((i) => (i as HTMLImageElement).complete))
  return page
}
const shot = async (page: Page, name: string) => { if (prefix) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(shots, `${prefix}-${name}.png`) }) } }
// Puts a message's top `y` px below the chat's top.
const place = (page: Page, id: string, y: number) => page.evaluate(([id, y]) => {
  const list = document.querySelector('.messages')!, el = document.getElementById(`m-${id}`)!
  list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - Number(y); list.dispatchEvent(new Event('scroll'))
}, [id, y] as const)

// Where a line of text sits: the baseline of an element's first line, by a probe set on it.
const rows = (page: Page, id: string) => page.evaluate((id) => {
  const el = document.getElementById(`m-${id}`)!, r = (e: Element | null) => e ? e.getBoundingClientRect() : null
  const baseline = (e: Element | null) => {
    if (!e) return null
    const probe = document.createElement('i'); probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'
    e.prepend(probe); const y = probe.getBoundingClientRect().top; probe.remove(); return y
  }
  const top = el.getBoundingClientRect().top, round = (v: number | null | undefined) => v == null ? null : Math.round(v * 10) / 10
  const md = el.querySelector('.message-body .markdown')
  const prev = el.previousElementSibling
  return {
    avatar: round(r(el.querySelector('.message-head .avatar'))?.top! - top), avatarSize: r(el.querySelector('.message-head .avatar'))?.width ?? null,
    head: round(r(el.querySelector('.message-head'))?.top! - top), name: round(baseline(el.querySelector('.message-head .author'))! - top), time: round(baseline(el.querySelector('.message-head .message-time'))! - top),
    tag: el.querySelector('.bot-tag') ? round(r(el.querySelector('.bot-tag'))!.top - top) : null,
    lineHeight: md ? getComputedStyle(md.querySelector('.paragraph, p, div') ?? md).lineHeight : null,
    subtext: [...el.querySelectorAll('.markdown > .subtext')].map((s) => ({ lh: getComputedStyle(s).lineHeight, top: round(s.getBoundingClientRect().top - top), h: s.getBoundingClientRect().height })),
    gapAbove: prev ? round(top - prev.getBoundingClientRect().bottom) : null,
    reply: el.querySelector('.reply-preview') ? {
      box: (({ top: t, height }) => ({ top: round(t - top), height }))(r(el.querySelector('.reply-preview'))!),
      avatar: (({ top: t, width, left }) => ({ top: round(t - top), width, left }))(r(el.querySelector('.reply-avatar .avatar'))!),
      spine: (({ top: t, bottom, left, right }) => ({ top: round(t - top), bottom: round(bottom - top), left, right }))(r(el.querySelector('.reply-spine'))!),
      lh: getComputedStyle(el.querySelector('.reply-line') ?? el.querySelector('.reply-preview')!).lineHeight,
    } : null,
  }
}, id)
const header = (page: Page) => page.evaluate(() => {
  const r = (s: string) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top, left: b.left, bottom: b.bottom, height: b.height, width: b.width } }
  const glass = r('.chat-actions .icon-button[aria-label="Search messages"] > svg')
  return { header: r('.chat-header'), title: r('.chat-title'), titleFont: getComputedStyle(document.querySelector('.chat-title')!).fontSize, sub: r('.chat-sub'), glass: glass && [glass.left + glass.width / 2, glass.top + glass.height / 2], placeholder: document.querySelector('.composer textarea')?.getAttribute('placeholder') }
})

test.skipIf(!ready)('phone chat: the scene, measured', async () => {
  const page = await open()
  const dump: Record<string, unknown> = { header: await header(page) }
  // As Discord's iPhone header: "# name ›", the glyph and the chevron shown, in the title's own button.
  expect(await page.locator('.chat-header .chat-title').evaluate((el) => [...el.querySelectorAll('svg')].map((g) => [g.getAttribute('class'), getComputedStyle(g).display !== 'none']))).toEqual([['title-icon', true], ['title-more', true]])
  for (const k of ['first', 'second', 'answer', 'reply', 'pictures', 'reacted', 'quiet', 'quoted', 'plain']) dump[k] = await rows(page, m[k]!.id)
  await page.locator('.messages').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await shot(page, 'bottom')
  await place(page, m.answer!.id, 8)
  await shot(page, 'rows')
  await place(page, m.reacted!.id, 8)
  await shot(page, 'replies')
  await demo.website.sendTyping()
  await page.locator('.messages').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await page.locator('.footer .footer-line').first().waitFor().catch(() => {})
  await shot(page, 'typing')
  await page.context().close()
  const t = await open(`#/c/${thread.id}`)
  dump['thread'] = await header(t)
  await shot(t, 'thread')
  await t.context().close()
  fs.writeFileSync(path.join(shots, `${prefix ?? 'phone-chat'}-dump.json`), JSON.stringify(dump, null, 1))
  if (process.env['PHONE_SHOTS'] === 'before') return
  type Rows = Awaited<ReturnType<typeof rows>>
  type Head = Awaited<ReturnType<typeof header>>
  const [channel, threaded] = [dump['header'] as Head, dump['thread'] as Head]
  const row = (k: string) => dump[k] as Rows

  // Header: 56pt under the status bar; an 18pt title, the subtitle 3pt under it; the glass
  // centred 32pt in from the right edge and on the header's middle. Ours: arrow and badge.
  for (const h of [channel, threaded]) {
    expect(h.header!.height).toBe(56)
    expect(h.titleFont).toBe('18px')
    expect(h.glass![0]).toBe(phone.width - 32)
    expect(Math.abs(h.glass![1]! - 28)).toBeLessThanOrEqual(0.5)
  }
  expect(threaded.sub!.top - threaded.title!.bottom).toBe(3)
  // A thread is named in quotes in the message box; a long name loses its end and the closing quote.
  expect(threaded.placeholder).toBe('Message "Little rolls and tins…')
  expect(channel.placeholder).toBe('Message #website')

  // Rows: the avatar level with the top of the name line, the time on the name's baseline, the
  // tag 3pt under the avatar's top; text on a 21pt line; 19pt between two groups' lines, a row's own 1.5 on both sides part of it.
  for (const k of ['first', 'answer', 'pictures', 'plain']) {
    const r = row(k)
    expect(r.avatar).toBe(r.head)
    expect(r.time).toBe(r.name)
    expect(r.gapAbove).toBe(16)
    if (r.tag !== null) expect(r.tag - r.avatar!).toBe(3)
  }
  for (const k of ['first', 'answer', 'reacted']) expect(row(k).lineHeight).toBe('21px')
  // Subtext on a 19pt line, alone too, and 2pt between two subtext lines.
  expect(row('quiet').subtext).toEqual([{ lh: '19px', top: 1.5, h: 38 }])
  const [one, two] = row('plain').subtext
  expect([one!.lh, two!.lh, one!.h, two!.top! - one!.top!]).toEqual(['19px', '19px', 19, 21])

  // A reply: two 19pt lines of 14pt text after an 18pt picture; the spine leaves level with the
  // picture's middle and stops 3pt above the avatar, which sits 4pt under the reply.
  for (const k of ['reply', 'quoted']) {
    const r = row(k), reply = r.reply!, top = reply.box.top!
    expect(reply.lh).toBe('19px')
    expect(reply.box.height).toBe(38)
    expect(reply.avatar).toEqual({ top: top - 0.5, width: 18, left: 68 })
    expect(reply.spine.top).toBe(top + 7.5)
    expect([reply.spine.left, reply.spine.right]).toEqual([36, 64])
    expect(r.avatar).toBe(top + reply.box.height + 4)
    expect(reply.spine.bottom).toBe(r.avatar! - 3)
    expect(r.time).toBe(r.name)
  }
}, 120_000)

// Discord's iPhone (capture 022: 45pt from one two-line message to the next) and iPad (both ways up: 24 from
// one line to the next, a face 19 under the words before it) set the same rows. Ours stood 6 apart on the phone, and the
// iPad had the computer's rows.
for (const [name, size] of [['phone', phone], ['iPad', { width: 1032, height: 1376 }]] as const) {
  test.skipIf(!ready)(`${name}: one message stands 3pt under the next of the same author, a group 19`, async () => {
    const page = await open(undefined, false, size)
    try {
      expect(await page.evaluate(([first, second, answer]) => {
        const words = (id: string) => document.querySelector(`#m-${id} .markdown .paragraph`)!.getBoundingClientRect(), face = document.querySelector(`#m-${answer} .message-head .avatar`)!.getBoundingClientRect()
        const list = document.querySelector('.messages')!.getBoundingClientRect(), line = parseFloat(getComputedStyle(document.querySelector(`#m-${second} .markdown .paragraph`)!).lineHeight)
        const near = (n: number) => Math.round(n * 10) / 10, box = document.querySelector('.composer textarea')!
        return { line, inset: near(words(second!).left - list.left), next: near(words(second!).top - words(first!).bottom), group: near(document.querySelector(`#m-${answer} .message-head`)!.getBoundingClientRect().top - words(second!).bottom), face: near(face.width), written: near(box.getBoundingClientRect().left + parseFloat(getComputedStyle(box).paddingLeft) - list.left) }
      }, [m.first!.id, m.second!.id, m.answer!.id])).toEqual({ line: 21, inset: 68, next: 3, group: 19, face: 40, written: name === 'phone' ? 69 : 68 })
    } finally { await page.context().close() }
  }, 60_000)
}

// Where every part of the chat is drawn on a desktop, to hold it unchanged by the phone's rules.
test.skipIf(!ready)('desktop: the chat is laid out as before', async () => {
  const page = await open(`#/c/${demo.website.id}`, true)
  await place(page, m.answer!.id, 8)
  const parts = await page.evaluate(() => [...document.querySelectorAll('.chat-header, .chat-title, .chat-actions .icon-button, .message, .message-head > *, .avatar, .reply-preview, .reply-preview *, .markdown, .subtext, .composer-box')]
    .map((el) => { const r = el.getBoundingClientRect(); return `${el.className} ${Math.round(r.left * 10) / 10} ${Math.round(r.top * 10) / 10} ${Math.round(r.width * 10) / 10} ${Math.round(r.height * 10) / 10}` }).join('\n'))
  fs.writeFileSync(path.join(shots, `${prefix ?? 'phone-chat'}-desktop.txt`), parts)
  if (prefix) await page.screenshot({ path: path.join(shots, `${prefix}-desktop.png`) })
  if (process.env['PHONE_SHOTS'] !== 'before') {
    // As it was: a 49px header (Discord's), 16/22 text, one 22px reply line with a 16px picture, the old
    // placeholder, the avatar 2px under the top of the name line and groups 17px apart.
    const r = await rows(page, m.quoted!.id), a = await rows(page, m.answer!.id), h = await header(page)
    expect([h.header!.height, h.titleFont]).toEqual([49, '16px'])
    expect(a.lineHeight).toBe('22px')
    expect([a.avatar! - a.head!, a.gapAbove]).toEqual([2, 17])
    expect([r.reply!.box.height, r.reply!.avatar.width, r.reply!.lh]).toEqual([22, 16, '18px'])
    expect(await page.locator(`#m-${m.quoted!.id} .reply-line`).evaluate((el) => getComputedStyle(el).display)).toBe('contents')
    expect(h.placeholder).toBe('Message #website')
  }
  await page.context().close()
}, 60_000)

// The scene above has nobody with a picture: with one, the line above a reply was 4 px higher, and so above every agent's.
test.skipIf(!ready)('phone chat: the line above a reply is as high with a picture as without', async () => {
  const ch = await demo.website.guild.channels.create({ name: 'pictures', parent: demo.website.parentId }), long = 'A long line of words that goes on for two lines on a phone, so that the line above its reply has two lines as well.'
  for (const [id, name, avatar] of [['970000000000000001', 'Sam', null], ['970000000000000002', 'Mia', 'h4sh']] as const) {
    await t.hub.twin.mirrorUser({ id, username: name.toLowerCase(), globalName: name, avatar })
    await t.hub.twin.mirrorMember({ guildId: t.hub.options.config.guildId, userId: id })
    if (avatar) await t.hub.settings.setMirroredAvatar(id, png(64, 64, [40, 110, 170]))
    const asked = await t.hub.twin.simulateUserMessage({ channelId: ch.id, userId: id, content: long })
    await ch.send({ content: `An answer to ${name}`, reply: { messageReference: asked.id } })
  }
  const p = await open(`#/c/${ch.id}`)
  try {
    const reads = (name: string) => p.locator('.message', { hasText: `An answer to ${name}` }).locator('.reply-preview').evaluate((el) => {
      const face = el.querySelector('.avatar')!, own = el.getBoundingClientRect(), at = face.getBoundingClientRect()
      return { picture: face instanceof HTMLImageElement && face.naturalWidth > 0, height: own.height, face: [at.top - own.top, at.height] }
    })
    await expect.poll(() => reads('Mia')).toEqual({ picture: true, height: 38, face: [-0.5, 18] })
    expect(await reads('Sam')).toEqual({ picture: false, height: 38, face: [-0.5, 18] })
  } finally { await p.context().close() }
}, 60_000)
