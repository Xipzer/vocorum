// Screenshots of the desktop app for the README and docs, from a throwaway hub filled with
// invented content. Nothing here reads your own hub. Each is the app's whole window (its own title
// bar included) at twice the pixels, as on a high-density screen.
//   VOCORUM_APP=<Vocorum AppImage> node --import tsx scripts/demo-screenshots.ts [outDir]
// SHOT_ONLY=overview,question takes some of them; SHOT_THEME picks the theme (default dark);
// SHOT_TEXT=<dir> keeps what each showed in words, for a privacy word scan before publishing.
// Needs what the Linux app tests need (tests/apps-e2e/linux.ts). Phone shots come from the iOS app.

import fs from 'node:fs'
import path from 'node:path'
import { AppWindow } from './app-window.ts'
import { startDemoHub } from './demo-hub.ts'

const app = process.env['VOCORUM_APP']
if (!app) throw new Error('Set VOCORUM_APP to the Vocorum AppImage to shoot')
const out = path.resolve(process.argv[2] ?? 'docs/images')
const only = process.env['SHOT_ONLY']?.split(',')
const want = (name: string) => !only || only.includes(name)
const demo = await startDemoHub(undefined, { apps: true })
const { hub, say, general, t1, t2, question, alex, adminChannel, hour } = demo

fs.mkdirSync(out, { recursive: true })
const page = await AppWindow.open(app, await demo.pairLink('Desktop'), { width: 1440, height: 900 }, { scale: 2 })
await page.present({ theme: process.env['SHOT_THEME'] ?? 'dark' })

async function shot(name: string) {
  // A message that arrived meanwhile shows as a notice in the corner: closed, as a person would.
  const notice = page.locator('.notice').getByRole('button').last()
  if (await notice.count()) {
    await notice.click()
    for (let i = 0; i < 40 && (await page.locator('.notice').count()); i++) await page.waitForTimeout(50)
  }
  // The pointer rests out of the way, so no row shows a hover.
  await page.mouse.move(300, 740)
  await page.waitForTimeout(400)
  fs.writeFileSync(path.join(out, `${name}.png`), await page.screenshot())
  if (process.env['SHOT_TEXT']) {
    fs.mkdirSync(process.env['SHOT_TEXT'], { recursive: true })
    const words = await page.evaluate<string>("document.body.innerText + '\\n' + [...document.querySelectorAll('[title],[aria-label],img[alt]')].map((e) => [e.getAttribute('title'), e.getAttribute('aria-label'), e.getAttribute('alt')].filter(Boolean).join(' ')).join('\\n')")
    fs.writeFileSync(path.join(process.env['SHOT_TEXT'], `${name}.txt`), words)
  }
}
const visit = async (hash: string, text?: string) => {
  await page.goto(hash)
  if (text) await page.getByText(text).first().waitFor()
  await page.waitForTimeout(500)
}

if (want('overview')) {
  // What needs you: the Agents panel on its Waiting tab.
  await visit(`#/c/${general.id}`)
  await page.getByRole('button', { name: /^Agents/ }).first().click()
  await page.locator('.agents-panel').getByRole('tab', { name: /^Waiting/ }).click()
  await page.waitForTimeout(500)
  await shot('overview')
  await page.keyboard.press('Escape')
}

if (want('desktop-app')) {
  await visit(`#/c/${t1.id}`, 'Pushed, and added')
  await shot('desktop-app')
}

if (want('question') || want('hero')) {
  await visit(`#/c/${t2.id}`, 'How should old blog links')
  if (want('question')) await shot('question')
  // The hero and the two looks are this window, composed outside the repo.
  if (want('hero')) await shot('hero')
}

if (want('dms')) {
  const dm = await page.evaluate<string>(`fetch('/client/dms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipient_id: ${JSON.stringify(alex.id)} }) }).then((r) => r.json()).then((c) => c.id)`)
  await hub.twin.simulateUserMessage({ channelId: dm, userId: alex.id, content: 'Is the site move done? I want to send the new link round.' })
  await say(dm, 'Nearly. One question left about the old blog links, then it ships.')
  await hub.twin.simulateUserMessage({ channelId: dm, userId: alex.id, content: 'Great, ping me when it is live' })
  await visit(`#/c/${dm}`, 'ping me when it is live')
  await shot('dms')
}

if (want('reminders')) {
  // Reminders and scheduled messages, with the Scheduled panel open.
  const schedule = (body: unknown) => page.evaluate(`fetch('/client/schedules', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(() => 1)`)
  const tomorrow9 = new Date(Date.now() + 24 * hour)
  tomorrow9.setHours(9, 0, 0, 0)
  await schedule({ kind: 'reminder', channel_id: t2.id, message_id: question.id, at: Date.now() + 3 * hour })
  await schedule({ kind: 'message', channel_id: t2.id, content: 'Run the link check again and post the result', at: tomorrow9.getTime() })
  await schedule({ kind: 'message', channel_id: t2.id, content: 'Weekly: summarise what changed on the site', at: tomorrow9.getTime(), cron: `0 ${tomorrow9.getUTCHours()} * * 1` })
  await visit(`#/c/${t2.id}`, 'How should old blog links')
  await page.locator('.chat-header button[aria-label="More"]').click()
  await page.locator('.sheet-item', { hasText: 'Scheduled' }).first().click()
  await page.locator('.side-panel').getByText('Run the link check').waitFor()
  await page.waitForTimeout(500)
  await shot('reminders')
  await page.keyboard.press('Escape')
}

if (want('admin')) {
  // The Admin server: ask in plain words, approve in place.
  await visit(`#/c/${adminChannel.id}`)
  await page.locator('.approval.open').waitFor()
  await page.locator('.inline-requests .request-card').waitFor()
  await page.waitForTimeout(500)
  await shot('admin')
}

if (want('invite')) {
  // Inviting a friend: an account and a pairing code for their first device.
  await visit(`#/c/${general.id}`)
  await page.locator('.side-title').click()
  await page.locator('.sheet-item', { hasText: 'Server settings' }).click()
  const settings = page.getByRole('dialog')
  await settings.getByRole('button', { name: 'Members', exact: true }).click()
  // The page's own button, after the section of that name in the list on the left.
  await settings.getByRole('button', { name: 'Invite a person', exact: true }).last().click()
  await settings.getByRole('textbox', { name: 'Username' }).fill('jordan')
  await settings.getByRole('textbox', { name: 'Display name' }).fill('Jordan')
  await settings.getByRole('button', { name: 'Create invite' }).click()
  await settings.getByText('Send it to Jordan').waitFor()
  await page.waitForTimeout(500)
  await shot('invite')
  await page.keyboard.press('Escape')
}

await page.close()
await demo.stop()
console.log(`Screenshots in ${out}`)
process.exit(0)
