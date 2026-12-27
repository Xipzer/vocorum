// One chat with a message of every kind that has words, and the way to what is on the clipboard after a copy: a real paste, in
// Chromium and WebKit alike. For the browser tests of what is copied: copy-text, copy-selection, copy-lists, copy-rows, copy-paste, copy-true.
import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder } from 'discord.js'
import { generateSnowflake } from 'discord-digital-twin/src'
import type { BrowserContext, Locator, Page } from 'playwright-core'
import { engine, type Fold, type Size } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

export const SCREENS = { phone: 'phone', iPad: { width: 1194, height: 834 }, computer: 'desktop' } satisfies Record<string, Size>
export type Screen = keyof typeof SCREENS
const PICTURE = path.resolve(import.meta.dirname, '../web/public/icon-192.png')
const VOICE = path.resolve(import.meta.dirname, '../vendor/discord-digital-twin/tests/fixtures/voice-hello.ogg')
/** Nobody here has this id. */
export const NOBODY = '123456789012345678'
export const AT = 1_798_370_400
const ANCHOR = '101'

const text = (content: string) => ({ type: 10, content }), line = { type: 14, spacing: 1, divider: true }
const button = (custom_id: string, label: string) => ({ type: 2, style: 2, label, custom_id })
const row = (...components: object[]) => ({ type: 1, components })
const box = (accent_color: number | null, ...components: object[]) => ({ type: 17, accent_color, components })
const clock = () => new Date().toISOString().slice(11, 16)

