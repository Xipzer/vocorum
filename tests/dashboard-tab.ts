import type { Page } from 'playwright-core'

// The global buttons live in the title bar on a computer and in the You bar on touch.
export async function openDashboardTab(p: Page, tab: 'Stats' | 'Services' | 'Logs' | 'Usage' | 'Running' | 'Waiting' | 'Failed' | 'Today' | 'Asked' | 'Scheduled', touch = false) {
  const kind = ['Stats', 'Services', 'Logs', 'Usage'].includes(tab) ? 'machines' : 'agents'
  const panel = p.locator(`.${kind}-panel`)
  const button = p.locator(`.${kind}-button`)
  if (!await panel.isVisible()) await (touch ? button.tap() : button.click())
  const target = panel.getByRole('tab', { name: new RegExp(`^${tab}\\b`) })
  await (touch ? target.tap() : target.click())
  return panel
}
