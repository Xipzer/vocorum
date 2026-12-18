// Moving a role up or down in Server settings › Roles, against the real test hub: two roles that share
// a position (left by an older shell's single-role move) still swap, and a server whose positions have
// gaps (a deleted role) takes the move without a false "Roles changed".
import { expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

const call = (p: Page, path: string, method: string, body?: unknown) => p.evaluate(async ([path, method, body]) => {
  const r = await fetch(path as string, { method: method as string, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return r.ok ? r.json().catch(() => null) : Promise.reject(new Error(`${method} ${path}: ${r.status}`))
}, [path, method, body] as const)

test.skipIf(!ready)('a tied pair swaps, and a server with gaps takes the move without a false error', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    // WebKit's socket to the test hub goes through the paired route, so the new roles reach the page.
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    const guild = f.demo.website.guildId
    const roles = `/client/guilds/${guild}/roles`
    const make = async (name: string) => (await call(p, roles, 'POST', { name }) as { id: string; position: number })
    const gone = await make('Sample gone')
    const lower = await make('Sample lower'), upper = await make('Sample upper')
    await call(p, `${roles}/${gone.id}`, 'DELETE')
    // An older shell's single move puts the upper one on the lower one's position.
    await call(p, `${roles}/${upper.id}`, 'PATCH', { position: lower.position })
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server settings', exact: true }).click()
    const layer = p.getByRole('dialog', { name: 'Server settings' })
    await layer.getByRole('button', { name: 'Roles', exact: true }).click()
    const names = () => layer.locator('.settings-channel .settings-label').allInnerTexts()
    const order = async () => (await names()).filter(n => n.startsWith('Sample '))
    const [first, second] = await order()
    await layer.getByRole('button', { name: `Move ${second} up`, exact: true }).click()
    await expect.poll(order).toEqual([second, first])
    await layer.getByRole('button', { name: `Move ${second} down`, exact: true }).click()
    await expect.poll(order).toEqual([first, second])
    await p.waitForTimeout(300)
    expect(await layer.getByText('Roles changed').count()).toBe(0)
  } finally { await f.stop() }
}, 40_000)

test.skipIf(!ready)('a server with a gap below (a deleted role) takes a plain swap without a false error', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    // WebKit's socket to the test hub goes through the paired route, so the new roles reach the page.
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    const roles = `/client/guilds/${f.demo.website.guildId}/roles`
    const gone = await call(p, roles, 'POST', { name: 'Sample gone' }) as { id: string }
    await call(p, roles, 'POST', { name: 'Sample lower' })
    await call(p, roles, 'POST', { name: 'Sample upper' })
    await call(p, `${roles}/${gone.id}`, 'DELETE')
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server settings', exact: true }).click()
    const layer = p.getByRole('dialog', { name: 'Server settings' })
    await layer.getByRole('button', { name: 'Roles', exact: true }).click()
    const order = async () => (await layer.locator('.settings-channel .settings-label').allInnerTexts()).filter(n => n.startsWith('Sample '))
    await expect.poll(order).toEqual(['Sample upper', 'Sample lower'])
    await layer.getByRole('button', { name: 'Move Sample lower up', exact: true }).click()
    await expect.poll(order).toEqual(['Sample lower', 'Sample upper'])
    await p.waitForTimeout(300)
    expect(await layer.getByText('Roles changed').count()).toBe(0)
  } finally { await f.stop() }
}, 40_000)
