// A numbered list is drawn with the numbers typed, where Discord would count on from the first.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')

const typed = [6, 7, 8, 9, 10, 11, 12, 13, 14, 18, 20]

test.skipIf(!chrome || !fs.existsSync(path.join(webDir, 'index.html')))('a numbered list shows the numbers typed, and so does the line over a reply to it', async () => {
  const t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  const owner = await pairedDevice(t.hub), demo = await startDemoBot(t.hub), browser = await chromium.launch({ executablePath: chrome })
  try {
    const channel = demo.website.id
    const answers = await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: typed.map((n) => `${n}. Answer ${n}`).join('\n') } })
    const reply = await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'To be sure, those are my answers.', message_reference: { message_id: answers.id } } })
    const same = await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: '1. one\n1. two\n1. three' } })

    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
    const k = owner.cookie!.indexOf('='); await ctx.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
    const page = await ctx.newPage(); page.setDefaultTimeout(10_000)
    await visit(page, `${owner.origin}/#/c/${channel}`)
    const list = page.locator(`#m-${answers.id} .markdown ol`)
    await list.waitFor()
    // li.value is the number the browser draws in the list's marker column.
    expect(await list.locator('li').evaluateAll((items) => items.map((li) => (li as HTMLLIElement).value))).toEqual(typed)
    expect(await page.locator(`#m-${same.id} .markdown ol li`).evaluateAll((items) => items.map((li) => (li as HTMLLIElement).value))).toEqual([1, 1, 1])
    fs.mkdirSync(shots, { recursive: true })
    const box = (await page.locator(`#m-${answers.id}`).boundingBox())!
    await page.screenshot({ path: path.join(shots, 'list-numbers.png'), clip: { x: box.x, y: box.y, width: Math.min(900, box.width), height: box.height } })
    // The quoted line over a reply keeps the numbers too.
    expect(await page.locator(`#m-${reply.id} .reply-text`).textContent()).toBe(typed.map((n) => `${n}. Answer ${n}`).join(' · '))
    const head = (await page.locator(`#m-${reply.id}`).boundingBox())!
    await page.screenshot({ path: path.join(shots, 'list-reply-preview.png'), clip: { x: head.x, y: head.y, width: Math.min(900, head.width), height: head.height } })
  } finally { await browser.close(); await demo.stop(); await t.cleanup() }
}, 60_000)
