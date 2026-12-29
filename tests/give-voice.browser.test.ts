// "Give to my agent…" with his voice (R199): one voice note, the thread named in its words. The microphone stands there only
// where that agent's computer takes both in one message.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, ready, startFold, still, type Fold } from './fold-kit.ts'

// WebKit on Linux has no microphone to give a test.
const check = test.skipIf(!ready || engine === 'webkit')
let f: Fold, other: { id: string }, able = true
beforeAll(async () => {
  if (!ready || engine === 'webkit') return
  f = await startFold({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  const t = await f.demo.website.threads.create({ name: 'Website redesign' })
  await t.send('The new page is ready.\n*website ⋅ main ⋅ 2m 10s ⋅ 12% ⋅ claude-opus-5*')
  other = t
  const machines = f.hub.sessions.machines.bind(f.hub.sessions)
  f.hub.sessions.machines = async (...a: Parameters<typeof machines>) => (await machines(...a)).map((m) => ({ ...m, ...(able && { features: ['reads-threads'] }) }))
}, 120_000)
afterAll(async () => { await f?.stop() })

type Sent = { to: string; nonce?: string; content: string; voice?: boolean; attachmentIds?: string[]; delivery?: string }
// Sent by the page, or told to the hub before its files are up; the same note may come both ways.
const hears = (page: Pick<Page, 'route'>, sent: Sent[]) => page.route(/\/channels\/\d+\/messages(\/when-uploaded)?$/, async (r) => {
  const said = r.request().method() === 'POST' ? r.request().postDataJSON() : null
  if (said && !sent.some((s) => s.nonce === said.nonce)) sent.push({ to: new URL(r.request().url()).pathname.split('/channels/')[1]!.split('/')[0]!, ...said })
  await r.continue()
})
async function open(size: 'phone' | 'desktop') {
  const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
  const sent: Sent[] = []
  await hears(p, sent)
  await f.go(p, `#/c/${other.id}`)
  if (size === 'phone') await f.go(p, '#/channels')
  const card = p.getByRole('dialog', { name: 'Give to my agent' })
  const start = async () => {
    const row = p.locator(`.sidebar [data-nav="${f.demo.thread.id}"]`).first()
    if (size === 'phone') await row.dispatchEvent('contextmenu'); else await row.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Give to my agent…' }).click()
    await card.waitFor()
  }
  return { p, sent, card, start, mic: card.getByRole('button', { name: 'Record voice message' }), go: card.getByRole('button', { name: 'Send' }), bin: card.getByRole('button', { name: 'Discard voice message' }) }
}
const spoke = (p: Page, card: Locator, seconds: number) => expect.poll(() => card.locator('.recording-label .num').innerText(), { timeout: 20_000 }).toBe(`0:0${seconds}`).then(() => p.waitForTimeout(200))

check('on a phone: the microphone, Send; one note with the thread named in it, and its row says so', async () => {
  const { p, sent, card, start, mic, go } = await open('phone')
  await start()
  await p.waitForTimeout(400)
  await still(p, 'voice-card')
  await mic.tap()
  await spoke(p, card, 2)
  await still(p, 'voice-recording')
  await go.tap()
  await p.getByText('Sending to Website redesign').waitFor()
  expect(sent).toEqual([])
  await expect.poll(() => sent.length, { timeout: 20_000 }).toBe(1)
  expect(sent[0]).toMatchObject({ to: other.id, voice: true, content: `Look at <#${f.demo.thread.id}>.` })
  await p.getByText('Sent to Website redesign').waitFor({ timeout: 15_000 })
  expect(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('vocorum.voice-words')))).toEqual([])
  const kept = await f.hub.twin.prisma.message.findFirstOrThrow({ where: { channelId: other.id }, orderBy: { id: 'desc' } })
  expect(kept.content).toBe(`Look at <#${f.demo.thread.id}>.`)
  await p.locator('.snackbar').getByRole('button', { name: 'Open' }).tap()
  const row = p.locator('.message', { has: p.locator('.voice-message') }).last()
  await row.locator('.mention', { hasText: f.demo.thread.name }).waitFor()
  await p.waitForTimeout(500)
  await still(p, 'voice-sent')
  await p.context().close()
}, 90_000)

