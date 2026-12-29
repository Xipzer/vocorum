// Connect's three screens (web/src/friends/Connect.tsx), on a phone and a computer: a link made and copied, whose link it
// is and Yes, and the chat with what is not over there yet, until one of the two disconnects.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { atRest, backToList, IOS_APP_FEATURES, ready, startFold, still, type Fold } from './fold-kit.ts'
import { side, type Side } from './connect-kit.ts'
import { fakeRelay } from './pass-kit.ts'
import { rewriteState } from './helpers.ts'
import { madeWhole, watchMade, wayBack } from './holds-kit.ts'
import { roadFolders } from './road-kit.ts'

const folders = roadFolders()
let f: Fold, relay: Awaited<ReturnType<typeof fakeRelay>>
const friends: Side[] = []
beforeAll(async () => {
  if (!ready) return
  relay = await fakeRelay()
  f = await startFold()
  f.hub.options.config.connect = { relays: [relay.url] }
  f.hub.friends.program = async () => folders.dir
  await f.hub.friends.start()
  await f.hub.twin.prisma.user.update({ where: { id: f.owner }, data: { globalName: 'Alex' } })
}, 90_000)
afterAll(async () => { await f?.stop(); for (const s of friends) await s.t.cleanup(); await relay?.stop(); folders.clean() })

