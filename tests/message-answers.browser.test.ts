import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const received: string[] = []
const ask = '**Permission required**\n**Type:** `read`\n**Pattern:** `sample.txt`'
const button = (custom_id: string, label: string, style = 2) => ({ type: 2, custom_id, label, style })
const row = (...components: unknown[]) => ({ type: 1, components })
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  f.demo.bot.removeAllListeners('interactionCreate')
  f.demo.bot.on('interactionCreate', async interaction => {
    if (!interaction.isMessageComponent()) return
    received.push(interaction.customId)
    const content = interaction.isStringSelectMenu() ? `Selected: ${interaction.values.join(', ')}`
      : interaction.customId.startsWith('perm:') ? `${ask}\n✓ _Accepted_`
      : '-# clicked "Publish"'
    await interaction.update({ content, components: [] })
  })
}, 90000)
afterAll(async () => { if (f) await f.stop() })

for (const phone of [false, true]) test.skipIf(!ready)(`Resume and ordinary controls share one pending answer (${phone ? 'phone app' : 'desktop'})`, async () => {
  const t = await f.demo.kimaki.threads.create({ name: `Resume controls ${phone}` })
  const select = (custom_id: string) => row({ type: 3, custom_id, placeholder: 'Choose model', options: [{ label: 'Sample one', value: 'a/one' }, { label: 'Sample two', value: 'b/two' }] })
  const pure = await t.send({ content: '-# ✗ Service paused.', components: [select('run-resume:b1:blocked')] } as never)
  const shared = 'run-resume:b2:wait'
  const mixed = await t.send({ content: '-# ✗ Service paused.', components: [row(button(shared, 'Retry now')), select(shared), row(button('other', 'Other action'))] } as never)
  const p = await f.page(phone ? 'phone' : 'desktop', {}, { ios: phone })
  let release = () => {}, posts = 0
  const gate = () => new Promise<void>(resolve => { release = resolve })
  let wait = gate()
  const said = p.locator('.snackbar.bad:not([data-gone])')
  await p.route('**/client/interactions', async route => {
    posts++
    await wait
    await route.fulfill({ json: { acknowledged: false } })
  })
  try {
    await f.go(p, `#/c/${t.id}`)
    const one = p.locator(`#m-${pure.id}`), two = p.locator(`#m-${mixed.id}`)
    const choice = one.locator('.select-trigger'), other = two.getByText('Other action', { exact: true })
    await choice.click()
    await p.getByRole('option', { name: 'Sample one' }).click()
    await expect.poll(() => posts).toBe(1)
    expect.soft(await choice.getAttribute('aria-busy')).toBe('true')
    expect(await other.isEnabled()).toBe(true)
    await choice.evaluate((el: HTMLButtonElement) => el.click())
    if (await p.getByRole('option', { name: 'Sample two' }).isVisible()) await p.getByRole('option', { name: 'Sample two' }).click()
    release()
    await expect.poll(() => said.count(), { timeout: 3000 }).toBe(1)
    expect(posts).toBe(1)
    // The note is drawn first, the button a few milliseconds after it.
    await expect.poll(() => choice.getAttribute('aria-busy')).toBe('false')
    wait = gate()
    const retry = two.locator('.resume-buttons button'), model = two.locator('.select-trigger')
    await model.click()
    await p.getByRole('option', { name: 'Sample two' }).click()
    await expect.poll(() => posts).toBe(2)
    expect(await model.getAttribute('aria-busy')).toBe('true')
    expect(await retry.isDisabled()).toBe(true)
    expect(await retry.getAttribute('aria-busy')).toBeNull()
    expect(await other.isDisabled()).toBe(true)
    release()
    await expect.poll(() => model.isEnabled()).toBe(true)
    await expect.poll(() => said.count()).toBe(1)
    wait = gate()
    await other.click()
    await expect.poll(() => posts).toBe(3)
    expect(await model.isDisabled()).toBe(true)
    expect(await retry.isDisabled()).toBe(true)
    release()
    await expect.poll(() => model.isEnabled()).toBe(true)
    await expect.poll(() => said.count()).toBe(1)
    expect(posts).toBe(3)
  } finally { release(); await p.context().close() }
}, 45_000)

