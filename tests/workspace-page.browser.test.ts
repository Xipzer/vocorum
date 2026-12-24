// The Workspace with what an agent published (phase 1 of the rebuild): a page it wrote is listed
// with the thread's files and shown live in a frame with no origin; the page puts words in his
// message box for him to send, opens a link only after he agrees, and learns the size it is
// shown at; its source, versions and download are in the header; a document opens in the same
// viewers as a file; an action reaches the agent that published the page; an agent asking him
// to look marks the button and opens nothing.
// FOLD_SHOTS takes the stills of the walk instead (fold-kit.ts).

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import type { ThreadChannel } from 'discord.js'
import type { Locator, Page } from 'playwright-core'
import { behaviour, engine, ready, startFold, still, stills, webDir, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { tips, waitFor } from './helpers.ts'

const kit = fs.existsSync(path.join(webDir, 'workspace-kit/manifest.json'))
let f: Fold
let work: ThreadChannel
const sample = fs.readFileSync(path.resolve(import.meta.dirname, '../web/workspace-kit/sample.html'), 'utf8')
// The sample dashboard, with a line that says what the Workspace told it and a link to ask for.
const page = (title: string) =>
  sample.replace('<title>Deploy dashboard</title>', `<title>${title}</title>`).replace(
    '</main>',
    `<p class="vk-row"><button class="vk-btn" id="status">Open the status page</button><span id="told"></span><span id="out"></span></p></main>
<script type="module">
import { vk } from '/kit/v1/kit.js'
vk.onContext((c) => { document.getElementById('told').textContent = [c.theme, c.displayMode, c.containerDimensions?.width].join(' ') })
document.getElementById('status').onclick = async () => { const r = await vk.openLink('https://status.example.com/deploys'); document.getElementById('out').textContent = r.ok ? 'opened' : r.error }
document.addEventListener('vk:result', (e) => { document.getElementById('out').textContent = e.detail.ok ? 'done' : e.detail.error })
</script>`,
  )
const notes = ['# Rollout notes', '', 'The importer goes out in **three** steps.', '', '| Step | When |', '| --- | --- |', '| canary | Monday |', '| half | Wednesday |', '| all | Friday |'].join('\n')

const put = (id: string, body: string, headers: Record<string, string>) =>
  fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, ...headers }, body }).then(async (r) => {
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
    return (await r.json()) as { id: string; v: number }
  })