test.skipIf(!ready).each([['phone', 'Sam'], ['desktop', 'Robin']] as const)('on a %s: a link, a Yes, a chat, and the end of it', async (size, name) => {
  const phone = size === 'phone'
  const friend = await side(name, relay.url, folders.dir)
  friends.push(friend)
  // Max, who used up a link, is their friend too.
  friend.friend = () => friend.hub.friends.all().find((x) => x.name !== 'Max')!
  const p = await f.page(size, { theme: process.env['CONNECT_THEME'] ?? 'dark' }, { ...(phone && { ios: true, touch: true }) })
  await p.addInitScript(() => {
    const sent: string[] = []
    Object.assign(window, { sent })
    Object.defineProperty(navigator, 'share', { value: async ({ text }: { text: string }) => { sent.push(text) } })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { sent.push(text) } } })
  })
  const press = async (label: string | RegExp) => { const b = p.getByRole('button', { name: label, exact: typeof label === 'string' }).last(); await (phone ? b.tap() : b.click()) }
  const shot = async (what: string) => { await atRest(p); await still(p, `${size}-${what}`) }
  const open = async () => {
    await press('New Message')
    const row = p.locator('.sheet-item, .menu-item, [role=menuitem]').filter({ hasText: 'Connect with someone' }).last()
    await row.waitFor()
    await shot('0-door')
    await (phone ? row.tap() : row.click())
    await p.getByRole('dialog', { name: 'Connect with someone' }).waitFor()
  }
  const paste = (link: string) => p.getByLabel('Got a link?').fill(link)
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (phone) await backToList(p)
    const rail = p.getByRole('button', { name: 'Direct Messages' })
    await (phone ? rail.tap() : rail.click())
    if (phone) {
      await press('Add Friends')
      const rows = p.locator('.sheet .sheet-item')
      await rows.nth(1).waitFor()
      expect((await rows.allInnerTexts()).map((t) => t.split('\n')[0])).toEqual(['Connect with Someone', 'Invite to Server'])
      await shot('0-add')
      await p.keyboard.press('Escape')
      await rows.first().waitFor({ state: 'detached' })
    }
    await open()
    await shot('1-link')
    await press('Make a link')
    await p.getByRole('img', { name: 'QR code of the link' }).waitFor()
    await press(phone ? 'Share Link' : 'Copy Link')
    await expect.poll(() => p.evaluate(() => (window as unknown as { sent: string[] }).sent.length)).toBe(1)
    const text = (await p.evaluate(() => (window as unknown as { sent: string[] }).sent))[0]!
    expect(text).toMatch(/^Open this within 24 hours to connect with me in Vocorum:\nhttps:\/\/xipzer\.github\.io\/vocorum\/connect#([\w-]+)\n\nOr copy this whole message and paste it in Vocorum, under Messages, \+, “Connect with Someone”\.\nvocorum:\/\/connect\/\1$/)
    // All of it can be pasted: the other hub finds the link in it.
    expect(await friend.device.json('/client/friends/look', { method: 'POST', json: { link: text } })).toMatchObject({ until: expect.any(Number) })
    await shot('1-link-made')
    // Ended, it is gone from the page and opens nothing; another can be made.
    const { links: [mine] } = await p.evaluate(async () => (await fetch('/client/friends/link')).json())
    expect(mine).toMatchObject({ places: 1, taken: [] })
    await press('End link')
    await p.getByRole('button', { name: 'Make a link' }).waitFor()
    expect((await p.evaluate(async () => (await fetch('/client/friends/link')).json())).links).toEqual([])

    // One that is not whole says so at the field.
    await paste('vocorum://connect/abcdefgh')
    await p.getByText('This link is not whole. Copy it again.').waitFor()
    // One that is over, and a hub that is off, are said at Yes.
    const link = async () => (await friend.device.json('/client/friends/link', { method: 'POST', json: {} })).link as string
    const used = await link()
    const third = await side('Max', relay.url, folders.dir)
    friends.push(third)
    await third.device.json('/client/friends', { method: 'POST', json: { link: used } })
    await paste(used)
    await p.getByRole('dialog', { name: `Connect with ${name}?` }).waitFor()
    await shot('2-yes')
    await press('Yes, connect')
    await p.getByText('This link has expired. Ask for a new one.').waitFor()
    await shot('2-yes-over')
    await press('Close')
    await p.getByRole('dialog').waitFor({ state: 'detached' })

    const good = await link()
    await open()
    await paste(good)
    await friend.off()
    await press('Yes, connect')
    await p.getByText(`${name}'s Vocorum does not answer. Try again when it is on.`).waitFor({ timeout: 60_000 })
    await shot('2-yes-off')
    await friend.again()
    // Theirs needs a moment until its line stands again.
    await expect.poll(async () => { const b = p.getByRole('button', { name: 'Yes, connect' }); if (await b.isEnabled().catch(() => false)) await press('Yes, connect').catch(() => {}); await p.waitForTimeout(1000); return p.getByRole('dialog').count() }, { timeout: 60_000 }).toBe(0)
    expect(new URL(p.url()).hash).toBe(`#/c/${(await f.hub.friends.all()).find((x) => x.name === name)!.channel}`)

    await friend.say('Hello! The boat is back in the water.')
    await p.getByText('The boat is back in the water.').first().waitFor({ timeout: 20_000 })
    // Both Vocorums can, so the phone is there (connect-call.browser.test.ts).
    await p.getByRole('button', { name: 'Start Voice Call' }).waitFor()
    const say = async (words: string) => { const box = p.locator('.composer textarea').last(); await box.fill(words); await (phone ? press(/^Send/) : box.press('Enter')) }
    await say('Lovely. Shall we take it out on Sunday?')
    await expect.poll(async () => (await friend.chat()).join('\n'), { timeout: 20_000 }).toContain('take it out on Sunday')
    expect(await p.getByText('Not delivered yet').count()).toBe(0)
    await friend.off()
    await say('I will bring the sandwiches.')
    await p.getByText('Not delivered yet').waitFor({ timeout: 40_000 })
    await shot('3-chat')
    // The page asks how it stands as the friend is back, and that answer comes later than the word that all is delivered.
    const they = f.hub.friends.all().find((x) => x.name === name)!, then = await p.evaluate(async () => (await fetch('/client/friends')).json())
    let held = false
    await p.route('**/client/friends', async (r) => {
      if (held || r.request().method() !== 'GET') return r.fallback()
      held = true
      while ((await f.hub.friends.box.waiting(they)).length) await p.waitForTimeout(100)
      await p.waitForTimeout(1_500)
      await r.fulfill({ json: then })
    })
    await friend.again()
    await expect.poll(() => held, { timeout: 30_000 }).toBe(true)
    await expect.poll(async () => (await f.hub.friends.box.waiting(they)).length, { timeout: 30_000 }).toBe(0)
    await p.waitForTimeout(2_500)
    await p.getByText('Not delivered yet').waitFor({ state: 'detached', timeout: 10_000 })
    await p.unroute('**/client/friends')

    // Read anew the friend is still known: the profile opens, and New message has them.
    await p.reload()
    await p.getByText('The boat is back in the water.').first().waitFor()
    await atRest(p)
    // This Vocorum was away: what came of it later says when it was written.
    await Promise.all([f.hub, friend.hub].map((h) => h.friends.stop()))
    const late = await friend.say('We are on the lake already.')
    await friend.hub.twin.prisma.message.update({ where: { id: late }, data: { timestamp: new Date(Date.now() - 26 * 3_600_000) } })
    await friend.hub.friends.save(friend.friend(), { since: Date.now() - 27 * 3_600_000 })
    await Promise.all([f.hub, friend.hub].map((h) => h.friends.start()))
    const row = p.locator('.message').filter({ hasText: 'We are on the lake already.' })
    await row.waitFor({ timeout: 40_000 })
    expect(await row.locator('.message-time').innerText()).toMatch(/^(Yesterday at |\d+\W)/)
    await atRest(p)
    await shot('3-late')
    // Their computer goes off for good: what he writes now is never there, and says so after the end.
    await friend.off()
    await say('And the oars.')
    await p.getByText('Not delivered yet').waitFor({ timeout: 40_000 })
    await atRest(p)
    const face = p.locator('.message .avatar').first()
    await (phone ? face.tap() : face.click())
    await p.getByRole('button', { name: 'Disconnect' }).waitFor()
    await shot('3-profile')
    await press('Disconnect')
    await p.getByRole('alertdialog', { name: `Disconnect from ${name}?` }).waitFor()
    await shot('3-disconnect')
    await press('Disconnect')
    await p.getByText(`You disconnected from ${name}.`).waitFor()
    await p.getByText('Not delivered', { exact: true }).waitFor()
    expect(await p.getByText('Not delivered yet').count()).toBe(0)
    await shot('3-over')
    expect(await p.locator('.composer textarea').count()).toBe(0)
  } finally { await p.context().close() }
}, 240_000)

