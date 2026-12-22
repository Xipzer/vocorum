// Docked chats in the app's own window, between two throwaway hubs: set up, link, code, first messages, locked and
// opened again, a second device, undocked. The app is built with `--features dock` (off in releases until the trial).
// A computer that cannot confirm by itself shows two digits; a device of the test, which may confirm for others, types
// them. tests/dock-real.browser.test.ts goes the same way on the page alone.
//
//   node --import tsx tests/apps-e2e/dock-window.ts --platform linux|windows --app <the app's program> [--shots <folder>]

import fs from 'node:fs'
import path from 'node:path'
import { markConfirmer } from '../../src/dock-confirm.ts'
import { pairedDevice, type TestDevice } from '../helpers.ts'
import { throwawayHub, type ThrowawayHub } from './hub.ts'
import type { AppRun } from './types.ts'

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1] }
const platform = arg('platform')!, app = arg('app')!, shots = arg('shots')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
process.env['VOCORUM_DOCK'] = '1'
if (platform === 'windows') process.env['VOCORUM_E2E_EXE'] = app

const linux = platform === 'linux' ? await import('./linux.ts') : null
const win = platform === 'windows' ? await import('./windows.ts') : null
win?.prepareWindows()

type Side = { hub: ThrowawayHub; phone: TestDevice; mayConfirm(): Promise<void> }
async function side(): Promise<Side> {
  const hub = await throwawayHub()
  const phone = await pairedDevice(hub.hub, 'Test phone')
  const { id } = (await hub.hub.store.listDevices()).find((d) => d.name === 'Test phone')!
  return { hub, phone, mayConfirm: () => markConfirmer(hub.hub.dock!, id, null) }
}

// Runs in the page: what a person sees and presses, by its words.
const kit = `(() => {
  const seen = (el) => el.checkVisibility() && !el.closest('[inert]')
  const name = (el) => (el.getAttribute('aria-label') || el.innerText || '').trim()
  const is = (el, want) => typeof want === 'string' ? name(el) === want : new RegExp(want.source).test(name(el))
  window.__k = {
    find: (want, within = 'button, [role=button], [role=menuitem], a, summary') => [...document.querySelectorAll(within)].filter((el) => seen(el) && !el.disabled && is(el, want)),
    press(want, within, near) { const el = this.find(want, within).filter((el) => !near || el.closest('li')?.innerText.includes(near)).at(-1); el?.click(); return Boolean(el) },
    fill(want, text) {
      const el = [...document.querySelectorAll('input, textarea')].filter(seen).find((el) => el.placeholder === want || name(el) === want || [...(el.labels ?? [])].some((l) => l.innerText.trim().startsWith(want)))
      if (!el) return false
      el.focus()
      Object.getOwnPropertyDescriptor(el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value').set.call(el, text)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    },
    // Down and up: with the key still down, the page takes the next press on a menu for that key's (own-press.ts).
    enter() { const on = document.activeElement; for (const type of ['keydown', 'keyup']) on.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', bubbles: true })) },
    says: (source) => new RegExp(source, 'm').test(document.body.innerText),
  }
})()`

