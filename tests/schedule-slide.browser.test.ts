import { expect } from 'vitest'
import { inTurn } from './helpers.ts'
import { check, path701, scene } from './schedule-slide-kit.ts'

const VIEWS = [false, true]
/** The cases of a list for the app's view or a browser's: all of them, and three of both together in a round before a release. */
const turn = <T,>(app: boolean, cases: readonly T[]) => inTurn(VIEWS.flatMap((view) => cases.map((it) => [view, it] as const)), 3).flatMap(([view, it]) => view === app ? [it] : [])

for (const app of VIEWS) {
  const mode = app ? 'app' : 'browser'
  for (const change of turn(app, ['refreshed', 'withdraw', 'pending', 'identical', 'row-return'] as const)) {
    check(`scheduled slide: ${mode} after release ${change}`, async () => {
      const s = await scene(app)
      await s.ask()
      const finish = await s.slide(change)
      await finish()
      const retained = await s.confirm.count()
      if (retained) {
        await s.confirm.tap()
        await s.frames()
      }
      expect.soft(retained).toBe(0)
      expect(s.writes).toEqual([])
      await s.act()
      expect(s.writes).toEqual([path701])
      expect(await s.row.count()).toBe(0)
    }, 15000)
  }
  for (const change of turn(app, ['pending', 'return', 'refreshed', 'withdraw', 'delete', 'sibling', 'same', 'identical', 'row-return', 'other-row', 'gone', 'delayed'] as const)) {
    const keep = change === 'same' || change === 'sibling' || change === 'other-row'
    check(`scheduled slide: ${mode} confirmation ${change}`, async () => {
      const s = await scene(app)
      await s.ask()
      const old = await s.confirm.elementHandle()
      const finish = await s.slide(change)
      expect.soft(await old.evaluate(el => el.isConnected)).toBe(keep)
      await old.evaluate(el => (el as HTMLElement).click())
      await s.frames()
      await finish()
      expect(s.writes).toEqual(keep ? [path701] : [])
      if (!keep) {
        expect(await s.confirm.count()).toBe(0)
        if (change === 'gone' || change === 'delayed') {
          expect(await s.row.innerText()).toContain('a channel you can no longer see')
          expect(await s.row.locator('.reminder-main').isDisabled()).toBe(true)
        }
        await s.act()
      }
      if (change === 'delayed') await s.release('list')
      expect(s.writes).toEqual([path701])
      expect(await s.row.count()).toBe(0)
    }, 15000)
    check(`scheduled slide: ${mode} failure ${change}`, async () => {
      const s = await scene(app)
      await s.act('error')
      const finish = await s.slide(change)
      await s.release('cancel')
      await finish()
      expect(await s.error.count()).toBe(Number(keep))
      expect(s.writes).toEqual([path701])
      expect(await s.cancel.isEnabled()).toBe(true)
      expect(await s.notice.count()).toBe(0)
      if (change === 'delayed') {
        await s.release('list')
        expect(await s.error.count()).toBe(0)
      }
    }, 15000)
  }
  for (const change of turn(app, ['pending', 'return', 'refreshed', 'withdraw', 'delete', 'sibling', 'same'] as const)) {
    check(`scheduled slide: ${mode} posted ${change}`, async () => {
      const s = await scene(app)
      await s.act('conflict')
      await s.posted()
      await s.row.waitFor({ state: 'detached' })
      const finish = await s.slide(change)
      const before = s.reads()
      await s.release('cancel')
      expect(s.reads()).toBe(before)
      await finish()
      // A positive receipt belongs to this viewer and occurrence even after an access change.
      expect(await s.notice.count()).toBe(1)
      expect(s.writes).toEqual([path701])
      expect(await s.row.count()).toBe(0)
    }, 15000)
  }
  for (const entry of turn(app, ['footer', 'inbox', 'menu'] as const)) {
    check(`scheduled slide: ${mode} retained row menu from ${entry}`, async () => {
      const s = await scene(app, entry)
      await s.row.locator('.hold-row-a11y').evaluate(el => (el as HTMLButtonElement).click())
      const item = s.p.getByRole('menuitem', { name: 'Cancel Message' })
      await item.waitFor()
      const retained = await item.elementHandle()
      await s.replace()
      expect(await retained.evaluate(el => el.isConnected)).toBe(false)
      await retained.evaluate(el => (el as HTMLButtonElement).click())
      await s.frames()
      expect(await s.confirm.count()).toBe(0)
      expect(s.writes).toEqual([])
      if (entry !== 'inbox') {
        await s.panel.getByText('All scheduled', { exact: true }).tap()
        await s.other.waitFor()
      }
      await s.act()
      expect(s.writes).toEqual([path701])
      expect(await s.row.count()).toBe(0)
      expect(await s.other.count()).toBe(1)
    }, 15000)
  }
  if (!inTurn(VIEWS, 1).includes(app)) continue
  // On a slow connection the list he saw before stands while it is read again.
  check(`scheduled slide: ${mode} menu open while the list is read again`, async () => {
    const s = await scene(app)
    await s.p.keyboard.press('Escape')
    await s.panel.waitFor({ state: 'detached' })
    s.hold()
    await s.open()
    await s.p.locator('body[data-list]').waitFor({ state: 'attached' })
    await s.row.locator('.hold-row-a11y').evaluate(el => (el as HTMLButtonElement).click())
    const item = s.p.getByRole('menuitem', { name: 'Cancel Message' })
    await item.waitFor()
    await s.release('list')
    await s.panel.getByText('Updating scheduled messages and reminders').waitFor({ state: 'detached' })
    await s.frames()
    await item.tap({ timeout: 2000 })
    await s.confirm.tap()
    await s.row.waitFor({ state: 'detached' })
    expect(s.writes).toEqual([path701])
  }, 15000)
  check(`scheduled slide: ${mode} menu choice during Sheet exit`, async () => {
    const s = await scene(app)
    await s.row.locator('.hold-row-a11y').evaluate(el => (el as HTMLButtonElement).click())
    await s.p.getByRole('menuitem', { name: 'Cancel Message' }).evaluate(el => (el as HTMLButtonElement).click())
    await s.replace()
    await s.p.locator('.sheet-layer[data-leaving]').first().waitFor({ state: 'detached' })
    await s.frames()
    expect(await s.confirm.count()).toBe(0)
    expect(s.writes).toEqual([])
    await s.row.locator('.hold-row-a11y').evaluate(el => (el as HTMLButtonElement).click())
    await s.p.getByRole('menuitem', { name: 'Cancel Message' }).tap()
    await s.confirm.tap()
    await s.row.waitFor({ state: 'detached' })
    expect(s.writes).toEqual([path701])
  }, 15000)
  check(`scheduled slide: ${mode} reconcile one conflict after access loss`, async () => {
    const s = await scene(app)
    await s.act('conflict')
    const finish = await s.slide('return')
    const before = s.reads()
    s.readback()
    await s.release('cancel')
    await finish()
    await s.notice.waitFor({ state: 'attached' })
    expect(await s.row.count()).toBe(0)
    expect(s.reads()).toBe(before + 1)
    expect(s.writes).toEqual([path701])
  }, 15000)
  check(`scheduled slide: ${mode} busy across access interruption and tab remount`, async () => {
    const s = await scene(app)
    await s.act('wrong')
    await s.panel.getByRole('tab', { name: 'Running' }).tap()
    await s.row.waitFor({ state: 'detached' })
    await s.missing()
    await s.open()
    expect(await s.cancel.isDisabled()).toBe(true)
    await s.cancel.evaluate(el => (el as HTMLButtonElement).click())
    await s.release('cancel')
    expect(await s.error.count()).toBe(0)
    expect(await s.cancel.isEnabled()).toBe(true)
    expect(s.writes).toEqual([path701])
    await s.act()
    expect(s.writes).toEqual([path701, path701])
  }, 15000)
  check(`scheduled slide: ${mode} live refusal retires with its channel`, async () => {
    const s = await scene(app)
    await s.act('error')
    await s.release('cancel')
    await s.error.waitFor({ state: 'attached' })
    await s.missing()
    expect(await s.error.count()).toBe(0)
    expect(s.writes).toEqual([path701])
  }, 15000)
  check(`scheduled slide: ${mode} retained quick button and keyboard entry`, async () => {
    const s = await scene(app)
    const quick = await s.cancel.elementHandle()
    const actions = await s.row.locator('.hold-row-a11y').elementHandle()
    const finish = await s.slide('return')
    for (const button of [quick, actions]) {
      expect(await button.evaluate(el => el.isConnected)).toBe(false)
      await button.evaluate(el => (el as HTMLButtonElement).click())
    }
    await finish()
    expect(await s.p.locator('.sheet-layer').count()).toBe(0)
    expect(s.writes).toEqual([])
    await s.row.locator('.hold-row-a11y').press('Enter')
    await s.p.getByRole('menuitem', { name: 'Cancel Message' }).press('Enter')
    await s.confirm.waitFor()
    expect(s.writes).toEqual([])
    await s.p.keyboard.press('Escape')
    await s.confirm.waitFor({ state: 'detached' })
    expect(s.writes).toEqual([])
  }, 15000)
  check(`scheduled slide: ${mode} acknowledgement survives loss of access`, async () => {
    const s = await scene(app)
    await s.act('success')
    const finish = await s.slide('gone')
    await s.release('cancel')
    await finish()
    expect(await s.row.count()).toBe(0)
    expect(s.writes).toEqual([path701])
    expect(await s.notice.count()).toBe(0)
  }, 15000)
  check(`scheduled slide: ${mode} a busy replacement cannot be cancelled twice`, async () => {
    const s = await scene(app)
    await s.act('success')
    const finish = await s.slide('identical')
    await finish()
    expect(await s.cancel.isDisabled()).toBe(true)
    await s.cancel.evaluate(el => (el as HTMLButtonElement).click())
    await s.release('cancel')
    expect(await s.confirm.count()).toBe(0)
    expect(await s.cancel.isEnabled()).toBe(true)
    expect(s.writes).toEqual([path701])
    await s.act()
    expect(s.writes).toEqual([path701, path701])
    expect(await s.row.count()).toBe(0)
  }, 15000)
}
for (const entry of ['desktop', 'command'] as const) {
  check(`scheduled slide: ${entry} retained desktop control and repeated occurrence`, async () => {
    const s = await scene(false, entry)
    const button = await s.cancel.elementHandle()
    await s.replace()
    expect(await button.evaluate(el => el.isConnected)).toBe(false)
    await button.evaluate(el => (el as HTMLButtonElement).click())
    await s.frames()
    expect(s.writes).toEqual([])
    await s.act('success')
    await s.replace('repeat')
    expect(await s.cancel.isDisabled()).toBe(true)
    await s.release('cancel')
    await s.p.getByText('Not cancelled: this one was already posted.', { exact: true }).waitFor({ state: 'attached' })
    expect(await s.cancel.isEnabled()).toBe(true)
    expect(s.writes).toEqual([path701])
  }, 15000)
}