export async function fillWords(f: Fold) {
  const { hub, demo, owner } = f, guild = demo.kimaki.guild, bot = hub.options.config.botUserId
  const sam = await hub.twin.createUser({ username: 'sam', globalName: 'Sam' })
  await hub.twin.addGuildMember({ guildId: guild.id, userId: sam })
  const crew = await hub.twin.createRole({ guildId: guild.id, name: 'harbour crew', mentionable: true })
  const garden = await demo.website.threads.create({ name: 'Garden pages' })
  await garden.send('The fern is out.')
  const room = await demo.website.threads.create({ name: 'Every kind of words' })
  const ids: Record<string, string> = {}, patch: Record<string, object> = {}
  const keep = async (kind: string, sent: Promise<{ id: string }>, more?: object) => { ids[kind] = (await sent).id; if (more) patch[ids[kind]] = more }
  const said = (content: string, options: object = {}) => hub.twin.simulateUserMessage({ channelId: room.id, userId: owner, content, ...options })
  const wrote = (content: string, options: object = {}) => hub.twin.simulateUserMessage({ channelId: room.id, userId: bot, content, ...options })
  const mirrored = async (authorId: string, more: object) => { const id = generateSnowflake(); await hub.twin.mirrorMessage({ id, channelId: room.id, authorId, content: '', timestamp: new Date(), ...more } as never); return { id } }
  const cards = (...components: object[]) => room.send({ flags: 32768, components } as never)

  await keep('names', said(`<@${sam}> and <@&${crew.id}>: see <#${garden.id}>, <:anchor:${ANCHOR}> on <t:${AT}:f>, run </model:${NOBODY}>. <@${NOBODY}> was there.`))
  await keep('names in code', room.send(`Write \`<@${sam}>\` for her, or \\<@${sam}>.\n\`\`\`ts\nconst who = '<@${sam}>'\n\`\`\``))
  await keep('markdown', room.send('## The plan\n1. **Lamps** first\n2. then the *rope*\n   - a long one\n- by the pier\n\n> Mind the step.\n\n```ts\nif (dark) light()\n```\nIt is [the timetable](https://example.com/timetable), `npm test` is green.\n-# in small print'))
  await keep('table in words', room.send('Two boats:\n\n| Boat | Seats |\n|---|---:|\n| Ida | 12 |\n| Rose | 8 |'))
  await keep('password', room.send('The password is `hunter2x9` until noon.'))
  await keep('spoiler', said('The winner is ||the small boat||, by a length.'))
  await keep('apostrophe', room.send('It is the shop`s page now, and it`s green.'))
  await keep('callout', cards(box(0xf59e0b, text('**Before it goes out:** the third lamp is dark.\n- **Rope:** too short.'))))
  await keep('callout as text', room.send('<callout accent="#00d2ff">\nThe tide is **low** at noon.\n</callout>'))
  await keep('table', cards(box(null, text('Ida\n**Seats** 12\n**Price** 4'), line, text('Rose\n**Seats** 8\n**Price** 6'))))
  await keep('records', cards(box(null, text('**Boat** Ida\n**Seats** 12\n**Price** 4'), line, text('**Boat** Rose\n**Seats** 8\n**Price** 6'))))
  await keep('several parts', cards(text('First the lamps.'), box(0x00d2ff, text('Then the rope.'), line, { type: 9, components: [text('Last the paint.')], accessory: button('paint', 'Order paint') }), text('That is all.')))
  await keep('question', room.send({ content: '**Question:** Which boat goes out?', components: [row({ type: 3, custom_id: 'boat', placeholder: 'Pick a boat', options: ['Ida', 'Rose'].map((label) => ({ label, value: label })) }), row(button('other-boat', 'Another one'))] } as never))
  await keep('words and buttons', room.send({ content: 'The preview is up.', components: [row(button('keep', 'Keep it'), button('throw', 'Throw it away'))] } as never))
  await keep('card of a page', mirrored(bot, { embeds: [{ type: 'rich', color: 0x00d2ff, url: 'https://example.com/deploys/43', title: 'Deploy 43 finished', description: 'Shipped to the **harbour**.', author: { name: 'Harbour CI' }, fields: [{ name: 'Branch', value: 'main', inline: true }, { name: 'Tests', value: '212 passed', inline: true }], footer: { text: 'took a minute' } }] }))
  await keep('link and its card', mirrored(owner, { content: 'A useful page https://example.org/reading', embeds: [{ type: 'rich', url: 'https://example.org/reading', title: 'Reading list', description: 'For the weekend' }] }))
  await keep('link alone', mirrored(owner, { content: 'https://example.org/film', embeds: [{ type: 'video', url: 'https://example.org/film', title: 'A walk round the harbour', provider: { name: 'Films' } }] }))
  await keep('forwarded', mirrored(owner, { passthrough: { message_reference: { type: 1, message_id: '1', channel_id: demo.kimaki.id }, message_snapshots: [{ message: { content: `The timetable is with <@${sam}>.`, timestamp: new Date().toISOString(), attachments: [], embeds: [] } }] } }))
  await keep('relayed', wrote(`-# » **CLI:** Two of the pictures are too wide, so I cut them.\n-# from studio · thread ${garden.id}`, { extra: { writer: { machine: 'studio', thread: garden.id } } }))
  await keep('merged', wrote(`-# » Merged 2 queued messages\n-# **CLI** ${clock()}: The fern costs 12.\n-# **CLI** ${clock()}: The page is up.\n-# Merged into one queued message`))
  await keep('steps', room.send('┣ bash _Deploy the shop_'))
  await room.send('┣ write _lamps.md_ (12 lines)')
  await keep('answer with a footer', room.send('All lit.\n-# *harbour ⋅ main ⋅ 3m 11s ⋅ 62% ⋅ claude-opus-5-6#high ⋅ build*'))
  await keep('voice note', said('Meet me beside the blue gate.', { flags: 8192 }), { voice_note: {} })
  const clip = await hub.attachments.save({ id: ids['voice note']!, filename: 'clip.ogg', contentType: 'audio/ogg', data: fs.readFileSync(VOICE), uploadedBy: 'fixture' }), at = new URL(clip.url)
  await keep('voice note that plays', said('Bring the long rope.', { flags: 8192 }), { voice_note: { attachment_id: clip.id }, attachments: [{ id: clip.id, filename: 'clip.ogg', size: 5000, url: at.pathname + at.search, content_type: 'audio/ogg', duration_secs: 1 }] })
  await keep('text file', room.send({ files: [new AttachmentBuilder(Buffer.from('export const lamps = 3\nexport const rope = 40'), { name: 'harbour.ts' })] }))
  await keep('file', room.send({ files: [new AttachmentBuilder(Buffer.alloc(4096, 7), { name: 'release-build.zip' })] }))
  await keep('words and a file', room.send({ content: 'The build is **here**.', files: [new AttachmentBuilder(Buffer.alloc(4096, 7), { name: 'release-build.zip' })] }))
  await keep('picture alone', room.send({ files: [new AttachmentBuilder(PICTURE, { name: 'harbour.png' })] }))
  await keep('poll', room.send({ poll: { question: { text: 'Which day suits you?' }, answers: [{ text: 'Monday' }, { text: 'Friday' }], duration: 24, allowMultiselect: false } } as never))
  await keep('sticker', said(''), { sticker_items: [{ id: '71', name: 'Happy boat', format_type: 1 }] })
  await keep('permission', room.send({ content: '⚠️ **Permission Required**\n**Type:** `bash`\n**Pattern:** `vocorum devices revoke laptop`', components: [row(button('permission_once:x', 'Accept'), button('permission_always:x', 'Accept Always'), button('permission_reject:x', 'Deny'))] } as never))
  await keep('run that failed', room.send({ content: '-# ✗ ECONNREFUSED: Unable to connect. Is the computer able to access the url?', components: [row(button('run-resume:a7:network', 'Resume'))] } as never))
  await keep('private reply', room.send('**Studio**\n- Workspace · active'), { private_reply: true })
  await keep('pinned line', mirrored(owner, { type: 6, messageReference: { message_id: ids['names'], channel_id: room.id } }))
  await keep('joined line', mirrored(sam, { type: 7 }))
  await keep('renamed line', mirrored(owner, { type: 4, content: 'Every kind of words' }))
  await keep('emoji and a spoiler', said('👍 The winner is ||the small boat||.'))
  await keep('covered box', cards({ ...box(0xf59e0b, text('The small boat **won**.')), spoiler: true }))
  await keep('workspace card', room.send('Harbour plan'), { workspace: { item: 'plan', v: 2, kind: 'doc', title: 'Harbour plan' } })
  await keep('keys asked for', room.send('Needs a key for deploying the shop: `RENDER_API_KEY`'), { secret_ask: { id: 'ask1', machine: 'studio', names: ['RENDER_API_KEY'], why: 'deploying the shop', user_id: owner, state: 'open' } })
  await keep('answered question', room.send('-# clicked "Ida"'))
  await keep('model receipt', room.send('Model set for this session:\n**Anthropic** / **claude-opus-5-6** (high)\n`anthropic/claude-opus-5-6 (high)`\nIt takes effect with your next message.'), { interaction: { id: '1', name: 'model', user: { id: owner, username: 'owner' } } })
  await keep('a call', mirrored(sam, { type: 3 }), { call: { participants: [owner, sam], ended_timestamp: new Date(Date.now() + 300_000).toISOString() } })
  await keep('job card', room.send('**Model downloads** · 33 of 304 GB · 10% · 8 files'))
  await fetch(`${f.origin}/hub/jobs/${room.id}/models`, { method: 'PUT', headers: { authorization: `Bot ${demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'Model downloads', value: 33, max: 304, unit: 'GB', detail: '8 files', message_id: ids['job card'], state: 'running' }) })
  await keep('plain', room.send('The harbour is open on Friday.'))
  // The same two in a channel of its own, for the lists that show a message elsewhere: one of words, one of components.
  const quay = await guild.channels.create({ name: 'quay', type: 0, parent: demo.kimaki.parentId! }) as typeof demo.kimaki
  const started = await quay.send(`The **first prompt** of it, for <@${sam}>.`), work = await started.startThread({ name: 'Paint the quay' })
  await work.send('Painted.')
  const lines = { words: (await quay.send(`<@${owner}> the **third lamp** waits for <@${sam}>.`)).id, callout: (await quay.send({ flags: 32768, components: [box(0xf59e0b, text(`<@${owner}> **Harbour report:** the tide is *low* for <@${sam}>.`))] } as never)).id }
  const device = await pairedDevice(hub, 'copies'), soon = Date.now() + 7_200_000
  for (const id of Object.values(lines)) {
    await (await quay.messages.fetch(id)).pin()
    await device.json(`/client/bookmarks/${quay.id}/${id}`, { method: 'PUT' })
    await device.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: quay.id, message_id: id, at: soon } })
  }
  await device.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: quay.id, content: `Ask <@${sam}> for the **rope**.`, at: soon } })
  await hub.search.flush()
  await hub.events.flush()
  return { room, garden, sam, crew, ids, patch, quay, work, lines }
}
export type Filled = Awaited<ReturnType<typeof fillWords>>

/** The chat with every kind, or the other one, on one screen. */
export async function openWords(f: Fold, s: Filled, screen: Screen, chat = s.room.id) {
  const touch = screen !== 'computer', p = await f.page(SCREENS[screen], {}, { touch, ios: touch, motion: 'reduced' })
  if (engine === 'chromium') await p.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  else await p.addInitScript(handing)
  await p.route('**/client/emojis/*', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="7"/></svg>' }))
  await p.route('**/stickers/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>' }))
  await p.route(`**/client/channels/${s.room.id}/messages?*`, async (r) => {
    const response = await r.fetch(), body = await response.json() as { messages: Array<{ id: string }> }
    for (const m of body.messages) Object.assign(m, s.patch[m.id])
    await r.fulfill({ response, json: body })
  })
  await f.go(p, `#/c/${chat}`)
  await p.locator(`#m-${chat === s.room.id ? s.ids['plain'] : s.lines.callout}`).waitFor()
  return p
}

const readers = new WeakMap<BrowserContext, Promise<Page>>()
/** What a paste gives now, as words and as a formatted text, taken by a page of its own: the app hears nothing of it. */
export async function clipboard(p: Page) {
  const context = p.context()
  if (!readers.has(context)) readers.set(context, (async () => {
    const page = await context.newPage()
    await page.setContent('<div id="in" contenteditable></div>')
    await page.evaluate(() => {
      const w = globalThis as unknown as { document: any; pasted?: { text: string; html: string } }
      w.document.getElementById('in').addEventListener('paste', (e: any) => { w.pasted = { text: e.clipboardData.getData('text/plain'), html: e.clipboardData.getData('text/html') } })
    })
    return page
  })())
  const reader = (await readers.get(context))!, into = reader.locator('#in')
  await into.evaluate((el) => { (el as any).innerHTML = 'x'; delete (globalThis as any).pasted; (el as any).focus() })
  await reader.keyboard.press('Control+a')
  await reader.keyboard.press('Control+v')
  await reader.waitForFunction(() => 'pasted' in globalThis)
  const { text, html } = await reader.evaluate(() => (globalThis as unknown as { pasted: { text: string; html: string } }).pasted)
  return { text, html: engine === 'webkit' ? await p.evaluate(() => (globalThis as unknown as { handed?: Promise<string> }).handed ?? '') : html }
}
/** The WebKit of these tests pastes words alone: their look is taken where the app hands it over. */
const handing = () => {
  const w = globalThis as any, clipboard = w.navigator.clipboard, write = clipboard?.write.bind(clipboard)
  w.addEventListener('copy', (e: any) => { w.handed = e.clipboardData.getData('text/html') })
  if (clipboard) clipboard.write = (items: any[]) => {
    w.handed = items[0].types.includes('text/html') ? items[0].getType('text/html').then((blob: any) => blob.text()) : ''
    return write(items)
  }
}
/** What a copy has put there, once the app says so. */
export async function copiedNow(p: Page) {
  await p.getByRole('status').filter({ hasText: /^Copied$/ }).waitFor()
  return (await clipboard(p)).text
}
/** Nothing of an earlier copy is taken for this one's. */
export async function emptied(p: Page) {
  await p.evaluate(() => { delete (globalThis as any).handed; const d = (globalThis as any).document, once = (e: any) => { e.preventDefault(); e.stopImmediatePropagation(); e.clipboardData.setData('text/plain', 'nothing copied') }; d.defaultView.addEventListener('copy', once, { capture: true, once: true }); const s = d.getSelection(), r = d.createRange(); r.selectNodeContents(d.querySelector('.composer') ?? d.body); s.removeAllRanges(); s.addRange(r); d.execCommand('copy'); s.removeAllRanges() })
}

/** The words of a menu's lines, or none where nothing opens: a right click, or a finger's hold, on these words of a row. */
export async function menuOn(p: Page, row: Locator, words?: string) {
  await row.evaluate((el, words) => {
    const at = el as any, doc = at.ownerDocument, walk = doc.createTreeWalker(at, 4)
    let on = at
    if (words) for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue.includes(words)) { on = n.parentElement; break }
    on.scrollIntoView({ block: 'center' })
    const r = on.getBoundingClientRect(), w = doc.defaultView
    on.dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + 4, clientY: r.top + 4 }))
  }, words)
  await p.getByRole('menuitem').first().waitFor({ timeout: 1500 }).catch(() => {})
  return p.getByRole('menuitem').evaluateAll((all) => all.map((el) => (el as unknown as { innerText: string }).innerText.trim().split('\n')[0]!).filter(Boolean))
}

