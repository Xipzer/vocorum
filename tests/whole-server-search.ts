import type { Page } from 'playwright-core'

/** Touch: the search of the whole server is the open chat's search with that chat taken off. */
export async function searchServer(p: Page) {
  await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  await p.getByRole('button', { name: 'Search the whole server', exact: true }).filter({ visible: true }).first().tap()
}
