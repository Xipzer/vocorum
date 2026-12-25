import type { Page } from 'playwright-core'

/** A thread's menu is open: a finger's has only what is done most in sight. This opens the rest, where it is put away. */
export async function allOfIt(p: Page) {
  await p.getByRole('menuitem').first().waitFor()
  const more = p.getByRole('menuitem', { name: 'More', exact: true })
  if (await more.count()) await more.dispatchEvent('click')
}