beforeAll(async () => {
  if (!ready || !kit) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Ship the importer' })
  await work.send('Building the deploy dashboard.')
  await waitFor(() => f.hub.sessions.summaryOf(work.id)?.machine)
  await put('rollout-notes', notes, { 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': encodeURIComponent('Rollout notes') })
  await put('deploy-dash', page('Deploy dashboard'), { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': encodeURIComponent('Deploy dashboard') })
  await work.send('The dashboard is in the Workspace.\n-# *kimaki ⋅ main ⋅ 2m 05s ⋅ 7% ⋅ claude-opus-5-5*')
  await f.hub.sessions.recompute(work.id)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// WebKit's socket to the test hub goes through the paired route, so what the bot publishes reaches the page.
async function device(...args: Parameters<Fold['page']>) {
  const p = await f.page(...args)
  if (engine === 'webkit') await pairedEvents(f, p)
  return p
}
const pop = (p: Page) => p.locator('.workspace-pop')
// WebKit's innerText puts line breaks around a block that Chromium's leaves out.
const textOf = (l: Locator) => l.innerText().then((t) => t.trim())
const inPage = (p: Page) => p.frameLocator('.wsp-frame')
const hashOf = (p: Page) => p.evaluate(() => location.hash)
async function openThread(p: Page) {
  // The test hub's gate is a header on every request of the window. A page with no origin asks
  // for the kit's script across origins, and with that header the browser asks leave first (a
  // preflight), which no browser does without it: a route lets the preflight through.
  await p.route('**/kit/**', (r) => r.continue())
  await f.go(p, `#/c/${work.id}`)
  await p.locator('.app > .chat .composer textarea').waitFor()
  await p.locator('.message', { hasText: 'The dashboard is in the Workspace' }).waitFor()
}
async function openOnPhone(p: Page) {
  await p.locator('.app > .chat .chat-header').getByRole('button', { name: /^Workspace/ }).click()
}
const workspaceButton = (p: Page) => p.locator('.app > .chat .chat-header').getByRole('button', { name: /^Workspace/ })

test.skipIf(!behaviour || !kit)('a delayed Workspace read cannot roll back an update or bring back a closed document', async () => {
  const p = await device('desktop')
  const headers = { 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': 'Plan' }
  const url = `**/client/threads/${work.id}/workspace`
  const plan = pop(p).locator('.look-doc')
  try {
    await put('plan', '# First draft', headers)
    await f.go(p, `#/c/${work.id}?w=plan`)
    await plan.getByText('First draft').waitFor()
    const draft = p.locator('.app > .chat .composer textarea')
    await draft.fill('Keep this question')
    for (const closing of [false, true]) {
      const ready = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const done = Promise.withResolvers<void>()
      await p.route(url, async (route) => {
        const response = await route.fetch()
        ready.resolve()
        await release.promise
        await route.fulfill({ response }).catch(() => {})
        done.resolve()
      }, { times: 1 })
      try {
        await put('plan', '# Superseded draft', headers)
        await ready.promise
        if (closing) {
          const reply = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/plan`, { method: 'DELETE', headers: { authorization: `Bot ${f.demo.credential}` } })
          expect(reply.ok).toBe(true)
          await pop(p).locator('.wsp-empty').waitFor()
        } else {
          await put('plan', '# Final plan', headers)
          await plan.getByText('Final plan').waitFor()
        }
      } finally { release.resolve() }
      await done.promise
      await p.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      expect.soft(await pop(p).locator('.wsp-title .look-name').innerText()).toBe(closing ? 'Workspace' : 'Plan')
      expect.soft(await pop(p).locator('.look-versions').allTextContents()).toEqual(closing ? [] : ['v3/3'])
      expect.soft(await draft.inputValue()).toBe('Keep this question')
    }
  } finally { await p.context().close() }
}, 60_000)

// How a picture in a page is zoomed is a tip like any other (src/tips.ts): three times at most, never again once he
// zoomed, and none for who wants none. The kit draws it, the app counts it.
for (const version of ['v2', 'v3']) {
  test.skipIf(!behaviour || !kit)(`kit ${version}: the picture viewer tells how to zoom three times at most, never once he zoomed, and not with the tips off`, async () => {
    const p = await device('desktop')
    const id = `shot-${version}`
    await put(id, `<!doctype html><html><head><title>Shot</title><link rel="stylesheet" href="/kit/${version}/kit.css"><script type="module" src="/kit/${version}/kit.js"></script></head><body class="vk"><main class="vk-page">
<img id="shot" alt="A shot" src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="teal"/></svg>')}" style="width:300px"></main></body></html>`, { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'Shot' })
    const hint = inPage(p).locator('.vk-viewer-hint')
    const kept = () => p.evaluate(async () => ((await (await fetch('/client/state')).json()) as { tips: Record<string, number> }).tips['viewer-zoom'])
    // Opened, looked at, closed: whether the line was there.
    const look = async (zoom = false) => {
      await inPage(p).locator('#shot.vk-zoomable').click()
      await inPage(p).locator('.vk-viewer').waitFor()
      const told = await hint.count()
      if (zoom) await p.keyboard.press('+')
      await p.keyboard.press('Escape')
      await inPage(p).locator('.vk-viewer').waitFor({ state: 'detached' })
      await p.waitForTimeout(400)
      return told
    }
    try {
      await openThread(p)
      await f.go(p, `#/c/${work.id}?w=${id}`)
      await inPage(p).locator('#shot.vk-zoomable').waitFor()
      await tips(p, false)
      await p.waitForTimeout(400)
      expect(await look(), 'tips off').toBe(0)
      await tips(p)
      await p.waitForTimeout(400)
      expect([await look(), await look(), await look(), await look()], 'three times').toEqual([1, 1, 1, 0])
      expect(await kept()).toBe(3)
      await tips(p)
      await p.waitForTimeout(400)
      expect([await look(true), await look()], 'once he zoomed').toEqual([1, 0])
      expect(await kept()).toBe(3)
    } finally {
      await p.context().close()
      await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/${id}`, { method: 'DELETE', headers: { authorization: `Bot ${f.demo.credential}` } })
    }
  }, 60_000)
}

test.skipIf(!behaviour || !kit)('a changed viewer cannot inherit an open workspace after a failed refresh',async()=>{
  const p=await device('desktop')
  try {
    await f.go(p,`#/c/${work.id}?w=rollout-notes`)
    const doc=pop(p).locator('.look-doc')
    await doc.getByText('Rollout notes').waitFor()
    await p.route(`**/client/threads/${work.id}/workspace`, r=>r.fulfill({status:503}))
    const other = snowflake()
    await p.route('**/client/state', async r=>{
      const response=await r.fetch({headers:{...r.request().headers(),'x-vocorum-state':''}})
      const body=await response.json();delete body.checkpoint
      body.me={...body.me,id: other}
      await r.fulfill({response,json:body})
    })
    const changed=p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED',{guild_id:work.guildId})
    await (await changed).finished()
    await expect.poll(()=>doc.count(),{timeout:2500}).toBe(0)
  }finally{await p.context().close()}
})

test.skipIf(!behaviour || !kit)('an offline Workspace keeps the current page, but a loss of access removes it until access returns', async () => {
  const p = await device('phone')
  const url = `**/client/threads/${work.id}/workspace`
  try {
    await f.go(p, `#/c/${work.id}?w=rollout-notes`)
    const doc = pop(p).locator('.look-doc')
    await doc.getByText('Rollout notes').waitFor()
    for (const status of [503, 403, 200]) {
      if (status !== 200) await p.route(url, (route) => route.fulfill({ status }), { times: 1 })
      const read = p.waitForResponse((r) => r.url().endsWith(`/client/threads/${work.id}/workspace`) && r.status() === status)
      f.hub.events.send('ACCESS_CHANGED', { guild_id: work.guildId })
      await (await read).finished()
      if (status === 403) await pop(p).locator('.wsp-empty').waitFor()
      else await doc.getByText('Rollout notes').waitFor()
    }
  } finally { await p.context().close() }
})

test.skipIf(!behaviour || !kit)('a page the agent wrote is shown live, with no origin, and talks to the Workspace only through the bridge', async () => {
  const p = await device('desktop')
  await openThread(p)
  expect(await pop(p).count()).toBe(0)
  await workspaceButton(p).click()
  // The newest thing the agent published is shown, and the address names it.
  await inPage(p).getByRole('heading', { name: 'Deploy dashboard' }).waitFor()
  await expect.poll(() => hashOf(p)).toBe(`#/c/${work.id}?w=deploy-dash@1`)
  expect(await pop(p).locator('.wsp-title .look-name').innerText()).toBe('Deploy dashboard')
  // The frame has scripts and forms, and no origin of its own.
  expect(await p.locator('.wsp-frame').getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-modals')
  expect(await inPage(p).locator('html').evaluate(() => self.origin)).toBe('null')
  // It fills the popover's body, edge to edge.
  const [body, frame] = await Promise.all([pop(p).locator('.wsp-body').boundingBox(), p.locator('.wsp-frame').boundingBox()])
  expect([Math.round(frame!.x), Math.round(frame!.width), Math.round(frame!.height)]).toEqual([Math.round(body!.x), Math.round(body!.width), Math.round(body!.height)])
  // The Workspace told it the theme, that it is shown as a panel, and how wide.
  await expect.poll(() => inPage(p).locator('#told').innerText()).toBe(`dark inline ${Math.round(frame!.width)}`)

  // Words for the agent go into his message box, named for the page; nothing is sent.
  await inPage(p).getByRole('button', { name: 'Ask about the slow deploy' }).click()
  const draft = p.locator('.app > .chat .composer textarea')
  await expect.poll(() => draft.inputValue()).toBe('[Deploy dashboard] Why did the 14:20 deploy take 9 minutes?')
  await expect.poll(() => inPage(p).locator('#out').innerText()).toBe('done')
  expect(await p.locator('.message', { hasText: 'Why did the 14:20 deploy' }).count()).toBe(0)
  // A page cannot fill the box again within the second.
  await draft.fill('')
  await inPage(p).getByRole('button', { name: 'Ask about the slow deploy' }).click()
  await expect.poll(() => inPage(p).locator('#out').innerText()).toBe('Too soon after the last message.')
  expect(await draft.inputValue()).toBe('')

  // A link opens only after he agrees; refused, the page hears so.
  await inPage(p).getByRole('button', { name: 'Open the status page' }).click()
  const ask = p.getByRole('dialog', { name: 'Open this link?' })
  expect(await ask.locator('.wsp-link-url').innerText()).toBe('https://status.example.com/deploys')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(() => inPage(p).locator('#out').innerText()).toBe('The link was not opened.')
  // An action goes to the agent that published the page, by name and with its data, and the page hears it was taken.
  await inPage(p).getByRole('button', { name: 'Deploy main' }).click()
  await expect.poll(() => inPage(p).locator('#out').innerText()).toBe('done')
  expect(f.demo.workspaceClicks).toHaveLength(1)
  const [, item, v, action] = f.demo.workspaceClicks[0]!.split(':')
  expect([item, v]).toEqual(['deploy-dash', '1'])
  const asked = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/actions/${action}`, { headers: { authorization: `Bot ${f.demo.credential}` } }).then((r) => r.json()) as { name: string; data: unknown; user: { id: string } }
  expect([asked.name, asked.data, asked.user.id]).toEqual(['deploy', { branch: 'main' }, f.owner])

  // Cover tells the page it has the room; words for the message box bring the Panel back, so he sees them.
  await pop(p).getByRole('button', { name: 'Cover the chat' }).click()
  await expect.poll(() => inPage(p).locator('#told').innerText()).toMatch(/^dark fullscreen \d+$/)
  await p.waitForTimeout(1000)
  await inPage(p).getByRole('button', { name: 'Ask about the slow deploy' }).click()
  await expect.poll(() => pop(p).getAttribute('data-mode')).toBe('panel')
  await expect.poll(() => draft.inputValue()).toBe('[Deploy dashboard] Why did the 14:20 deploy take 9 minutes?')
  await draft.fill('')

  // Source shows what the agent sent; the page comes back as it was.
  await pop(p).getByRole('button', { name: "Show the page's source" }).click()
  await pop(p).locator('.look-code', { hasText: '<title>Deploy dashboard</title>' }).waitFor()
  expect(await p.locator('.wsp-frame').count()).toBe(0)
  await pop(p).getByRole('button', { name: 'Show the page' }).click()
  await inPage(p).getByRole('heading', { name: 'Deploy dashboard' }).waitFor()
  expect(await pop(p).getByRole('link', { name: 'Download' }).getAttribute('download')).toBe('deploy-dash.html')
  expect(await pop(p).getByRole('link', { name: 'Open in the browser' }).getAttribute('href')).toMatch(/\/w\/\d+\/deploy-dash\.html\?ex=/)

  // The menu lists what the agent published before the thread's files; its document opens in the same viewer as a file.
  await pop(p).locator('.wsp-title').click()
  expect(await p.locator('.sheet-item .sheet-item-text').allTextContents()).toEqual([expect.stringMatching(/^Deploy dashboard/), expect.stringMatching(/^Rollout notes/), 'Open on Another Device'])
  await p.locator('.sheet-item', { hasText: 'Rollout notes' }).click()
  await pop(p).locator('.look-doc h1', { hasText: 'Rollout notes' }).waitFor()
  await expect.poll(() => hashOf(p)).toBe(`#/c/${work.id}?w=rollout-notes@1`)
  expect(await pop(p).getByRole('button', { name: 'Show in the thread' }).count()).toBe(0)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour || !kit)('the page\'s one message a second is timed on the steady clock: a time sync stepping the wall clock neither lets one through nor holds one back', async () => {
  const p = await device('desktop')
  // The wall clock as a time sync steps it, in the app's window only; the steady clock runs on.
  await p.addInitScript(() => {
    const real = Date.now.bind(Date)
    const w = window as unknown as { stepped: number }
    w.stepped = 0
    Date.now = () => real() + w.stepped
  })
  const step = (ms: number) => p.evaluate((ms) => { (window as unknown as { stepped: number }).stepped += ms }, ms)
  try {
    await openThread(p)
    await workspaceButton(p).click()
    const ask = inPage(p).getByRole('button', { name: 'Ask about the slow deploy' })
    const draft = p.locator('.app > .chat .composer textarea')
    const words = '[Deploy dashboard] Why did the 14:20 deploy take 9 minutes?'
    await ask.click()
    await expect.poll(() => draft.inputValue()).toBe(words)
    await draft.fill('')
    // Ahead by 5 s straight after: still within the second, so refused.
    await step(5000)
    await ask.click()
    await expect.poll(() => textOf(inPage(p).locator('#out'))).toBe('Too soon after the last message.')
    expect(await draft.inputValue()).toBe('')
    // Back by 5 s, and a second and a little of steady time on: due, so taken.
    await step(-10_000)
    await p.waitForTimeout(1100)
    await ask.click()
    await expect.poll(() => draft.inputValue()).toBe(words)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || !kit)('a new version arrives while he looks, an ask to look marks the button and opens nothing, and what he has seen is kept', async () => {
  const p = await device('desktop')
  await openThread(p)
  // Nothing is open: the agent publishes a second version and asks him to look.
  await put('deploy-dash', page('Deploy dashboard, second cut'), { 'content-type': 'text/html', 'x-ws-show': '1' })
  await expect.poll(() => workspaceButton(p).getAttribute('aria-label')).toBe('Workspace: the agent asks you to look')
  // The chat has a card where it asked: a file's row with the item's name, what it is, and Open on its right edge.
  const card = p.locator('.message .ws-card').last()
  await card.waitFor()
  expect((await textOf(card.locator('.file-meta'))).replaceAll('\u00a0', ' ')).toBe('Deploy dashboard\nPage in the Workspace · version 2')
  // Where it does not fit on one line the version stays with its number.
  const lines = (width: number) => card.locator('.file-bytes').evaluate((el, width) => {
    el.style.cssText = `display: block; width: ${width}px`
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), at = new Map<number, string>(), range = document.createRange()
    for (let node = text.nextNode(); node; node = text.nextNode()) for (let i = 0; i < node.textContent!.length; i++) {
      range.setStart(node, i); range.setEnd(node, i + 1)
      const top = Math.round(range.getBoundingClientRect().top)
      at.set(top, (at.get(top) ?? '') + node.textContent![i])
    }
    el.style.cssText = ''
    return [...at.values()].map((line) => line.replaceAll('\u00a0', ' ').trim())
  }, width)
  for (const width of [210, 190, 170]) expect((await lines(width)).at(-1), String(width)).toMatch(/version 2$/)
  const [row, open] = await Promise.all([card.locator('.file-row').boundingBox(), card.getByRole('button', { name: 'Open', exact: true }).boundingBox()])
  expect(Math.round(open!.height)).toBe(32)
  expect(Math.round(row!.y + row!.height / 2)).toBe(Math.round(open!.y + open!.height / 2))
  await p.waitForTimeout(400)
  expect(await pop(p).count()).toBe(0)
  // Open shows the version the card names, and the address says so.
  await card.getByRole('button', { name: 'Open', exact: true }).click()
  await inPage(p).getByRole('heading', { name: 'Deploy dashboard' }).waitFor()
  expect(await textOf(pop(p).locator('.look-versions'))).toBe('v2/2')
  expect(await hashOf(p)).toBe(`#/c/${work.id}?w=deploy-dash@2`)
  await expect.poll(() => workspaceButton(p).getAttribute('aria-label')).toBe('Workspace')
  // The hub has what he looked at, for his other devices.
  await expect.poll(async () => ((await p.evaluate((id) => fetch(`/client/threads/${id}/workspace`).then((r) => r.json()), work.id)) as { items: Array<{ id: string; seen_v: number }> }).items.find((i) => i.id === 'deploy-dash')?.seen_v).toBe(2)
  // Asked while this device was away: a window opened afterwards has the button marked from the
  // card in the chat, until that version has been looked at.
  await pop(p).getByRole('button', { name: 'Close', exact: true }).click()
  await put('rollout-notes', notes + '\n\nA fourth step.', { 'content-type': 'text/markdown', 'x-ws-show': '1' })
  const later = await device('desktop')
  await openThread(later)
  await expect.poll(() => workspaceButton(later).getAttribute('aria-label')).toBe('Workspace: the agent asks you to look')
  expect(await pop(later).count()).toBe(0)
  await later.locator('.message .ws-card', { hasText: 'Rollout notes' }).last().getByRole('button', { name: 'Open', exact: true }).click()
  await pop(later).locator('.look-doc', { hasText: 'A fourth step.' }).waitFor()
  await expect.poll(() => workspaceButton(later).getAttribute('aria-label')).toBe('Workspace')
  await later.context().close()
  // Looked at there: after a reload here the button is not marked either.
  await p.reload()
  await openThread(p)
  await p.locator('.message .ws-card').last().waitFor()
  await p.waitForTimeout(600)
  expect(await workspaceButton(p).getAttribute('aria-label')).toBe('Workspace')
  await p.locator('.message .ws-card', { hasText: 'Deploy dashboard' }).last().getByRole('button', { name: 'Open', exact: true }).click()
  await inPage(p).getByRole('heading', { name: 'Deploy dashboard' }).waitFor()
  // The version before is a step away, and the address says which is shown. It cannot ask the agent: only the newest can.
  await pop(p).getByRole('button', { name: 'Older version' }).click()
  await expect.poll(() => hashOf(p)).toBe(`#/c/${work.id}?w=deploy-dash@1`)
  await expect.poll(() => inPage(p).locator('title').evaluate((t) => t.textContent)).toBe('Deploy dashboard')
  const clicks = f.demo.workspaceClicks.length
  await inPage(p).getByRole('button', { name: 'Deploy main' }).click()
  await expect.poll(() => inPage(p).locator('#out').innerText()).toBe('Answers go from the newest version.')
  expect(f.demo.workspaceClicks).toHaveLength(clicks)
  await pop(p).getByRole('button', { name: 'Newer version' }).click()
  // A third version while it is open and shown: the newest is shown, and nothing is marked.
  await put('deploy-dash', page('Deploy dashboard, third cut'), { 'content-type': 'text/html', 'x-ws-show': '1' })
  await expect.poll(() => textOf(pop(p).locator('.look-versions'))).toBe('v3/3')
  await expect.poll(() => inPage(p).locator('title').evaluate((t) => t.textContent)).toBe('Deploy dashboard, third cut')
  expect(await workspaceButton(p).getAttribute('aria-label')).toBe('Workspace')
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour || !kit)('a phone: the page fills the sheet, and words for the message box bring the sheet down to it', async () => {
  const p = await device('phone')
  await openThread(p)
  // From the dashboard's card in the chat: the sheet opens on it.
  await p.locator('.message .ws-card', { hasText: 'Deploy dashboard' }).last().getByRole('button', { name: 'Open', exact: true }).tap()
  await inPage(p).getByRole('heading', { name: 'Deploy dashboard' }).waitFor()
  const [sheet, frame] = await Promise.all([pop(p).boundingBox(), p.locator('.wsp-frame').boundingBox()])
  expect([Math.round(frame!.x), Math.round(frame!.width)]).toEqual([Math.round(sheet!.x), Math.round(sheet!.width)])
  expect(Math.round(frame!.y + frame!.height)).toBe(Math.round(sheet!.y + sheet!.height))
  await pop(p).getByRole('button', { name: 'Full screen' }).click()
  await expect.poll(() => inPage(p).locator('#told').innerText()).toMatch(/^dark fullscreen 390$/)
  await inPage(p).getByRole('button', { name: 'Ask about the slow deploy' }).click()
  await expect.poll(() => pop(p).getAttribute('data-mode')).toBe('peek')
  await expect.poll(() => p.locator('.app > .chat .composer textarea').inputValue()).toBe('[Deploy dashboard] Why did the 14:20 deploy take 9 minutes?')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour || !kit)('inside the app a page loads the app\'s own way to the hub; an app from before that offers the download', async () => {
  // A stand-in for the app around the page, and what it says it can do.
  const inApp = async (features: string[]) => {
    const p = await device('desktop')
    await p.addInitScript(`window.calls = []; window.__TAURI_INTERNALS__ = { metadata: {}, transformCallback: (f) => { window.onAppEvent = f; return 1 }, invoke: async (cmd, args) => { window.calls.push([cmd, args]); if (cmd === 'events_subscribe') setTimeout(() => window.onAppEvent && window.onAppEvent({ index: 0, message: { t: 'HELLO', d: {} } }), 0); return cmd === 'window_maximized' ? false : null } }`)
    await p.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.60', platform: 'linux', paired: true, signedOut: false, origin: f.origin, device: 'Laptop', pendingLink: null, update: null, features } }))
    await openThread(p)
    await p.locator('.message .ws-card', { hasText: 'Deploy dashboard' }).last().getByRole('button', { name: 'Open', exact: true }).click()
    await pop(p).waitFor()
    return p
  }
  // It can: the app is told where the hub serves pages, and the frame takes the app's address for the page.
  let p = await inApp(['workspace'])
  await p.locator('.wsp-frame').waitFor({ state: 'attached' })
  expect(await p.locator('.wsp-frame').getAttribute('src')).toMatch(/^hubws:\/\/localhost\/w\/\d+\/deploy-dash\.html\/frame\?ex=/)
  expect(await p.evaluate(() => (window as unknown as { calls: Array<[string, unknown]> }).calls.filter(([cmd]) => cmd === 'workspace_origin'))).toEqual([['workspace_origin', { origin: '' }]])
  // Open in the browser still names the hub, which a browser outside the app can open.
  expect(await pop(p).getByRole('link', { name: 'Open in the browser' }).getAttribute('href')).toMatch(new RegExp(`^${f.origin}/w/\\d+/deploy-dash\\.html`))
  await p.context().close()
  // It cannot: no frame is tried; the page's download is offered, and its source can still be read.
  p = await inApp([])
  await pop(p).getByText('This version of the app cannot show pages.').waitFor()
  expect(await p.locator('.wsp-frame').count()).toBe(0)
  expect(await pop(p).getByRole('link', { name: 'Download deploy-dash.html' }).getAttribute('download')).toBe('deploy-dash.html')
  expect(await pop(p).getByRole('button', { name: 'Reload the page' }).count()).toBe(0)
  await pop(p).getByRole('button', { name: "Show the page's source" }).click()
  await pop(p).locator('.look-code', { hasText: '<title>Deploy dashboard' }).waitFor()
  await p.context().close()
}, 90_000)

for (const [name, size] of [['1440', 'desktop'], ['3840', { width: 3840, height: 2160 }], ['phone', 'phone']] as const) {
  test.skipIf(!stills || !kit)(`stills: the agent's page at ${name}`, async () => {
    const p = await device(size)
    await openThread(p)
    // The card where the agent asked him to look.
    if (!(await p.locator('.message .ws-card').count())) {
      await put('rollout-notes', notes, { 'content-type': 'text/markdown', 'x-ws-show': '1' })
      await put('deploy-dash', page('Deploy dashboard'), { 'content-type': 'text/html', 'x-ws-show': '1' })
      await p.locator('.message .ws-card').nth(1).waitFor().catch(() => {})
    }
    await still(p, `ws1-${name}-closed`)
    if (size === 'phone') await openOnPhone(p)
    else await workspaceButton(p).click()
    if (await pop(p).count()) {
      await inPage(p).getByRole('heading', { name: /Deploy dashboard/ }).waitFor()
      await p.waitForTimeout(600)
      await still(p, `ws1-${name}-page`)
      if (size === 'phone') {
        await pop(p).getByRole('button', { name: 'Full screen' }).click()
        await p.waitForTimeout(500)
        await still(p, `ws1-${name}-page-full`)
      } else {
        await pop(p).locator('.wsp-title').click()
        await still(p, `ws1-${name}-menu`)
        await p.keyboard.press('Escape')
        await inPage(p).getByRole('button', { name: 'Ask about the slow deploy' }).click()
        await p.waitForTimeout(300)
        await still(p, `ws1-${name}-message`)
        await p.locator('.app > .chat .composer textarea').fill('')
        await inPage(p).getByRole('button', { name: 'Open the status page' }).click()
        await p.getByRole('dialog', { name: 'Open this link?' }).waitFor()
        await still(p, `ws1-${name}-link`)
        await p.getByRole('dialog', { name: 'Open this link?' }).getByRole('button', { name: 'Cancel' }).click()
        await pop(p).getByRole('button', { name: "Show the page's source" }).click()
        await pop(p).locator('.look-code').waitFor()
        await still(p, `ws1-${name}-source`)
        await pop(p).getByRole('button', { name: 'Show the page' }).click()
        await pop(p).getByRole('button', { name: 'Cover the chat' }).click()
        await inPage(p).getByRole('heading', { name: /Deploy dashboard/ }).waitFor()
        await p.waitForTimeout(500)
        await still(p, `ws1-${name}-cover`)
      }
    } else await still(p, `ws1-${name}-page`)
    await p.context().close()
  }, 120_000)
}

test.skipIf(!behaviour || !kit)('the file menu stays open while the agent publishes, and lists what arrived', async () => {
  const p = await device('desktop')
  await openThread(p)
  await workspaceButton(p).click()
  await pop(p).locator('.wsp-title').click()
  const rows = p.locator('.sheet-item .sheet-item-text')
  await expect.poll(() => rows.count()).toBeGreaterThan(1)
  await put('menu-sample', '# Sample menu notes', { 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': encodeURIComponent('Sample menu notes') })
  await expect.poll(() => rows.allTextContents()).toContainEqual(expect.stringMatching(/^Sample menu notes/))
  expect(await p.locator('.sheet-item', { hasText: 'Rollout notes' }).count()).toBe(1)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour || !kit)('touch Workspace: versions leave the file menu and each neighbouring tool reachable', async () => {
  const headers = { 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': 'Weekly deployment report' }
  await put('weekly', page('First week'), headers)
  await put('weekly', page('Second week'), headers)
  const p = await device({ width: 390, height: 844 }, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${work.id}?w=weekly`)
    const head = pop(p).locator('.wsp-head')
    const menu = head.locator('.wsp-title')
    const missed = () => head.locator('button:enabled:visible, a:visible').evaluateAll(controls => controls.flatMap(el => {
      const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
      const owns = (dx: number, dy: number) => el.contains(document.elementFromPoint(x + dx, y + dy))
      return [-21, 0, 21].every(d => owns(d, 0) && owns(0, d)) ? [] : [el.getAttribute('aria-label')]
    }))
    for (const [width, height] of [[390, 844], [320, 568], [568, 320], [834, 1194], [1194, 834]] as const) {
      await p.setViewportSize({ width, height })
      await p.locator(width < 768 ? '.workspace-pop.wsp-sheet' : '.workspace-pop.panel').waitFor()
      const older = head.getByRole('button', { name: 'Older version' })
      await older.waitFor()
      expect.soft(await missed(), `controls at ${width}`).toEqual([])
      expect.soft(await menu.locator('.look-name').evaluate(el => el.clientWidth), `name at ${width}`).toBeGreaterThan(44)
      await older.tap()
      await pop(p).locator('.wsp-older').waitFor()
      expect.soft(await pop(p).locator('.wsp-frame').evaluate(el => el.clientHeight), `preview at ${width}`).toBeGreaterThanOrEqual(44)
      await head.getByRole('button', { name: 'Newer version' }).tap()
      await pop(p).locator('.wsp-older').waitFor({ state: 'detached' })
      if (width < 768) expect.soft(Math.abs((await pop(p).boundingBox())!.height - height * 0.4)).toBeLessThan(1)
    }
    await menu.tap()
    await p.locator('.sheet-item', { hasText: 'Rollout notes' }).first().tap()
    await pop(p).locator('.look-doc').waitFor()
    expect(await missed()).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
