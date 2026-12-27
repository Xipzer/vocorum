// The app's first screen with no hub yet: each way pairing can fail says why with its one fix.
// A code problem (wrong, expired, used) asks for the right code or a new one, never Advanced setup;
// a hub that does not answer offers Advanced setup. The page is told it is the app, and the app's
// commands fail with its own "WORD: words" errors (apps/desktop/src-tauri/src/pairing.rs).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { Hub } from '../src/hub.ts'
import { appKeyboard, overlayOn } from './fold-kit.ts'
import { LOGIN, startTestHub } from './helpers.ts'

const webDir = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((s) => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))).map((s) => path.join(cache, s, 'chrome-linux64/chrome')).find((s) => fs.existsSync(s)) : undefined)
const check = test.skipIf(!executablePath || !fs.existsSync(path.join(webDir, 'index.html')))
let t: Awaited<ReturnType<typeof startTestHub>>
let browser: Browser

beforeAll(async () => {
  if (!executablePath || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  browser = await chromium.launch({ executablePath })
}, 90_000)
afterAll(async () => {
  await browser?.close()
  await t?.cleanup()
})

// The words the app rejects pair_by_code with, as a Tauri command does: a plain string.
async function typeCode(said: string, by: 'code' | 'advanced' = 'code', size = { width: 390, height: 844 }, keyboard = 0) {
  const ctx = await browser.newContext({ viewport: size, reducedMotion: 'reduce', serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  await ctx.addInitScript(`window.__TAURI_INTERNALS__ = { transformCallback: () => 0, unregisterCallback: () => {}, invoke: async (cmd) => { if (cmd === 'pair_by_code' || cmd === 'pair_advanced') throw ${JSON.stringify(said)}; return null } }`)
  await ctx.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.66', platform: 'ios', paired: false, signedOut: false, origin: null, device: null, pendingLink: null, features: ['scan', 'pair-code', 'pair-advanced', ...(keyboard ? ['keyboard', 'keyboard-overlay'] : [])] } }))
  await ctx.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
  const p = await ctx.newPage()
  p.setDefaultTimeout(10_000)
  await p.goto(`http://localhost:${t.hub.port}/`)
  await p.getByRole('button', { name: by === 'code' ? 'Enter code' : 'Advanced setup' }).click()
  await p.getByLabel('Code').fill(by === 'code' ? 'ABC12' : 'ABC123')
  if (by === 'advanced') await p.getByLabel('Hub address').fill('192.0.2.7')
  if (keyboard) {
    await overlayOn(p)
    await p.getByLabel('Code').focus()
    await appKeyboard(p, keyboard)
    await p.waitForTimeout(300)
  }
  // A code goes by itself with its last letter.
  if (by === 'code') await p.getByLabel('Code').pressSequentially('3')
  else await p.getByRole('button', { name: 'Add this device' }).click()
  const alert = p.getByRole('alert')
  await alert.waitFor()
  await p.locator('.error-pill').waitFor()
  const drawn = await p.locator('.error-pill').evaluate((el) => {
    const box = (e: Element) => { const { left, right, top, bottom } = e.getBoundingClientRect(); return { left, right, top, bottom } }
    const words = el.querySelector('[data-words]')!, act = el.querySelector('button')
    return { pill: box(el), words: box(words), lines: Math.round(words.getBoundingClientRect().height / parseFloat(getComputedStyle(words).lineHeight)), act: act && box(act), go: box(document.querySelector('.button.success')!) }
  })
  if (process.env['PILL_SHOTS']) await p.screenshot({ path: `${process.env['PILL_SHOTS']}/${said.split(':')[0]}-${size.width}${keyboard ? '-keys' : ''}.png` })
  const act = p.locator('.error-pill').getByRole('button', { name: 'Open Advanced setup' })
  const out = { text: await alert.innerText(), advanced: await act.count(), drawn, says: '' }
  if (out.advanced) await act.click()
  // The one that leaves is still in sight while a phone pushes the next over it.
  out.says = await p.locator('.first:not([data-left]) > .login-card').innerText()
  await ctx.close()
  return out
}

check('a code problem says which, with its own fix and no Advanced setup', async () => {
  for (const [said, sentence] of [
    ['BAD_CODE: Pairing code expired', 'This code has expired. Ask for a new one.'],
    ['BAD_CODE: Pairing code already used', 'This code was already used. Ask for a new one.'],
    ['BAD_CODE: Unknown pairing code', 'That code is not right. Check it, or name the hub it is from.'],
  ]) {
    const { text, advanced } = await typeCode(said!)
    expect(text).toContain(sentence)
    expect(text).not.toContain('BAD_CODE')
    expect(advanced).toBe(0)
  }
})

// What the pill has room for on the narrowest phone.
for (const size of [{ width: 390, height: 844 }, { width: 320, height: 568 }])
  check(`${size.width} wide: every reason is read on two lines, its button beside or under them, and the green button stays free`, async () => {
    for (const word of ['CERT_MISMATCH', 'HUB_UNREACHABLE', 'NOT_ON_TAILNET', 'NO_HUB', 'HUB_TOO_OLD']) {
      const { drawn: { pill, words, lines, act, go } } = await typeCode(`${word}: x`, 'code', size)
      expect(lines, word).toBeLessThanOrEqual(2)
      expect(pill.left >= 0 && pill.right <= size.width && pill.top >= 0 && pill.bottom <= size.height, word).toBe(true)
      expect(pill.bottom <= go.top || pill.top >= go.bottom, word).toBe(true)
      if (act) expect(act.top >= words.bottom ? act.left - words.left : 0, word).toBeLessThanOrEqual(1)
      if (act) expect(act.top >= words.bottom || act.left >= words.right, word).toBe(true)
    }
  }, 90_000)

// The app's keyboard lies over the page: at the window's foot the pill stood behind it, and a wrong code said nothing.
for (const [size, keyboard] of [[{ width: 402, height: 874 }, 336], [{ width: 375, height: 667 }, 260]] as const)
  check(`${size.width} wide with the keyboard up: the reason stands above it and covers neither the field nor the button`, async () => {
    const { drawn: { pill, go } } = await typeCode('BAD_CODE: Unknown pairing code', 'code', size, keyboard)
    expect(pill.top).toBeGreaterThanOrEqual(0)
    expect(pill.bottom).toBeLessThanOrEqual(size.height - keyboard)
    expect(pill.bottom <= go.top || pill.top >= go.bottom).toBe(true)
  })

check('a certificate that is not the right one says on Advanced setup what that can mean, and nothing else does', async () => {
  for (const by of ['code', 'advanced'] as const) expect((await typeCode('CERT_MISMATCH: x', by)).says, by).toContain('Something else may be answering.')
  for (const said of ['HUB_UNREACHABLE: x', 'x']) expect((await typeCode(said)).says, said).toMatch(/^Advanced setup(?![^]*may be answering)/)
}, 60_000)

check('a hub that does not answer offers Advanced setup', async () => {
  const { text, advanced } = await typeCode('HUB_UNREACHABLE: the hub did not answer. Check the hub computer is on.')
  expect(text).toContain('Your hub did not answer.')
  expect(advanced).toBe(1)
})

check('an address where something else answers is said to be no hub, and nothing in Advanced setup points to itself', async () => {
  const other = await typeCode('NOT_A_HUB: something answers at that address, but it is not a Vocorum hub. Check the address.')
  expect(other.text).toContain('That is not a Vocorum hub. Check the hub name')
  for (const said of ['HUB_UNREACHABLE: nothing answered at 192.0.2.7:47080.', 'NOT_A_HUB: something answers at that address.']) {
    const { text, advanced } = await typeCode(said, 'advanced')
    expect(text).toMatch(/Check .*the address and the setup port/)
    expect(text).not.toContain('Advanced setup')
    expect(advanced).toBe(0)
  }
})

check('a hub that breaks off while it adds the device says to try again, not a number', async () => {
  const { text } = await typeCode('The hub answered 421.')
  expect(text).toContain('The hub could not do that now. Try again in a moment.')
  expect(text).not.toContain('421')
})

// What the app says of its own machinery is not his to read, nor is what something else than a hub answered it.
check('an answer that is none of ours says in plain words what to do, by a code, an address or a link', async () => {
  const LINK = 'vocorum://pair?h=box.example.com&a=203.0.113.7&p=47443&hp=47080&fp=ab&c=ABCDEFGHJK'
  const BUSY = 'The hub could not do that now. Try again in a moment.', KEY = 'Vocorum needs its sign-in key. Unlock this device, then try again.', NOTHING = 'That did not work. Try again.'
  const NO_HUB = { code: 'That is not a Vocorum hub. Check the hub name under the code.', address: 'That is not a Vocorum hub. Check the address and the setup port.', link: 'That does not lead to a Vocorum hub. Ask for a new link or code.' }
  for (const by of ['code', 'address', 'link'] as const) {
    const s = await screen(by === 'address' ? 'Advanced setup' : 'Enter code'), alert = s.p.getByRole('alert')
    if (by === 'address') await s.p.locator('#adv-hub').fill('box')
    await s.p.locator(by === 'address' ? '#adv-code' : '#pairing-code').fill(by === 'link' ? LINK : 'ABCDEFGHJK')
    for (const [said, sentence] of [
      ["The hub's enrolment page answered 404 Not Found", NO_HUB[by]],
      ["The hub's CA is too large", NO_HUB[by]],
      ['The hub sent back a bad key id', NO_HUB[by]],
      ["The hub's enrolment page answered 503 Service Unavailable", BUSY],
      ['BAD_CODE: The hub answered 502.', BUSY],
      ['error decoding response body: expected value at line 1 column 1', NOTHING],
      ['No space left on device (os error 28)', NOTHING],
      ["Couldn't save this device's key in the keychain: User interaction is not allowed (keychain status -25308)", KEY],
    ] as const) {
      await s.p.evaluate((said) => Object.assign(window, { said }), said)
      await s.add()
      await expect.poll(() => alert.innerText().catch(() => ''), { message: `${by}: ${said}` }).toBe(sentence)
      // Nothing of it is a wrong code, and a link has said where its hub is.
      expect(await s.p.locator('.code-field[data-bad]').count(), said).toBe(0)
      if (by === 'link') expect(await s.p.locator('#pairing-hub').count(), said).toBe(0)
    }
    await s.close()
  }
}, 90_000)

check('an app that does not look for a hub on its own computer says how it is found there', async () => {
  const says = async (version: string, platform: string) => {
    const s = await screen('Enter code', 'hub-not-found: no hub found. Enter the hub name shown under the code.', { version, platform })
    await s.p.locator('#pairing-code').fill('ABC123')
    await s.goes()
    const text = await s.p.getByRole('alert').innerText()
    await s.close()
    return text
  }
  expect(await says('0.2.111', 'macos')).toBe('Your hub was not found. If it runs on this computer, type localhost, else its name.')
  for (const [version, platform] of [['0.2.112', 'macos'], ['0.3.0', 'linux'], ['0.2.111', 'ios']] as const) expect(await says(version, platform), `${version} ${platform}`).toBe('Your hub was not found. Type the hub name shown under the code.')
}, 60_000)

check('no empty field for the hub comes with him from another step, and a link is one wherever he pastes it', async () => {
  const LINK = 'vocorum://pair?h=box.example.com&a=203.0.113.7&p=47443&hp=47080&fp=ab&c=ABCDEFGHJK', SETUP = 'http://203.0.113.7:47080/?code=ABC123&h=box.example.com&p=47443&fp=ab'
  const s = await screen('Advanced setup', 'BAD_CODE: Unknown pairing code'), to = async (name: string) => { await s.p.getByRole('button', { name: 'Back', exact: true }).click(); await s.p.getByRole('button', { name }).click() }
  const hub = s.p.locator('#pairing-hub'), field = s.p.locator('#pairing-code'), focused = () => s.p.evaluate(() => document.activeElement!.id)
  await s.p.locator('#adv-hub').fill('box')
  await s.p.locator('#adv-hub').fill('')
  await to('Enter code')
  expect([await hub.count(), await focused()]).toEqual([0, 'pairing-code'])
  // Where a wrong code has asked for the hub, it is there, until he goes.
  await field.fill('ABC123')
  await s.goes()
  expect([await hub.count(), await focused()]).toEqual([1, 'pairing-hub'])
  await to('Enter code')
  expect([await hub.count(), await focused()]).toEqual([0, 'pairing-code'])
  await s.add()
  for (const link of [LINK, SETUP]) {
    await s.paste('#pairing-hub', link)
    expect([await field.inputValue(), await hub.count(), await focused()]).toEqual([link, 0, 'pairing-code'])
    expect(await s.add()).toContain('"link":"vocorum://pair?h=box.example.com')
    await field.fill('ABC124')
    await hub.waitFor()
  }
  await to('Advanced setup')
  await s.paste('#adv-hub', LINK)
  expect([await s.p.locator('#adv-code').inputValue(), await s.p.locator('#adv-hub').count(), await focused()]).toEqual([LINK, 0, 'adv-code'])
  await s.close()
}, 60_000)

// Advanced setup or the code step, with each command's words kept for the test.
async function screen(step: 'Enter code' | 'Advanced setup', said = 'HUB_UNREACHABLE: nothing answered.', app = { version: '0.2.112', platform: 'linux' }) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 780 }, reducedMotion: 'reduce', serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  await ctx.addInitScript(`window.asked = []; window.said = ${JSON.stringify(said)}; window.__TAURI_INTERNALS__ = { transformCallback: () => 0, unregisterCallback: () => {}, invoke: async (cmd, said) => { if (/^pair/.test(cmd)) { window.asked.push(said); throw window.said } return null } }`)
  await ctx.route('**/app/info', (r) => r.fulfill({ json: { ...app, paired: false, signedOut: false, origin: null, device: null, pendingLink: null, features: ['pair-code', 'pair-advanced'] } }))
  await ctx.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
  const p = await ctx.newPage()
  p.setDefaultTimeout(10_000)
  await p.goto(`http://localhost:${t.hub.port}/`)
  await p.getByRole('button', { name: step }).click()
  const paste = (into: string, text: string) =>
    p.locator(into).evaluate((field: HTMLInputElement, text) => {
      field.focus()
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', text)
      if (field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))) document.execCommand('insertText', false, text)
    }, text)
  const sent = async () => {
    await p.getByRole('alert').waitFor()
    return JSON.stringify(await p.evaluate(`window.asked.at(-1) ?? null`))
  }
  const add = () => p.getByRole('button', { name: 'Add this device' }).click().then(sent)
  return { p, paste, add, /** What went out by itself. */ goes: sent, close: () => ctx.close() }
}

