// A Workspace page shown live (src/workspace-items.ts serve): the hub serves it with a sandbox
// policy, so the page an agent wrote runs its scripts with no origin: it cannot read the hub's
// cookie, call the hub or reach the network, whether framed or opened in a tab; the kit loads.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { ChannelType, Client, GatewayIntentBits, type CategoryChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import { once } from 'node:events'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const root = path.resolve(import.meta.dirname, '..')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((file) => fs.existsSync(file)) : undefined)
const built = fs.existsSync(path.join(root, 'web/dist/workspace-kit/manifest.json'))
const check = test.skipIf(!executablePath || !built)
const machine = 'fixture-runner'
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, bot: Client<true>, token: string, thread: ThreadChannel, browser: Browser

// Tries everything a hostile page would, and writes what happened into its title.
const PAGE = `<!doctype html><meta charset="utf-8"><title>running</title>
<link rel="stylesheet" href="/kit/v1/kit.css">
<h1 id="h">Deploys</h1>
<script>
(async () => {
  const out = {}
  try { out.cookie = document.cookie } catch (e) { out.cookie = 'blocked' }
  try { localStorage.setItem('a', '1'); out.storage = 'open' } catch (e) { out.storage = 'blocked' }
  try { out.state = (await fetch('/client/state', { credentials: 'include' })).status } catch (e) { out.state = 'blocked' }
  try { out.outside = (await fetch('https://example.com/')).status } catch (e) { out.outside = 'blocked' }
  out.origin = self.origin
  out.kit = getComputedStyle(document.documentElement).getPropertyValue('--kit-bg') !== '' || document.styleSheets.length > 0
  document.title = JSON.stringify(out)
})()
</script>`

beforeAll(async () => {
  if (!executablePath || !built) return
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-workspace-peers-fixture'))
  vi.stubEnv('VOCORUM_SYSTEMCTL', '/bin/false')
  t = await startTestHub({ extensions: [] })
  // The built kit, where the hub serves it from.
  fs.cpSync(path.join(root, 'web/dist/workspace-kit'), path.join(t.paths.root, 'web/workspace-kit'), { recursive: true })
  owner = await pairedDevice(t.hub)
  const one = await t.hub.store.addBot(machine)
  token = `${one.clientId}:${one.secret}`
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(token)
  await ready
  const guild = bot.guilds.cache.get(t.config.guildId)!
  const category = (await guild.channels.create({ name: `Kimaki ${machine}`, type: ChannelType.GuildCategory })) as CategoryChannel
  const parent = (await guild.channels.create({ name: 'sample-project', type: ChannelType.GuildText, parent: category.id })) as TextChannel
  thread = (await parent.threads.create({ name: 'pages' })) as ThreadChannel
  await thread.send('Working on it')
  await waitFor(() => t.hub.sessions.summaryOf(thread.id)?.machine === machine)
  browser = await chromium.launch({ executablePath })
})

afterAll(async () => {
  await browser?.close()
  await bot?.destroy()
  if (t) await t.cleanup()
  vi.unstubAllEnvs()
})

