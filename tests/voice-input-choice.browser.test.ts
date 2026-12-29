// The microphone is chosen from the arrow beside the bar's own, before a call or in one: the call goes over to
// it, one microphone open at a time, and mute stays as it was. No real microphone: two made-up ones.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, engine, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { ChannelType } from 'discord.js'

let f: Fold, room = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  room = (await f.demo.kimaki.guild.channels.create({ name: 'Lounge', type: ChannelType.GuildVoice })).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const fake = `
const asked = [], open = [], noise = []
let most = 0, wait = null
const names = { desk: 'Desk microphone', headset: 'Wireless headset' }
const media = new EventTarget()
media.enumerateDevices = async () => [
  { kind: 'audioinput', deviceId: 'default', label: 'Default' }, ...Object.entries(names).map(([deviceId, label]) => ({ kind: 'audioinput', deviceId, label })),
  { kind: 'audiooutput', deviceId: 'default', label: 'Default' }, { kind: 'audiooutput', deviceId: 'speakers', label: 'Built-in speakers' }]
const real = navigator.mediaDevices
media.getUserMedia = async ({ audio }) => {
  const id = audio.deviceId?.exact ?? audio.deviceId ?? 'default'
  asked.push(id)
  noise.push(audio.noiseSuppression)
  if (wait) await wait
  if (id === 'headset' && window.mics.refuse) throw new DOMException('Denied', 'NotAllowedError')
  const c = new AudioContext(), out = c.createMediaStreamDestination(), track = out.stream.getAudioTracks()[0]
  const constrain = track.applyConstraints.bind(track)
  track.applyConstraints = (to) => { noise.push(to.noiseSuppression); return constrain(to) }
  const live = { id, stop: track.stop.bind(track) }
  open.push(live); most = Math.max(most, open.length)
  track.stop = () => { const at = open.indexOf(live); if (at >= 0) open.splice(at, 1); live.stop() }
  return out.stream
}
Object.defineProperty(navigator, 'mediaDevices', { value: media })
window.mics = { refuse: false, noise, hold() { let go; wait = new Promise(r => { go = r }); this.release = () => { wait = null; go() } }, read: () => ({ asked: [...asked], open: open.map(o => o.id), most }) }
`
const mics = (p: Page) => p.evaluate(() => (Reflect.get(window, 'mics') as { read(): { asked: string[]; open: string[]; most: number } }).read())
const start = async (theme = 'vocorum') => {
  const p = await f.page('desktop', theme === 'dark' ? { theme } : {})
  await p.addInitScript(fake)
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  return p
}
const menu = async (p: Page, name: string) => {
  await p.locator('.user-audio').getByRole('button', { name }).click()
  await p.locator('.sheet').waitFor()
  return p.locator('.sheet')
}
const checked = (p: Page) => p.locator('.sheet [aria-checked="true"]').allInnerTexts()
const pick = async (p: Page, label: string) => {
  const sheet = await menu(p, 'Microphone options')
  await sheet.getByRole('menuitemradio', { name: label }).click()
  await sheet.waitFor({ state: 'detached' })
}