/** Lights what stands from the first of these words to the last, each in the row it names; without words, from the row's first or to
 *  its last drawn one. Gives the middle of the first line of it, to press on. */
export const lit = (p: Page, from: [row: string, words?: string], to = from) => p.evaluate(({ from, to }) => {
  const { document: doc, NodeFilter: filter } = globalThis as any
  const texts = ([row]: [string, string?]) => {
    const all: any[] = [], walk = doc.createTreeWalker(doc.querySelector(row), filter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.data.trim() && n.parentElement.checkVisibility({ visibilityProperty: true }) && !n.parentElement.closest('.message-head, .row-time, .visually-hidden, .message-actions')) all.push(n)
    return all
  }
  const at = (end: [string, string?], last: boolean) => {
    const all = texts(end), words = end[1], node = words ? all.find((n) => n.data.includes(words)) : last ? all.at(-1) : all[0]
    if (!node) throw new Error(`Not there: ${end.join(' ')}`)
    return [node, words ? node.data.indexOf(words) + (last ? words.length : 0) : last ? node.data.length : 0]
  }
  const [start, begin] = at(from, false), [stop, end] = at(to, true), selection = doc.getSelection()
  start.parentElement.scrollIntoView({ block: 'center' })
  selection.removeAllRanges()
  selection.setBaseAndExtent(start, begin, stop, end)
  const line = [...selection.getRangeAt(0).getClientRects()].find((r: any) => r.width > 1)
  return { x: line.left + Math.min(6, line.width / 2), y: line.top + line.height / 2 }
}, { from, to })
/** The keys of a copy. WebKit takes them only as the command they stand for. */
export async function keysCopy(p: Page) {
  if (engine === 'chromium') await p.keyboard.press('Control+c')
  else await p.evaluate(() => (globalThis as any).document.execCommand('copy'))
  return clipboard(p)
}
/** The words of a formatted text without what each engine puts around them. */
export const bare = (html: string) => html.replace(/<\/?(?:html|head|body)>|<meta[^>]*>|<!--.*?-->/g, '').replace(/&#38;/g, '&amp;').replace(/&#60;/g, '&lt;').replace(/&#62;/g, '&gt;').replace(/&#34;/g, '"').trim()
