// How Services says a service's state and name, and an amount of memory.

import type { ServiceStatus } from './api.ts'

export const SERVICE_LABEL: Record<ServiceStatus, string> = { running: 'Running', waiting: 'Waiting', stopped: 'Stopped', failed: 'Failed', restarting: 'Crash loop', starting: 'Starting' }
export const SERVICE_DOT: Record<ServiceStatus, string> = { running: 'ok', waiting: 'idle', stopped: 'idle', failed: 'failed', restarting: 'failed', starting: 'busy' }
export const short = (unit: string) => unit.replace(/\.(service|timer)$/, '')
export const serviceBroken = (status: ServiceStatus) => status === 'failed' || status === 'restarting'

export const room = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`
