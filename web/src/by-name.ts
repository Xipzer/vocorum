// A browser that has the hub by its name in Tailscale may know that certificate alone. The hub gives a web app's link by its address,
// which every other device takes; here the same port is asked for by the name (src/workspace-sites.ts).
import { native } from './native.ts'
import { store } from './store.ts'

export function byName(url: string): string {
  const address = native ? undefined : store.data.state?.by_name, to = address ? URL.parse(url) : null
  if (!to || to.protocol !== 'https:' || !to.port || to.hostname !== address) return url
  to.hostname = location.hostname
  return to.href
}