check('Undo gives the recording back: it is there when he opens the card again, to send or to drop', async () => {
  const { p, sent, card, start, mic, go, bin } = await open('phone')
  await start()
  await mic.tap()
  await spoke(p, card, 1)
  await go.tap()
  await p.locator('.snackbar').getByRole('button', { name: 'Undo' }).tap()
  await start()
  await card.getByText('Voice note 0:01').waitFor()
  await p.waitForTimeout(400)
  await still(p, 'voice-back')
  await go.tap()
  await p.locator('.snackbar').getByRole('button', { name: 'Undo' }).tap()
  await start()
  await bin.tap()
  await mic.waitFor()
  await p.waitForTimeout(5500)
  expect(sent).toEqual([])
  // Dropped for good: the chat's own box has no unsent note of it.
  await p.reload()
  await f.go(p, `#/c/${other.id}`)
  await p.locator('.composer textarea').waitFor()
  await p.waitForTimeout(800)
  expect(await p.locator('.voice-recovery-copy').count()).toBe(0)
  await p.context().close()
}, 90_000)

check('the bin by mistake: Undo puts the recording back into the card, while he speaks and when it stands there', async () => {
  const { p, sent, card, start, mic, go, bin } = await open('phone')
  const undo = p.locator('.snackbar', { hasText: 'Recording discarded' }).getByRole('button', { name: 'Undo' })
  await start()
  await mic.tap()
  await spoke(p, card, 2)
  await bin.tap()
  await mic.waitFor()
  await p.waitForTimeout(400)
  await still(p, 'voice-dropped')
  await undo.tap()
  await card.getByText('Voice note 0:02').waitFor()
  await bin.tap()
  await mic.waitFor()
  await undo.tap()
  await card.getByText('Voice note 0:02').waitFor()
  expect(sent).toEqual([])
  await go.tap()
  await expect.poll(() => sent.length, { timeout: 20_000 }).toBe(1)
  expect(sent[0]).toMatchObject({ to: other.id, voice: true, content: `Look at <#${f.demo.thread.id}>.` })
  await p.getByText('Sent to Website redesign').waitFor({ timeout: 15_000 })
  // Once: nothing of it waits in that chat's own box.
  await p.reload()
  await f.go(p, `#/c/${other.id}`)
  await p.locator('.composer textarea').waitFor()
  await p.waitForTimeout(800)
  expect(await p.locator('.voice-recovery').count()).toBe(0)
  await p.context().close()
}, 90_000)

check('the app is ended before it left: the note comes back in that chat unsent, and sent from there it still names the thread', async () => {
  const { p, sent, card, start, mic, go } = await open('phone')
  await start()
  await mic.tap()
  await spoke(p, card, 1)
  await go.tap()
  await card.waitFor({ state: 'detached' })
  // Ended, not left: a page that goes away by itself sends what it holds.
  const context = p.context(), cdp = await context.newCDPSession(p), ended = p.waitForEvent('crash')
  void cdp.send('Page.crash').catch(() => {})
  await ended
  const back = await context.newPage()
  const again: Array<{ to: string; voice?: boolean; content: string }> = []
  await hears(back, again)
  await f.go(back, `#/c/${other.id}`)
  await back.locator('.voice-recovery').waitFor()
  expect(sent).toEqual([])
  await still(back, 'voice-ended')
  await back.locator('.voice-recovery').getByRole('button', { name: 'Retry' }).tap()
  await expect.poll(() => again.map((s) => [s.to, s.voice, s.content]), { timeout: 20_000 }).toEqual([[other.id, true, `Look at <#${f.demo.thread.id}>.`]])
  await context.close()
}, 90_000)

check('by keyboard: Escape drops the recording and leaves the card, Enter sends it', async () => {
  const { p, sent, card, start, mic } = await open('desktop')
  await start()
  await mic.press('Enter')
  await spoke(p, card, 1)
  await p.keyboard.press('Escape')
  await mic.waitFor()
  expect(await card.isVisible()).toBe(true)
  await mic.press('Enter')
  await spoke(p, card, 1)
  await p.locator('body').press('Enter')
  await card.waitFor({ state: 'detached' })
  await expect.poll(() => sent.map((s) => [s.to, s.voice, s.content]), { timeout: 20_000 }).toEqual([[other.id, true, `Look at <#${f.demo.thread.id}>.`]])
  await p.context().close()
}, 90_000)

