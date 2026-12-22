// How Services says a service's state and name, an amount of memory and a length of time.

import type { ServiceStatus } from './api.ts'

export const SERVICE_LABEL: Record<ServiceStatus, string> = { running: 'Running', waiting: 'Waiting', stopped: 'Stopped', failed: 'Failed', restarting: 'Crash loop', starting: 'Starting' }
export const SERVICE_DOT: Record<ServiceStatus, string> = { running: 'ok', waiting: 'idle', stopped: 'idle', failed: 'failed', restarting: 'failed', starting: 'busy' }
export const short = (unit: string) => unit.replace(/\.(service|timer)$/, '')
export const serviceBroken = (status: ServiceStatus) => status === 'failed' || status === 'restarting'

export const room = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`

/** How long, in one unit: "4 days". */
export function lasted(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  const [n, word] = s < 60 ? [s, 'second'] : s < 3600 ? [Math.round(s / 60), 'minute'] : s < 86_400 ? [Math.round(s / 3600), 'hour'] : [Math.round(s / 86_400), 'day']
  return `${n} ${word}${n === 1 ? '' : 's'}`
}
