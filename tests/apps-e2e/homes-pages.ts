// One app at two hubs that hand out signed pages (docs/ui-bundles.md): each runs its own hub's, whatever the other offers.
//   homes.ts --platform linux --app <built with --features two-hubs and VOCORUM_UI_PUBKEY> --pages --key <the matching private key, PEM> --dist <the built web app>
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import type { Kit, Page } from './homes.ts'
import { signPage } from './sign-page.ts'

type Ui = { builtin: number; running?: number | null; ready?: number | null }
export async function pages({ A, B, on, until, state, list, check, again }: Kit & { again(): Promise<void> }, from: { key: string; dist: string }) {
  const ui = async (page: Page) => (await on<Ui>(page, `fetch('/app/info', { cache: 'no-store' }).then(async (r) => (await r.json()).ui)`))!
  const marker = (page: Page) => on<string>(page, `document.documentElement.dataset.uiMarker`)
  const key = crypto.createPrivateKey(fs.readFileSync(from.key))
  const said = async () => { const [a, b] = [await ui('own'), await ui('further')]; return `his own hub's page ${a.running ?? `${a.builtin}, built in`}; the other's ${b.running ?? `${b.builtin}, built in`}` }
  const offer = (side: typeof A, seq: number, marker: string) => { signPage({ folder: side.pages, dist: from.dist, key, seq, marker }); return seq }
  // As fresh.ts moves a page when he pressed Update: what he does not wait for gives way to his line for two minutes.
  const move = async (page: Page, n: number) => {
    await until(`page ${n} lies ready`, () => on<boolean>(page, `window.__TAURI_INTERNALS__.invoke('ui_pending', { now: true }).then((seq) => seq === ${n})`), 60)
    await on(page, `window.__TAURI_INTERNALS__.invoke('ui_apply').then(() => { setTimeout(() => location.reload(), 50); return 1 })`)
    await until(`page ${n} runs and has drawn`, async () => (await ui(page)).running === n && (await state(page))?.text.includes('work'), 60)
  }
  const both = async (own: number | null, further: number | null) => assert.deepEqual([(await ui('own')).running ?? null, (await ui('further')).running ?? null], [own, further])

  await check('a second hub is added, and both show the page built in', async () => {
    assert.deepEqual(await on('own', `window.__TAURI_INTERNALS__.invoke('hub_add', ${JSON.stringify({ link: await B.link('of B'), name: 'Bob' })}).then((v) => ({ v }), (e) => ({ e: String(e) }))`), { v: null })
    await until('the further hub signed in', async () => (await state('further'))?.text.includes('work'), 60)
    await both(null, null); return said()
  })
  let n = 0, m = 0
  await check('the other hub hands out a public page: only its own page changes', async () => { m = offer(B, 1, 'public'); await move('further', m); await both(null, m); return said() })
  await check('his own hub hands out ours, with a higher number: the other keeps the public one', async () => { n = offer(A, 11, 'own'); await on('own', `window.__TAURI_INTERNALS__.invoke('hub_show', { id: 'own' }).then(() => 1, () => 1)`); await move('own', n); await both(n, m); return said() })
  await check('each draws its own page', async () => { const drawn = [await marker('own'), await marker('further')]; assert.deepEqual(drawn, ['own', 'public']); return drawn.join(', ') })
  await check('the other hub hands out a very high number: his own still takes the next of ours', async () => {
    const id = (await list()).find((h) => !h.own)!.id
    await on('own', `window.__TAURI_INTERNALS__.invoke('hub_show', { id: ${JSON.stringify(id)} }).then(() => 1, () => 1)`)
    m = offer(B, 5000, 'high'); await move('further', m); n = offer(A, 12, 'own-later'); await on('further', `window.__TAURI_INTERNALS__.invoke('hub_show', { id: 'own' }).then(() => 1, () => 1)`); await move('own', n); await both(n, m); return said()
  })
  await check('after a new start each has its own again', async () => { await again(); await on('own', `window.__TAURI_INTERNALS__.invoke('hub_show', { id: ${JSON.stringify((await list()).find((h) => !h.own)!.id)} }).then(() => 1, () => 1)`); await until('both pages', async () => { await both(n, m); return true }, 60); return said() })
}