// WebKit has no choice of the output (setSinkId), so not there.
test.skipIf(!behaviour || engine !== 'chromium')('a microphone chosen before a call is the one it opens, and another chosen in it takes over', async () => {
  const p = await start()
  try {
    const sheet = await menu(p, 'Microphone options')
    expect(await sheet.getByRole('menuitemradio').allInnerTexts()).toEqual(['Noise Suppression: Standard', 'Noise Suppression: None', 'System default', 'Desk microphone', 'Wireless headset'])
    expect(await checked(p)).toEqual(['Noise Suppression: Standard', 'System default'])
    await sheet.getByRole('menuitemradio', { name: 'Desk microphone' }).click()
    await sheet.waitFor({ state: 'detached' })
    // Choosing asks for nothing by itself.
    expect(await mics(p)).toEqual({ asked: [], open: [], most: 0 })
    // The other button has the other half.
    const plays = await menu(p, 'Audio output options')
    expect(await plays.getByText('Wireless headset').count()).toBe(0)
    await plays.getByText('Built-in speakers').waitFor()
    await p.keyboard.press('Escape')

    await f.go(p, `#/c/${room}`)
    const controls = p.getByRole('toolbar', { name: 'Voice controls' })
    await controls.getByRole('button', { name: 'Join voice' }).click()
    await controls.getByRole('button', { name: 'Leave voice' }).waitFor()
    await expect.poll(async () => (await mics(p)).open).toEqual(['desk'])
    await controls.getByRole('button', { name: 'Unmute' }).click()
    await pick(p, 'Wireless headset')
    await expect.poll(() => mics(p)).toEqual({ asked: ['desk', 'headset'], open: ['headset'], most: 1 })
    await controls.getByRole('button', { name: 'Mute', exact: true }).waitFor()
    // Two choices while one is still opening: the last is the one that stays.
    await p.evaluate(() => (Reflect.get(window, 'mics') as { hold(): void }).hold())
    await pick(p, 'Desk microphone')
    await pick(p, 'System default')
    await p.evaluate(() => (Reflect.get(window, 'mics') as { release(): void }).release())
    await expect.poll(async () => (await mics(p)).open).toEqual(['default'])
    expect((await mics(p)).most).toBe(1)
    // One that will not open leaves the call listening, and says so.
    await p.evaluate(() => { (Reflect.get(window, 'mics') as { refuse: boolean }).refuse = true })
    await pick(p, 'Wireless headset')
    await p.getByText(/Microphone unavailable: access is off.*You can still listen. Retry in Voice Settings/).first().waitFor()
    expect((await mics(p)).open).toEqual([])
    await controls.getByRole('button', { name: 'Leave voice' }).click()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || engine !== 'chromium')('noise suppression, mute and deafen, set in Settings during a call, are of that call at once and of the next', async () => {
  const p = await start(), noise = () => p.evaluate(() => (Reflect.get(window, 'mics') as { noise: boolean[] }).noise)
  try {
    await f.go(p, `#/c/${room}`)
    const controls = p.getByRole('toolbar', { name: 'Voice controls' }), join = async () => { await controls.getByRole('button', { name: 'Join voice' }).click(); await controls.getByRole('button', { name: 'Leave voice' }).waitFor() }
    await join()
    await expect.poll(noise).toEqual([true])
    await p.keyboard.press('Control+,')
    await p.locator('.settings-nav-item', { hasText: 'Voice & Video' }).click()
    await p.locator('.settings-radios label', { hasText: 'None' }).click()
    await expect.poll(noise).toEqual([true, false])
    // He joins muted.
    expect(await p.getByRole('switch', { name: 'Mute microphone' }).getAttribute('aria-checked')).toBe('true')
    await p.getByRole('switch', { name: 'Deafen' }).click()
    await p.keyboard.press('Escape')
    await controls.getByRole('button', { name: 'Undeafen' }).waitFor()
    // Unmuted, he hears again too.
    await controls.getByRole('button', { name: /^Unmute/ }).click()
    await controls.getByRole('button', { name: 'Deafen', exact: true }).waitFor()
    await controls.getByRole('button', { name: 'Leave voice' }).click()
    await join()
    await expect.poll(noise).toEqual([true, false, false])
    await controls.getByRole('button', { name: 'Mute', exact: true }).waitFor()
    await controls.getByRole('button', { name: 'Leave voice' }).click()
  } finally { await p.context().close() }
}, 90_000)

for (const theme of ['vocorum', 'dark'] as const) test.skipIf(!stills)(`stills: the two audio menus, ${theme}`, async () => {
  const p = await start(theme)
  await menu(p, 'Microphone options')
  await still(p, `voice-input-${theme}`)
  await p.keyboard.press('Escape')
  await menu(p, 'Audio output options')
  await still(p, `voice-output-${theme}`)
  await p.context().close()
}, 60_000)
