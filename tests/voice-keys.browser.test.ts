// Ctrl+Shift+M mutes and Ctrl+Shift+D deafens on a computer, as Discord's keys: from anywhere, the message box
// too, once a press, and as the bar's own buttons do.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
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
