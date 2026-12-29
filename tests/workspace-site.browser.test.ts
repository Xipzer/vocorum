// A live site in the Workspace (phase 2 of the rebuild): an agent's dev server, shown through the
// hub at a private address of its own, so he never needs a tunnel link. It runs as itself there
// (scripts, storage, cookies), framed only from an origin that is not the app's; the bar under the
// header has its path, Reload and the width it is drawn at; a site that stopped says so and offers
// to ask the agent, through his message box. Until the hub serves sites, the list and the site are
// stand-ins with the shape proposed to it.
// FOLD_SHOTS takes the stills of the walk instead (fold-kit.ts).

import { openDashboardTab } from './dashboard-tab.ts'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'
import { shownText, shownTexts, NO_CHAT } from './helpers.ts'

let f: Fold
let work: ThreadChannel
// The site's own address: another origin than the app's, as the hub's site port is.
// WebKit rejects reserved port 9 before the fixture's page route can answer.
const SITE = 'http://127.0.0.1:49152'
const NOW = new Date().toISOString()
const site = (id: string, title: string, status: 'running' | 'stopped' | 'unknown', port: number, url: string) => ({
  id, kind: 'site', title, v: 1, machine: 'kimaki', updated_at: NOW, seen_v: 1, versions: [], site: { status, port, path: '/', url },
})

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // The hub lets the app frame its site addresses. Said by itself: a page that a test hands over may not open the event line.
  f.hub.workspace.sites.frameOrigins = () => [SITE]
  work = await f.demo.kimaki.threads.create({ name: 'Ship the importer' })
  await work.send('The importer site is up in the Workspace.')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const pop = (p: Page) => p.locator('.workspace-pop')
const inSite = (p: Page) => p.frameLocator('.wss-frame')

/** The thread with the given items, its site answering at SITE: the paths it was asked for, in order. */
// What the machine's bot adds to a site's pages (the Kimaki fork, workspace-relay.ts NAV_SCRIPT, word for word): it says where
// it is, goes back or forward when asked, and keeps its steps itself, so none is one of the app's.
const RELAY_SCRIPT = `<script>(()=>{
let KEY="vocorum/site-steps";const doc=Math.random(),put=History.prototype.replaceState;
for(let w=window;w!==w.parent;w=w.parent){try{if(w.parent.location.origin!==location.origin)break}catch{break}for(let i=0;i<w.parent.length;i++)if(w.parent[i]===w)KEY+="/"+i}
const tell=()=>{try{parent.postMessage({type:"vocorum/site-location",href:location.href},"*")}catch{}};
let steps=[{url:location.href,state:history.state,doc}],at=0;
const keep=(going)=>{try{sessionStorage.setItem(KEY,JSON.stringify({steps,at,going}))}catch{}};
try{const was=JSON.parse(sessionStorage.getItem(KEY)),here=was&&was.steps[was.at];
const sent=here&&!was.going&&here.url!==location.href&&was.left>performance.timeOrigin;
if(sent)was.steps.splice(++was.at,was.steps.length,{});
if(here&&(sent||was.going||here.url===location.href)){steps=was.steps;at=was.at;Object.assign(steps[at],{url:location.href,doc});if(!sent&&here.state!=null)put.call(history,here.state,"")}}catch{}
keep();
const write=(state,url)=>{put.call(history,state,"",url);return{state,url:location.href,doc}};
const add=(step,going)=>{Object.assign(steps[at],{x:scrollX,y:scrollY});steps.splice(++at,steps.length,step);keep(going)};
const follow=(url)=>{if(url===location.href)return location.replace(url);const same=url.includes("#")&&url.split("#")[0]===location.href.split("#")[0];
if(!same){add({url,state:null},true);return location.replace(url)}
add({url,state:null,doc});location.replace(url);tell()};
history.pushState=(state,_,url)=>{add(write(state,url));tell()};
history.replaceState=(state,_,url)=>{steps[at]=write(state,url);keep();tell()};
history.go=(by)=>{by=Math.trunc(by)||0;if(!by)return location.reload();setTimeout(()=>{const to=steps[at+by],from=location.href;if(!to)return;
Object.assign(steps[at],{x:scrollX,y:scrollY});at+=by;if(to.doc!==doc){keep(true);return location.replace(to.url)}
write(to.state,to.url);keep();dispatchEvent(new PopStateEvent("popstate",{state:to.state}));
if(from.split("#")[1]!==to.url.split("#")[1])dispatchEvent(new HashChangeEvent("hashchange",{oldURL:from,newURL:to.url}));
scrollTo({left:to.x||0,top:to.y||0,behavior:"instant"})})};
history.back=()=>history.go(-1);history.forward=()=>history.go(1);
const ours=(url)=>{try{return new URL(url).origin===location.origin}catch{return false}};
if(window.navigation)navigation.addEventListener("navigate",(e)=>{if(e.navigationType!=="push"||!e.cancelable||e.formData||e.downloadRequest!=null||!ours(e.destination.url))return;
e.preventDefault();const{url}=e.destination;setTimeout(()=>follow(url))}),navigation.addEventListener("navigatesuccess",()=>{steps[at].url=location.href;keep();tell()});
else addEventListener("click",(e)=>{const a=e.composedPath().find((el)=>el instanceof HTMLAnchorElement||el instanceof HTMLAreaElement);
if(!a||!a.href||e.defaultPrevented||e.button||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||a.hasAttribute("download")||!/^(_self)?$/i.test(a.target)||!ours(a.href))return;e.preventDefault();follow(a.href)});
addEventListener("pagehide",()=>{try{sessionStorage.setItem(KEY,JSON.stringify({...JSON.parse(sessionStorage.getItem(KEY)),left:Date.now()}))}catch{}});
addEventListener("load",tell);addEventListener("popstate",tell);addEventListener("hashchange",tell);
addEventListener("message",(e)=>{if(e.source===parent&&e.data&&e.data.type==="vocorum/site-history")history.go(e.data.go)})
})()</script>`