check('Advanced setup takes the port typed into the address, and a pasted web address', async () => {
  const s = await screen('Advanced setup'), of = (id: string) => s.p.locator(id).inputValue()
  await s.p.locator('#adv-code').fill('ABC123')
  await s.p.locator('#adv-hub').fill('203.0.113.7:48443')
  const asked = await s.add()
  expect(asked).toContain('203.0.113.7"')
  expect(asked).toContain('48443')
  expect([await of('#adv-hub'), await of('#adv-port'), await of('#adv-http')]).toEqual(['203.0.113.7', '48443', ''])
  // What he did not say the app finds out: it asks at every port a hub usually has.
  expect(asked).toContain('"httpPort":null')
  await s.p.locator('#adv-hub').fill('')
  await s.paste('#adv-hub', 'http://box.example.com:48080/')
  expect([await of('#adv-hub'), await of('#adv-port'), await of('#adv-http')]).toEqual(['box.example.com', '48443', '48080'])
  await s.close()
})

check('a web address pasted as the code goes to the address, and a text that is nothing is said to be nothing', async () => {
  const s = await screen('Advanced setup'), of = (id: string) => s.p.locator(id).inputValue()
  await s.paste('#adv-code', 'https://box.example.com:48443/')
  expect([await of('#adv-code'), await of('#adv-hub'), await of('#adv-port')]).toEqual(['', 'box.example.com', '48443'])
  // Something the app did for him: a quiet word, not a fault, and gone with the first character of the code.
  expect(await s.p.getByRole('status').innerText()).toContain("That was your hub's address, now under Hub address.")
  expect(await s.p.getByRole('alert').count()).toBe(0)
  await s.p.locator('#adv-code').pressSequentially('A')
  await s.p.getByRole('status').waitFor({ state: 'detached' })
  await s.p.locator('#adv-code').fill('')
  await s.paste('#adv-code', 'See you at ten, Sam')
  expect(await of('#adv-code')).toBe('')
  expect(await s.p.getByRole('alert').innerText()).toContain('That is not a code.')
  await s.p.locator('#adv-code').pressSequentially('A')
  await s.p.getByRole('alert').waitFor({ state: 'detached' })
  await s.p.locator('#adv-code').fill('')
  await s.paste('#adv-code', 'abc 123')
  expect(await of('#adv-code')).toBe('ABC 123')
  await s.p.locator('#adv-hub').fill('the one upstairs')
  expect(await s.add()).toBe('null')
  expect(await s.p.getByRole('alert').innerText()).toContain('That is not an address.')
  await s.close()

  const quick = await screen('Enter code')
  await quick.paste('#pairing-code', 'http://box.example.com:48080/?code=ABC123')
  expect([await quick.p.locator('#pairing-code').inputValue(), await quick.p.locator('#pairing-hub').inputValue()]).toEqual(['ABC 123', 'box.example.com:48080'])
  await quick.paste('#pairing-code', 'https://box.example.com:48443/')
  expect(await quick.p.getByRole('status').innerText()).toContain('now under Hub.')
  if (process.env['SHOT']) await quick.p.screenshot({ path: process.env['SHOT'] })
  await quick.close()
})

