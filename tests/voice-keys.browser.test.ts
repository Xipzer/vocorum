// Ctrl+Shift+M mutes and Ctrl+Shift+D deafens on a computer, as Discord's keys: from anywhere, the message box
// too, once a press, and as the bar's own buttons do. Under a recording Enter and Escape are the recording's alone.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold(engine === 'chromium' ? { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] } : {}) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('Ctrl+Shift+M and Ctrl+Shift+D are the bar\'s microphone and headphones', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const bar = p.locator('.user-audio'), box = p.locator('.composer textarea').first()
    const now = () => bar.getByRole('button', { name: /^(Mute|Unmute|Deafen|Undeafen)$/ }).evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))
    await box.fill('Half a sentence')
    await box.press('Control+Shift+M')
    await expect.poll(now).toEqual(['Mute', 'Deafen'])
    await box.press('Control+Shift+D')
    await expect.poll(now).toEqual(['Mute', 'Undeafen'])
    // Held down is one press.
    await p.keyboard.down('Control'); await p.keyboard.down('Shift')
    await p.keyboard.down('M'); await p.keyboard.down('M'); await p.keyboard.down('M')
    await p.keyboard.up('M'); await p.keyboard.up('Shift'); await p.keyboard.up('Control')
    await expect.poll(now).toEqual(['Unmute', 'Undeafen'])
    // Unmuting undeafens, as the button does.
    await box.press('Control+Shift+M')
    await expect.poll(now).toEqual(['Mute', 'Deafen'])
    expect(await box.inputValue()).toBe('Half a sentence')
    await p.keyboard.press('Control+/')
    await p.getByText('Mute or unmute').waitFor()
    await p.getByText('Deafen or undeafen').waitFor()
  } finally { await p.context().close() }
}, 60_000)

for (const key of ['Enter', 'Escape']) test.skipIf(!behaviour || engine !== 'chromium')(`${key} under a recording leaves what is half written in the box${key === 'Enter' ? ', and takes the files along' : ' and the files'}`, async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Spoken beside words, ${key}` }), p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${th.id}`)
    const box = p.locator('.composer textarea').first()
    await box.fill('Half a sentence')
    await p.locator('.composer input[type=file]').first().setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('a plan') })
    const file = p.locator('.composer-box, .footer').first().getByText('plan.txt')
    await file.waitFor()
    await p.getByRole('button', { name: 'Record a voice message' }).click()
    await p.locator('.recording-label').waitFor()
    await p.waitForTimeout(1200)
    await p.keyboard.press(key)
    await p.locator('.recording-label').waitFor({ state: 'detached' })
    const mine = async () => (await f.hub.twin.prisma.message.findMany({ where: { channelId: th.id, NOT: { authorId: f.demo.kimaki.client.user!.id } } })).map((m) => [m.content, (m.flags & 8192) > 0, (JSON.parse(m.attachments) as unknown[]).length])
    if (key === 'Enter') await expect.poll(mine, { timeout: 15_000 }).toEqual([['', true, 2]])
    await p.waitForTimeout(500)
    expect(await mine()).toEqual(key === 'Enter' ? [['', true, 2]] : [])
    expect(await box.inputValue()).toBe('Half a sentence')
    expect(await file.count()).toBe(key === 'Enter' ? 0 : 1)
  } finally { await p.context().close() }
}, 60_000)