const windows: Array<{ name: string; confirms: string[]; shot(what: string): Promise<void>; how(): Promise<string>; stop(): Promise<void> }> = []
async function open(of: Side, name: string) {
  const link = await of.hub.pairLink(name)
  if (win) await win.waitForEnrolment(link, of.hub.hub.privateListener!.files.cert)
  const run: AppRun = linux ? await linux.launchLinux({ app, link }) : await win!.launchWindows({ link })
  const until = async (what: string, is: () => Promise<boolean>, seconds = 30) => {
    const began = Date.now()
    while (!(await is().catch(() => false))) {
      if (Date.now() - began > seconds * 1000) throw new Error(`${name}: ${what}: not within ${seconds} s; on screen: ${(await run.eval<string>('document.body.innerText').catch(String)).replace(/\s+/g, ' ').slice(-700)}`)
      await sleep(200)
    }
  }
  const j = (want: string | RegExp) => (typeof want === 'string' ? JSON.stringify(want) : `{ source: ${JSON.stringify(want.source)} }`)
  let stopped = false, count = 0
  const x = {
    name, run, until, confirms: [] as string[], hold: false,
    press: (want: string | RegExp, within?: string, near?: string) => until(`the button ${want}`, () => run.eval<boolean>(`window.__k.press(${j(want)}, ${JSON.stringify(within) ?? 'undefined'}, ${JSON.stringify(near) ?? 'undefined'})`)),
    fill: (want: string, text: string) => until(`the field ${want}`, () => run.eval<boolean>(`window.__k.fill(${JSON.stringify(want)}, ${JSON.stringify(text)})`)),
    says: (want: string | RegExp, seconds?: number) => until(`the words ${want}`, () => run.eval<boolean>(`window.__k.says(${JSON.stringify(typeof want === 'string' ? want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : want.source)})`), seconds),
    async menu(item: string) { await x.press('Docked chats menu'); await x.press(item) },
    async write(to: string, text: string) { await x.fill(`Message ${to}`, text); await run.eval('window.__k.enter()') },
    codes: () => run.eval<string[]>(`[...document.querySelectorAll('.dock-code b')].map((b) => b.innerText)`),
    // For a failure: whether the page draws at all, and what the app says.
    how: () => run.eval<string>(`Promise.race([Promise.all([window.__TAURI_INTERNALS__.invoke('dock_state').catch(String), new Promise((r) => { const t = setTimeout(() => r('no frame'), 1500); requestAnimationFrame(() => { clearTimeout(t); r('draws') }) })]), new Promise((r) => setTimeout(() => r('the app does not answer'), 5000))]).then((v) => JSON.stringify([v, document.visibilityState, document.hasFocus()]))`),
    digits: () => run.eval<string | null>(`document.querySelector('.dock-digits output')?.textContent ?? null`),
    async shot(what: string) {
      if (shots && run.screenshot) { fs.mkdirSync(shots, { recursive: true }); await sleep(300); fs.writeFileSync(path.join(shots, `${name.replaceAll(' ', '-')}-${++count}-${what}.png`), await run.screenshot({ width: 1200, height: 800 })) }
    },
    async stop() { stopped = true; await run.stop() },
  }
  windows.push(x)
  await until('the page', () => run.eval<boolean>(`Boolean(document.querySelector('.sidebar .channel'))`), 90)
  await run.eval(kit)
  // The person at the phone: reads the two digits off this window and types them there.
  void (async () => {
    for (let last = ''; !stopped; await sleep(400)) {
      const digits = x.hold ? null : await x.digits().catch(() => null)
      const ask = digits ? (await of.phone.json('/client/docks/asks') as { asks: Array<{ id: string; from: { name: string }; page: { act: string } }> }).asks.find((a) => a.from.name === name && a.id !== last) : undefined
      if (!digits || !ask) continue
      last = ask.id
      const { challengeId, options } = await of.phone.json(`/client/docks/asks/${ask.id}/passkey`, { method: 'POST', json: { digits } }) as { challengeId: string; options: never }
      await of.phone.json(`/client/docks/asks/${ask.id}`, { method: 'POST', json: { challengeId, response: of.phone.authenticator.authenticate(options, of.phone.origin) } })
      x.confirms.push(ask.page.act)
    }
  })().catch((e) => console.log(`${name}: the confirm on the phone failed: ${e}`))
  await x.press('Direct messages')
  await run.eval(`location.hash = '#/x/docked'`)
  return x
}

