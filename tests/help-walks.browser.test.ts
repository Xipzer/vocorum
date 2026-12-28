// Every "Show me" of Help, gone on the real app as a person goes it (help-walk-kit.ts): on a computer and on an iPhone, and in WebKit too
// with FOLD_ENGINE=webkit. A step that names a control nobody finds, or a page that names one that is nowhere on the way, is red here.
import { webkit } from 'playwright-webkit'
import { chromium, type Browser } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN } from '../scripts/demo-hub.ts'
import { pieces, stepsOf, TOPICS } from '../src/help/topics.ts'
import { engine, executablePath, IOS_USER_AGENT, iosApp, ready, screenBars, signedContext, webkitEnv, webkitRun } from './fold-kit.ts'
import { goThrough, hasAll, type Gone } from './help-walk-kit.ts'
import { startHelpHub } from './help-hub.ts'
import { inTurn, TestDevice } from './helpers.ts'

let hub: Awaited<ReturnType<typeof startHelpHub>>, browser: Browser, origin: string
const cookies = {} as Record<'computer' | 'touch', string>
beforeAll(async () => {
  if (!ready) return
  hub = await startHelpHub()
  origin = `http://localhost:${hub.hub.port}`
  browser = engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun, env: webkitEnv }) as unknown as Browser : await chromium.launch({ executablePath })
  for (const device of ['computer', 'touch'] as const) {
    const paired = new TestDevice(hub.hub, { 'tailscale-user-login': LOGIN })
    await paired.pair(await hub.hub.store.createPairing(device))
    cookies[device] = paired.cookie!
  }
}, 120_000)
afterAll(async () => { await browser?.close(); await hub?.stop() })

async function open(device: 'computer' | 'touch') {
  const touch = device === 'touch'
  const context = await browser.newContext({
    viewport: touch ? { width: 440, height: 956 } : { width: 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce',
    extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, ...(touch && { isMobile: true, hasTouch: true, userAgent: IOS_USER_AGENT.phone }),
  })
  await signedContext(context, cookies[device], origin, LOGIN)
  if (touch) await iosApp(context, origin, 'phone')
  await hasAll(context)
  const p = await context.newPage()
  p.setDefaultTimeout(10_000)
  if (touch && engine === 'chromium') await screenBars(p, { top: 59, bottom: 34 })
  return p
}

/** The way of one topic; null where it has none, or this hub does not have it. */
async function way(device: 'computer' | 'touch', t: (typeof TOPICS)[number]): Promise<Gone | null> {
  const p = await open(device), touch = device === 'touch'
  try {
    await p.goto(`${origin}/#/c/${hub.busy.id}`)
    await p.locator('.app > .chat .message').first().waitFor()
    await p.goto(`${origin}/#/x/help/${t.id}`)
    await p.locator('.help-words h1').waitFor()
    await p.waitForTimeout(250)
    if (!await p.locator('.help-show').count()) return null
    return await goThrough(p, t.id, { touch, names: stepsOf(t, device).flatMap(pieces).flatMap((x) => ('name' in x ? [x.name] : [])) })
  } catch (e) {
    return { id: t.id, wrong: [`threw ${(e as Error).message.slice(0, 200)}`], trail: [] }
  } finally { await p.context().close() }
}
// These write into the same thread, or make something: one after the other.
const ALONE = ['queue', 'add', 'fork', 'first-job', 'project']
// What the made-up hub has not (a bot of Discord's, the app on this device), or what is no way on that device.
const NOT_HERE = ['lock', 'docked', 'both']

test.skipIf(!ready).each(['computer', 'touch'] as const)('every "Show me" arrives, and every control it names is there: %s', async (device) => {
  const gone: Gone[] = [], none: string[] = [], topics = inTurn(TOPICS, 12)
  const go = async (t: (typeof TOPICS)[number]) => {
    let one = await way(device, t)
    // A loaded machine draws late: what is truly gone is gone twice.
    if (one?.wrong.length) one = await way(device, t)
    if (one) gone.push(one)
    else none.push(t.id)
    if (ALONE.includes(t.id)) await hub.clearQueue()
  }
  const calm = topics.filter((t) => !ALONE.includes(t.id))
  await Promise.all([0, 1, 2, 3].map(async () => { for (let t; (t = calm.shift());) await go(t) }))
  for (const t of topics.filter((one) => ALONE.includes(one.id))) await go(t)
  expect(gone.filter((g) => g.wrong.length).map((g) => `${g.id}: ${g.wrong.join(' | ')}\n    after ${g.trail.join(' > ')}`)).toEqual([])
  const NO_WAY = ['voice-point', 'voice-note', 'jobs', 'ask', 'briefing', 'leave', 'talk-away', 'speed', 'on-this-computer', 'friend-agents', ...NOT_HERE, device === 'computer' ? 'hold' : 'keys']
  expect(none.sort()).toEqual(NO_WAY.filter((id) => topics.some((t) => t.id === id)).sort())
}, 600_000)
