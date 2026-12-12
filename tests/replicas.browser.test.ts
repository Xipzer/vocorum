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
    await p.locator('.services-button').click()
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
    await p.locator('.services-button').click()
    await expect.poll(() => p.locator('.replicas').count()).toBe(0)
  } finally { await f.stop() }
}, 60000)