check('after a code no hub knows he can name his hub, and need not', async () => {
  const s = await screen('Enter code', 'BAD_CODE: Unknown pairing code')
  await s.p.locator('#pairing-code').fill('ABC123')
  expect(await s.p.locator('#pairing-hub').count()).toBe(0)
  expect(await s.goes()).toContain('"hub":null')
  expect(await s.p.getByRole('alert').innerText()).toContain('That code is not right. Check it, or name the hub it is from.')
  // One hub and a slip of the finger: the code alone is enough again.
  await s.p.locator('#pairing-code').fill('ABC124')
  expect(await s.add()).toContain('"hub":null')
  await s.p.locator('#pairing-hub').fill('box')
  expect(await s.add()).toContain('"hub":"box"')
  expect(await s.p.getByRole('alert').innerText()).not.toContain('name the hub')
  await s.close()
  // A hub that knows the code is the right one.
  const used = await screen('Enter code', 'BAD_CODE: Pairing code already used')
  await used.p.locator('#pairing-code').fill('ABC123')
  await used.goes()
  expect(await used.p.locator('#pairing-hub').count()).toBe(0)
  await used.close()
})

check('the setup port given in quick setup is the setup port in Advanced setup, and the other way', async () => {
  const s = await screen('Enter code'), of = (id: string) => s.p.locator(id).inputValue()
  const to = async (name: string) => { await s.p.getByRole('button', { name: 'Back', exact: true }).click(); await s.p.getByRole('button', { name }).click() }
  const all = async () => [await of('#adv-hub'), await of('#adv-port'), await of('#adv-http')]
  await s.paste('#pairing-code', 'http://box:48080/')
  await to('Advanced setup')
  expect(await all()).toEqual(['box', '', '48080'])
  await to('Enter code')
  expect(await of('#pairing-hub')).toBe('box:48080')
  // Typed there it means the same; the port his browser shows is the app's own.
  await s.p.locator('#pairing-hub').fill('box:49080')
  await to('Advanced setup')
  expect(await all()).toEqual(['box', '', '49080'])
  await s.close()
})

