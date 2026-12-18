import type { Page } from 'playwright-core'

// The global buttons live in the title bar on a computer and in the You bar on touch.
export async function openDashboardTab(p: Page, tab: 'Services' | 'Scheduled', touch = false) {
  const kind = tab === 'Services' ? 'machines' : 'agents'
  const panel = p.locator(`.${kind}-panel`)
  const button = p.locator(`.${kind}-button`)
  if (!await panel.isVisible()) await (touch ? button.tap() : button.click())
  const target = panel.getByRole('tab', { name: tab, exact: true })
  await (touch ? target.tap() : target.click())
  return panel
}
