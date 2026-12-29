// No test reaches the net from its own process either. A hub in a test is a whole one and fetches what a real one does: the
// films of Help, its apps, the road. With thousands of runs a day that is enough for a page like GitHub to shut out the address
// they come from. So every name but this computer's own is unknown here, as without a connection, and said; git knows folders only.
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import os from 'node:os'

const HERE = /(^|\.)localhost$/i
// Names that are nobody's: made up in a test, they lead nowhere without us.
const NOBODYS = /(^|\.)(test|invalid|example|example\.(com|net|org)|local|arpa)$/i
const asked = new Set<string>()
/** The outside names asked for since the last time. */
export const takeAsked = () => { const all = [...asked]; asked.clear(); return all }

export function keepHubsOffline() {
  process.env['GIT_ALLOW_PROTOCOL'] ??= 'file'
  const known = (host: unknown) => typeof host !== 'string' || !host || net.isIP(host) !== 0 || HERE.test(host) || host === os.hostname()
  const refused = (host: string) => {
    if (!NOBODYS.test(host)) {
      if (!asked.has(host)) console.error(`A test asked for ${host} outside of its browser, which was refused.`)
      asked.add(host)
    }
    return Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo', hostname: host })
  }
  const lookup = dns.lookup as (host: string, ...rest: unknown[]) => void, promised = dns.promises.lookup as (host: string, ...rest: unknown[]) => Promise<unknown>
  Object.assign(dns, { lookup: (host: string, ...rest: unknown[]) => (known(host) ? lookup(host, ...rest) : void process.nextTick(rest.at(-1) as (error: Error) => void, refused(host))) })
  Object.assign(dns.promises, { lookup: async (host: string, ...rest: unknown[]) => { if (!known(host)) throw refused(host); return promised(host, ...rest) } })
  syncBuiltinESMExports()
}