for (const mode of ['desktop', 'phone', 'tablet'] as const) {
  test.skipIf(!ready)(`${mode}: one answer per pending prompt; a refusal leaves the original choice available`, async () => {
    const t = await f.demo.kimaki.threads.create({ name: `Review ${mode}` })
    const publish = await t.send({ content: 'Choose a destination', components: [
      row(button('publish', 'Publish', 3), button('later', 'Hold'), button('discard', 'Discard', 4)),
      row({ type: 3, custom_id: 'destination', placeholder: 'Destination', options: [{ label: 'Preview', value: 'preview' }] }),
    ] } as never)
    const permission = await t.send({ content: ask, components: [row(button('perm:sample:once', 'Accept', 3))] } as never)
    const other = await t.send({ content: 'Ready to publish?', components: [row(button('go', 'Publish', 3))] } as never)
    const touch = mode !== 'desktop'
    const p = await f.page(mode === 'tablet' ? { width: 1024, height: 768 } : mode, {}, { touch, ios: touch })
    const start = received.length
    const prompt = p.locator(`#m-${publish.id}`)
    const card = p.locator(`#m-${permission.id}`)
    const choice = p.locator(`#m-${other.id}`)
    const capture = async (key: string) => {
      if (!stage) return
      for (const theme of ['vocorum', 'dark']) {
        await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
        await p.screenshot({ path: `${shots}/${stage}-${mode}-${theme}-${key}.png`, animations: 'disabled' })
      }
    }
    let release = () => {}, posts = 0
    const wait = new Promise<void>(resolve => { release = resolve })
    await p.route('**/client/interactions', async route => {
      posts++
      if (posts === 1) return route.fulfill({ json: { acknowledged: false } })
      if (posts === 2) await wait
      await route.continue()
    })
    try {
      await f.go(p, `#/c/${t.id}`)
      const accept = card.getByRole('button', { name: 'Accept', exact: true })
      await accept.waitFor()
      await capture('open')
      expect.soft((await card.locator('.approval-actions button').allInnerTexts()).map(t => t.trim())).toEqual(['Accept'])
      const refusal = p.waitForResponse('**/client/interactions')
      await accept.click()
      await (await refusal).finished()
      await expect.poll(() => accept.isEnabled()).toBe(true)
      await capture('timeout')
      expect.soft(await p.locator('.snackbar.bad:not([data-gone])').count()).toBe(1)
      expect(await accept.isEnabled()).toBe(true)
      expect(received.length).toBe(start)
      await prompt.locator('.select-trigger').click()
      await p.getByRole('option', { name: 'Preview' }).click()
      await expect.poll(() => posts).toBe(2)
      const sibling = prompt.getByRole('button', { name: 'Publish' })
      await sibling.evaluate(el => (el as HTMLButtonElement).click())
      await capture('pending')
      expect.soft(await sibling.isDisabled()).toBe(true)
      expect.soft(posts).toBe(2)
      release()
      await prompt.getByText('Selected: preview').waitFor()
      await accept.click()
      await card.locator('.approval-outcome', { hasText: 'Accepted' }).waitFor()
      await choice.getByRole('button', { name: 'Publish' }).click()
      await choice.locator('.clicked-marker').waitFor()
      await capture('answered')
      await p.reload()
      await choice.locator('.clicked-marker').waitFor()
      expect(await choice.innerText()).toContain('Publish')
      expect(await prompt.innerText()).toContain('Selected: preview')
      expect(await card.locator('.approval-outcome').innerText()).toContain('Accepted')
      expect(received.slice(start)).toEqual(['destination', 'perm:sample:once', 'go'])
      expect(posts).toBe(4)
    } finally { release(); await p.context().close() }
  }, 45000)
}
