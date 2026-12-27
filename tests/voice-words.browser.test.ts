// The words of a voice note come right after it, while the note's own "sending" line still folds away: its pictures go down to make
// room for them, from where they stand. A height on a way of its own let everything else change at once.
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold, pictures: string[] = []
// WebKit here has no microphone.
const speaks = behaviour && engine === 'chromium'

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  await says(['delivery', 'voice-marks'])
  // It answers in these tests as they say.
  f.demo.bot.removeAllListeners('messageCreate')
  const dir = path.join(f.hub.options.paths.root, 'pictures')
  fs.mkdirSync(dir)
  pictures = await Promise.all(['#c2410c', '#0f766e', '#4338ca'].map(async (background, i) => {
    const file = path.join(dir, `shot-${i + 1}.png`)
    await sharp({ create: { width: 600, height: 900, channels: 3, background } }).png().toFile(file)
    return file
  }))
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

/** What the machine's bot can do, as it says so itself. */
async function says(features: string[]) {
  const said = await fetch(`${f.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ features }) })
  expect(said.status).toBe(200)
  f.hub.events.send('MACHINES_UPDATE', await f.hub.sessions.machines(), { hubOwner: true })
}

function microphone() {
  navigator.mediaDevices.getUserMedia = async () => {
    const audio = new AudioContext(), sound = audio.createOscillator(), out = audio.createMediaStreamDestination()
    sound.connect(out)
    sound.start()
    await audio.resume()
    ;(window as unknown as { sound: MediaStream }).sound = out.stream
    return out.stream
  }
}
type Size = 'phone' | 'desktop' | { width: number; height: number }
async function open(size: Size, ready?: (p: Page) => Promise<unknown>) {
  const touch = size !== 'desktop'
  const p = await f.page(size, {}, { touch, ios: touch })
  await ready?.(p)
  await p.context().addInitScript(microphone)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator('.composer textarea').waitFor()
  before.set(p, (await last(p)).id)
  return p
}
const pick = async (p: Page, n = 2) => {
  await p.locator('.composer > input[type=file]').first().setInputFiles(pictures.slice(0, n))
  await expect.poll(() => p.locator(':is(.upload-thumb, .upload-tile):not(.busy)').count()).toBe(n)
}
type Sent = { id: string; flags?: number; content: string; attachments: { filename: string; content_type?: string; duration_secs?: number }[]; voice_marks?: { at: number; n: number }[] }
const last = (p: Page) => p.evaluate(async (id) => ((await fetch(`/client/channels/${id}/messages`).then((r) => r.json())) as { messages: Sent[] }).messages.at(-1)!, f.demo.thread.id)
/** What the hub has since this page was opened. */
const before = new WeakMap<Page, string>()

for (const late of [false, true]) test.skipIf(!speaks)(`a voice note over pictures is sent, and its words come ${late ? 'as its sending line is nearly gone' : 'at once'}: the pictures stay where they are`, async () => {
  const p = await open('desktop')
  try {
    await pick(p)
    await p.locator('.composer .mic').click()
    await expect.poll(() => p.locator('.upload-number').allTextContents()).toEqual(['1', '2'])
    await p.waitForTimeout(1200)
    const channel = await f.demo.bot.channels.fetch(f.demo.thread.id) as ThreadChannel
    const note = new Promise<string>((done) => { f.demo.bot.once('messageCreate', (m) => done(m.id)) })
    // Where its first picture stands, frame by frame, before its words are there and from then on.
    await p.evaluate(() => {
      const w = window as unknown as { stood: number[]; stands: number[][] }
      w.stands = []
      const notes = () => [...document.querySelectorAll('.chat-history .message')].filter((m) => m.querySelector('.voice-message')), had = new Set(notes())
      const each = () => requestAnimationFrame(() => {
        const last = new ResizeObserver(() => {
          last.disconnect()
          const row = notes().findLast((m) => !had.has(m)), cell = row?.querySelector('.media-cell')?.getBoundingClientRect().top
          // They come down with the line that folds under them, which is its own way.
          const at = cell === undefined ? undefined : [cell, cell + (row!.querySelector<HTMLElement>('.send-waiting')?.getBoundingClientRect().height ?? 0)]
          if (at && row!.querySelector('.voice-transcript')) w.stands.push(at)
          else if (at) w.stood = at
          each()
        })
        last.observe(document.body)
      })
      each()
    })
    await p.keyboard.press('Enter')
    const id = await note
    await p.locator(`#m-${id}`).waitFor()
    // Its line folds slowly here, so that the words come to its end.
    if (late) await p.waitForFunction((id) => {
      const line = document.querySelector<HTMLElement>(`#m-${id} .send-waiting.leaving`)
      for (const run of line?.getAnimations() ?? []) run.playbackRate = 0.4
      return line && line.offsetHeight <= 3
    }, id, { polling: 'raf' })
    await channel.send({ content: '-# » **owner:** The total jumps here when I add a coupon, and this button is cut off.', reply: { messageReference: id } })
    await p.locator(`#m-${id} .voice-transcript`).waitFor()
    await p.waitForTimeout(600)
    const { stood, stands } = await p.evaluate(() => { const { stood, stands } = window as unknown as { stood: number[]; stands: number[][] }; return { stood, stands } })
    expect(Math.min(...stands[0]!.map((at, i) => Math.abs(at - stood[i]!))), `${stood}, then ${stands.slice(0, 4).join(' | ')}`).toBeLessThan(3)
  } finally { await p.context().close() }
}, 60_000)
