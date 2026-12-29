import { writeEntry } from './layers.ts'

// Coming back from Discord's sign-in: the hub sends the browser to /settings/setup?discord_servers=ok
// or =failed. Read once at start, the address put back to the app's own, and Settings opened here.
export const SETUP_RETURN = '/settings/setup'
let returned: 'ok' | 'failed' | null = null
export function takeSetupReturn(): boolean {
  if (location.pathname !== SETUP_RETURN) return false
  const result = new URLSearchParams(location.search).get('discord_servers')
  returned = result === 'ok' ? 'ok' : 'failed'
  // The address goes through the app's one writer of addresses (layers.ts), in place.
  writeEntry(() => ({ push: false, url: '/', state: { ...history.state } }))
  return true
}
/** What it was, once: the page of Setup and health says it. */
export function saidReturn() {
  const it = returned
  returned = null
  return it
}