check('a usual port goes to its own field, whichever hub it is from', async () => {
  for (const [app, setup] of [['17443', '17080'], ['47443', '47080']] as const) {
    for (const [typed, port, httpPort] of [[`box:${app}`, app, ''], [`box:${setup}`, '', setup]] as const) {
      const s = await screen('Enter code'), of = (id: string) => s.p.locator(id).inputValue()
      await s.paste('#pairing-code', `${typed === `box:${app}` ? 'https' : 'http'}://${typed}/`)
      expect(await of('#pairing-hub')).toBe(typed)
      await s.p.getByRole('button', { name: 'Back', exact: true }).click()
      await s.p.getByRole('button', { name: 'Advanced setup' }).click()
      expect([await of('#adv-hub'), await of('#adv-port'), await of('#adv-http')]).toEqual(['box', port, httpPort])
      await s.close()
      const a = await screen('Advanced setup')
      await a.p.locator('#adv-hub').fill(typed)
      await a.p.locator('#adv-code').fill('ABC123')
      expect([await a.p.locator('#adv-port').inputValue(), await a.p.locator('#adv-http').inputValue()]).toEqual([port, httpPort])
      await a.close()
    }
  }
})

check('with two hubs he is asked which one, and one press sends the code there', async () => {
  const said = 'WHICH_HUB: more than one hub answered.\nattic\t203.0.113.7:47080\ncellar\t203.0.113.8:17080'
  for (const step of ['Enter code', 'Advanced setup'] as const) {
    const s = await screen(step, said), last = () => s.p.evaluate(`JSON.stringify(window.asked.at(-1))`)
    if (step === 'Advanced setup') await s.p.locator('#adv-hub').fill('box')
    await s.p.locator(step === 'Enter code' ? '#pairing-code' : '#adv-code').fill('ABC123')
    if (step === 'Advanced setup') await s.p.getByRole('button', { name: 'Add this device' }).click()
    await s.p.getByText('Which one is your code from?').waitFor()
    expect(await s.p.getByRole('alert').count()).toBe(0)
    // The hub he presses does not know the code: he has said which hub, so nobody asks him for it again.
    if (step === 'Enter code') await s.p.evaluate(`window.said = 'BAD_CODE: unknown pairing code'`)
    await s.p.getByRole('button', { name: 'cellar' }).click()
    await s.p.waitForFunction('window.asked.length === 2')
    expect(await last()).toContain(step === 'Enter code' ? '"hub":"203.0.113.8:17080"' : '"address":"203.0.113.8","port":null,"httpPort":17080')
    if (step === 'Enter code') {
      expect(await s.p.getByRole('alert').innerText()).not.toContain('name the hub')
      // It stands there by the name he pressed; the next code goes where that one answered.
      expect(await s.p.locator('#pairing-hub').inputValue()).toBe('cellar')
      await s.p.locator('#pairing-code').fill('ABC125')
      await s.p.getByRole('button', { name: 'Add this device' }).click()
      await s.p.waitForFunction('window.asked.length === 3')
      expect(await last()).toContain('"hub":"203.0.113.8:17080"')
      await s.p.evaluate((said) => Object.assign(window, { said }), said)
      await s.p.locator('#pairing-hub').fill('')
      await s.p.getByRole('button', { name: 'Add this device' }).click()
    }
    // Another code is a new question.
    await s.p.getByRole('button', { name: 'attic' }).waitFor()
    await s.p.locator(step === 'Enter code' ? '#pairing-code' : '#adv-code').fill('ABC124')
    await s.p.getByRole('button', { name: 'Add this device' }).waitFor()
    expect(await s.p.getByRole('button', { name: 'attic' }).count()).toBe(0)
    await s.close()
  }
})

