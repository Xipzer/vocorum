// hold-kit's finger, on a row brought into view first: the finger comes down where the row is drawn,
// and a row out of the window has nothing under it there. A hold stays down until a menu has come
// (up to 2 s, as hold-rows does), so a page slow to time the hold under load still gets one.
import type { Locator } from 'playwright-core'
import { dragRow as drag, holdRow as hold } from './hold-kit.ts'

// A row taller than its list's room is brought in by its middle, and its top, where the finger comes
// down, is then out of the window: its top is brought in instead.
const fingerInView = async (row: Locator) => {
  await row.scrollIntoViewIfNeeded()
  const own = () => row.evaluate((r) => { const b = r.getBoundingClientRect(); return r.contains(document.elementFromPoint(b.left + Math.min(60, b.width / 2), b.top + Math.min(b.height / 2, 22))) })
  if (!(await own())) await row.evaluate((r) => r.scrollIntoView({ block: 'start' }))
}

export async function holdRow(row: Locator, options?: Parameters<typeof hold>[1]) {
  await fingerInView(row)
  await hold(row, { held: () => row.page().locator('.sheet[role=menu]').first().waitFor({ timeout: 2000 }).catch(() => {}), ...options })
}

export async function dragRow(row: Locator, dx: number) {
  await row.scrollIntoViewIfNeeded()
  await drag(row, dx)
}
