import { expect, test } from 'vitest'
import { ready, startFold, watchSockets } from './fold-kit.ts'

test.skipIf(!ready)('same-name text and voice choices stay distinct; Enter previews without joining', async () => {
  const f = await startFold()
  try {
    const guild = f.demo.website.guild
    const text = await guild.channels.create({ name: 'willow', type: 0 })
    const voice = await guild.channels.create({ name: 'willow', type: 2 })
    await guild.channels.create({ name: 'willow-park', type: 2 })
    await text.threads.create({ name: 'Willow notes' })
    const p = await f.page('desktop')
    let joined = false
    watchSockets(p, { opened: url => { if (new URL(url).pathname === '/client/voice') joined = true } })
    await p.addInitScript(() => {
      Object.defineProperty(navigator, 'mediaDevices', { value: {
        enumerateDevices: async () => [],
        getUserMedia: async () => {
          document.body.dataset.capture = 'requested'
          throw new Error('Capture disabled in this fixture')
        },
      } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Unsent note')
    await p.keyboard.press('Control+k')
    const box = p.locator('.switcher input')
    const labels = p.locator('.switcher-label')
    await box.fill('#willow')
    expect.soft(await labels.allInnerTexts()).toEqual(['willow'])
    await box.fill('!WLW')
    expect(await labels.allInnerTexts()).toEqual(['willow', 'willow-park'])
    const picked = p.locator('.switcher-item.picked .switcher-label')
    await box.press('Tab')
    expect(await picked.innerText()).toBe('willow-park')
    await box.press('Shift+Tab')
    expect(await picked.innerText()).toBe('willow')
    expect(new URL(p.url()).hash).toBe(`#/c/${f.demo.kimaki.id}`)
    await box.press('Enter')
    await p.locator('.voice-join').waitFor()
    expect(new URL(p.url()).hash).toBe(`#/c/${voice.id}`)
    expect(joined).toBe(false)
    expect(await p.evaluate(() => document.body.dataset.capture)).toBeUndefined()
    await p.goBack()
    expect(await draft.inputValue()).toBe('Unsent note')
  } finally { await f.stop() }
}, 30_000)
