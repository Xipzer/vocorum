import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { KEEP_OUTSIDE } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const ios of [false, true]) test.skipIf(!behaviour)(`labelled local attachments in history and live chat (${ios ? 'app' : 'browser'})`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Attachment links ${ios}` })
  const path = `/attachments/123/Report%20(1).pdf?ex=abcdef&hm=${'0'.repeat(32)}`
  const source = `[Workspace report](${path})`
  const old = await thread.send(source)
  const p = await f.page('phone', ios ? { theme: 'dark' } : {}, { ios })
  try {
    const origin = ios ? 'https://hub.invalid' : f.origin
    if (ios) await p.route('**/app/info', route => route.fulfill({ json: { platform: 'ios', version: '0.2.70', origin, paired: true, device: 'phone', features: [] } }))
    await p.context().route('**/attachments/123/**', route => route.fulfill({ contentType: 'text/plain', body: 'synthetic report' }))
    await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { document.body.dataset['copied'] = text } } }))
    await p.goto(`${f.origin}/#/c/${thread.id}`)
    const row = p.locator(`#m-${old.id} .markdown`)
    await row.waitFor()
    expect((await row.innerText()).trim()).toBe('Workspace report')
    const link = row.getByRole('link', { name: 'Workspace report' })
    expect(await link.getAttribute('href')).toBe(origin + path)
    expect(await link.getAttribute('title')).toBeNull()
    const open = async (action: () => Promise<void>) => {
      const popup = p.context().waitForEvent('page')
      await action()
      const tab = await popup
      await tab.waitForLoadState()
      expect(tab.url()).toBe(origin + path)
      expect(await tab.locator('body').innerText()).toBe('synthetic report')
      await tab.close()
    }
    await open(() => link.tap())
    const menu = p.locator('.sheet-layer .sheet')
    await link.click({ button: 'right' })
    await menu.waitFor()
    expect(await menu.innerText()).not.toContain('/attachments/')
    await menu.getByText('Copy Link', { exact: true }).click()
    await expect.poll(() => p.evaluate(() => document.body.dataset['copied'])).toBe(origin + path)
    await menu.waitFor({ state: 'detached' })
    await link.click({ button: 'right' })
    const chosen = () => menu.getByText('Open Link', { exact: true }).click()
    if (!ios) await open(chosen)
    else {
      // The app opens what would leave its page: no window is made here (web/src/outside.ts).
      await p.evaluate(KEEP_OUTSIDE)
      await chosen()
      expect(await p.evaluate(() => Reflect.get(window, 'opened'))).toEqual([origin + path])
    }
    const live = await thread.send(`New ${source}\n\n\`${source}\`\n\n\`\`\`\n${source}\n\`\`\``)
    const body = p.locator(`#m-${live.id} .markdown`)
    await body.waitFor()
    expect(await body.locator('a').count()).toBe(1)
    expect((await body.innerText()).split(source)).toHaveLength(3)
    const other = await thread.send(['/client/state', '//other.invalid/a', '/attachments/x/file', '/attachments/123/../a', '/attachments/123/%2e%2e', '/attachments/123/a%2fb', '/attachments/123/a?next=other'].map(url => `[other](${url}${path.slice(path.indexOf('?'))})`).join(' '))
    const invalid = p.locator(`#m-${other.id} .markdown`)
    await invalid.waitFor()
    expect(await invalid.locator('a').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
