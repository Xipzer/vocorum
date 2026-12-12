// Private, disposable hub; its registered bot publishes and edits a real
// attachment. The browser uses the normal paired-device session and event bus.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type BrowserContext } from 'playwright-core'
import { expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { startDemoBot } from './demo-bot.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor, visit } from './helpers.ts'
import type { BoardPage } from '../web/src/board-document.ts'

// The Workspace popover (phase 0) hides the old board panel and its typed blocks; phase 3 deletes them and these tests.
const OLD_BOARD_HIDDEN = true

const dist = process.env['VOCORUM_BOARD_WEB'] || path.resolve(import.meta.dirname, '../web/dist')
function chromiumPath() {
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  return process.env['PLAYWRIGHT_CHROMIUM'] || (fs.existsSync(cache) && fs.readdirSync(cache).filter(d => /^chromium-\d+$/.test(d)).sort((a,b) => Number(b.slice(9))-Number(a.slice(9))).map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(p => fs.existsSync(p))) || undefined
}

test.skipIf(OLD_BOARD_HIDDEN || !chromiumPath() || !fs.existsSync(path.join(dist, 'index.html')))('a published board survives edits, navigation and device-scoped visits without paging chat or sending corrections', async () => {
  const t = await startTestHub()
  await t.hub.stop()
  const hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: dist }); await hub.start()
  const demo = await startDemoBot(hub), id = demo.thread.id
  const browser = await chromium.launch({ executablePath: chromiumPath() })
  try {
    const origin = `http://localhost:${hub.port}`, device = await pairedDevice(hub, 'Board desktop'), phone = await pairedDevice(hub, 'Board phone')
    const paired = async (c: BrowserContext, cookie: string) => { const i = cookie.indexOf('='); await c.addCookies([{ name: cookie.slice(0,i), value: cookie.slice(i+1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }]) }
    const route = `/client/threads/${id}/panels`, data = () => device.json<BoardPage>(route)
    const utc = Date.now() - 3_600_000
    const count = 1759 // size of the existing design thread at the time of this walk
    const rows = Array.from({length: count}, (_,i) => ({ id: ((BigInt(utc+i)-1420070400000n)<<22n).toString(), channelId: id, authorId: t.config.ownerUserId, timestamp: new Date(utc+i), content: `Archived design note ${i}` }))
    for (let i=0;i<count;i+=200) await hub.twin.prisma.message.createMany({ data: rows.slice(i,i+200) })
    const referenced = await demo.thread.send('Agreed on the width in the original brief.')
    const source = `https://discord.com/channels/${t.config.guildId}/${id}/${referenced.id}`
    const body = (v: number, phase: string) => Buffer.from(`---\npanel: board\ntitle: Design brief\nv: ${v}\n---\n## Now\n${phase}\n\n## Facts\nKeep the document at 400px.\n\n| Surface | Width |\n| --- | ---: |\n| Board | 400 |\n\n## Steps\n- [x] Measure the drawer\n- [>] Test the correction\n\n## Sources\n[Original decision](${source})\n`)
    const file = (v: number, phase: string) => ({ name: 'board.panel.md', attachment: body(v,phase) })
    const m = await demo.thread.send({ content: 'Board updated', files:[file(1,'First brief.')] })
    await waitFor(async () => (await data()).board?.versions.at(-1)?.v === 1)
    const c = await browser.newContext({ viewport:{width:1440,height:900}, serviceWorkers:'block', reducedMotion:'reduce', extraHTTPHeaders:{ 'tailscale-user-login': LOGIN } })
    await paired(c,device.cookie!); const p=await c.newPage(); p.setDefaultTimeout(7000)
    const pathTo=`${origin}/#/c/${id}`, reg=p.getByRole('region',{name:'Agent board'}), draft=p.locator('.composer textarea')
    let olderReads=0, sent=0, boardReads=0
    p.on('request',r=>{ const u=new URL(r.url());if(u.pathname===route && r.method()==='GET') boardReads++; if(u.pathname===`/client/channels/${id}/messages`){if(u.searchParams.has('before')) olderReads++; if(r.method()==='POST') sent++} })
    await p.goto(pathTo); await draft.waitFor(); await draft.fill('Keep this unsent draft.')
    await p.getByRole('button',{name:'Workspace',exact:true}).click(); await reg.getByText('First brief.').waitFor()
    await waitFor(async () => (await data()).seen_version === 1)
    await p.goBack(); await reg.waitFor({state:'detached'}); await p.goForward(); await reg.getByText('First brief.').waitFor()
    await m.edit({content:'Board updated',attachments:[],files:[file(2,'Ready to review.')]})
    // A newer version waits until asked for: the board on screen does not change by itself.
    await reg.getByRole('button',{name:'v2 is ready · Show'}).click()
    await reg.getByText('Ready to review.').waitFor(); await reg.getByText('Since v1: 1 line added, 1 removed.').waitFor()
    expect(await reg.locator('[data-changed]').count()).toBe(1); expect(await reg.getByRole('cell',{name:'400',exact:true}).count()).toBe(1)
    await waitFor(async () => (await data()).seen_version === 2)
    await reg.getByRole('button',{name:'Older board version'}).click(); await reg.getByText('First brief.').waitFor(); expect(await reg.getByRole('button',{name:/^Correct /}).count()).toBe(0)
    await reg.getByRole('button',{name:'Newer board version'}).click(); await reg.getByRole('button',{name:'Correct Now line 1'}).click()
    expect(await draft.inputValue()).toBe('Keep this unsent draft.\n\nBoard v2:\n> Ready to review.\n\nCorrection: ')
    expect(sent).toBe(0); expect(olderReads).toBe(0)
    await reg.locator(`a[href="#/c/${id}/${referenced.id}"]`).click(); await p.locator(`#m-${referenced.id}.highlight`).waitFor()
    await p.goto(`${pathTo}?p=board`); await p.reload(); await reg.getByText('Ready to review.').waitFor(); expect(await reg.locator('[data-changed]').count()).toBe(0)
    await p.locator(`[data-nav="${demo.website.id}"]`).click(); await reg.waitFor({state:'detached'})
    const readsWhileClosed=boardReads
    await m.edit({content:'Board updated',attachments:[],files:[file(3,'Published while away.')]}); await waitFor(async () => (await data()).board?.versions.at(-1)?.v===3)
    expect(boardReads).toBe(readsWhileClosed)
    await p.locator(`[data-nav="${id}"]`).click(); await reg.getByText('Published while away.').waitFor(); await reg.getByText('Since v2: 1 line added, 1 removed.').waitFor()
    if(process.env['HUB_SCREENSHOTS']) await p.screenshot({path:path.join(process.env['HUB_SCREENSHOTS'],'board-desktop.png')})
    const mobile=await browser.newContext({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true, serviceWorkers:'block', extraHTTPHeaders:{ 'tailscale-user-login': LOGIN } }); await paired(mobile,phone.cookie!)
    const mp=await mobile.newPage(); mp.setDefaultTimeout(7000); await mp.goto(pathTo); await mp.locator('.composer textarea').waitFor()
    expect(await mp.getByRole('region',{name:'Agent board'}).count()).toBe(0); expect((await phone.json<BoardPage>(route)).seen_version).toBeNull()
    await mp.locator('.chat-title').first().click(); await mp.getByRole('button', { name: 'More options' }).click(); await mp.getByText(/^Workspace( · needs you)?$/).filter({visible:true}).click()
    const mr=mp.getByRole('region',{name:'Agent board'}); await mr.getByText('Published while away.').waitFor()
    expect(await mr.locator('[data-changed]').count()).toBe(0); expect(await mp.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
    if(process.env['HUB_SCREENSHOTS']) await mp.screenshot({path:path.join(process.env['HUB_SCREENSHOTS'],'board-phone.png')})
    await mr.getByRole('button',{name:'Correct Now line 1'}).click(); await mr.waitFor({state:'detached'}); expect(await mp.locator('.composer textarea').inputValue()).toContain('Board v3:')
    await demo.thread.setLocked(true); await demo.thread.setArchived(true); await mp.goto(`${pathTo}?p=board`); await mp.reload(); await mr.getByText('Published while away.').waitFor(); expect(await mr.locator('.board-correct').count()).toBe(0)
    expect((await data()).board?.versions.map(v=>v.v)).toEqual([1,2,3])
  } finally { await browser.close(); await demo.stop(); await hub.stop(); fs.rmSync(t.paths.root,{recursive:true,force:true}) }
},90_000)

test.skipIf(OLD_BOARD_HIDDEN || !chromiumPath() || !fs.existsSync(path.join(dist, 'index.html')))('evicted versions, a same-version clear and a missed socket update resolve from the authoritative board', async () => {
  const t = await startTestHub(); await t.hub.stop()
  const hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: dist }); await hub.start()
  const demo = await startDemoBot(hub), id = demo.thread.id, route = `/client/threads/${id}/panels`
  const browser = await chromium.launch({ executablePath: chromiumPath() })
  let resume: (() => void) | undefined
  try {
    const origin = `http://localhost:${hub.port}`, desktop = await pairedDevice(hub, 'History desktop'), other = await pairedDevice(hub, 'Second reader')
    const state = () => desktop.json<BoardPage>(route)
    const file = (v: number, text: string) => ({ name: 'board.panel.md', attachment: Buffer.from(`---\npanel: board\ntitle: Release notes\nv: ${v}\n---\n## Now\n${text}\n`) })
    const first = await demo.thread.send({ content: 'Current brief', files: [file(1, 'First delivery.')] })
    const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
    const split = desktop.cookie!.indexOf('=')
    await c.addCookies([{ name: desktop.cookie!.slice(0, split), value: desktop.cookie!.slice(split + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const p = await c.newPage(); p.setDefaultTimeout(8000)
    let cut: (() => Promise<void>) | undefined, gate = Promise.resolve(), connects = 0, reads = 0, sends = 0
    const updates: number[] = [], seenReplies: number[] = []
    // Transparent relay of the real fixture socket. Hold a single reconnect
    // below, so a publish genuinely occurs while its event cannot arrive.
    await p.routeWebSocket('**/client/events', async client => {
      await gate
      const server = client.connectToServer()
      cut = async () => { await Promise.all([client.close({ code: 1000 }), server.close({ code: 1000 })]) }
      server.onMessage(raw => {
        const frame = JSON.parse(String(raw))
        if (frame.t === 'HELLO') connects++
        if (frame.t === 'PANEL_UPDATE' && frame.d.thread_id === id && frame.d.slot === 'board') updates.push(frame.d.v)
        client.send(raw)
      })
    })
    p.on('response', r => {
      const path = new URL(r.url()).pathname
      if (path === route && r.ok()) reads++
      if (path === `${route}/board/seen`) seenReplies.push(r.status())
      if (path === `/client/channels/${id}/messages` && r.request().method() === 'POST') sends++
    })
    const board = p.getByRole('region', { name: 'Agent board' }), panel = p.getByRole('complementary', { name: 'Workspace' })
    await visit(p, `${origin}/#/c/${id}?p=board`); await board.getByText('First delivery.').waitFor()
    await waitFor(async () => connects > 0 && (await state()).seen_version === 1)
    await panel.getByRole('button', { name: 'Close', exact: true }).click(); await panel.waitFor({ state: 'detached' })
    const closedReads = reads
    for (let v = 2; v <= 23; v++) await first.edit({ attachments: [], files: [file(v, `Delivery ${v}.`)] })
    await waitFor(() => updates.includes(23))
    expect(reads).toBe(closedReads); expect((await state()).seen_version).toBe(1)
    await p.getByRole('button', { name: 'Workspace', exact: true }).click(); await board.getByText('Delivery 23.').waitFor()
    await board.getByText('Your last viewed version (v1) is no longer in history.').waitFor()
    expect((await state()).board?.versions.map(v => v.v)).toEqual(Array.from({length:20}, (_, i) => i+4))
    await waitFor(async () => (await state()).seen_version === 23)
    expect((await other.json<BoardPage>(route)).seen_version).toBeNull()
    for (let v = 22; v >= 4; v--) { await board.getByRole('button', {name: 'Older board version'}).click(); await board.getByText(`Delivery ${v}.`).waitFor() }
    expect(await board.getByRole('button', {name:'Older board version'}).isDisabled()).toBe(true)
    expect(await board.locator('.board-correct').count()).toBe(0)
    const draft = p.locator('.composer textarea'); await draft.fill('Unsent note.')
    const reread = p.waitForResponse(r => new URL(r.url()).pathname === route && r.ok())
    await first.delete()
    expect(await (await reread).json()).toEqual({ board: null, seen_version: null })
    await board.waitFor({ state: 'detached' }); await panel.getByRole('heading',{ name: 'Now', exact:true }).waitFor()
    expect(updates.slice(-2)).toEqual([23,23]); expect(await panel.getByText('Delivery 4.').count()).toBe(0)
    expect(await draft.inputValue()).toBe('Unsent note.')
    const replacement = await demo.thread.send({ content: 'Revised brief', files: [file(1,'Replacement document.')] })
    expect(replacement.id).not.toBe(first.id); await board.getByText('Replacement document.').waitFor()
    await waitFor(async () => (await state()).seen_version === 1)
    const n = connects
    gate = new Promise<void>(resolve => { resume = resolve }); await cut!()
    await waitFor(() => !hub.events.connections().some(d => d.name === 'History desktop'))
    const delivered = updates.length
    await replacement.edit({ attachments: [], files: [file(2,'Updated during disconnect.')] })
    expect(updates.length).toBe(delivered)
    const reconnectRead = p.waitForResponse(r => connects > n && new URL(r.url()).pathname === route && r.ok())
    resume!(); const caughtUp = await (await reconnectRead).json() as BoardPage
    expect(caughtUp.board?.message_id).toBe(replacement.id); expect(caughtUp.board?.versions.at(-1)?.v).toBe(2)
    expect(updates.length).toBe(delivered); await board.getByRole('button', { name: 'v2 is ready · Show' }).click(); await board.getByText('Updated during disconnect.').waitFor()
    await waitFor(async () => (await state()).seen_version === 2)
    expect(seenReplies.length).toBeGreaterThan(0); expect([...new Set(seenReplies)]).toEqual([204])
    expect(await draft.inputValue()).toBe('Unsent note.'); expect(sends).toBe(0)
  } finally { resume?.(); await browser.close(); await demo.stop(); await hub.stop(); fs.rmSync(t.paths.root,{recursive:true,force:true}) }
}, 90_000)

test.skipIf(OLD_BOARD_HIDDEN || !chromiumPath() || !fs.existsSync(path.join(dist, 'index.html')))('typed blocks widen the Workspace into a plane, draw inert, and the carrier leaves the chat', async () => {
  const { default: sharp } = await import('sharp')
  const t = await startTestHub(); await t.hub.stop()
  const hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: dist }); await hub.start()
  const demo = await startDemoBot(hub), id = demo.thread.id, route = `/client/threads/${id}/panels`
  const browser = await chromium.launch({ executablePath: chromiumPath() })
  try {
    const origin = `http://localhost:${hub.port}`, device = await pairedDevice(hub, 'Plane desktop'), phone = await pairedDevice(hub, 'Plane phone')
    const png = await sharp({ create: { width: 40, height: 24, channels: 3, background: '#335' } }).png().toBuffer()
    await demo.thread.send({ content: 'Walk screenshots', files: [{ name: 'desk.png', attachment: png }] })
    const plain = await demo.thread.send('Working through the plan.')
    const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'
    const body = ['## Now', fence('step', { id: 'now', label: 'Running the suite', tool: 'bash', started: new Date(Date.now() - 65_000).toISOString() }),
      fence('status', { items: [{ label: 'Branch', value: 'fix/redirect' }, { label: 'Note', value: '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>', tone: 'bad' }] }),
      '## Changes', fence('files', { items: [{ path: 'src/auth/redirect.ts', change: 'M', add: 4, del: 1 }] }),
      fence('diff', { path: 'src/auth/redirect.ts', patch: '@@ -1,2 +1,3 @@\n const next = q.get("next")\n-return next\n+if (!next?.startsWith("/")) return "/"\n+return next' }),
      fence('tests', { passed: 20, failed: 1, failures: [{ name: 'keeps the query' }] }),
      fence('image', { file: 'desk.png', alt: 'Desktop walk' }), fence('image', { file: 'remote.png', alt: 'Not uploaded' }),
      fence('preview', { title: 'Evil', url: 'javascript:window.__pwned=3' }),
      '## Log', fence('log', { lines: ['ok 1', 'ok 2'], total: 120 })].join('\n')
    const carrier = await demo.thread.send({ content: 'Board updated', files: [{ name: 'board.panel.md', attachment: Buffer.from(`---\npanel: board\ntitle: Redirect fix\nv: 1\n---\n${body}\n`) }] })
    await waitFor(async () => (await device.json<BoardPage>(route)).board?.versions.length === 1)
    const plainThread = await demo.kimaki.threads.create({ name: 'Plain board' }); await plainThread.send('Publisher present.')
    await plainThread.send({ files: [{ name: 'board.panel.md', attachment: Buffer.from('---\npanel: board\ntitle: Notes\nv: 1\n---\n## Now\nOnly Markdown.\n') }] })
    const context = async (cookie: string, viewport: { width: number; height: number }, mobile = false) => {
      const c = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, ...(mobile && { isMobile: true, hasTouch: true }) })
      const i = cookie.indexOf('='); await c.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
      const p = await c.newPage(); p.setDefaultTimeout(8000)
      const foreign: string[] = []; p.on('request', r => { if (!r.url().startsWith(origin) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) foreign.push(r.url()) })
      return { c, p, foreign }
    }
    const widthOf = (p: import('playwright-core').Page) => p.locator('.side-panel.workspace').evaluate(el => el.getBoundingClientRect().width)
    const shot = (p: import('playwright-core').Page, name: string) => process.env['HUB_SCREENSHOTS'] ? p.screenshot({ path: path.join(process.env['HUB_SCREENSHOTS'], name) }) : null

    const desk = await context(device.cookie!, { width: 1584, height: 991 })
    const p = desk.p, board = p.getByRole('region', { name: 'Agent board' })
    await visit(p, `${origin}/#/c/${id}?p=board`); await board.locator('.board-block[data-kind="diff"]').waitFor()
    expect(Math.abs(await widthOf(p) - 1584 * 0.4)).toBeLessThan(1.5)
    expect(await p.locator(`#m-${carrier.id}`).count()).toBe(0); await p.locator(`#m-${plain.id}`).waitFor()
    const timer = board.getByRole('timer'), first = await timer.textContent()
    expect(first).toMatch(/^1m 0\ds$/); await waitFor(async () => (await timer.textContent()) !== first)
    await board.getByText('The preview block did not validate: url must be an https link. Shown as text.').waitFor()
    await board.getByRole('button', { name: /redirect\.ts/ }).click(); await board.locator('.bb-diff[data-flash]').waitFor()
    expect(await board.locator('.bb-image img').getAttribute('src')).toMatch(/^\/attachments\/\d+\/desk\.png/)
    await board.getByText('The agent has not attached remote.png to this thread').waitFor()
    expect(await board.locator('.bb-status').textContent()).toMatch(/<img src=x onerror=.*<script>window\.\w*pwned=2<\/script>/)
    expect(await p.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined()
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await shot(p, 'plane-desktop.png')
    await visit(p, `${origin}/#/c/${plainThread.id}?p=board`); await board.getByText('Only Markdown.').waitFor()
    expect(Math.round(await widthOf(p))).toBe(400)
    expect(desk.foreign).toEqual([])

    // The plane leaves the chat usable: beside a docked plane the message column keeps 480px (the
    // wide panels' shared rule); where a 400px plane cannot dock on those terms it lies over the
    // chat's right side, which keeps its whole width under it. 40px shows beside one under 1101px.
    const columns = 72 + 264, chatMin = 480
    for (const [width, plane, docked] of [[1101, 1101 * 0.4, false], [1200, 1200 * 0.4, false], [1215, 1215 * 0.4, false], [1216, 400, true], [1280, 1280 - columns - chatMin, true], [1440, 1440 * 0.4, true]] as const) {
      const at = await context(device.cookie!, { width, height: 900 })
      await visit(at.p, `${origin}/#/c/${id}?p=board`); await at.p.locator('.board-block[data-kind="diff"]').waitFor()
      const chat = await at.p.locator('.chat').first().evaluate(el => el.getBoundingClientRect().width)
      expect([width, Math.round(await widthOf(at.p))]).toEqual([width, Math.round(plane)])
      expect([width, Math.round(chat)]).toEqual([width, docked ? width - columns - Math.round(plane) : width - columns])
      expect(chat).toBeGreaterThanOrEqual(chatMin - 0.5)
      expect(await at.p.evaluate(() => document.querySelector('.side-panel.workspace')!.getBoundingClientRect().right)).toBe(width)
      expect(await at.p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await at.c.close()
    }
    for (const width of [1100, 1024, 800, 768]) {
      const at = await context(device.cookie!, { width, height: 900 })
      await visit(at.p, `${origin}/#/c/${id}?p=board`); await at.p.locator('.board-block[data-kind="diff"]').waitFor()
      const showing = await at.p.evaluate(() => document.querySelector('.side-panel.workspace')!.getBoundingClientRect().left - document.querySelector('.chat')!.getBoundingClientRect().left)
      const plane = Math.min(680, width - columns - 40)
      expect([width, Math.round(await widthOf(at.p))]).toEqual([width, plane]); expect(Math.round(showing)).toBe(Math.max(40, width - columns - 680))
      await at.c.close()
    }

    // A file a block names is the agent's own, whatever a person attaches under the same name, and
    // however far back in the thread it is.
    await visit(p, `${origin}/#/c/${id}?p=board`); await board.locator('.bb-image img').waitFor()
    const agentShot = await board.locator('.bb-image img').getAttribute('src')
    const form = new FormData(); form.append('file', new Blob([new Uint8Array(await sharp({ create: { width: 40, height: 24, channels: 3, background: '#f00' } }).png().toBuffer())], { type: 'image/png' }), 'desk.png')
    const up = await device.json<{ id: string }>('/client/uploads', { method: 'POST', body: form })
    const mine = await device.json<{ id: string }>(`/client/channels/${id}/messages`, { method: 'POST', json: { content: 'My own picture', attachmentIds: [up.id] } })
    await p.locator(`#m-${mine.id}`).waitFor(); await p.waitForTimeout(500)
    expect(await board.locator('.bb-image img').getAttribute('src')).toBe(agentShot)
    const long = await demo.kimaki.threads.create({ name: 'Long thread' })
    await long.send({ content: 'Screenshot', files: [{ name: 'early.png', attachment: png }] })
    for (let i = 0; i < 7; i++) await Promise.all(Array.from({ length: 10 }, (_, j) => long.send(`Progress note ${i * 10 + j}`)))
    await long.send({ files: [{ name: 'board.panel.md', attachment: Buffer.from(`---\npanel: board\ntitle: Long\nv: 1\n---\n${fence('image', { file: 'early.png', alt: 'Early screenshot' })}\n${fence('image', { file: 'later.png', alt: 'Later screenshot' })}\n`) }] })
    await visit(p, `${origin}/#/c/${long.id}?p=board`); await board.getByRole('img', { name: 'Early screenshot' }).waitFor()
    expect(await board.getByRole('img', { name: 'Early screenshot' }).getAttribute('src')).toMatch(/^\/attachments\/\d+\/early\.png/)
    // A file that arrives after the board was published shows without a reload.
    await board.getByText('The agent has not attached later.png to this thread').waitFor()
    await long.send({ content: 'One more', files: [{ name: 'later.png', attachment: png }] })
    await board.getByRole('img', { name: 'Later screenshot' }).waitFor()

    const wide = await context(device.cookie!, { width: 3840, height: 2160 })
    await visit(wide.p, `${origin}/#/c/${id}?p=board`); await wide.p.locator('.board-block[data-kind="diff"]').waitFor()
    // 40% of the window, at any size: it used to stop at 1320px.
    expect(Math.round(await widthOf(wide.p))).toBe(1536)
    expect(await wide.p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await shot(wide.p, 'plane-wide.png')

    const mobile = await context(phone.cookie!, { width: 393, height: 852 }, true), mp = mobile.p
    await visit(mp, `${origin}/#/c/${id}`); await mp.locator(`#m-${plain.id}`).waitFor()
    await mp.waitForTimeout(800)
    expect(await mp.getByRole('region', { name: 'Agent board' }).count()).toBe(0); expect(await mp.locator(`#m-${carrier.id}`).count()).toBe(0)
    await mp.locator('.chat-title').first().click(); await mp.getByRole('button', { name: 'More options' }).click(); await mp.getByText(/^Workspace( · needs you)?$/).filter({ visible: true }).click()
    await mp.locator('.board-block[data-kind="diff"]').waitFor()
    expect(Math.round(await widthOf(mp))).toBe(393)
    expect(await mp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await shot(mp, 'plane-phone.png')
    expect(mobile.foreign).toEqual([]); expect(wide.foreign).toEqual([])
  } finally { await browser.close(); await demo.stop(); await hub.stop(); fs.rmSync(t.paths.root, { recursive: true, force: true }) }
}, 180_000)

test.skipIf(OLD_BOARD_HIDDEN || !chromiumPath() || !fs.existsSync(path.join(dist, 'index.html')))('a board carrier arriving live leaves its thread read, unbadged and in place; the next message is news', async () => {
  const t = await startTestHub(); await t.hub.stop()
  const hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: dist }); await hub.start()
  const demo = await startDemoBot(hub), owner = t.config.ownerUserId
  const browser = await chromium.launch({ executablePath: chromiumPath() })
  try {
    const origin = `http://localhost:${hub.port}`, device = await pairedDevice(hub, 'Quiet desktop')
    const older = await demo.kimaki.threads.create({ name: 'Older thread' }); await older.send('Earlier work.')
    const newer = await demo.kimaki.threads.create({ name: 'Newer thread' }); await newer.send('Later work.')
    const c = await browser.newContext({ viewport: { width: 1584, height: 991 }, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
    const i = device.cookie!.indexOf('='); await c.addCookies([{ name: device.cookie!.slice(0, i), value: device.cookie!.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const p = await c.newPage(); p.setDefaultTimeout(8000)
    const created: string[] = []
    await p.routeWebSocket('**/client/events', ws => { const server = ws.connectToServer(); server.onMessage(raw => { const f = JSON.parse(String(raw)); if (f.t === 'MESSAGE_CREATE') created.push(f.d.id); ws.send(raw) }) })
    // Read both threads, then watch from another channel.
    for (const th of [older, newer]) { await visit(p, `${origin}/#/c/${th.id}`); await p.locator('.composer textarea').waitFor(); await p.waitForTimeout(300) }
    await p.locator(`[data-nav="${demo.website.id}"]`).click(); await p.locator('.composer textarea').waitFor()
    const row = (id: string) => p.locator(`.sidebar [data-nav="${id}"]`)
    const order = () => p.locator('.sidebar [data-nav]').evaluateAll(els => els.map(e => (e as HTMLElement).dataset['nav']))
    await waitFor(async () => !(await row(older.id).getAttribute('class'))?.includes('unread'))
    const before = await order()
    const carrier = await older.send({ content: `<@${owner}> Board updated`, files: [{ name: 'board.panel.md', attachment: Buffer.from('---\npanel: board\ntitle: Quiet\nv: 1\n---\n## Now\nWorking.\n') }] })
    await waitFor(() => created.includes(carrier.id)); await p.waitForTimeout(500)
    expect(await row(older.id).getAttribute('class')).not.toMatch(/unread/)
    expect(await row(older.id).locator('.badge').count()).toBe(0)
    expect(await p.locator('.notice').count()).toBe(0)
    expect(await order()).toEqual(before)
    await p.reload(); await p.locator('.composer textarea').waitFor(); await p.waitForTimeout(500)
    expect(await row(older.id).getAttribute('class')).not.toMatch(/unread/); expect(await order()).toEqual(before)
    // A real message in the same thread is news.
    const ping = await older.send(`<@${owner}> Ready for review.`)
    await waitFor(() => created.includes(ping.id))
    await row(older.id).and(p.locator('.unread')).waitFor(); await row(older.id).locator('.badge').waitFor()
    // The list keeps threads in creation order; activity never moves them.
    expect(await order()).toEqual(before)
  } finally { await browser.close(); await demo.stop(); await hub.stop(); fs.rmSync(t.paths.root, { recursive: true, force: true }) }
}, 90_000)

test.skipIf(OLD_BOARD_HIDDEN || !chromiumPath() || !fs.existsSync(path.join(dist, 'index.html')))('live blocks redraw alone, actions reach the agent with a danger confirm, and open: true opens the desktop board once per turn', async () => {
  const t = await startTestHub(); await t.hub.stop()
  const hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: dist }); await hub.start()
  const demo = await startDemoBot(hub), id = demo.thread.id
  const browser = await chromium.launch({ executablePath: chromiumPath() })
  try {
    const origin = `http://localhost:${hub.port}`, desktop = await pairedDevice(hub, 'Live desktop'), second = await pairedDevice(hub, 'Second desktop'), phone = await pairedDevice(hub, 'Live phone')
    const token = demo.bot.token!
    const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'
    const board = (v: number, { open = false, ask = 'ask' } = {}) => Buffer.from(`---\npanel: board\ntitle: Live work\nv: ${v}\n${open ? 'open: true\n' : ''}---\n` + ['## Now', fence('step', { id: 'now', label: 'Reading the code', started: new Date(Date.now() - 5000).toISOString() }),
      fence('status', { id: 'st', items: [{ label: 'Branch', value: 'fix/live' }] }), '## Waiting on you',
      fence('actions', { id: ask, prompt: 'Ship it?', options: [{ id: 'ship', label: 'Ship', send: 'Ship it.', style: 'primary' }, { id: 'drop', label: 'Drop it', send: 'Drop the branch.', style: 'danger' }] }),
      '## Log', fence('log', { id: 'log', lines: ['first line'] })].join('\n') + '\n')
    const put = (thread: string, bid: string, body: unknown) => fetch(`${hub.localUrl}/api/v10/channels/${thread}/board/blocks/${bid}`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const carrier = await demo.thread.send({ content: 'Board updated', files: [{ name: 'board.panel.md', attachment: board(1) }] })
    const context = async (cookie: string, viewport: { width: number; height: number }, mobile = false) => {
      const c = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, ...(mobile && { isMobile: true, hasTouch: true }) })
      const i = cookie.indexOf('='); await c.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
      const p = await c.newPage(); p.setDefaultTimeout(10_000); return p
    }
    const p = await context(desktop.cookie!, { width: 1584, height: 991 }), reg = p.getByRole('region', { name: 'Agent board' })
    let reads = 0; p.on('request', r => { if (new URL(r.url()).pathname === `/client/threads/${id}/panels` && r.method() === 'GET') reads++ })
    await visit(p, `${origin}/#/c/${id}?p=board`); await reg.getByText('Reading the code').waitFor()
    // Live: the step and the log change in place; nothing else is drawn again or fetched.
    await reg.locator('.board-block[data-kind="status"] dd').evaluate(el => { (el as HTMLElement & { mark?: number }).mark = 1; (window as unknown as { statusNode: Element }).statusNode = el })
    const readsBefore = reads
    expect((await put(id, 'now', { v: 1, block: { kind: 'step', id: 'now', label: 'Running the tests', tool: 'bash', started: new Date().toISOString() } })).status).toBe(200)
    expect((await put(id, 'log', { v: 1, block: { kind: 'log', id: 'log', lines: ['first line', 'second line'], total: 2 } })).status).toBe(200)
    await reg.getByText('Running the tests').waitFor(); await reg.getByText('second line').waitFor()
    expect(await reg.getByText('Reading the code').count()).toBe(0)
    expect(await reg.locator('.board-block[data-kind="status"] dd').evaluate(el => el === (window as unknown as { statusNode: Element }).statusNode && (el as HTMLElement & { mark?: number }).mark === 1)).toBe(true)
    expect(reads).toBe(readsBefore)
    // Actions: a click reaches the agent as a button click on the carrier and is said once.
    await reg.getByRole('button', { name: 'Ship', exact: true }).click()
    await reg.getByText(/chose Ship/).waitFor()
    expect(demo.boardClicks).toEqual([{ customId: 'board:ask:ship', message: carrier.id, user: t.config.ownerUserId }])
    expect(await reg.getByRole('button', { name: 'Ship', exact: true }).count()).toBe(0)
    // Danger asks twice.
    await carrier.edit({ attachments: [], files: [{ name: 'board.panel.md', attachment: board(2) }] }); await reg.getByRole('button', { name: 'v2 is ready · Show' }).click(); await reg.locator('.look-versions .num').getByText('v2').waitFor()
    await reg.getByRole('button', { name: 'Drop it' }).click()
    await reg.getByRole('button', { name: 'Confirm: Drop it' }).waitFor(); expect(demo.boardClicks).toHaveLength(1)
    await reg.getByRole('button', { name: 'Confirm: Drop it' }).click(); await reg.getByText(/chose Drop it/).waitFor()
    expect(demo.boardClicks.at(-1)).toMatchObject({ customId: 'board:ask:drop' })
    // A stale version: the second desktop still shows v3 when v4 lands; its click is refused and it refreshes.
    await carrier.edit({ attachments: [], files: [{ name: 'board.panel.md', attachment: board(3) }] })
    const q = await context(second.cookie!, { width: 1584, height: 991 }), qreg = q.getByRole('region', { name: 'Agent board' })
    await visit(q, `${origin}/#/c/${id}?p=board`); await qreg.getByText('v3').waitFor()
    // Its refetch of the board is held back, so it keeps showing v3.
    let release!: () => void
    const held = new Promise<void>(r => { release = r })
    await q.route(`**/client/threads/${id}/panels`, async r => { if (r.request().method() === 'GET') await held; await r.fallback() })
    await carrier.edit({ attachments: [], files: [{ name: 'board.panel.md', attachment: board(4) }] })
    await reg.getByRole('button', { name: 'v4 is ready · Show' }).click(); await reg.locator('.look-versions .num').getByText('v4').waitFor()
    await qreg.getByRole('button', { name: 'Ship', exact: true }).click()
    await qreg.getByText('The board changed. Showing the latest version.').waitFor()
    release()
    await qreg.locator('.look-versions .num').getByText('v4').waitFor()
    expect(demo.boardClicks).toHaveLength(2)

    // A snapshot read before a live update and arriving after it does not put the older block back.
    {
      let let_go!: () => void, fetched!: () => void
      const late = new Promise<void>(r => { let_go = r }), got = new Promise<void>(r => { fetched = r })
      await p.route(`**/client/threads/${id}/panels`, async r => {
        if (r.request().method() !== 'GET') return r.fallback()
        const response = await r.fetch(); fetched(); await late; await r.fulfill({ response })
      })
      const stamp = (label: string) => fence('step', { id: 'now', label })
      await carrier.edit({ attachments: [], files: [{ name: 'board.panel.md', attachment: Buffer.from(`---\npanel: board\ntitle: Live work\nv: 5\n---\n## Now\n${stamp('Published in v5')}\n`) }] })
      await got
      expect((await put(id, 'now', { v: 5, block: { kind: 'step', id: 'now', label: 'Live update after v5' } })).status).toBe(200)
      await hub.events.flush(); await p.waitForTimeout(300)
      let_go(); await reg.getByRole('button', { name: 'v5 is ready · Show' }).click(); await reg.locator('.look-versions .num').getByText('v5').waitFor()
      await reg.getByText('Live update after v5').waitFor(); await p.waitForTimeout(1000)
      expect(await reg.locator('.bb-step-label').textContent()).toBe('Live update after v5')
      await p.unroute(`**/client/threads/${id}/panels`)
    }

    // Auto-open, chosen in Settings (the default only marks the Workspace button): in the thread with the board closed and the composer focused.
    await p.evaluate(() => localStorage.setItem('boardAsks', 'open'))
    await p.getByRole('complementary', { name: 'Workspace' }).getByRole('button', { name: 'Close', exact: true }).click()
    await reg.waitFor({ state: 'detached' })
    await p.locator('.composer textarea').focus()
    // Closed by the person: v6 asks to open, and the board stays shut until their next turn, also after a reload.
    const latest = async (v: number) => { await waitFor(async () => (await desktop.json<BoardPage>(`/client/threads/${id}/panels`)).board?.versions.at(-1)?.v === v); await hub.events.flush() }
    const settle = () => p.evaluate(() => new Promise(r => setTimeout(r, 1000)))
    const kept = () => p.evaluate(() => [location.hash, Object.keys(localStorage).filter(k => k.startsWith('board-open:')).length] as const)
    await carrier.edit({ attachments: [], files: [{ name: 'board.panel.md', attachment: board(6, { open: true }) }] })
    await latest(6); await settle()
    expect(await reg.count()).toBe(0)
    await p.reload(); await p.locator('.composer textarea').waitFor()
    await carrier.edit({ attachments: [], files: [{ name: 'board.panel.md', attachment: board(7, { open: true }) }] })
    await latest(7); await settle()
    expect(await reg.count()).toBe(0)
    await p.locator('.composer textarea').fill('Carry on.'); await p.keyboard.press('Enter')
    await p.locator('.message', { hasText: 'Carry on.' }).waitFor()
    await p.locator('.composer textarea').focus()
    await carrier.edit({ attachments: [], files: [{ name: 'board.panel.md', attachment: board(8, { open: true }) }] })
    await reg.getByText('v8').waitFor()
    expect(await p.evaluate(() => document.activeElement?.matches('.composer textarea'))).toBe(true)
    // The agent opened it, the person did not: their address and keep-open choice are as they were,
    // so a reload does not open it again.
    expect(await kept()).toEqual([`#/c/${id}`, 0])
    await p.reload(); await p.locator('.composer textarea').waitFor(); await settle()
    expect(await reg.count()).toBe(0); expect(await kept()).toEqual([`#/c/${id}`, 0])
    // Once per version: the same update arriving again opens nothing, shut by the person or not.
    const replay = (v: number) => p.evaluate(([thread, version]) => { window.dispatchEvent(new CustomEvent('vocorum:board-auto-open', { detail: { thread, v: version } })) }, [id, v] as const)
    await carrier.edit({ attachments: [], files: [{ name: 'board.panel.md', attachment: board(9, { open: true }) }] })
    await reg.getByText('v9').waitFor()
    await p.getByRole('complementary', { name: 'Workspace' }).getByRole('button', { name: 'Close', exact: true }).click(); await reg.waitFor({ state: 'detached' })
    await replay(9); await settle(); expect(await reg.count()).toBe(0)
    await p.locator('.composer textarea').fill('And again.'); await p.keyboard.press('Enter'); await p.locator('.message', { hasText: 'And again.' }).waitFor()
    await replay(9); await settle(); expect(await reg.count()).toBe(0)
    // It never takes the place of a panel the person has open.
    const members = p.locator('.side-panel.members-panel')
    await p.getByRole('button', { name: 'Members', exact: true }).click(); await members.waitFor()
    await carrier.edit({ attachments: [], files: [{ name: 'board.panel.md', attachment: board(10, { open: true }) }] })
    await latest(10); await settle()
    expect(await reg.count()).toBe(0); expect(await members.count()).toBe(1)
    await p.getByRole('button', { name: 'Members', exact: true }).click(); await members.waitFor({ state: 'detached' })
    // Somewhere else, a board asking to open stays shut there.
    const other = await demo.kimaki.threads.create({ name: 'Other work' }); await other.send('Elsewhere.')
    await other.send({ files: [{ name: 'board.panel.md', attachment: board(1, { open: true }) }] }); await hub.events.flush()
    await p.evaluate(() => new Promise(r => setTimeout(r, 1000)))
    expect(await reg.count()).toBe(0)
    // A phone never opens it by itself.
    const m = await context(phone.cookie!, { width: 393, height: 852 }, true)
    await visit(m, `${origin}/#/c/${id}`); await m.locator('.composer textarea').waitFor()
    await carrier.edit({ attachments: [], files: [{ name: 'board.panel.md', attachment: board(11, { open: true }) }] })
    await latest(11)
    await m.evaluate(() => new Promise(r => setTimeout(r, 1000)))
    expect(await m.getByRole('region', { name: 'Agent board' }).count()).toBe(0)
  } finally { await browser.close(); await demo.stop(); await hub.stop(); fs.rmSync(t.paths.root, { recursive: true, force: true }) }
}, 180_000)

test.skipIf(OLD_BOARD_HIDDEN || !chromiumPath() || !fs.existsSync(path.join(dist, 'index.html')))('a choice waits for the agent: everyone sees it waiting, a silent agent releases it with a brief failure, an answer makes it stand', async () => {
  const t = await startTestHub(); await t.hub.stop()
  const hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir: dist }); await hub.start()
  const demo = await startDemoBot(hub), id = demo.thread.id
  const browser = await chromium.launch({ executablePath: chromiumPath() })
  try {
    const origin = `http://localhost:${hub.port}`, desktop = await pairedDevice(hub, 'Ack desktop'), watcher = await pairedDevice(hub, 'Ack watcher')
    const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'
    const board = Buffer.from('---\npanel: board\ntitle: Ship?\nv: 1\n---\n## Waiting on you\n' + fence('actions', { id: 'ask', prompt: 'Ship it?', options: [{ id: 'ship', label: 'Ship', send: 'Ship it.', style: 'primary' }, { id: 'hold', label: 'Hold', send: 'Hold on.' }] }) + '\n')
    await demo.thread.send({ content: 'Board updated', files: [{ name: 'board.panel.md', attachment: board }] })
    const open = async (cookie: string) => {
      const c = await browser.newContext({ viewport: { width: 1584, height: 991 }, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
      const i = cookie.indexOf('='); await c.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
      const p = await c.newPage(); p.setDefaultTimeout(10_000)
      await visit(p, `${origin}/#/c/${id}?p=board`); const reg = p.getByRole('region', { name: 'Agent board' }); await reg.getByText('Ship it?').waitFor()
      return { p, reg }
    }
    const a = await open(desktop.cookie!), b = await open(watcher.cookie!)
    // Silent agent: waiting on both screens, then released with a brief failure, and the buttons return.
    demo.boardAnswer.mode = 'silent'
    await a.reg.getByRole('button', { name: 'Ship', exact: true }).click()
    for (const s of [a, b]) { await s.reg.getByText('Waiting for the agent…').waitFor(); expect(await s.reg.getByRole('button', { name: 'Hold' }).count()).toBe(0) }
    expect(await a.reg.locator('.bb-waiting b').textContent()).toBe('Ship')
    for (const s of [a, b]) await s.reg.getByText("The agent didn't answer. Choose again.").waitFor({ timeout: 8000 })
    expect(await a.reg.getByText('Waiting for the agent…').count()).toBe(0)
    await a.reg.getByRole('button', { name: 'Hold' }).waitFor(); await b.reg.getByRole('button', { name: 'Hold' }).waitFor()
    // The failure is brief: it goes on its own.
    for (const s of [a, b]) await s.reg.getByText("The agent didn't answer. Choose again.").waitFor({ state: 'detached', timeout: 10_000 })
    // An agent that answers within the window: waiting, then the choice stands for everyone.
    demo.boardAnswer.mode = 'slow'
    await b.reg.getByRole('button', { name: 'Hold' }).click()
    await a.reg.getByText('Waiting for the agent…').waitFor()
    for (const s of [a, b]) await s.reg.getByText(/chose Hold/).waitFor()
    expect(await a.reg.getByRole('button').filter({ hasText: /^(Ship|Hold)$/ }).count()).toBe(0)
    expect(demo.boardClicks.map(c => c.customId)).toEqual(['board:ask:ship', 'board:ask:hold'])
  } finally { await browser.close(); await demo.stop(); await hub.stop(); fs.rmSync(t.paths.root, { recursive: true, force: true }) }
}, 90_000)
