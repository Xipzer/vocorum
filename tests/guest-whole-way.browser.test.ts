// The whole way with a guest (R170), against the hub's own half with guests switched on and no stand-in: a thread is
// shared with somebody new, he signs in with his code and reads, the owner looks at what he sees, stops it, takes that
// back, and ends his access. The owner is at a computer and the guest on a phone, then the other way round.
// FOLD_SHOTS takes each step.
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, shots, stage, startFold, type Fold } from './fold-kit.ts'
import { allOfIt } from './thread-menu.ts'

// The guest makes a passkey, which only Chromium does here.
const check = test.skipIf(!ready || engine === 'webkit')
let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  f.hub.options.config.guests = true
}, 120_000)
afterAll(async () => { await f?.stop() })

async function stranger(size: 'desktop' | 'phone', login: string) {
  const context = await f.browser.newContext({ viewport: size === 'desktop' ? { width: 1180, height: 760 } : { width: 390, height: 844 }, ...(size === 'phone' && { isMobile: true, hasTouch: true }), serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': login } })
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  const cdp = await context.newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  return p
}

for (const [size, his, name] of [['desktop', 'phone', 'Toni'], ['phone', 'desktop', 'Kim']] as const) check(`the owner at ${size === 'desktop' ? 'a computer' : 'a phone'}: shared, read, looked at, stopped, taken back, ended`, async () => {
  let n = 0
  const pic = async (p: Page, what: string) => { await p.waitForTimeout(400); if (stage) await p.screenshot({ path: path.join(shots, `whole-${size}-${String(++n).padStart(2, '0')}-${what}.png`) }) }
  const p = await f.page(size), press = (l: ReturnType<Page['locator']>) => (size === 'phone' ? l.tap() : l.click())
  const secret = await f.demo.website.send(`Not for a guest, ${name}`)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  // Shared with somebody new.
  if (size === 'phone') { await f.go(p, '#/channels'); await p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`).dispatchEvent('contextmenu'); await allOfIt(p); await p.waitForTimeout(500) }
  else await p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`).click({ button: 'right' })
  await press(p.getByText('Share with…', { exact: true }))
  const share = p.getByRole('dialog', { name: /^Share/ })
  await share.getByRole('radio', { name: 'Someone new' }).check()
  await share.getByLabel('Name').fill(name)
  await share.getByRole('radio', { name: 'Everything so far' }).check()
  await share.getByText(`${name} gets all`).waitFor()
  await pic(p, 'share')
  await press(share.locator('button[type="submit"]'))
  const given = p.getByRole('dialog', { name: `Code for ${name}` })
  const code = (await given.getByLabel('Pairing code').innerText()).trim()
  await pic(p, 'code')
  await press(given.getByRole('button', { name: 'Done' }))
  // The window that closes takes its own steps back out of the history, a moment after it is gone: nobody is as fast as that.
  if (size === 'phone') { await given.waitFor({ state: 'detached' }); await p.waitForTimeout(500); await f.go(p, `#/c/${f.demo.thread.id}`) }
  // He signs in with it.
  // Through this port the hub is told the Tailscale account and lets in only one it knows; at its own address the code ties
  // the account to him (private-listener.ts).
  const login = `${name.toLowerCase()}@example.org`
  await f.hub.store.setProfile((await f.hub.twin.prisma.user.findFirstOrThrow({ where: { globalName: name } })).id, { tailscaleLogin: login })
  await f.hub.refreshLogins()
  const g = await stranger(his, login)
  await g.goto(`${f.origin}/#pair=${code}`)
  await g.getByRole('button', { name: 'Create passkey' }).waitFor()
  await pic(g, 'he-signs-in')
  await g.getByRole('button', { name: 'Create passkey' }).click()
  await g.locator('.chat-history').getByText('The reducer skipped turns').waitFor()
  await pic(g, 'he-reads')
  expect(await g.locator('body').innerText()).not.toContain('website')
  // What is written now is there for him at once, and he has nothing to write with.
  await f.demo.thread.send(`One more line for ${name}`)
  await g.locator('.chat-history').getByText(`One more line for ${name}`).waitFor()
  expect(await g.locator('.composer textarea, .composer [contenteditable]').filter({ visible: true }).count()).toBe(0)
  // Who reads stands at the thread, and leads to him.
  await press(p.getByRole('button', { name: `${name} reads this` }).filter({ visible: true }).first())
  await pic(p, 'who-reads')
  await press(p.getByRole('menuitem').filter({ hasNotText: 'Stop' }).first())
  const page = p.locator('.person-page')
  await page.getByRole('button', { name: `View as ${name}` }).waitFor()
  await pic(p, 'his-page')
  // What he sees, and back.
  const steps = await p.evaluate(() => history.length)
  await press(page.getByRole('button', { name: `View as ${name}` }))
  await p.locator('.view-bar').getByText(`What ${name} sees`).waitFor()
  // In the thread he came from, also on a phone, whose way back is his list.
  await p.locator('.chat-history').getByText(`One more line for ${name}`).waitFor()
  expect(await p.locator('.chat').evaluate((el) => el.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2)))).toBe(true)
  await pic(p, 'view-as')
  expect(await p.locator('body').innerText()).not.toContain('website')
  await press(p.locator('.view-bar').getByRole('button', { name: 'Done' }))
  await p.waitForURL((u) => u.pathname === '/')
  // No page of his stays behind it: WebKit keeps one whole, with his store open, and Log Out then waited for that without an end.
  expect(await p.evaluate(() => history.length)).toBe(steps)
  // Stopped, and taken back.
  await press(p.getByRole('button', { name: `${name} reads this` }).filter({ visible: true }).first())
  await press(p.getByRole('menuitem').filter({ hasNotText: 'Stop' }).first())
  await press(page.getByRole('button', { name: /^Stop sharing: / }))
  const undo = page.getByRole('button', { name: /^Undo: / })
  await undo.waitFor()
  await g.locator('.chat-history').getByText(`One more line for ${name}`).waitFor({ state: 'detached' })
  await g.getByRole('heading', { name: 'Nothing shared now' }).waitFor()
  await pic(p, 'stopped')
  await pic(g, 'he-has-nothing')
  await press(undo)
  await page.getByRole('button', { name: /^Stop sharing: / }).waitFor()
  await g.getByText('Fix footer on short turns').first().waitFor()
  // Ended: he is out at once.
  await press(page.getByRole('button', { name: 'End access' }))
  await p.getByRole('dialog', { name: `${name} is out` }).waitFor()
  await pic(p, 'ended')
  await g.locator('.sidebar').first().waitFor({ state: 'detached' })
  await pic(g, 'he-is-out')
  await secret.delete()
  await g.context().close()
  await p.context().close()
}, 120_000)
