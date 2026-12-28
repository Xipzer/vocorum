// The card on which an agent asks for keys (docs/secrets-vault.md, "Keys an agent asks for"). FOLD_SHOTS takes it empty,
// filled, with a name that is taken, saved and dismissed.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const NAMES = ['RENDER_API_KEY', 'RENDER_SERVICE_ID'], WHY = 'to deploy the shop'
const hub = async (route: string, json?: unknown) => {
  const r = await fetch(`${f.origin}/hub/${route}`, { method: json ? 'POST' : 'GET', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, ...(json ? { body: JSON.stringify(json) } : {}) })
  expect(r.status, route).toBe(200)
  return (await r.json()) as any
}
let n = 0
const own = (p: Page, name: string, machines: string[] = []) => p.evaluate((json) => fetch('/client/secrets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }).then((r) => r.status), { name, value: 'x', machines })
async function asked(size: Size = 'desktop', names = NAMES, more: { theme?: string; why?: string; own?: string[] } = {}) {
  const thread = await f.demo.kimaki.threads.create({ name: `Deploy the shop ${++n}` })
  await thread.send('The site is built. To put it on Render I need two keys from your account there.')
  const { id } = await hub('secret-asks', { thread: thread.id, names, for: more.why ?? WHY, new: true })
  const p = await f.page(size, more.theme ? { theme: more.theme } : {}, size === 'phone' ? { touch: true } : {})
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  for (const name of more.own ?? []) await own(p, name)
  await f.go(p, `#/c/${thread.id}`)
  await card(p).waitFor()
  return { p, id, thread: thread.id }
}
const card = (p: Page) => p.locator('.secret-ask')
const value = (p: Page, name: string) => card(p).getByLabel(`Key for ${name}`)
const vault = (p: Page) => p.evaluate(async () => ((await (await fetch('/client/secrets')).json()) as { secrets: Array<{ name: string; machines: string[] }> }).secrets)
const paste = (p: Page, text: string) => p.evaluate((text) => {
  const data = new DataTransfer(); data.setData('text/plain', text)
  const at = document.activeElement!
  if (at.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))) document.execCommand('insertText', false, text)
}, text)

for (const size of ['desktop', 'phone'] as const) for (const theme of ['vocorum', 'light']) test.skipIf(!stills)(`stills: ${size}, ${theme}`, async () => {
  const { p } = await asked(size, NAMES, { theme, own: ['GITHUB_TOKEN'] })
  const shot = async (name: string) => { await p.waitForTimeout(500); await still(p, `${name}-${size}-${theme}`, card(p)) }
  await shot('1-empty')
  await value(p, NAMES[0]!).fill('rnd_4kPz8Qw2Lx7Vb9Tn')
  await value(p, NAMES[1]!).fill('srv-c9x2m4k8')
  await shot('2-filled')
  await card(p).getByLabel('Name of key 1').fill('GITHUB_TOKEN')
  await shot('3-taken')
  await card(p).getByLabel('Name of key 1').fill(`RENDER_KEY_${n}`)
  await card(p).getByLabel('Name of key 2').fill(`RENDER_SERVICE_${n}`)
  await card(p).getByRole('button', { name: 'Save' }).click()
  await card(p).getByText('2 keys saved').waitFor()
  await shot('4-saved')
  await p.context().close()
  const other = await asked(size, ['OPENAI_API_KEY'], { theme, why: 'the search' })
  await card(other.p).getByRole('button', { name: 'Dismiss' }).click()
  await card(other.p).getByText('Dismissed').waitFor()
  await other.p.waitForTimeout(500)
  await still(other.p, `5-dismissed-${size}-${theme}`, card(other.p))
  await other.p.context().close()
}, 90_000)

