// Plain HTML on a page of the newest kit (v4) looks and answers like the app, with no style and no class of the page's own:
// what five agents each built by hand, and what they left as the browser draws it.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { engine, executablePath, webkitRun } from './fold-kit.ts'

const kit = path.resolve(import.meta.dirname, '../web/workspace-kit')
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }
const check = test.skipIf(!executablePath)
let browser: Browser
beforeAll(async () => { if (executablePath) browser = (engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun }) : await chromium.launch({ executablePath })) as Browser })
afterAll(async () => { await browser?.close() })

const HEAD = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/kit/v4/kit.css"><script type="module" src="/kit/v4/kit.js"></script>'
/** The page in a frame, as the Workspace shows it, over a host that keeps what a form says and answers a press as told. */
async function open(body: string, { width = 440, held = {} as object, answer = {} as object } = {}) {
  const touch = width < 600, p = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch && engine !== 'webkit' })
  await p.route('http://pages.test/**', (r) => {
    const at = new URL(r.request().url()).pathname
    if (at === '/') return r.fulfill({ contentType: 'text/html', body: `<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:0}iframe{width:100%;height:900px;border:0}</style><script>
      window.heard = []; window.held = ${JSON.stringify(held)}; window.answer = ${JSON.stringify(answer)}
      addEventListener('message', (e) => { const m = e.data; if (m.id === undefined) return; heard.push(m)
        const say = (x) => e.source.postMessage({ jsonrpc: '2.0', id: m.id, ...x }, '*')
        if (m.method === 'ui/initialize') return say({ result: { hostContext: { theme: 'dark' } } })
        if (m.method === 'vocorum/briefing/state') return say({ result: { draft: held[m.params.id] ?? null, sent: null } })
        if (m.method === 'vocorum/briefing/draft') { held[m.params.id] = m.params.picks; return say({ result: {} }) }
        setTimeout(() => say(answer.error ? { error: { message: answer.error } } : { result: {} }), 60) })</script><iframe src="/page"></iframe>` })
    if (at === '/page') return r.fulfill({ contentType: 'text/html', body: `${HEAD}<body class="vk"><main>${body}</main>` })
    const file = path.join(kit, at.replace('/kit/', ''))
    return fs.existsSync(file) ? r.fulfill({ contentType: TYPES[path.extname(file)] ?? 'text/plain', body: fs.readFileSync(file) }) : r.fulfill({ status: 404 })
  })
  await p.goto('http://pages.test/')
  const page = p.frames().find((one) => one.url().endsWith('/page'))!
  await page.waitForFunction(() => 'vk' in window && document.documentElement.dataset['theme'] === 'dark')
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))))
  return { p, page }
}
const heard = (p: Page, method: string) => p.evaluate((method) => (window as unknown as { heard: Array<{ method: string; params: { name?: string; data?: object } }> }).heard.filter((m) => m.method === method).map((m) => m.params), method)

const ROWS = `<table><thead><tr><th>Boat</th><th>State</th><th>Hours</th><th>Paid</th><th>Berth</th><th>What to do</th></tr></thead><tbody>
<tr><td>Heron</td><td>Out</td><td>412</td><td>1,280</td><td>Old quay 14</td><td>Nothing before the spring, only a look at the rope.</td></tr><tr><td>Tern</td><td>On land</td><td>1,094</td><td>960</td><td>Old quay 9</td><td>New seal for the engine, and paint under the waterline.</td></tr></tbody></table>`
const FORM = `<form data-vk-action="add"><label>Name <input name="name"></label><label>Phone <input name="phone" type="tel"></label>
<fieldset><legend>Boat</legend><label><input type="radio" name="boat" value="Heron"> Heron</label><label><input type="radio" name="boat" value="Tern"> Tern</label></fieldset>
<fieldset><legend>How they come</legend><label><input type="radio" name="way" value="foot"> On foot, from the town side of the bridge</label><label><input type="radio" name="way" value="car"> By car, and they need a place to park it</label></fieldset>
<label><input type="checkbox" name="swim"> Can swim</label><label>Notes <textarea name="notes"></textarea></label><label>Word <input type="password" name="word"></label><label>Code <input name="code" autocomplete="one-time-code"></label><button>Save</button></form>`

