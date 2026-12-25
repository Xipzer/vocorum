// Passwords and keys in the chat stand as dots, and one press shows the value (web/src/markdown.tsx, src/hidden-words.ts).
// HUB_SCREENSHOTS and FOLD_SHOTS take it in both themes, on a desktop and a phone, before and after the press.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const VALUE = 'hunter2x9', OTHER = 'plum-42-river'
async function chat(size: 'desktop' | 'phone' = 'desktop', theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.composer textarea').first().waitFor()
  return p
}

test.skipIf(!behaviour)('under a heading, in a table, in code: dots, and a press shows that one value alone', async () => {
  const p = await chat()
  try {
    const m = await f.demo.kimaki.send(`## Wi-Fi password\n\`${VALUE}\`\n\n| Name | Password |\n|---|---|\n| Sam | ${OTHER} |\n\nBoth work at home.`)
    const row = p.locator(`#m-${m.id}`)
    await row.getByText('Both work at home.').waitFor()
    expect(await row.innerText()).not.toMatch(/hunter2|plum/)
    // Nor anywhere else on the page: a title, a list's line.
    expect(await p.locator('body').innerHTML()).not.toMatch(/hunter2x9|plum-42/)
    const hidden = row.locator('.hidden-value:not(.shown)')
    expect(await hidden.count()).toBe(2)
    await hidden.first().click()
    expect(await row.locator('code').innerText()).toBe(VALUE)
    expect(await row.innerText()).not.toContain(OTHER)
    await hidden.first().focus()
    await p.keyboard.press('Enter')
    expect(await row.locator('td .hidden-value.shown').innerText()).toBe(OTHER)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a code block keeps its colours, its press shows the value, and Copy has the text as it was written', async () => {
  const p = await chat()
  try {
    await p.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    await p.evaluate(() => { navigator.clipboard.writeText = async (text) => { (window as any).copied = text } })
    const code = `export DB_HOST=db.example.com\nexport DB_PASSWORD="${VALUE}"`
    const m = await f.demo.kimaki.send(`Set it:\n\`\`\`bash\n${code}\n\`\`\``)
    const row = p.locator(`#m-${m.id}`)
    await row.locator('.hidden-value').waitFor()
    expect(await row.locator('pre code').innerText()).toBe(code.replace(VALUE, '••••••'))
    await row.locator('.codeblock-copy').click()
    await expect.poll(() => p.evaluate(() => (window as any).copied)).toBe(code)
    await row.locator('.hidden-value').click()
    expect(await row.locator('pre code').innerText()).toBe(code)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a link keeps its whole address, and an edit to another value hides it again', async () => {
  const p = await chat()
  try {
    const link = `https://example.com/reset?token=${VALUE}abc123`
    const m = await f.demo.kimaki.send(`[Set a new one](${link}) or ${link}\npassword: ${VALUE}`)
    const row = p.locator(`#m-${m.id}`), links = row.locator('a[href^="https://example.com"]')
    await row.locator('.hidden-value').waitFor()
    expect(await links.evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href))).toEqual([link, link])
    expect(await links.last().innerText()).toBe('https://example.com/reset?token=••••••')
    await row.locator('.hidden-value').click()
    await row.getByText(`password: ${VALUE}`).waitFor()
    await m.edit(`password: ${OTHER}`)
    await expect.poll(() => row.locator('.hidden-value').innerText()).toBe('••••••')
    expect(await row.innerText()).not.toMatch(/hunter2|plum/)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('under a thumb: a press shows it and does nothing else with the message', async () => {
  const p = await chat('phone')
  try {
    const m = await f.demo.kimaki.send(`Your PIN: 482915`)
    const row = p.locator(`#m-${m.id}`)
    const box = (await row.locator('.hidden-value').boundingBox())!
    // Beside the dots, where a thumb lands.
    await p.touchscreen.tap(box.x + box.width + 4, box.y + box.height + 6)
    await expect.poll(() => row.innerText()).toContain('482915')
    expect(await p.locator('.sheet-layer').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: hidden and shown, ${size}, ${theme} theme`, async () => {
      const p = await chat(size, theme)
      const m = await f.demo.kimaki.send(`## Router at the office\nAddress: 203.0.113.7\n**Wi-Fi password:** \`${VALUE}\`\nPIN: 482915\n\n| Name | Password |\n|---|---|\n| Sam | ${OTHER} |\n| Mia | teal-17-stone |\n\n\`\`\`bash\nexport DB_HOST=db.example.com\nexport DB_PASSWORD="${VALUE}"\n\`\`\`\nThe password is changed every month.`)
      const row = p.locator(`#m-${m.id}`)
      await row.locator('.hidden-value').first().waitFor()
      await still(p, `hidden-${size}-${theme}`)
      await row.locator('.hidden-value').first().click()
      await row.locator('td .hidden-value').first().click()
      await still(p, `shown-${size}-${theme}`)
      await p.context().close()
    }, 90_000)