test.skipIf(!ready)('one link for two: who comes in is seen at once, also after the page is read anew, and the last place ends it', async () => {
  const [ann, ben] = [await side('Ann', relay.url, folders.dir), await side('Ben', relay.url, folders.dir)]
  friends.push(ann, ben)
  const p = await f.page('phone', { theme: 'dark' }, { ios: true, touch: true })
  let scanned = ''
  await p.exposeFunction('scanned', () => scanned)
  await p.route('**/app/info', async (route) => route.fulfill({ json: { version: '0.2.70', platform: 'ios', paired: true, signedOut: false, origin: f.origin, device: 'phone', pendingLink: null, features: [...IOS_APP_FEATURES, 'scan-qr'] } }))
  await p.addInitScript(() => {
    const app = (window as any).__TAURI_INTERNALS__, invoke = app.invoke
    app.invoke = (cmd: string, args: unknown) => (cmd === 'scan_qr' ? (window as any).scanned() : invoke(cmd, args))
  })
  const press = (name: string) => p.getByRole('button', { name, exact: true }).last().tap()
  const open = async () => {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await backToList(p)
    await press('Direct Messages')
    await press('New Message')
    await p.locator('.sheet-item').filter({ hasText: 'Connect with someone' }).tap()
    await p.getByRole('dialog', { name: 'Connect with someone' }).waitFor()
  }
  const comes = async (who: Side, link: string) => { await who.device.json('/client/friends', { method: 'POST', json: { link } }) }
  try {
    const made = p.waitForResponse((r) => r.url().endsWith('/client/friends/link') && r.request().method() === 'POST', { timeout: 60_000 }) // The first one proves the lock on this computer.
    await open()
    expect(await p.getByRole('button', { name: 'One less' }).isDisabled()).toBe(true)
    await press('One more')
    expect(await p.getByRole('group', { name: 'How many people' }).innerText()).toMatch(/2/)
    await press('Make a link')
    const { link } = await (await made).json() as { link: string }
    await p.getByRole('img', { name: 'QR code of the link' }).waitFor()
    await comes(ann, link)
    await p.getByText('1 of 2: Ann').waitFor()
    expect(await p.getByRole('img', { name: 'QR code of the link' }).count()).toBe(1)
    await atRest(p); await still(p, 'phone-4-one-of-two')

    // Read anew the page no longer has the link, and still says who came.
    await p.reload()
    await open()
    await p.getByText('1 of 2: Ann').waitFor()
    await p.getByRole('button', { name: 'End link' }).waitFor()
    expect(await p.getByRole('img', { name: 'QR code of the link' }).count()).toBe(0)
    await p.getByRole('button', { name: 'Make a link' }).waitFor()
    await atRest(p); await still(p, 'phone-4-read-anew')

    await comes(ben, link)
    await p.getByText('1 of 2: Ann').waitFor({ state: 'detached' })
    const late = await side('Cid', relay.url, folders.dir)
    friends.push(late)
    await expect(comes(late, link)).rejects.toThrow()

    // The camera's text: only a link to connect goes on.
    scanned = 'https://example.com/?a=1'
    await press('Scan QR Code')
    await p.getByText('That QR code is not a link to connect.').waitFor()
    scanned = (await late.device.json('/client/friends/link', { method: 'POST', json: {} })).link
    await press('Scan QR Code')
    await p.getByRole('dialog', { name: 'Connect with Cid?' }).waitFor()
    expect((await late.device.json('/client/friends/link')).links[0].taken).toEqual([])
  } finally { await p.context().close() }
}, 240_000)

