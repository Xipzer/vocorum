// What he writes to an agent whose computer is off reaches nobody until it is back: the line over the message box says so,
// in a channel as in a thread, and no more once the computer is there or somebody else wrote last.
// A control that runs one of its commands then says that, and runs nothing.
import { expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'

for (const size of ['phone', 'desktop'] as const) {
  test.skipIf(!behaviour)(`${size}: a question to a computer that is off is told who is away`, async () => {
    const f = await startFold()
    try {
      await f.demo.bot.application!.commands.create({ name: 'login', description: 'Connect your AI plan' }, f.hub.options.config.guildId)
      await f.demo.website.send('`/login` connects your own AI plan.')
      const p = await f.page(size)
      await f.go(p, `#/c/${f.demo.website.id}`)
      const line = async () => (await p.locator('.chat-foot .status-line').innerText()).trim()
      const login = p.locator('.code-login').last()
      await login.waitFor()
      await f.demo.bot.destroy()
      const commands: string[] = []
      p.on('request', (r) => { if (r.method() === 'POST' && /command/.test(r.url())) commands.push(r.url()) })
      await p.waitForTimeout(17_000)
      expect(await line()).not.toContain('offline')
      await login.click()
      await p.getByText('/login was not run. Workstation is offline.').waitFor()
      expect(commands).toEqual([])
      const box = p.locator('.composer textarea')
      await box.fill('Are you there?')
      await (size === 'phone' ? p.locator('.composer .send').first().tap() : box.press('Enter'))
      await expect.poll(line).toBe('Workstation is offline')
      if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/asked-${size}.png` })
      await f.demo.bot.login(f.demo.credential)
      await expect.poll(line, { timeout: 15_000 }).not.toContain('offline')
    } finally { await f.stop() }
  }, 120_000)
}
