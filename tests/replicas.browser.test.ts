import { openDashboardTab } from './dashboard-tab.ts'
import { expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'

test.skipIf(!behaviour)('copies show age and failed verification in Dashboard and Services, and disappear without a monitor', async () => {
  const f = await startFold()
  try {
    const p = await f.page()
    const at = Date.now()
    const replicas = {
      primary: { ageSeconds: 75, cutAt: at - 75000, level: 'green', verify: { ok: true, at, seconds: 31 } },
      spare: { ageSeconds: 5, cutAt: at - 5000, level: 'red', verify: { ok: false, at, seconds: 8 } },
      remote: { ageSeconds: null, cutAt: null, level: 'red', verify: null },
    }
    let monitored = true
    const services = [{ unit: 'worker.service', name: 'Worker', kind: 'service', status: 'running' }]
    await p.route('**/client/services', route => route.fulfill({ json: { available: true, services, replicas: monitored ? replicas : undefined } }))
    await f.go(p, '#/overview')
    const summary = p.locator('.db .replicas')
    await summary.waitFor()
    expect(await summary.innerText()).toContain('1m ago')
    expect(await summary.innerText()).toContain('Verification failed')
    expect(await summary.innerText()).toContain('No copy reported')
    await openDashboardTab(p, 'Services')
    const details = p.locator('.side-panel .replicas')
    await details.waitFor()
    expect(await details.innerText()).toContain('31s')
    // A new verification is delivered even when not a single service changed.
    const fresh = { primary: { ...replicas.primary, ageSeconds: 420, level: 'amber' } }
    f.hub.events.send('SERVICES_CHANGED', { changed: [], removed: [], replicas: fresh }, { hubOwner: true })
    await expect.poll(() => summary.innerText()).toContain('7m ago')
    expect(await details.innerText()).toContain('7m ago')
    expect(await details.innerText()).not.toContain('Verification failed')
    f.hub.events.send('SERVICES', { services, replicas }, { hubOwner: true })
    await expect.poll(() => details.innerText()).toContain('Verification failed')
    f.hub.events.send('SERVICES_CHANGED', { changed: [], removed: [] }, { hubOwner: true })
    await expect.poll(() => p.locator('.replicas').count()).toBe(0)
    monitored = false
    await p.keyboard.press('Escape')
    await openDashboardTab(p, 'Services')
    await expect.poll(() => p.locator('.replicas').count()).toBe(0)
  } finally { await f.stop() }
}, 60000)

test.skipIf(!behaviour)('only a later restore can clear a failure, independently of new cuts and service updates', async () => {
  const f = await startFold()
  try {
    const p = await f.page()
    const at = 1700000000000
    const copy = (cutAt: number, ok: boolean, proofAt: number) => ({
      cutAt, ageSeconds: 1, level: ok ? 'green' : 'red', verify: { ok, at: proofAt, seconds: 12 },
    })
    const services = [{ unit: 'worker.service', kind: 'service', status: 'running' }]
    const failure = copy(at, false, at)
    let replicas = { spare: failure }
    await p.route('**/client/services', route => route.fulfill({ json: { available: true, services, replicas } }))
    await f.go(p, '#/overview')
    const summary = p.locator('.db .replicas')
    await expect.poll(() => summary.innerText()).toContain('Verification failed')
    // A later GET may still carry old proof. The cut itself did advance.
    replicas = { spare: { ...copy(at + 1000, true, at - 1), ageSeconds: 75 } }
    await openDashboardTab(p, 'Services')
    const details = p.locator('.side-panel .replicas')
    await expect.poll(() => details.innerText()).toContain('1m ago')
    expect(await summary.innerText()).toContain('Verification failed')
    expect(await details.locator('.replica.red').count()).toBe(1)
    // The next full event and delta both advance the cut, but neither beats the failure.
    const full = { spare: { ...copy(at + 2000, true, at), ageSeconds: 130 } }
    f.hub.events.send('SERVICES', { services, replicas: full }, { hubOwner: true })
    await expect.poll(() => details.innerText()).toContain('2m ago')
    expect(await details.innerText()).toContain('Verification failed')
    const delta = { spare: { ...copy(at + 3000, true, at - 1), ageSeconds: 185 } }
    f.hub.events.send('SERVICES_CHANGED', { changed: [], removed: [], replicas: delta }, { hubOwner: true })
    await expect.poll(() => summary.innerText()).toContain('3m ago')
    expect(await details.innerText()).toContain('Verification failed')
    const newer = { spare: copy(at + 4000, true, at + 4000) }
    f.hub.events.send('SERVICES_CHANGED', { changed: [], removed: [], replicas: newer }, { hubOwner: true })
    await expect.poll(() => details.innerText()).toContain('Verified')
    expect(await summary.locator('.replica.green').count()).toBe(1)
  } finally { await f.stop() }
}, 60000)

test.skipIf(!behaviour)('age advances across lost transport and ignores client wall clock changes', async () => {
  const f = await startFold()
  try {
    const p = await f.page()
    await p.clock.install()
    let offline = false
    let close = async () => {}
    await p.routeWebSocket('**/client/events', client => {
      if (offline) return
      const server = client.connectToServer()
      close = async () => { offline = true; await Promise.all([client.close(), server.close()]) }
    })
    const at = 1700000000000
    const replicas = { spare: { cutAt: at, ageSeconds: 15, level: 'green', verify: { ok: true, at: at - 86400000, seconds: 12 } } }
    await p.route('**/client/services', route => offline ? route.abort() : route.fulfill({ json: { available: true, services: [], replicas } }))
    await f.go(p, '#/overview')
    await openDashboardTab(p, 'Services')
    const item = p.locator('.side-panel .replica')
    await item.waitFor()
    await p.clock.setSystemTime(new Date('2044-01-01T00:00:00Z'))
    expect(await item.getAttribute('class')).toContain('green')
    await close()
    await p.clock.fastForward(330000)
    await expect.poll(() => item.innerText()).toContain('5m ago')
    expect(await item.getAttribute('class')).toContain('amber')
    expect(await item.innerText()).toContain('Last verified')
    await p.clock.fastForward(3600000)
    await expect.poll(() => item.innerText()).toContain('1h 5m ago')
    expect(await item.getAttribute('class')).toContain('red')
  } finally { await f.stop() }
}, 60000)

test.skipIf(!behaviour)('a copy that is not made says why, in the same line', async () => {
  const f = await startFold()
  try {
    const p = await f.page()
    const now = Date.now(), days = 9 * 86400 + 1800
    const copy = (ageSeconds: number, level: string, stopped?: object) => ({ cutAt: now - ageSeconds * 1000, ageSeconds, level, verify: null, ...(stopped && { stopped }) })
    let replicas: object = {
      mac: copy(days, 'off', { why: 'off' }),
      studio: copy(days, 'red', { why: 'limit', bytes: 11500000000 }),
      basement: copy(1500, 'amber', { why: 'disk' }),
      attic: copy(2 * 3600, 'red', { why: 'disk' }),
      barn: copy(2 * 3600, 'red', { why: 'away' }),
      loft: copy(1500, 'amber', { why: 'failed' }),
      cellar: copy(47 * 3600 + 120, 'red'),
      shed: copy(48 * 3600, 'red'),
    }
    await p.route('**/client/services', route => route.fulfill({ json: { available: true, services: [], replicas } }))
    await f.go(p, '#/overview')
    const lines = p.locator('.db .replicas .replica')
    const said = () => lines.evaluateAll(all => all.map(el => `${el.className.replace('replica ', '')}${el.querySelector('i') ? ' *' : ''} ${el.querySelector('span')!.textContent}`))
    await expect.poll(said).toEqual([
      'off mac · Switched off · last copy 9d ago',
      'red * studio · Stopped, over its 11.5 GB limit · last copy 9d ago',
      'amber * basement · Waiting, its disk is full · last copy 25m ago',
      'red * attic · Waiting, its disk is full · last copy 2h ago',
      'red * barn · Waiting, it does not answer · last copy 2h ago',
      'amber * loft · Failing, tried again · last copy 25m ago',
      'red * cellar · 47h 2m ago',
      'red * shed · 2d ago',
    ])
    const colour = (level: string) => p.locator(`.db .replica.${level} > span`).first().evaluate(el => getComputedStyle(el).color)
    expect(await colour('off')).toBe(await p.locator('.db .replicas').evaluate(el => getComputedStyle(el).color))
    // Started again, with no new copy yet.
    replicas = { mac: copy(days, 'red') }
    f.hub.events.send('SERVICES_CHANGED', { changed: [], removed: [], replicas }, { hubOwner: true })
    await expect.poll(said).toEqual(['red * mac · 9d ago'])
  } finally { await f.stop() }
}, 60000)