test.skipIf(!behaviour)('Enter goes to the next field, and from the last one all are saved; the card folds, and no value stays in the page or on the device', async () => {
  const { p, id, thread } = await asked('desktop', ['ALPHA_KEY', 'BETA_KEY', 'GAMMA_KEY'])
  const sent: string[] = []
  p.on('request', (r) => { if (r.postData()?.includes('typed-value')) sent.push(new URL(r.url()).pathname) })
  await value(p, 'ALPHA_KEY').fill('typed-value-1')
  await value(p, 'ALPHA_KEY').press('Enter')
  await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Key for BETA_KEY')
  await p.keyboard.type('typed-value-2')
  await card(p).getByLabel('Name of key 1').fill('my alpha')
  await card(p).getByLabel('Name of key 1').press('Enter')
  await value(p, 'GAMMA_KEY').press('Enter')
  await card(p).getByText('2 keys saved').waitFor()
  expect(await card(p).locator('code').allInnerTexts()).toEqual(['MY_ALPHA', 'BETA_KEY'])
  await expect.poll(() => card(p).locator('input').count()).toBe(0)
  expect(sent).toEqual([`/client/threads/${thread}/secret-asks/${id}/save`])
  const left = await p.evaluate(async () => {
    const dbs = await Promise.all((await indexedDB.databases()).map(({ name }) => new Promise<string>((done) => {
      const open = indexedDB.open(name!)
      open.onerror = () => done('')
      open.onsuccess = () => {
        const db = open.result, stores = [...db.objectStoreNames]
        if (!stores.length) return done('')
        const t = db.transaction(stores), all = stores.map((s) => t.objectStore(s).getAll())
        t.oncomplete = () => done(JSON.stringify(all.map((r) => r.result)))
        t.onerror = () => done('')
      }
    })))
    return JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + dbs.join('') + document.documentElement.outerHTML
  })
  expect(left).not.toContain('typed-value')
  expect((await hub('secret-asks/ended')).asks.find((a: { id: string }) => a.id === id)).toMatchObject({ state: 'saved', saved: [{ asked: 'ALPHA_KEY', name: 'MY_ALPHA' }, { asked: 'BETA_KEY', name: 'BETA_KEY' }], missing: ['GAMMA_KEY'] })
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('lines of NAME=value fill the rows by name, one that nobody asked for gets its own, a key of several lines stays whole', async () => {
  const { p } = await asked('desktop', ['DELTA_KEY', 'DELTA_CERT'])
  await value(p, 'DELTA_CERT').focus()
  await paste(p, '# from the site\nexport DELTA_KEY="one"\nDELTA_URL=https://x.test/?a=b\n')
  expect(await value(p, 'DELTA_KEY').inputValue()).toBe('one')
  expect(await value(p, 'DELTA_CERT').inputValue()).toBe('')
  expect(await value(p, 'DELTA_URL').inputValue()).toBe('https://x.test/?a=b')
  await value(p, 'DELTA_CERT').focus()
  await paste(p, 'first line\nsecond line\nthird line')
  await card(p).getByText('3 lines').waitFor()
  await card(p).getByRole('button', { name: 'Save' }).click()
  await card(p).getByText('3 keys saved').waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a name he has: Use it takes the one in his vault as it is; what he put in is there when he comes back to the chat', async () => {
  const { p, id } = await asked('desktop', ['EPSILON_KEY', 'ZETA_KEY'])
  expect(await own(p, 'EPSILON_OLD', ['workstation'])).toBe(200)
  await value(p, 'ZETA_KEY').fill('kept while away')
  const at = p.url()
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await f.go(p, at.slice(at.indexOf('#')))
  expect(await value(p, 'ZETA_KEY').inputValue()).toBe('kept while away')
  await card(p).getByLabel('Name of key 1').fill('EPSILON_OLD')
  await card(p).getByText('You already have this one.').waitFor()
  await card(p).getByRole('button', { name: 'Use it' }).click()
  await card(p).getByText('Uses the one you have').waitFor()
  await card(p).getByRole('button', { name: 'Save' }).click()
  await card(p).getByText('2 keys saved').waitFor()
  expect((await hub('secret-asks/ended')).asks.find((a: { id: string }) => a.id === id).saved).toEqual([{ asked: 'EPSILON_KEY', name: 'EPSILON_OLD' }, { asked: 'ZETA_KEY', name: 'ZETA_KEY' }])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('dismissed on one device, the card folds on the other, and what was typed there is gone', async () => {
  const { p, thread } = await asked('desktop', ['ETA_KEY'])
  const phone = await f.page('phone', {}, { touch: true })
  await f.go(phone, `#/c/${thread}`)
  await value(phone, 'ETA_KEY').fill('typed here')
  await card(p).getByRole('button', { name: 'Dismiss' }).click()
  for (const page of [p, phone]) await card(page).getByText('Dismissed').waitFor()
  await expect.poll(() => card(phone).locator('input').count()).toBe(0)
  await phone.context().close()
  await p.context().close()
}, 60_000)

for (const width of [320, 390, 768, 1024]) test.skipIf(!behaviour)(`the card stays inside the chat at ${width}`, async () => {
  const { p } = await asked({ width, height: 800 }, ['A_VERY_LONG_NAME_OF_A_KEY_THAT_A_SERVICE_MADE_UP_FOR_ITS_OWN_USE', 'B'], { why: 'the shop, its search, its mail and everything else that has to run at the same time' })
  const [outer, inner] = [await p.locator('.chat-history').first().boundingBox(), await card(p).boundingBox()]
  expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width)
  expect(await card(p).evaluate((el) => [...el.querySelectorAll('*')].filter((c) => c.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).length)).toBe(0)
  const close = (await card(p).getByRole('button', { name: 'Dismiss' }).boundingBox())!, title = (await card(p).locator('.secret-ask-head b').boundingBox())!
  expect(title.x + title.width).toBeLessThanOrEqual(close.x)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('the card folds as one: its outline goes with its line and with what stands below it', async () => {
  const { p, thread } = await asked('desktop', ['THETA_KEY', 'IOTA_KEY'])
  await (await f.demo.bot.channels.fetch(thread) as unknown as { send: (t: string) => Promise<unknown> }).send('Meanwhile the search is being tested.')
  await p.getByText('Meanwhile the search').waitFor()
  await p.waitForTimeout(600)
  const way = await p.evaluate(async () => {
    const el = document.querySelector<HTMLElement>('.secret-ask')!, pane = el.closest('.chat-history')!, row = el.closest('.message')!
    const place = () => {
      // Its outline, which is a piece of its own on the way (web/src/parts-go.ts).
      const box = el.getBoundingClientRect(), line = getComputedStyle(el, '::after'), piece = el.querySelector(':scope > .moving-ground')
      const top = piece ? piece.firstElementChild!.getBoundingClientRect().top : box.top + 1 + parseFloat(line.top), foot = piece ? piece.getBoundingClientRect().bottom : box.bottom - 1 - parseFloat(line.bottom)
      return { top, foot, head: el.querySelector('.secret-ask-head')!.getBoundingClientRect().top, next: row.nextElementSibling!.getBoundingClientRect().top, above: box.top - row.previousElementSibling!.getBoundingClientRect().bottom }
    }
    const runs = () => pane.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation))
    const out = [place()]
    el.querySelector<HTMLElement>('[aria-label=Dismiss]')!.click()
    for (let i = 0; i < 400 && !runs().length; i++) await new Promise((d) => setTimeout(d, 5))
    const all = runs(), ms = Math.max(...all.map((r) => Number(r.effect!.getTiming().duration)))
    for (const r of all) r.pause()
    for (const part of [0, 0.25, 0.5, 0.75]) {
      for (const r of all) r.currentTime = part * ms
      await new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))
      out.push(place())
    }
    for (const r of all) r.finish()
    await new Promise((d) => setTimeout(d, 100))
    out.push(place())
    return out
  })
  const [before, start] = way, after = way.at(-1)!
  expect(Math.abs(before!.top - start!.top) + Math.abs(before!.foot - start!.foot), JSON.stringify(way)).toBeLessThan(3)
  for (const at of way) {
    expect(Math.abs(at.head - at.top - 1), JSON.stringify(way)).toBeLessThan(1.5)
    expect(Math.abs((at.next - at.foot) - (after.next - after.foot)), JSON.stringify(way)).toBeLessThan(1.5)
  }
  expect(Math.abs(before!.above - after.above), JSON.stringify(way)).toBeLessThan(1)
  expect(after.foot - after.top).toBeLessThan(60)
  expect(way[3]!.foot - way[3]!.top).toBeLessThan(before!.foot - before!.top - 20)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a key is shown only while he is in its field: covered again when he leaves it or the app', async () => {
  const { p } = await asked('desktop', ['KAPPA_KEY', 'LAMBDA_KEY'])
  const kind = (name: string) => value(p, name).getAttribute('type'), eye = card(p).getByRole('button', { name: 'Show', exact: true }).first()
  await value(p, 'KAPPA_KEY').fill('abc')
  await eye.click()
  expect(await kind('KAPPA_KEY')).toBe('text')
  expect(await value(p, 'KAPPA_KEY').evaluate((el) => el === document.activeElement)).toBe(true)
  await card(p).getByRole('button', { name: 'Hide', exact: true }).click()
  expect(await kind('KAPPA_KEY')).toBe('password')
  // By the keyboard too, and gone with the next field.
  await eye.press('Enter')
  expect(await kind('KAPPA_KEY')).toBe('text')
  await value(p, 'KAPPA_KEY').press('Enter')
  await expect.poll(() => kind('KAPPA_KEY')).toBe('password')
  for (const leave of ['blur', 'visibilitychange']) {
    await eye.click()
    expect(await kind('KAPPA_KEY')).toBe('text')
    await p.evaluate((leave) => (leave === 'blur' ? window : document).dispatchEvent(new Event(leave)), leave)
    await expect.poll(() => kind('KAPPA_KEY'), { message: leave }).toBe('password')
  }
  await p.context().close()
}, 60_000)

for (const width of [390, 1280]) test.skipIf(!behaviour)(`answered, it is one line at ${width}: two names where they fit, all of them at a press`, async () => {
  const size = { width, height: 800 }, line = async (p: Page) => (await card(p).locator('.secret-ask-head').boundingBox())!.height
  const names = [`M${width}_ONE`, `M${width}_TWO`], more = Array.from({ length: 6 }, (_, i) => `M${width}_A_NAME_OF_SOME_LENGTH_${i}`)
  const settled = async (names: string[]) => {
    const { p } = await asked(size, names)
    for (const n of names) await value(p, n).fill('x')
    await card(p).getByRole('button', { name: 'Save' }).click()
    await card(p).getByText('saved').waitFor()
    await p.waitForTimeout(500)
    expect(await line(p)).toBeLessThanOrEqual(44)
    return p
  }
  const two = await settled(names)
  expect(await card(two).locator('code').allInnerTexts()).toEqual(names)
  expect(await card(two).getByRole('button').count()).toBe(0)
  await two.context().close()
  const six = await settled(more)
  expect(await card(six).locator('code').count()).toBe(0)
  await card(six).getByRole('button', { name: 'Show names' }).click()
  await expect.poll(() => card(six).locator('code').allInnerTexts()).toEqual(more)
  await card(six).getByRole('button', { name: 'Hide names' }).click()
  await expect.poll(() => card(six).locator('code').count()).toBe(0)
  await six.context().close()
  // Two that have no room beside it.
  const long = await settled([`M${width}_${'LONG_'.repeat(10)}A`, `M${width}_${'LONG_'.repeat(10)}B`])
  await card(long).getByRole('button', { name: 'Show names' }).waitFor()
  await long.context().close()
}, 90_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!stills)(`stills: one key and six, ${size}`, async () => {
  for (const [name, names, why] of [['one', ['STRIPE_SECRET_KEY'], 'the payments'], ['six', ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'POSTMARK_SERVER_TOKEN', 'CLOUDFLARE_API_TOKEN'], 'to deploy the shop']] as const) {
    const { p } = await asked(size, [...names], { why })
    await value(p, names[0]).fill('4kPz8Qw2Lx7Vb9Tn')
    await p.waitForTimeout(600)
    await still(p, `n-${name}-${size}`, card(p))
    if (name === 'six') {
      for (const n of names) await value(p, n).fill('x')
      await card(p).getByRole('button', { name: 'Save' }).click()
      await card(p).getByText('6 keys saved').waitFor()
      await p.waitForTimeout(600)
      await still(p, `n-saved-${size}`, card(p))
      await card(p).getByRole('button', { name: 'Show names' }).click()
      await p.waitForTimeout(600)
      await still(p, `n-names-${size}`, card(p))
    }
    // The next size asks for the same names.
    await p.evaluate((names) => Promise.all(names.map((n) => fetch(`/client/secrets/${n}`, { method: 'DELETE' }))), [...names])
    await p.context().close()
  }
}, 90_000)