check('a plain table aligns its numbers, and on a phone too narrow for its words each row is a block with the names of its columns', async () => {
  for (const width of [1200, 440]) {
    const { p, page } = await open(ROWS, { width })
    try {
      const seen = await page.evaluate(() => {
        const table = document.querySelector('table')!, cell = (at: number) => { const one = table.tBodies[0]!.rows[1]!.cells[at]!; return { align: getComputedStyle(one).textAlign, said: getComputedStyle(one, '::before').content, top: one.getBoundingClientRect().top } }
        return { wide: document.documentElement.scrollWidth - innerWidth, head: getComputedStyle(table.tHead!.rows[0]!.cells[0]!).textTransform, name: cell(0), state: cell(1), hours: cell(2), does: cell(5) }
      })
      expect(seen.wide).toBeLessThanOrEqual(0)
      expect(seen.head).toBe('none')
      if (width === 1200) expect([seen.hours.align, seen.does.align, seen.name.top === seen.does.top]).toEqual(['end', 'start', true])
      else {
        expect(seen.hours.said).toContain('Hours')
        expect([seen.does.said, seen.name.top < seen.state.top, seen.state.top === seen.hours.top, seen.state.top < seen.does.top]).toEqual(['none', true, true, true])
      }
    } finally { await p.close() }
  }
})

check('a plain form has the app’s fields and its green button, and a choice of a few words stands on one line', async () => {
  const { p, page } = await open(FORM)
  try {
    const seen = await page.evaluate(() => {
      const box = (at: string) => document.querySelector(at)!.getBoundingClientRect(), root = getComputedStyle(document.documentElement), probe = document.body.appendChild(document.createElement('i'))
      const colour = (name: string) => { probe.style.color = root.getPropertyValue(name); return getComputedStyle(probe).color }
      const tops = (name: string) => new Set([...document.querySelectorAll(`[name=${name}]`)].map((one) => Math.round(one.parentElement!.getBoundingClientRect().top))).size
      return { fields: ['[name=name]', '[name=phone]', '[name=word]'].map((at) => Math.round(box(at).height)), over: box('[name=name]').top > document.querySelector('label')!.getBoundingClientRect().top + 15, button: Math.round(box('form > button').height),
        green: getComputedStyle(document.querySelector('form > button')!).backgroundColor === colour('--vk-success-button'), few: tops('boat'), long: tops('way') }
    })
    expect(seen).toEqual({ fields: [44, 44, 44], over: true, button: 40, green: true, few: 1, long: 2 })
  } finally { await p.close() }
})

check('a press says what became of it, once, and a page that says it itself is left to it', async () => {
  const { p, page } = await open(`${FORM}<p><button data-vk-action="skip">Skip</button></p>`, { answer: { error: "Can't reach the hub." } })
  try {
    const foot = page.locator('form > .vk-said'), high = await page.evaluate(() => document.documentElement.scrollHeight)
    await page.locator('[name=name]').fill('Ada')
    await page.locator('form > button').tap()
    await expect.poll(() => foot.textContent()).toBe("Can't reach the hub.")
    // Its line was kept free: nothing under the form moves.
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(high)
    await p.evaluate(() => { (window as unknown as { answer: object }).answer = {} })
    await page.locator('form > button').tap()
    await expect.poll(() => foot.textContent()).toBe('Sent.')
    await page.locator('p > button').tap()
    await expect.poll(() => page.locator('p > .vk-said').textContent()).toBe('Sent.')
    expect((await heard(p, 'vocorum/action')).map((m) => m.name)).toEqual(['add', 'add', 'skip'])
    await page.evaluate(() => { document.querySelector('p > .vk-said')!.remove(); document.addEventListener('vk:result', (e) => e.preventDefault()) })
    await page.locator('p > button').tap()
    await expect.poll(async () => (await heard(p, 'vocorum/action')).length).toBe(4)
    await expect.poll(() => page.locator('p > button').getAttribute('data-vk-state')).toBe('sent')
    expect(await page.locator('p > .vk-said').count()).toBe(0)
  } finally { await p.close() }
})

