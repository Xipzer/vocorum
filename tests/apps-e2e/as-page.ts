import type { Hub } from '../../src/hub.ts'

/** What the page gives with everything it sends to the hub (web/src/api.ts), for a request a test makes in its place: the app
 *  refuses one without (protocol.rs), and the hub one of another account. */
export function asPage(hub: Hub, userId: string) {
  const { botUserId, guildId } = hub.options.config
  return JSON.stringify({ 'content-type': 'application/json', 'x-vocorum-input': `${botUserId}.${guildId}:${userId}` })
}