check('no microphone where that computer would drop the words beside it', async () => {
  able = false
  const { p, start, mic, go } = await open('desktop')
  await start()
  expect(await go.isEnabled()).toBe(true)
  expect(await mic.count()).toBe(0)
  able = true
  await p.context().close()
}, 60_000)

check('the microphone stops by itself: the card keeps what was said as a note and says why, to drop or to send', async () => {
  const { p, sent, card, start, mic, go, bin } = await open('phone')
  await p.evaluate(() => {
    const devices = navigator.mediaDevices, ask = devices.getUserMedia.bind(devices)
    devices.getUserMedia = async (c) => Object.assign(window, { heard: await ask(c) }).heard
  })
  const unplug = () => p.evaluate(() => { for (const t of (window as unknown as { heard: MediaStream }).heard.getTracks()) { t.stop(); t.dispatchEvent(new Event('ended')) } })
  await start()
  await mic.tap()
  await spoke(p, card, 2)
  await unplug()
  await card.getByText('Voice note 0:02').waitFor()
  await card.getByText('The microphone stopped.').waitFor()
  await p.waitForTimeout(400)
  await still(p, 'voice-cut')
  await bin.tap()
  await mic.waitFor()
  expect(await card.getByText('The microphone stopped.').count()).toBe(0)
  await mic.tap()
  await spoke(p, card, 1)
  await unplug()
  await card.getByText('Voice note 0:01').waitFor()
  await go.tap()
  await expect.poll(() => sent.length, { timeout: 20_000 }).toBe(1)
  expect(sent[0]).toMatchObject({ to: other.id, voice: true, content: `Look at <#${f.demo.thread.id}>.` })
  await p.getByText('Sent to Website redesign').waitFor({ timeout: 15_000 })
  // Neither the one he dropped nor the one he sent stands unsent in that chat.
  await f.go(p, `#/c/${other.id}`)
  await p.locator('.composer textarea').waitFor()
  await p.waitForTimeout(800)
  expect(await p.locator('.voice-recovery').count()).toBe(0)
  await p.reload()
  await p.locator('.composer textarea').waitFor()
  await p.waitForTimeout(800)
  expect(await p.locator('.voice-recovery').count()).toBe(0)
  await p.context().close()
}, 90_000)

check('Undo while he speaks to another agent leaves that recording its own: it goes where he began it', async () => {
  const second = await f.demo.website.threads.create({ name: 'Shop prices' })
  await second.send('The prices are in.\n*website ⋅ main ⋅ 2m 10s ⋅ 12% ⋅ claude-opus-5*')
  const { p, sent, card, start, mic, go, bin } = await open('phone')
  const chosen = card.getByRole('option', { selected: true })
  await start()
  await mic.tap()
  await spoke(p, card, 2)
  await bin.tap()
  await mic.waitFor()
  await card.getByRole('textbox', { name: 'Search agents' }).fill('Shop prices')
  await card.getByRole('option', { name: /Shop prices/ }).tap()
  await expect.poll(() => chosen.innerText()).toContain('Shop prices')
  await mic.tap()
  await card.locator('.rec-dot').waitFor()
  await p.locator('.snackbar', { hasText: 'Recording discarded' }).getByRole('button', { name: 'Undo' }).tap()
  await spoke(p, card, 1)
  expect(await chosen.innerText()).toContain('Shop prices')
  // Dropped too, it leaves the card to the one taken back.
  await bin.tap()
  await card.getByText('Voice note 0:02').waitFor()
  expect(await chosen.innerText()).toContain('Website redesign')
  await bin.tap()
  await card.getByRole('textbox', { name: 'Search agents' }).fill('Shop prices')
  await card.getByRole('option', { name: /Shop prices/ }).tap()
  await mic.tap()
  await card.locator('.rec-dot').waitFor()
  await p.locator('.snackbar', { hasText: 'Recording discarded' }).getByRole('button', { name: 'Undo' }).tap()
  await spoke(p, card, 1)
  await go.tap()
  await expect.poll(() => sent.length, { timeout: 20_000 }).toBe(1)
  expect(sent[0]).toMatchObject({ to: second.id, voice: true })
  // The one he took back is in the card when he opens it again.
  await start()
  await card.getByText('Voice note 0:02').waitFor()
  await p.context().close()
}, 90_000)
