import { expect } from 'vitest'
import { check, path701, scene } from './schedule-slide-kit.ts'

for (const app of [false, true]) {
  const mode = app ? 'app' : 'browser'
  check(`row question: ${mode} reminder refusal during exit`, async () => {
    const s = await scene(app, 'reminder')
    const reminder = s.p.locator('.scheduled-list .reminder-row', { hasText: 'Reminder draft' })
    await reminder.locator('[data-action=cancel]').tap()
    const question = s.p.locator('.sheet.confirm .sheet-answer', { hasText: 'Cancel Reminder' })
    await question.tap()
    await reminder.locator('.reminder-error').waitFor({ state: 'attached' })
    await s.p.locator('.sheet-layer[data-leaving]').first().waitFor({ state: 'detached' })
    expect(await question.count()).toBe(0)
    expect(s.writes).toEqual(['/client/schedules/703'])
    expect(await s.cancel.isEnabled()).toBe(true)
    await s.ask()
    await s.p.keyboard.press('Escape')
    await s.confirm.waitFor({ state: 'detached' })
    expect(s.writes).toEqual(['/client/schedules/703'])
  }, 15000)
  check(`row question: ${mode} intentional second opening survives the first exit`, async () => {
    const s = await scene(app)
    await s.ask()
    await s.p.keyboard.press('Escape')
    await s.cancel.evaluate(el => (el as HTMLButtonElement).click())
    await s.p.locator('.sheet-layer[data-leaving]').first().waitFor({ state: 'detached' })
    await s.confirm.waitFor()
    expect(s.writes).toEqual([])
    await s.confirm.tap()
    await s.row.waitFor({ state: 'detached' })
    expect(s.writes).toEqual([path701])
  }, 15000)
  check(`scheduled slide: ${mode} completed press leaves no second question after failure`, async () => {
    const s = await scene(app)
    await s.act('error', false)
    await s.release('cancel')
    await s.error.waitFor({ state: 'attached' })
    expect(s.writes).toEqual([path701])
    expect(await s.confirm.count()).toBe(0)
  }, 15000)
}