async function open(p: Page, items: unknown[], id: string, { relay = false, nested = false, answered = undefined as Promise<void> | undefined, gone = (): 'refused' | 'empty' | null => null } = {}) {
  const asked: string[] = []
  await p.route(`**/client/threads/${work.id}/workspace`, (r) => r.fulfill({ json: { thread_id: work.id, items } }))
  await p.route(`${SITE}/**`, async (r) => {
    const url = new URL(r.request().url())
    asked.push(url.pathname + url.search)
    await answered
    // Its hub is away: a browser is refused, the app's own way to the site has nothing to give. The same for a site that has stopped.
    const none = gone()
    if (none) return none === 'refused' ? r.abort('connectionrefused') : r.fulfill({ status: 502, body: '' })
    return r.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><meta charset="utf-8"><title>Importer</title><body style="margin:0;background:#fff;color:#111;font:16px sans-serif">
<header style="display:flex;justify-content:space-between;padding:16px 24px;border-bottom:1px solid #ddd"><b>Importer</b><nav>Runs · Sources · Settings</nav></header>
<main style="padding:24px"><h1>Importer</h1><p><a href="/runs">Runs</a> <a href="/sources">Sources</a></p><p>Path: <span id="where"></span></p><p>Width: <span id="wide"></span></p><p>Kept: <span id="kept"></span></p></main>
<script>
document.getElementById('where').textContent = location.pathname
const wide = () => { document.getElementById('wide').textContent = innerWidth }
wide()
addEventListener('resize', wide)
</script>${relay ? RELAY_SCRIPT : ''}${nested && r.request().frame().parentFrame() === p.mainFrame() ? '<iframe id="in" src="/in"></iframe>' : ''}<script>
localStorage.setItem('visits', String(Number(localStorage.getItem('visits') || 0) + 1))
document.getElementById('kept').textContent = localStorage.getItem('visits')
</script>`,
    })
  })
  await f.go(p, `#/c/${work.id}?w=${id}`)
  await pop(p).waitFor()
  return asked
}

test.skipIf(!behaviour)('a site on its way has the outline of a page until it answers', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  let answer = () => {}
  await open(p, [site('importer', 'Importer', 'running', 5173, `${SITE}/`)], 'importer', { answered: new Promise((done) => { answer = done }) })
  await pop(p).getByRole('status', { name: 'Opening the site' }).waitFor()
  expect(await pop(p).locator('.wss-frame').evaluate((el) => getComputedStyle(el).opacity)).toBe('0')
  answer()
  await expect.poll(() => pop(p).locator('.wss-stage').evaluate((el) => [el.hasAttribute('data-waiting'), el.querySelectorAll('.page-waits').length])).toEqual([false, 0])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour && !stills)('a live site runs as itself on its own address, with its path, Reload and width under the header', async () => {
  const p = await f.page('desktop')
  const asked = await open(p, [site('importer', 'Importer', 'running', 5173, `${SITE}/?cap=one-time`)], 'importer')
  await inSite(p).getByRole('heading', { name: 'Importer' }).waitFor()
  // Its name in the header, where it runs on the agent's machine before its path; the first load
  // carries the hub's link, which lets this device in.
  expect(await pop(p).locator('.wsp-title .look-name').innerText()).toBe('Importer')
  expect(await pop(p).locator('.wss-origin').innerText()).toBe('localhost:5173')
  expect(asked).toEqual(['/?cap=one-time'])
  // It runs as itself: its own origin, never the app's, with its storage.
  expect(await p.locator('.wss-frame').getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-same-origin')
  expect(await p.locator('.wss-frame').getAttribute('allow')).toBe("clipboard-write; sync-xhr 'none'")
  expect(await inSite(p).locator('html').evaluate(() => self.origin)).toBe(SITE)
  expect(await inSite(p).locator('#kept').innerText()).toBe('1')
  // A path he types opens on its address; Reload asks for it again.
  const path = pop(p).getByRole('textbox', { name: 'Path' })
  expect(await path.inputValue()).toBe('/')
  await path.fill('settings')
  await path.press('Enter')
  await expect.poll(() => inSite(p).locator('#where').innerText()).toBe('/settings')
  expect(await path.inputValue()).toBe('/settings')
  await pop(p).getByRole('button', { name: 'Reload the site' }).click()
  await expect.poll(() => inSite(p).locator('#kept').innerText()).toBe('3')
  expect(asked).toEqual(['/?cap=one-time', '/settings', '/settings'])
  // Open in the browser is the same private link.
  expect(await pop(p).getByRole('link', { name: 'Open in the browser' }).getAttribute('href')).toBe(`${SITE}/?cap=one-time`)

  // Fit fills the place; 390 is drawn at a phone's width; 1440 at a desktop's, scaled down to the room.
  const stage = (await pop(p).locator('.wss-stage').boundingBox())!
  const frame = () => pop(p).locator('.wss-frame').boundingBox().then((b) => [Math.round(b!.width), Math.round(b!.height)])
  expect(await frame()).toEqual([Math.round(stage.width), Math.round(stage.height)])
  await pop(p).getByRole('radio', { name: '390' }).click()
  await expect.poll(() => inSite(p).locator('#wide').innerText()).toBe('390')
  expect(await frame()).toEqual([390, Math.round(stage.height)])
  await pop(p).getByRole('radio', { name: '1440' }).click()
  await expect.poll(() => inSite(p).locator('#wide').innerText()).toBe('1440')
  expect(await frame()).toEqual([Math.round(stage.width), Math.round(stage.height)])
  await still(p, 'site-1440-panel')
  await pop(p).getByRole('button', { name: 'Cover the chat' }).click()
  await still(p, 'site-1440-cover')

  // The items menu names it with its state.
  await pop(p).locator('.wsp-title').click()
  // A row's words are there once it is drawn (content-visibility).
  await expect.poll(() => shownText(p.locator('.sheet-item', { hasText: 'Importer' }))).toMatch(/Running · port 5173$/)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour && !stills)('a site that stopped says so and asks the agent through his message box; one on the app\'s own address is not framed', async () => {
  const p = await f.page('desktop')
  const items = [site('docs', 'Docs site', 'stopped', 4321, `${SITE}/?cap=two`), site('loose', 'Loose site', 'running', 3000, `${new URL(f.origin).origin}/`)]
  await open(p, items, 'docs')
  await pop(p).getByText('The site has stopped.').waitFor()
  expect(await pop(p).locator('.wss-bar').count()).toBe(0)
  await pop(p).getByRole('button', { name: 'Ask to restart' }).click()
  const draft = p.locator('.app > .chat .composer textarea')
  await expect.poll(() => draft.inputValue()).toBe('[Docs site] The site has stopped (port 4321). Please start it again.')
  expect(await p.locator('.message', { hasText: 'Please start it again' }).count()).toBe(0)
  await still(p, 'site-1440-stopped')
  // A site the hub put on the app's own origin could reach the app: it is never framed.
  await f.go(p, `#/c/${work.id}?w=loose`)
  await pop(p).getByText('This site cannot be shown here.').waitFor()
  expect(await p.locator('.wss-frame').count()).toBe(0)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour && !stills)('a phone: the site fills the sheet under its path, with no width to choose', async () => {
  const p = await f.page('phone')
  await open(p, [site('importer', 'Importer', 'running', 5173, `${SITE}/?cap=three`)], 'importer')
  await inSite(p).getByRole('heading', { name: 'Importer' }).waitFor()
  expect(await pop(p).getByRole('radiogroup', { name: 'Width' }).count()).toBe(0)
  const [body, frame] = await Promise.all([pop(p).locator('.wsp-body').boundingBox(), pop(p).locator('.wss-frame').boundingBox()])
  expect([Math.round(frame!.width), Math.round(frame!.height)]).toEqual([Math.round(body!.width), Math.round(body!.height)])
  await pop(p).getByRole('button', { name: 'Full screen' }).click()
  await still(p, 'site-phone-full')
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour).each(['refused', 'empty'] as const)('a page of a site asked for while the hub is away opens by itself when the hub is back (%s)', async (how) => {
  const p = await f.page('desktop'), hub = await hubGap(f, p)
  let gone = false
  await open(p, [site('importer', 'Importer', 'running', 5173, `${SITE}/`)], 'importer', { relay: true, gone: () => (gone ? how : null) })
  await inSite(p).getByRole('heading', { name: 'Importer' }).waitFor()
  await p.waitForTimeout(1200)
  gone = true
  await hub.away()
  await pop(p).getByRole('button', { name: 'Reload the site' }).click()
  // Neither an empty page nor the browser's own word of an error.
  const waits = () => pop(p).locator('.wss-stage').evaluate((el) => [el.hasAttribute('data-waiting'), el.querySelectorAll('.page-waits').length])
  await p.waitForTimeout(1500)
  expect(await waits()).toEqual([true, 1])
  // The hub's own line stands a moment before the site does. (A refusal here is one that WebKit does not tell.)
  if (how === 'refused') gone = false
  await hub.back()
  await p.waitForTimeout(500)
  gone = false
  await inSite(p).getByRole('heading', { name: 'Importer' }).waitFor()
  await expect.poll(waits).toEqual([false, 0])
  // It is there: nothing asks again.
  const visits = await inSite(p).locator('#kept').innerText()
  await p.waitForTimeout(6500)
  expect(await inSite(p).locator('#kept').innerText()).toBe(visits)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a site that is open stays as it is when the hub goes and comes', async () => {
  const p = await f.page('desktop'), hub = await hubGap(f, p)
  const asked = await open(p, [site('importer', 'Importer', 'running', 5173, `${SITE}/`)], 'importer', { relay: true })
  await inSite(p).getByRole('heading', { name: 'Importer' }).waitFor()
  await hub.away()
  await p.waitForTimeout(500)
  await hub.back()
  await p.waitForTimeout(6500)
  expect(asked).toEqual(['/'])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('at a slow start a site that says nothing of itself is asked for once, and shown, before the event line stands', async () => {
  const p = await f.page('desktop')
  let line = () => {}
  const stands = new Promise<void>((done) => { line = done })
  await p.routeWebSocket('**/client/events', async (client) => { await stands; client.connectToServer() })
  const asked = await open(p, [site('importer', 'Importer', 'running', 5173, `${SITE}/`)], 'importer')
  await inSite(p).getByRole('heading', { name: 'Importer' }).waitFor()
  await p.waitForTimeout(1500)
  expect(await pop(p).locator('.wss-stage').getAttribute('data-waiting')).toBe(null)
  line()
  await p.waitForTimeout(4000)
  expect(asked).toEqual(['/'])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a site that stopped is there again by itself once it runs', async () => {
  const p = await f.page('desktop')
  let runs = false
  const items = [site('docs', 'Docs site', 'stopped', 4321, `${SITE}/`)]
  const asked = await open(p, items, 'docs', { relay: true, gone: () => {
    if (!runs) return 'empty'
    // What the hub does on the first answer (workspace-sites.ts, mark).
    if (items[0]!.site.status === 'stopped') {
      items[0] = site('docs', 'Docs site', 'running', 4321, `${SITE}/`)
      f.hub.events.send('WORKSPACE_ITEM', { thread_id: work.id, ...items[0] }, { channelId: work.id, history: true })
    }
    return null
  } })
  await pop(p).getByText('The site has stopped.').waitFor()
  await expect.poll(() => asked.length, { timeout: 15_000 }).toBeGreaterThan(1)
  expect(await pop(p).getByText('The site has stopped.').isVisible()).toBe(true)
  runs = true
  await inSite(p).getByRole('heading', { name: 'Importer' }).waitFor({ timeout: 15_000 })
  // The one that asked ran none of its scripts.
  expect(await inSite(p).locator('#kept').innerText()).toBe('1')
  const now = asked.length
  await p.waitForTimeout(4000)
  expect(asked.length).toBe(now)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a form that is sent and a site that finds its pages itself keep the steps before them', async () => {
  const p = await f.page('desktop')
  await open(p, [site('importer', 'Importer', 'running', 5173, `${SITE}/`)], 'importer', { relay: true })
  const path = pop(p).getByRole('textbox', { name: 'Path' }), back = pop(p).getByRole('button', { name: 'Back', exact: true })
  const at = async (to: string) => {
    await expect.poll(() => path.inputValue()).toBe(to)
    await expect.poll(() => inSite(p).locator('#where').innerText()).toBe(to)
  }
  await inSite(p).getByRole('link', { name: 'Runs' }).click()
  await at('/runs')
  await inSite(p).locator('body').evaluate((body) => { body.insertAdjacentHTML('beforeend', '<form method="post" action="/saved"><button>Save</button></form>') })
  await inSite(p).getByRole('button', { name: 'Save' }).click()
  await at('/saved')
  await back.click()
  await at('/runs')
  const routes = await inSite(p).locator('body').evaluate(() => {
    const own = (window as any).navigation
    own?.addEventListener('navigate', (e: any) => e.intercept({ handler: async () => { document.getElementById('where')!.textContent = new URL(e.destination.url).pathname } }))
    document.getElementById('kept')!.textContent = 'the same page'
    return Boolean(own)
  })
  await inSite(p).getByRole('link', { name: 'Sources' }).click()
  await at('/sources')
  if (routes) expect(await inSite(p).locator('#kept').innerText()).toBe('the same page')
  await back.click()
  await at('/runs')
  await back.click()
  await at('/')
  // Closed and opened again it begins anew: what was before is no step of it.
  await inSite(p).getByRole('link', { name: 'Runs' }).click()
  await at('/runs')
  await p.evaluate((to) => { location.hash = to }, `#/c/${work.id}`)
  await expect.poll(() => p.locator('.wss-frame').count()).toBe(0)
  await p.evaluate((to) => { location.hash = to }, `#/c/${work.id}?w=importer`)
  await at('/')
  expect(await inSite(p).locator('body').evaluate(() => JSON.parse(sessionStorage.getItem('vocorum/site-steps')!).steps.length)).toBe(1)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a site with a frame of its own keeps its steps over a reload, and the frame keeps its own', async () => {
  const p = await f.page('desktop')
  await open(p, [site('importer', 'Importer', 'running', 5173, `${SITE}/`)], 'importer', { relay: true, nested: true })
  const path = pop(p).getByRole('textbox', { name: 'Path' }), back = pop(p).getByRole('button', { name: 'Back', exact: true })
  const inner = inSite(p).frameLocator('#in')
  await inner.getByRole('link', { name: 'Runs' }).waitFor()
  const before = await p.evaluate(() => history.length)
  await inSite(p).locator('main').first().getByRole('link', { name: 'Runs' }).click()
  await expect.poll(() => path.inputValue()).toBe('/runs')
  await inner.getByRole('link', { name: 'Sources' }).click()
  await expect.poll(() => inner.locator('#where').innerText()).toBe('/sources')
  await inSite(p).locator('body').evaluate(() => setTimeout(() => location.reload()))
  await p.waitForTimeout(500)
  await inner.getByRole('link', { name: 'Runs' }).waitFor()
  await back.click()
  await expect.poll(() => path.inputValue()).toBe('/')
  expect(await p.evaluate(() => history.length)).toBe(before)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('with the relay\'s script, the path follows the site as he clicks in it, and Back and Forward step through it', async () => {
  const p = await f.page('desktop')
  await open(p, [site('importer', 'Importer', 'running', 5173, `${SITE}/?cap=four`)], 'importer', { relay: true })
  const path = pop(p).getByRole('textbox', { name: 'Path' })
  await expect.poll(() => path.inputValue()).toBe('/?cap=four')
  const before = await p.evaluate(() => history.length)
  const back = pop(p).getByRole('button', { name: 'Back', exact: true })
  const forward = pop(p).getByRole('button', { name: 'Forward', exact: true })
  expect([await back.isDisabled(), await forward.isDisabled()]).toEqual([true, true])
  await inSite(p).getByRole('link', { name: 'Runs' }).click()
  await expect.poll(() => path.inputValue()).toBe('/runs')
  await inSite(p).getByRole('link', { name: 'Sources' }).click()
  await expect.poll(() => path.inputValue()).toBe('/sources')
  await back.click()
  await expect.poll(() => path.inputValue()).toBe('/runs')
  await expect.poll(() => inSite(p).locator('#where').innerText()).toBe('/runs')
  expect(await forward.isDisabled()).toBe(false)
  await forward.click()
  await expect.poll(() => path.inputValue()).toBe('/sources')
  await expect.poll(() => forward.isDisabled()).toBe(true)
  // However the site goes on, none of it is a step of the app's.
  const go = (what: string) => inSite(p).locator('body').evaluate((_, js) => { setTimeout(js) }, what)
  await go("location.href = '/settings'")
  await expect.poll(() => path.inputValue()).toBe('/settings')
  await go("history.pushState({ row: 7 }, '', '/settings/7'); addEventListener('popstate', (e) => { document.getElementById('wide').textContent = JSON.stringify(e.state) })")
  await expect.poll(() => path.inputValue()).toBe('/settings/7')
  await go("location.hash = 'keys'")
  await expect.poll(() => path.inputValue()).toBe('/settings/7#keys')
  await back.click()
  await expect.poll(() => path.inputValue()).toBe('/settings/7')
  expect(await inSite(p).locator('#wide').innerText()).toBe('{"row":7}')
  for (const to of ['/settings', '/sources', '/runs', '/?cap=four']) {
    await back.click()
    await expect.poll(() => path.inputValue()).toBe(to)
  }
  expect([await back.isDisabled(), await p.evaluate(() => history.length)]).toEqual([true, before])
  await still(p, 'site-1440-relay')
  // A site without the script (its policy forbids it) has no Back or Forward: the path is what he typed.
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour && !stills)('Services lists every site an agent launched, with its thread and state; a click shows it in its Workspace', async () => {
  const p = await f.page('desktop')
  const unit = { unit: 'web-api.service', kind: 'service', description: 'Web API', status: 'running', sub: 'running', pid: 41, since: NOW, restarts: 0, enabled: true, transient: false, version: null, next: null, threads: [], timer: null, runs: null }
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services: [unit] } }))
  const launched = [
    { thread: work.id, thread_name: 'Ship the importer', machine: 'kimaki', id: 'importer', title: 'Importer', updated_at: NOW, site: { status: 'running', port: 5173, path: '/', url: `${SITE}/` } },
    { thread: work.id, thread_name: 'Ship the importer', machine: 'kimaki', id: 'docs', title: 'Docs site', updated_at: NOW, site: { status: 'stopped', port: 4321, path: '/', url: `${SITE}/` } },
  ]
  await p.route('**/client/workspace', (r) => r.fulfill({ json: { items: launched } }))
  await open(p, [site('importer', 'Importer', 'running', 5173, `${SITE}/`), site('docs', 'Docs site', 'stopped', 4321, `${SITE}/`)], 'importer')
  await f.go(p, NO_CHAT)
  await openDashboardTab(p, 'Services')
  const panel = p.locator('.side-panel')
  await panel.locator('.service-head', { hasText: 'Sites' }).waitFor()
  expect((await shownText(panel.locator('.service-head', { hasText: 'Sites' }))).replace(/\s+/g, ' ')).toBe('Sites 2')
  const rows = panel.locator('.service-row', { has: p.locator('.service-from', { hasText: 'Ship the importer' }) })
  expect(await shownTexts(rows)).toEqual(['Importer\nShip the importer · Kimaki\nrunning · port 5173', 'Docs site\nShip the importer · Kimaki\nstopped · port 4321'])
  await still(p, 'site-1440-services')
  await rows.first().click()
  await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${work.id}?w=importer@1`)
  await inSite(p).getByRole('heading', { name: 'Importer' }).waitFor()
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('Services removes only the closed site when the next refresh cannot reach the hub', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    const items = [work.id, f.demo.website.id].map((thread, i) => ({
      thread, thread_name: `Project ${i}`, machine: 'kimaki', id: 'docs', title: 'Documentation', updated_at: NOW,
      site: { status: 'running', port: 5173, path: '/', url: `${SITE}/` },
    }))
    const connected = Promise.withResolvers<() => void>()
    await p.routeWebSocket('**/client/events', (client) => {
      client.connectToServer()
      connected.resolve(() => client.send(JSON.stringify({ t: 'WORKSPACE_ITEM_CLOSED', d: { thread_id: work.id, id: 'docs' } })))
    })
    await p.route('**/client/workspace', (r) => r.fulfill({ json: { items } }))
    await f.go(p, NO_CHAT)
    await openDashboardTab(p, 'Services')
    const rows = p.locator('.side-panel .service-row .service-from', { hasText: 'Project' })
    await rows.nth(1).waitFor()
    const close = await connected.promise
    await p.route('**/client/workspace', (r) => r.fulfill({ status: 500 }), { times: 1 })
    const offline = p.waitForResponse((r) => r.url().endsWith('/client/workspace') && r.status() === 500)
    close()
    await (await offline).finished()
    expect(await rows.allInnerTexts()).toEqual(['Project 1 · Kimaki'])
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('in the app a site is framed through the app\'s own proxy; an app from before that offers the browser', async () => {
  // A stand-in for the app: it says what it can do, and site_frame gives its proxy's address for the
  // site (here the same stand-in site, at a path that carries the proxy's key).
  const inApp = async (features: string[]) => {
    const p = await f.page('desktop')
    await p.addInitScript(`window.calls = []; window.__TAURI_INTERNALS__ = { metadata: {}, transformCallback: (f) => { window.onAppEvent = f; return 1 }, invoke: async (cmd, args) => { window.calls.push([cmd, args]); if (cmd === 'events_subscribe') setTimeout(() => window.onAppEvent && window.onAppEvent({ index: 0, message: { t: 'HELLO', d: {} } }), 0); if (cmd === 'site_frame') return '${SITE}/?proxy-key=k1'; return cmd === 'window_maximized' ? false : null } }`)
    await p.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.70', platform: 'linux', paired: true, signedOut: false, origin: f.origin, device: 'Laptop', pendingLink: null, update: null, features } }))
    const asked = await open(p, [site('importer', 'Importer', 'running', 5173, 'https://100.64.0.1:47500/')], 'importer')
    return { p, asked }
  }
  // It can: the app is asked for its way to this site, and the frame loads that, never the hub's address.
  let { p, asked } = await inApp(['workspace', 'workspace-sites'])
  await inSite(p).getByRole('heading', { name: 'Importer' }).waitFor()
  expect(await p.locator('.wss-frame').getAttribute('src')).toBe(`${SITE}/?proxy-key=k1`)
  expect(asked).toEqual(['/?proxy-key=k1'])
  expect(await p.evaluate(() => (window as unknown as { calls: Array<[string, unknown]> }).calls.filter(([cmd]) => cmd === 'site_frame'))).toEqual([['site_frame', { url: 'https://100.64.0.1:47500/' }]])
  // A path he types goes to the proxy too; Open in the browser stays the hub's own link.
  await pop(p).getByRole('textbox', { name: 'Path' }).fill('/runs')
  await pop(p).getByRole('textbox', { name: 'Path' }).press('Enter')
  await expect.poll(() => inSite(p).locator('#where').innerText()).toBe('/runs')
  expect(await pop(p).getByRole('link', { name: 'Open in the browser' }).getAttribute('href')).toBe('https://100.64.0.1:47500/')
  await p.context().close()
  // It cannot: nothing is framed, and the browser is offered.
  ;({ p } = await inApp(['workspace']))
  await pop(p).getByText('This version of the app cannot show live sites.').waitFor()
  expect(await p.locator('.wss-frame').count()).toBe(0)
  expect(await pop(p).getByRole('link', { name: 'Open in the browser' }).first().getAttribute('href')).toBe('https://100.64.0.1:47500/')
  await p.context().close()
}, 90_000)