check('a form he filled in is still filled in when he comes back, but never its password, and is empty once it was sent', async () => {
  const first = await open(FORM)
  let held: object
  try {
    await first.page.locator('[name=name]').fill('Ada'); await first.page.locator('[name=boat][value=Tern]').check(); await first.page.locator('[name=swim]').check(); await first.page.locator('[name=word]').fill('hush')
    // Shown, it is a field of plain text, and still his password. So is one a page names as such, and a code sent to him.
    await first.page.locator('[name=word]').evaluate((one: HTMLInputElement) => { one.type = 'text' }); await first.page.locator('[name=word]').pressSequentially('hush'); await first.page.locator('[name=code]').fill('hush')
    const now = () => first.p.evaluate(() => (window as unknown as { held: Record<string, Record<string, object>> }).held)
    await expect.poll(async () => (await now())['form-add']?.['swim']).toEqual({ ticked: ['on'] })
    held = await now()
    expect(JSON.stringify(held)).not.toContain('hush')
    await first.page.locator('form > button').tap()
    await expect.poll(async () => (await now())['form-add']).toEqual({})
  } finally { await first.p.close() }
  const { p, page } = await open(FORM, { held })
  try {
    await expect.poll(() => page.locator('[name=name]').inputValue()).toBe('Ada')
    expect([await page.locator('[name=boat][value=Tern]').isChecked(), await page.locator('[name=swim]').isChecked(), await page.locator('[name=word]').inputValue()]).toEqual([true, true, ''])
  } finally { await p.close() }
})

check('a form for one entry after the other is empty once it was sent, and a phone has two figures in a row', async () => {
  const stat = (n: string) => `<div class="vk-card vk-stat"><span class="vk-stat-label">Orders</span><span class="vk-stat-value">${n}</span></div>`
  const { p, page } = await open(`<div class="vk-grid">${['1,193', '10,664', '54'].map(stat).join('')}</div>${FORM.replace('<form', '<form data-vk-clear')}`)
  try {
    expect(await page.locator('.vk-stat').evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().width)))).toEqual([200, 200, 408])
    await page.locator('[name=name]').fill('Ada'); await page.locator('[name=swim]').check()
    await page.locator('form > button').tap()
    await expect.poll(() => page.locator('form > .vk-said').textContent()).toBe('Sent.')
    expect([await page.locator('[name=name]').inputValue(), await page.locator('[name=swim]').isChecked()]).toEqual(['', false])
    await expect.poll(() => p.evaluate(() => (window as unknown as { held: Record<string, object> }).held['form-add'])).toEqual({})
  } finally { await p.close() }
})

check('a table too wide for the page slides in its place, from right to left too', async () => {
  const cells = (tag: string) => Array.from({ length: 12 }, (_, i) => `<${tag}>Column ${i}</${tag}>`).join('')
  for (const dir of ['ltr', 'rtl']) {
    const { p, page } = await open(`<script>document.documentElement.dir = '${dir}'</script><table><thead><tr>${cells('th')}</tr></thead><tbody><tr>${cells('td')}</tr></tbody></table>`)
    try { expect(await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.querySelector('table')!.scrollWidth > innerWidth]), dir).toEqual([0, true]) } finally { await p.close() }
  }
})

check('no word is wider than the page, and a finger’s tap on a graph shows its figure and leaves it there', async () => {
  const long = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft'
  const { p, page } = await open(`<h1>${long}</h1><p>${long}</p><dl><dt>${long}</dt><dd>${long}</dd></dl><ul class="vk-rows"><li><span>${long}</span><span class="vk-badge">${long}</span></li></ul><button>${long}</button>${ROWS.replace('Heron', long)}
    <div data-vk-chart='{"type":"bar","labels":["Mon","Tue"],"series":[{"name":"Trips","values":[4,9]}]}'></div>`)
  try {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
    await page.locator('.vk-chart svg').tap()
    await p.waitForTimeout(300)
    expect(await page.locator('.vk-chart-tip').isVisible()).toBe(true)
  } finally { await p.close() }
})