// The link starts the app, which pairs from it before the page has loaded: `lost` is what it kept, `pairing` what it is still at.
async function opened(kept: { lost?: string; pairing?: string }) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 780 }, reducedMotion: 'reduce', serviceWorkers: 'block', extraHTTPHeaders: { 'tailscale-user-login': LOGIN } })
  await ctx.addInitScript(`window.lost = ${JSON.stringify(kept.lost ?? null)}; window.__TAURI_INTERNALS__ = { transformCallback: () => 0, unregisterCallback: () => {}, invoke: async (cmd) => { if (cmd !== 'link_failed') return null; const why = window.lost; window.lost = null; return why } }`)
  await ctx.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.113', platform: 'linux', paired: false, signedOut: false, origin: null, device: null, pendingLink: null, pairing: kept.pairing ?? null, features: ['pair-code', 'pair-advanced'] } }))
  await ctx.route('**/client/auth/status', (r) => r.fulfill({ json: { signedIn: false, device: null } }))
  const p = await ctx.newPage()
  p.setDefaultTimeout(10_000)
  await p.goto(`http://localhost:${t.hub.port}/`)
  return { p, /** As the app tells a page that is there. */ fails: (why: string) => p.evaluate((why) => { Object.assign(window, { lost: why }); window.dispatchEvent(new CustomEvent('vocorum-pair-failed', { detail: why })) }, why), kept: () => p.evaluate(`window.lost`), close: () => ctx.close() }
}

check('a link that came to nothing before the page was there is said as it opens, and one it hears is not kept', async () => {
  const USED = 'BAD_CODE: Pairing code already used', words = 'This code was already used. Ask for a new one.'
  const late = await opened({ lost: USED })
  expect(await late.p.getByRole('alert').innerText()).toContain(words)
  expect(await late.p.getByRole('button', { name: 'Enter code' }).count()).toBe(1)
  expect(await late.kept()).toBe(null)
  await late.close()
  const there = await opened({ pairing: 'attic' })
  await there.p.getByText('Adding this device').first().waitFor()
  await there.fails(USED)
  expect(await there.p.getByRole('alert').innerText()).toContain(words)
  await expect.poll(there.kept).toBe(null)
  await there.close()
}, 60_000)
