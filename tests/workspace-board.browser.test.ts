// Private, disposable hub; its registered bot publishes and edits a real
// attachment. The browser uses the normal paired-device session and event bus.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { startDemoBot } from './demo-bot.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor, visit } from './helpers.ts'

const dist = process.env['VOCORUM_BOARD_WEB'] || path.resolve(import.meta.dirname, '../web/dist')
function chromiumPath() {
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  return process.env['PLAYWRIGHT_CHROMIUM'] || (fs.existsSync(cache) && fs.readdirSync(cache).filter(d => /^chromium-\d+$/.test(d)).sort((a,b) => Number(b.slice(9))-Number(a.slice(9))).map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(p => fs.existsSync(p))) || undefined
}

test.skipIf(!chromiumPath() || !fs.existsSync(path.join(dist, 'index.html')))('a board carrier arriving live leaves its thread read, unbadged and in place; the next message is news', async () => {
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