test.skipIf(!ready)('a link made on a low screen is seen whole after one move', async () => {
  const p = await f.page({ width: 1200, height: 450 }, { theme: 'dark' }, { motion: true }), dialog = p.getByRole('dialog', { name: 'Connect with someone' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Direct Messages' }).click()
    await p.getByRole('button', { name: 'New Message' }).last().click()
    await p.locator('.sheet-item, .menu-item, [role=menuitem]').filter({ hasText: 'Connect with someone' }).last().click()
    await dialog.getByRole('button', { name: 'Make a link' }).waitFor()
    await p.waitForTimeout(500)
    await watchMade(p, { first: '.connect .oneoff:has(.oneoff-code)', last: '.connect .oneoff:has(.oneoff-code)', over: '.connect .modal-body > p' })
    await dialog.getByRole('button', { name: 'Make a link' }).click()
    const went = await madeWhole(p)
    await still(p, 'low-link-made')
    expect(Math.min(went.room.under, went.room.over), JSON.stringify(went.room)).toBeGreaterThanOrEqual(0)
    expect(went.by).toBeGreaterThan(20)
    expect(wayBack(went.over)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a hub that does not offer it shows nothing of it', async () => {
  const p = await f.page('desktop')
  try {
    await rewriteState(p, (state) => ({ ...state, features: state.features.filter((x: string) => x !== 'connect-v1') }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Direct Messages' }).click()
    await p.getByRole('button', { name: 'New Message' }).first().click()
    await p.getByText('Invite to Server').waitFor()
    expect(await p.getByText('Connect with someone').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready).each([['phone', 'link'], ['desktop', 'yes']] as const)('on a %s: who has no name yet gives it before a %s, and that is what they read', async (size, what) => {
  const phone = size === 'phone', friend = await side(`Kim ${size}`, relay.url, folders.dir), users = f.hub.twin.prisma.user
  friends.push(friend)
  const had = await users.findUniqueOrThrow({ where: { id: f.owner } })
  await users.update({ where: { id: f.owner }, data: { username: 'owner', globalName: null } })
  const p = await f.page(size, { theme: process.env['CONNECT_THEME'] ?? 'dark' }, phone ? { ios: true, touch: true } : {})
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (phone) await backToList(p)
    await p.getByRole('button', { name: 'Direct Messages' }).click()
    await p.getByRole('button', { name: 'New Message', exact: true }).last().click()
    await p.locator('.sheet-item, .menu-item, [role=menuitem]').filter({ hasText: 'Connect with someone' }).last().click()
    const name = p.getByLabel('Your name, as they see it')
    await name.waitFor()
    if (what === 'yes') {
      await p.getByLabel('Got a link?').fill(((await friend.device.json('/client/friends/link', { method: 'POST', json: { places: 1 } })) as { link: string }).link)
      await p.getByRole('dialog', { name: `Connect with ${friend.name}?` }).waitFor()
    }
    const go = p.getByRole('button', { name: what === 'yes' ? 'Yes, connect' : 'Make a link', exact: true })
    await name.waitFor()
    expect(await go.isDisabled()).toBe(true)
    await atRest(p); await still(p, `${size}-7-name`)
    await name.fill('  Alex P ')
    await go.click()
    if (what === 'yes') {
      await p.getByRole('dialog').waitFor({ state: 'detached' })
      await expect.poll(() => friend.hub.friends.all().map((x) => x.name)).toEqual(['Alex P'])
    } else {
      await p.getByRole('img', { name: 'QR code of the link' }).waitFor()
      expect(await name.count()).toBe(0)
      const { links: [mine] } = await p.evaluate(async () => (await fetch('/client/friends/link')).json())
      expect(mine).toMatchObject({ taken: [] })
    }
    expect(await users.findUnique({ where: { id: f.owner }, select: { globalName: true } })).toEqual({ globalName: 'Alex P' })
  } finally {
    await users.update({ where: { id: f.owner }, data: { username: had.username, globalName: had.globalName } })
    await p.context().close()
  }
}, 90_000)

test.skipIf(!ready)('a link opened outside the app: whose it is, and Yes; a newer one in its place; nothing keeps it', async () => {
  const [lou, mia] = [await side('Lou', relay.url, folders.dir), await side('Mia', relay.url, folders.dir)]
  friends.push(lou, mia)
  const made = async (who: Side) => ((await who.device.json('/client/friends/link', { method: 'POST', json: { places: 1 } })) as { link: string }).link
  const p = await f.page('phone', { theme: 'dark' }, { ios: true, touch: true }), taken: string[] = []
  let holds: string | null = await made(lou)
  const first = holds
  await p.exposeFunction('took', (link: string) => { taken.push(link); if (holds === link) holds = null })
  await p.route('**/app/info', async (route) => route.fulfill({ json: { version: '0.2.114', platform: 'ios', paired: true, signedOut: false, origin: f.origin, device: 'phone', pendingLink: null, connectLink: holds, features: [...IOS_APP_FEATURES, 'connect-link'] } }))
  await p.addInitScript(() => {
    const app = (window as any).__TAURI_INTERNALS__, invoke = app.invoke
    app.invoke = (cmd: string, args: { link: string }) => (cmd === 'connect_taken' ? (window as any).took(args.link) : invoke(cmd, args))
  })
  const comes = async (link: string) => { holds = link; await p.evaluate(() => window.dispatchEvent(new Event('vocorum-connect-link'))) }
  try {
    // The app was started with it.
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('dialog', { name: 'Connect with Lou?' }).waitFor()
    expect(taken).toEqual([first])
    const second = await made(mia)
    await comes(second)
    await p.getByRole('dialog', { name: 'Connect with Mia?' }).waitFor()
    expect(await p.getByRole('dialog').count()).toBe(1)
    expect(await p.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }, location.href, history.state]))).not.toContain('vocorum://connect')
    await p.getByRole('button', { name: 'Yes, connect' }).tap()
    await p.getByRole('dialog').waitFor({ state: 'detached' })
    await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${f.hub.friends.all().find((x) => x.name === 'Mia')!.channel}`)
    // The hub could not look: the same one pressed again is looked at again, over the refusal that stands there.
    await p.route('**/client/friends/look', (r) => r.fulfill({ status: 503, json: { error: 'Not now.' } }), { times: 1 })
    await comes(second)
    await p.getByRole('alert').filter({ hasText: 'Not now.' }).waitFor()
    // It leads to the chat they have.
    await comes(second)
    await p.getByRole('button', { name: 'Yes, connect' }).tap()
    await p.getByRole('dialog').waitFor({ state: 'detached' })
    // Read anew, nothing is asked again. Only once it stands: the sheet's own step back may still be on its way, and ends a reload.
    await atRest(p)
    await p.reload()
    await p.locator('.composer').waitFor()
    await p.waitForTimeout(500)
    expect(await p.getByRole('dialog').count()).toBe(0)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!ready).each(['phone', 'desktop'] as const)('on a %s: a link is found in whatever was copied with it', async (size) => {
  const ivy = await side('Ivy', relay.url, folders.dir), p = await f.page(size, { theme: 'dark' }, { ...(size === 'phone' && { ios: true, touch: true }) })
  friends.push(ivy)
  const { link } = (await ivy.device.json('/client/friends/link', { method: 'POST', json: {} })) as { link: string }
  await p.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => (window as any).copied, read: async () => [{ types: ['text/plain'], getType: async () => new Blob([(window as any).copied]) }], writeText: async () => {} } }))
  const press = (name: string) => { const b = p.getByRole('button', { name }).last(); return size === 'phone' ? b.tap() : b.click() }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (size === 'phone') await backToList(p)
    await press('Direct Messages')
    for (const text of [`Paste this in Vocorum:\n${link}\nSee you\nIvy`, `> Paste this\r\n${link.match(/.{1,72}/g)!.map((l) => `> ${l}`).join('\r\n')}\r\n\r\nSent from a phone`]) {
      await press('New Message')
      await p.locator('.sheet-item, .menu-item, [role=menuitem]').filter({ hasText: 'Connect with someone' }).last().click()
      const field = p.getByLabel('Got a link?')
      if (size === 'phone') { await p.evaluate((text) => { (window as any).copied = text }, text); await press('Paste') } else await field.evaluate((el, text) => {
        const clipboardData = new DataTransfer()
        clipboardData.setData('text/plain', text)
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
      }, text)
      await p.getByRole('dialog', { name: 'Connect with Ivy?', exact: true }).waitFor()
      await press('Cancel')
      await p.getByRole('dialog').waitFor({ state: 'detached' })
    }
    await press('New Message')
    await p.locator('.sheet-item, .menu-item, [role=menuitem]').filter({ hasText: 'Connect with someone' }).last().click()
    await p.getByLabel('Got a link?').fill('Paste this in Vocorum under Messages')
    await p.getByText('There is no link to connect in it. Copy the whole message.').waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready).each([
  ['off', 'Connect is off in your Vocorum. An agent on its computer can switch it on.', (s: any) => ({ ...s, features: [...s.features.filter((x: string) => x !== 'connect-v1'), 'connect-off'] })],
  ['older than Connect', 'Update your Vocorum, then open the link again.', (s: any) => ({ ...s, features: s.features.filter((x: string) => x !== 'connect-v1') })],
  ['another’s', 'Only the owner of this Vocorum can connect with others.', (s: any) => ({ ...s, hub_owner: false })],
] as const)('a link opened outside the app where the hub is %s: said in one line, with what to do', async (_, words, is) => {
  const p = await f.page('phone', { theme: 'dark' }, { ios: true, touch: true })
  let holds: string | null = `vocorum://connect/${'Made-Up_'.repeat(14)}`
  await p.exposeFunction('took', () => { holds = null })
  await p.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.116', platform: 'ios', paired: true, signedOut: false, origin: f.origin, device: 'phone', pendingLink: null, connectLink: holds, features: [...IOS_APP_FEATURES, 'connect-link'] } }))
  await p.addInitScript(() => { const app = (window as any).__TAURI_INTERNALS__, invoke = app.invoke; app.invoke = (cmd: string, args: unknown) => (cmd === 'connect_taken' ? (window as any).took() : invoke(cmd, args)) })
  try {
    await rewriteState(p, is as never)
    await f.go(p, `#/c/${f.demo.website.id}`)
    const said = p.getByText(words.replace(/\.$/, ''), { exact: false })
    await said.waitFor()
    await atRest(p); await still(p, `phone-opened-${_.replace(/\W/g, '')}`)
    expect(await p.getByRole('dialog').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a Yes on one device: the chat stands in the list of the others, and theirs is told by name', async () => {
  const eve = await side('Eve', relay.url, folders.dir), phone = await f.page('phone', { theme: 'dark' }, { ios: true, touch: true }), desk = await f.page('desktop')
  friends.push(eve)
  try {
    for (const p of [phone, desk]) await f.go(p, `#/c/${f.demo.website.id}`)
    await desk.getByRole('button', { name: 'Direct Messages' }).click()
    await backToList(phone)
    await phone.getByRole('button', { name: 'Direct Messages' }).tap()
    const { link } = (await eve.device.json('/client/friends/link', { method: 'POST', json: {} })) as { link: string }
    await phone.evaluate(async (link) => { await fetch('/client/friends', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link }) }) }, link)
    for (const p of [phone, desk]) await p.locator('.dm-row', { hasText: 'Eve' }).first().waitFor()
  } finally { await phone.context().close(); await desk.context().close() }
}, 90_000)