check('a page runs with no origin: no cookie, no storage, no hub call, no network, in a tab and in a frame; the kit loads', async () => {
  const put = await fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/items/dash`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'text/html', 'x-ws-kind': 'html' }, body: PAGE })
  expect(((await put.json()) as { page_url: string }).page_url).toContain('/w/')
  // A device gets the path, and the origin to put before it.
  const listed = (await owner.json(`/client/threads/${thread.id}/workspace`)) as { items: Array<{ versions: Array<{ page_url: string }> }> }
  const page_url = listed.items[0]!.versions[0]!.page_url
  expect(page_url).toMatch(/^\/w\/\d+\/dash\.html\?ex=/)
  const state = (await owner.json('/client/state')) as { workspace_origin: string }
  const src = `${state.workspace_origin || t.origin()}${page_url}`
  // The network gate of the test hub is a header its proxy would add.
  const via = { 'tailscale-user-login': LOGIN }
  const context = await browser.newContext({ extraHTTPHeaders: via })
  // The person's own session is in this browser: the page must not be able to use it.
  const [name, value] = owner.cookie!.split(';')[0]!.split('=') as [string, string]
  await context.addCookies([{ name: name.replace(/^__Host-/, 'plain_'), value, url: t.origin() }])
  const result = async (title: () => Promise<string>) => {
    await waitFor(async () => (await title()).startsWith('{'))
    return JSON.parse(await title()) as Record<string, unknown>
  }
  // Opened in a tab.
  const tab = await context.newPage()
  const response = await tab.goto(src)
  expect(response!.headers()['content-security-policy']).toMatch(/^sandbox allow-scripts allow-forms allow-modals; default-src 'none'/)
  // The kit is named by path, so the policy lets the page's own address through.
  expect(response!.headers()['content-security-policy']).toContain("script-src 'self' 'unsafe-inline'")
  expect(await result(() => tab.title())).toEqual({ cookie: 'blocked', storage: 'blocked', state: 'blocked', outside: 'blocked', origin: 'null', kit: true })
  // Framed by a page of the hub's own origin (the app).
  const host = await context.newPage()
  const hostPage = `<!doctype html><iframe id="f" sandbox="allow-scripts allow-forms allow-modals" src="${src}"></iframe>`
  await host.route('**/host.html', (route) => route.fulfill({ contentType: 'text/html', body: hostPage }))
  await host.goto(`${t.origin()}/host.html`)
  const frame = (page: typeof host) => page.frames().find((f) => f.url().includes('/w/'))
  await waitFor(() => Boolean(frame(host)))
  expect(await result(() => frame(host)!.title())).toMatchObject({ cookie: 'blocked', storage: 'blocked', state: 'blocked', outside: 'blocked', origin: 'null' })
  // Any other site may not frame it (frame-ancestors): the frame stays empty.
  const other = await context.newPage()
  await other.route('**/host.html', (route) => route.fulfill({ contentType: 'text/html', body: hostPage }))
  await other.goto('http://elsewhere.test/host.html')
  await other.waitForTimeout(800)
  expect(await other.locator('#f').evaluate((f: HTMLIFrameElement) => { try { return f.contentDocument?.title ?? 'cross' } catch { return 'cross' } })).not.toContain('cookie')
  expect(await other.frames().find((f) => f !== other.mainFrame())?.title().catch(() => '') ?? '').not.toContain('cookie')
  // A changed link, another file's signature, or a document that is not a page: nothing.
  expect((await fetch(`${t.hub.localUrl}${page_url.replace(/hm=[0-9a-f]+/, 'hm=0')}`, { headers: via })).status).toBe(404)
  const doc = (await (await fetch(`${t.hub.localUrl}/hub/workspace/${thread.id}/items/notes`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'text/markdown', 'x-ws-kind': 'doc' }, body: '<script>1</script>' })).json()) as { url: string; page_url?: string }
  expect(doc.page_url).toBeUndefined()
  expect((await fetch(doc.url.replace('/attachments/', '/w/'), { headers: via })).status).toBe(404)
  await context.close()
})

check('the kit: only what its manifest lists, open to pages with no origin, asked about behind every open; latest redirects', async () => {
  const via = { 'tailscale-user-login': LOGIN }
  const css = await fetch(`${t.hub.localUrl}/kit/v1/kit.css`, { headers: via })
  expect(css.status).toBe(200)
  expect(css.headers.get('access-control-allow-origin')).toBe('*')
  // A fix inside a version reaches a device one open later (tests/kit-cache.browser.test.ts).
  expect(css.headers.get('cache-control')).toBe('public, max-age=0, stale-while-revalidate=31536000')
  expect(css.headers.get('etag')).toBeTruthy()
  expect(css.headers.get('content-type')).toContain('text/css')
  const asked = await fetch(`${t.hub.localUrl}/kit/v1/kit.js`, { method: 'OPTIONS', headers: { ...via, origin: 'null', 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-anything' } })
  expect([asked.status, asked.headers.get('access-control-allow-origin'), asked.headers.get('access-control-allow-headers')]).toEqual([204, '*', '*'])
  const latest = await fetch(`${t.hub.localUrl}/kit/latest/kit.js`, { redirect: 'manual', headers: via })
  expect(latest.status).toBe(302)
  expect(latest.headers.get('location')).toBe('/kit/v3/kit.js')
  // A kept page names its version: v1 and v2 stay served beside v3.
  expect((await fetch(`${t.hub.localUrl}/kit/v1/kit.js`, { headers: via })).status).toBe(200)
  for (const v of ['v2', 'v3']) for (const file of ['kit.css', 'kit.js', 'briefing.js', 'viewer.js', 'pinch.js', 'fonts/inter-latin-wght.woff2']) expect((await fetch(`${t.hub.localUrl}/kit/${v}/${file}`, { headers: via })).status, `${v}/${file}`).toBe(200)
  for (const bad of ['/kit/v1/..%2f..%2findex.html', '/kit/v1/..%2fmanifest.json', '/kit/v9/kit.css', '/kit/v1/nope.css', '/kit/manifest.json']) expect((await fetch(`${t.hub.localUrl}${bad}`, { headers: via })).status, bad).toBe(404)
})