test.skipIf(!behaviour)('a save that does not get through keeps the keys and says so; one whose answer was lost is not saved twice, and the card ends as saved', async () => {
  const { p, thread, id } = await asked('phone', ['LOST_KEY'])
  const save = card(p).getByRole('button', { name: 'Save' }), note = card(p).getByRole('alert'), route = '**/secret-asks/*/save'
  await value(p, 'LOST_KEY').fill('typed-value')
  await p.route(route, (r) => r.abort())
  await save.tap()
  await note.waitFor()
  expect(await note.innerText()).toMatch(/reach the hub/)
  // Another chat and back: still there.
  await f.go(p, `#/c/${f.demo.website.id}`)
  await f.go(p, `#/c/${thread}`)
  await card(p).waitFor()
  expect(await value(p, 'LOST_KEY').inputValue()).toBe('typed-value')
  // The hub takes it, and the word of it is lost on the way back.
  let got = 0
  await p.unroute(route)
  await p.route(route, async (r) => { got++; await r.fetch(); await r.abort() })
  await save.tap()
  await card(p).getByText('1 key saved').waitFor()
  expect(got).toBe(1)
  await expect.poll(() => card(p).locator('input').count()).toBe(0)
  expect(await note.count()).toBe(0)
  expect((await hub('secret-asks/ended')).asks.find((a: { id: string }) => a.id === id)?.state).toBe('saved')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Settings, Secrets: a value that is shown is covered as the app is put away', async () => {
  const p = await f.page('phone')
  await p.addInitScript(() => {
    const bytes = new Uint8Array([1]).buffer
    Object.assign(window, { PublicKeyCredential: class {} })
    Object.defineProperty(navigator, 'credentials', { value: { get: async () => ({ id: 'AQ', rawId: bytes, type: 'public-key', getClientExtensionResults: () => ({}), response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes, userHandle: null } }) } })
  })
  await rewriteState(p, (s) => ({ ...s, confirm_on: [{ id: s.device.id, name: s.device.name, here: true }] }))
  await p.route('**/client/secrets/SHOWN_KEY/confirm', (r) => r.fulfill({ json: { challengeId: 'c', options: { challenge: 'AQ', allowCredentials: [] } } }))
  await p.route('**/client/secrets/SHOWN_KEY/reveal', (r) => r.fulfill({ json: { value: 'made-up-value' } }))
  await f.go(p, `#/c/${f.demo.website.id}`)
  await own(p, 'SHOWN_KEY')
  await p.evaluate(() => { location.hash = '#/settings/secrets' })
  await p.locator('.settings-item.opens', { hasText: 'SHOWN_KEY' }).tap()
  const page = p.locator('.settings-behind > .behind')
  await page.getByRole('button', { name: 'Show', exact: true }).tap()
  await page.getByText('made-up-value').waitFor()
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')) })
  await expect.poll(() => page.getByText('made-up-value').count()).toBe(0)
  await page.getByRole('button', { name: 'Show', exact: true }).waitFor()
  await p.context().close()
}, 60_000)

// The form's own spaces stood between the rows of the card, and it was in pieces.
test.skipIf(!behaviour)('Settings, Secrets: on a phone the computers of a new secret are one card', async () => {
  const p = await f.page('phone')
  await rewriteState(p, (s) => ({ ...s, machines: ['alpha', 'beta', 'gamma'] }))
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.evaluate(() => { location.hash = '#/settings/secrets' })
  await p.getByRole('button', { name: 'Add a secret' }).tap()
  const page = p.locator('.settings-behind > .behind'), rows = page.locator('.settings-item')
  await rows.nth(2).waitFor()
  const edges = await rows.evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return [r.top, r.bottom] }))
  expect(edges.slice(1).map(([top], i) => Math.round(top! - edges[i]![1]!))).toEqual([0, 0])
  const spaces = await page.locator('.settings-secret-edit').evaluate((el) => [...el.children].slice(1).map((c, i) => Math.round(c.getBoundingClientRect().top - el.children[i]!.getBoundingClientRect().bottom)))
  expect(spaces).toEqual([8])
  await p.context().close()
}, 60_000)
