// The voice room holds still (R231): opened, joined, muted, its chat shown and hidden, somebody coming and going, left.
// What he presses stays under his finger, and what has to move goes there in one glide he can follow.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, calls, engine, startFold, type Fold } from './fold-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'
import { seedVoiceRoom } from './voice-room-seed.ts'

let f: Fold, room: { id: string }
beforeAll(async () => {
  if (!behaviour || !calls) return
  f = await startFold({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  room = await seedVoiceRoom(f.hub, f.demo)
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const SIZES = [['computer', 'desktop', {}], ['small window', { width: 1180, height: 760 }, {}], ['iPad', { width: 1180, height: 820 }, { touch: true, ios: true }], ['phone', 'phone', { ios: true }]] as const

for (const [name, size, how] of SIZES) test.skipIf(!behaviour || !calls)(`nothing in the voice room leaps, ${name}`, async () => {
  const p = await f.page(size as never, { 'voice:mute': '0' }, { ...how, motion: true } as never)
  await p.context().grantPermissions(['microphone']).catch(() => {})
  const shots = process.env['LEAP_SHOTS']
  const found: Record<string, unknown> = {}
  const step = async (what: string, act: () => Promise<unknown>, there: () => Promise<unknown>) => {
    await p.waitForTimeout(500)
    await watchLeaps(p)
    await act()
    await there()
    await p.waitForTimeout(700)
    const { found: all, frames } = await leaps(p, 11)
    // Fewer than this and nobody looked.
    expect(frames).toBeGreaterThan(10)
    if (process.env['LEAP_OUT']) fs.appendFileSync(process.env['LEAP_OUT'], `${name} ${what} ${frames}\n`)
    if (all.length) found[what] = all
    if (shots) await p.screenshot({ path: `${shots}/${name}-${what.replaceAll(' ', '-')}.png` })
  }
  const view = p.locator('.voice-view'), bar = view.getByRole('toolbar', { name: 'Voice controls' })
  const on = (label: string) => bar.getByRole('button', { name: label, exact: true })
  const press = (l: ReturnType<typeof on>) => ('ios' in how ? l.tap() : l.click())
  try {
    await f.go(p, `#/c/${room.id}`)
    await on('Join Voice').waitFor()
    await step('joined', () => press(on('Join Voice')), () => on('Leave voice').waitFor())
    await step('connected', async () => {}, () => p.waitForTimeout(800))
    // WebKit has no microphone here: he listens, and what is wrong with it is said over the bar.
    if (engine === 'chromium') await step('muted', () => press(on('Mute')), () => on('Unmute').waitFor())
    else await view.getByText(/^Microphone unavailable/).waitFor()
    const chat = view.getByRole('button', { name: 'Show chat', exact: true }).filter({ visible: true }).first()
    await step('chat shown', () => press(chat), () => p.locator('.voice-chat').waitFor())
    await step('chat hidden', () => press((name === 'phone' ? p.getByRole('button', { name: 'Close panel' }) : view.getByRole('button', { name: 'Hide chat', exact: true })).filter({ visible: true }).first()), () => p.locator('.voice-chat').waitFor({ state: 'detached' }))
    const bot = (channelId: string | null) => f.hub.twin.setUserVoiceChannel({ userId: f.hub.options.config.botUserId, guildId: f.hub.options.config.guildId, channelId })
    await step('one goes', () => bot(null), () => expect.poll(() => view.locator('.voice-tile').count()).toBe(1))
    await step('one comes', () => bot(room.id), () => expect.poll(() => view.locator('.voice-tile').count()).toBe(2))
    await step('left', () => press(on('Leave voice')), () => on('Join Voice').waitFor())
    if (name === 'phone') {
      await press(on('Join Voice'))
      await on('Leave voice').waitFor()
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, f.demo.thread.id)
      const pill = p.locator('.call-pill')
      await pill.waitFor()
      await step('left from another chat', () => pill.getByRole('button', { name: 'Leave voice' }).tap(), () => pill.waitFor({ state: 'detached' }))
    }
    if (process.env['LEAP_OUT']) fs.appendFileSync(process.env['LEAP_OUT'], `${name} ${JSON.stringify(found, null, 1)}\n`)
    expect(found).toEqual({})
  } finally {
    await p.context().close()
  }
}, 90_000)