const sides: Side[] = []
let done = 0
const step = (what: string) => console.log(`pass  ${String(++done).padStart(2)} ${what}`)
let code = 0
try {
  sides.push(await side(), await side())
  const [one, two] = sides as [Side, Side]
  const a = await open(one, 'Home laptop')
  // No device of his may confirm yet: the window says so.
  await a.press('Set up')
  await a.says('None of your other devices may confirm for this one yet.')
  await a.shot('no-confirmer')
  for (const s of [one, two]) await s.mayConfirm()
  step('said when no device may confirm')

  // The first request is taken back: it is gone from the phone.
  a.hold = true
  await a.press('Set up')
  await a.until('two digits', async () => /^\d\d$/.test((await a.digits()) ?? ''))
  await a.shot('digits')
  const asks = async () => ((await one.phone.json('/client/docks/asks')) as { asks: unknown[] }).asks.length
  await a.until('the request on the phone', async () => (await asks()) === 1)
  await a.press('Cancel')
  await a.until('the request gone from the phone', async () => (await asks()) === 0, 10)
  a.hold = false
  step('a request taken back in the window goes from the phone')

  const b = await open(two, 'Friend laptop')
  for (const x of [a, b]) {
    await x.press('Set up')
    await x.says('No docked chat open')
  }
  step(`set up, confirmed on the phone (${a.confirms})`)

  await a.press('Invite someone')
  await a.press('Make a link')
  await a.until('the link', () => a.run.eval<boolean>(`Boolean(document.querySelector('.dock-link-field code')?.innerText)`))
  const link = await a.run.eval<string>(`document.querySelector('.dock-link-field code').innerText`)
  await b.press('Open a link')
  await b.fill('The link you were sent', link)
  await b.press('Dock')
  await b.says(/They press Start/)
  await a.says('Now compare a code')
  await a.press('Start')
  for (const x of [a, b]) await x.says('Does the other device show the same?')
  const [left, right] = [await a.codes(), await b.codes()]
  if (left.length !== 7 || String(left) !== String(right)) throw new Error(`the codes differ: ${left} | ${right}`)
  await a.shot('code')
  step('link to code, the same seven on both')

  await b.press('They match')
  await b.says('Waiting for the other person')
  await a.press('They match')
  for (const [x, name] of [[a, 'Sam'], [b, 'Alex']] as const) {
    await x.says(/can read this on (Home|Friend) laptop/)
    await x.fill('Their name, for you', name)
    await x.press('Start writing')
  }
  await a.write('Sam', 'Did the keys arrive?')
  await b.says('Did the keys arrive?')
  await b.write('Alex', 'Yes, this morning')
  await a.says('Yes, this morning')
  await a.until('delivered', async () => !(await a.run.eval<boolean>(`window.__k.says('Not delivered yet')`)))
  await a.shot('chat')
  step('first messages both ways, delivered')

  await a.menu('Lock now')
  await a.says('Docked chats are locked')
  if (await a.run.eval<boolean>(`window.__k.says('keys arrive|Sam')`)) throw new Error('words of the chat are on screen while it is locked')
  await a.shot('locked')
  await a.press('Unlock')
  await a.says('Did the keys arrive?')
  step('locked without a word left, opened again with a confirm')

  const c = await open(one, 'Home desktop')
  await c.press('Set up')
  await c.says('No docked chat open')
  await a.menu('Your devices')
  // Not the phone's, which stands there too.
  await a.press('Approve', 'li:has(b) button', 'Home desktop')
  await a.says('Does your other device show the same?')
  await c.menu('Your devices')
  await c.says('Does your other device show the same?')
  if (String(await a.codes()) !== String(await c.codes())) throw new Error('the codes of his own two devices differ')
  await c.press('They match')
  await a.press('They match')
  await a.says('Add Home desktop to your docked chats?')
  await a.press('Confirm')
  await c.press(/Sam/, '.dock-row')
  await c.says('Did the keys arrive?')
  await b.says('Alex added a device: Home desktop')
  await c.shot('second-device')
  step('a second device of his has the chat')

  await a.press('Remove')
  await b.says('Alex removed a device: Home desktop')
  await c.says(/This device was taken out by/)
  step('and is out again')

  await b.press('More')
  await b.press('Undock', 'button, summary, [role=menuitem], .menu-item')
  await sleep(500)
  await b.press('Undock')
  await a.press(/Sam/, '.dock-row')
  await a.says(/^Undocked\./)
  await a.shot('undocked')
  step('undocked by the friend')
  console.log(`docked chats in the ${platform} window: all ${done} passed; confirms: ${windows.map((x) => `${x.name} ${x.confirms.join(' ')}`).join('; ')}`)
} catch (e) {
  code = 1
  console.log(`FAIL  after ${done}: ${e instanceof Error ? e.message : e}`)
  for (const x of windows) await x.shot('failed').catch(() => {})
  for (const x of windows) console.log(x.name, await x.how().catch(String))
} finally {
  for (const x of windows) await x.stop().catch(() => {})
  for (const s of sides) await s.hub.stop().catch(() => {})
  win?.cleanWindows()
}
process.exit(code)
