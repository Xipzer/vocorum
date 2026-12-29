// The app's one window as he closes and opens it (homes.ts --window): with nothing running its page ends and the window comes
// back where it was; in a call, or while a file goes up, it goes out of sight and the page goes on until that is over.
import assert from 'node:assert/strict'
import type { Kit } from './homes.ts'

type Frame = { maximized: boolean; place: [number, number, number, number] | null; scale?: number }

export async function windows({ A, work, room, ownerUserId, notified, press, stands, on, until, state, sleep, check, open, signedIn, stop, crash, lose, kept, installing, listed, locks, linux }: Kit & { kept(frame?: Frame): Frame | null; installing(to: string): void; listed(): number | 'locked' | null; locks(on: boolean): void }) {
  const invoke = (cmd: string, args: object = {}) => on('own', `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then((v) => v ?? null)`)
  // The answer to this one may be lost with the page.
  const close = () => on('own', `(setTimeout(() => window.__TAURI_INTERNALS__.invoke('window_control', { action: 'close' }), 50), 1)`)
  const show = () => on('app', '0')
  const there = () => state('own').catch(() => null)
  const inCall = () => A.hub.twin.voiceStates().some((v) => v.channel_id === room && v.user_id === ownerUserId)
  const looks = () => A.hub.events.connections().some((c) => c.kind === 'app' && c.visible)
  const join = () => on('own', `window.__TAURI_INTERNALS__.invoke('voice_open', { query: 'channel=${room}&format=opus', channel: '__CHANNEL__:' + window.__TAURI_INTERNALS__.transformCallback((m) => { const said = JSON.stringify(m); if (said.includes('__voice')) (window.__calls ??= []).push(said) }) }).then(() => 1)`)
  const calls = async () => { await until('the call', inCall).catch(async (e) => { throw new Error(`${(e as Error).message}; the app said: ${await on('own', 'window.__calls ?? null')}`) }) }
  const back = async () => { await show(); await signedIn(); await until('the hub to see him look', looks) }

  const inSight = async () => (await on('windows', '') as [string, boolean][]).filter(([, visible]) => visible).length
  await check('nothing runs: the page ends with its window, and a new one opens', async () => {
    const was = (await state('own'))!.born
    await close()
    await until('the page to end', async () => !(await there()))
    await until('the window to be out of sight', async () => (await inSight()) === 0, 5)
    // Behind a locked screen macOS goes on listing every window that went with its usual animation, whoever made it: only the app
    // can tell there.
    const system = listed()
    if (typeof system === 'number') await until("the window to be off the system's list", () => listed() === 0, 5)
    await back()
    assert.notEqual((await state('own'))!.born, was)
    assert.equal(await inSight(), 1, 'not one window')
    if (typeof system === 'number') assert.equal(listed(), 1, "not one window on the system's list")
    return `judged by the app's own windows${typeof system === 'number' ? " and the system's list" : system ? ' alone, as the screen is locked' : ''}`
  })
  // A page from before that word, or one that hangs: its step to saying it is taken away.
  const silent = () => on('own', `(window.MessageChannel = class { port1 = {}; port2 = { postMessage() {} } }, 1)`)
  await check('a page that does not say that all it keeps is on the device has a moment for it out of sight, and no more', async () => {
    await silent()
    await close()
    await sleep(1500)
    assert.ok(await there(), 'the page was not waited for')
    await until('the page to end', async () => !(await there()), 5)
    await back()
  })
  await check('opened again in that moment, by itself or as the app was about to end, it is the same page and stays', async () => {
    const was = (await state('own'))!.born
    await silent()
    for (const goes of [close, () => on('tray', 'quit')]) {
      await goes()
      await until('the hub to see him gone', () => !looks())
      await back()
      await sleep(5000)
      assert.equal((await there())?.born, was, 'another page, or none')
    }
  })
  await check('in a call: out of sight, the call goes on, and the hub takes him to be away', async () => {
    const was = (await state('own'))!.born
    await join()
    await calls()
    await close()
    await until('the hub to see him gone', () => !looks())
    await sleep(8000)
    assert.ok(inCall(), 'the call ended')
    assert.equal((await there())?.born, was)
    await back()
    assert.equal((await state('own'))!.born, was, 'another page')
    assert.ok(inCall(), 'the call ended as he came back')
  })
  const rows = async () => (await on('tray', '') as string[] | null) ?? []
  await check('the tray says that a call runs, and ends it there with the window closed', async () => {
    assert.ok((await rows()).includes('Leave Call'), String(await rows()))
    await close()
    await until('the hub to see him gone', () => !looks())
    await on('tray', 'leave-call')
    await until('him out of the call', () => !inCall())
    await until('the tray to say so', async () => !(await rows()).includes('Leave Call'))
    await until('the page to end', async () => !(await there()), 15)
    await back()
    await join()
    await calls()
    await until('the tray to say so', async () => (await rows()).includes('Leave Call'))
  })
  await check('the call over, the window goes too', async () => {
    await close()
    await until('the hub to see him gone', () => !looks())
    await invoke('voice_close')
    await until('the page to end', async () => !(await there()), 15)
    assert.ok(!inCall())
    await back()
  })
  if (!linux) await check('with the lock on, he is asked first and finds the call as it was', async () => {
    await stop()
    locks(true)
    await open(true)
    await signedIn()
    const was = (await state('own'))!.born
    await join()
    await calls()
    await close()
    await until('the hub to see him gone', () => !looks())
    await on('leave', '0')
    await on('face', 'no')
    await show()
    await sleep(3000)
    assert.ok(!looks() && inCall(), 'the page shows below a shut lock, or the call ended')
    await on('face', 'yes')
    await show()
    await until('the hub to see him look', looks)
    assert.equal((await state('own'))!.born, was, 'another page')
    assert.ok(inCall(), 'the call ended')
    locks(false)
    await stop()
    await open(true)
    await signedIn()
  })
  await check('a file on its way up: the page stays until it is there', async () => {
    const was = (await state('own'))!.born
    await invoke('page_sends', { on: true })
    await close()
    await sleep(8000)
    assert.equal((await there())?.born, was)
    await invoke('page_sends', { on: false })
    await until('the page to end', async () => !(await there()), 15)
    await back()
  })
  const at = () => on('own', 'location.hash')
  const alert = async (text: string) => {
    // A chat rings again three seconds after the last time.
    await sleep(4000)
    await A.post(work, `<@${ownerUserId}> ${text}`)
    await until('the alert', () => notified(text))
  }
  await check('a page that begins anew in the middle of a file says that none is on its way', async () => {
    await invoke('page_sends', { on: true })
    const was = (await state('own'))!.born
    if (linux) await lose()
    else await on('own', '(setTimeout(() => location.reload(), 50), 1)')
    await until('the new page', async () => { const now = await there(); return now && now.born !== was })
    await signedIn()
    await close()
    await until('the page to end', async () => !(await there()), 15)
    await back()
  })
  await check('an alert pressed while another chat is open leads to its own, and opening a chat takes its alerts away', async () => {
    await on('own', `(location.hash = '#/c/${room}', 1)`)
    await alert('PRESSED ONE')
    await alert('PRESSED TWO')
    await sleep(500)
    assert.ok(await press('PRESSED ONE'), 'it leads nowhere')
    await until('its chat', async () => String(await at()).startsWith(`#/c/${work}`))
    // The press brings the real app to the front, which is what makes the chat a read one. A test copy never takes the focus from him.
    await on('own', `(Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true }), window.dispatchEvent(new Event('focus')), 1)`)
    if (linux) await until('the other one to go', () => !stands('PRESSED TWO'))
  })
  await check('an alert that came with the window closed opens the app at its chat, a minute later too', async () => {
    await on('own', `(location.hash = '#/c/${room}', 1)`)
    await sleep(1000)
    await close()
    await until('the page to end', async () => !(await there()))
    await alert('PRESSED LATE')
    await sleep(35_000)
    assert.ok(await press('PRESSED LATE'), 'it leads nowhere')
    await signedIn()
    await until('its chat', async () => String(await at()).startsWith(`#/c/${work}`))
  })
  await check('the window comes back where he left it, time after time, also after a new start', async () => {
    await stop()
    kept({ maximized: false, place: [140, 90, 1000, 640] })
    await open(true)
    await signedIn()
    const size = (await state('own'))!.size
    for (let n = 0; n < 3; n++) {
      await close()
      await until('the page to end', async () => !(await there()))
      await back()
    }
    assert.deepEqual((await state('own'))!.size, size)
    const [x, y, width, height] = kept()!.place!
    // A Linux desktop places a window itself.
    assert.ok((linux || (Math.abs(x - 140) < 3 && Math.abs(y - 90) < 3)) && width === 1000 && height === 640, `it stands at ${[x, y, width, height]}`)
  })
  await check('from a screen of twice the scale it comes back looking as large as it did', async () => {
    const { scale } = kept()!
    assert.ok(scale, 'the scale is not kept')
    await stop()
    kept({ maximized: false, place: [140, 90, 2000, 1280], scale: scale * 2 })
    await open(true)
    await signedIn()
    await close()
    await until('the page to end', async () => !(await there()))
    const [, , width, height] = kept()!.place!
    assert.deepEqual([width, height, kept()!.scale], [1000, 640, scale])
    await back()
  })
  await check('the old app started again after an install says that it failed', async () => {
    await stop()
    installing('999.0.0')
    await open(true)
    await signedIn()
    await until('the word', () => notified('still on version'))
  })
  if (linux) await check('Ctrl+Q ends the app: a desktop without a tray has nothing else that does', async () => {
    await on('own', `(dispatchEvent(new KeyboardEvent('keydown', { key: 'q', ctrlKey: true })), 1)`).catch(() => null)
    await until('the hub to lose the app', () => !A.hub.events.connections().some((c) => c.kind === 'app'))
    await stop()
    await open(true)
    await signedIn()
  })
  await check('one that filled the screen does so again, and gets its size back', async () => {
    await invoke('window_control', { action: 'toggle_maximize' })
    await until('it to fill the screen', () => invoke('window_maximized'))
    await until('that to be noted', () => kept()?.maximized)
    await close()
    await until('the page to end', async () => !(await there()))
    await back()
    await until('it to fill the screen again', () => invoke('window_maximized'), 5)
    await invoke('window_control', { action: 'toggle_maximize' })
    await until('it to be a window again', async () => !(await invoke('window_maximized')))
    await sleep(1500)
    const [, , width, height] = kept()!.place!
    assert.deepEqual([width, height], [1000, 640])
  })
  if (linux) await check('the page lost in a call: the hub sees him leave it', async () => {
    const was = (await state('own'))!.born
    await join()
    await calls()
    await lose()
    await until('him out of it', () => !inCall())
    await until('the new page', async () => { const now = await there(); return now && now.born !== was })
    await signedIn()
  })
  for (const [how, ends] of [['Quit', () => on('tray', 'quit').catch(() => null)], ['a crash', () => crash()]] as const) await check(`${how} with the window closed in a call ends the call`, async () => {
    await join()
    await calls()
    await close()
    await until('the hub to see him gone', () => !looks())
    await ends()
    await until('him out of the call', () => !inCall(), 10)
    await until('the app gone from the hub', () => !A.hub.events.connections().some((c) => c.kind === 'app'), 10)
    await stop()
    await open(true)
    await signedIn()
  })
}
