// How Services says a service's state and name, and an amount of memory.

import type { ServiceStatus } from './api.ts'

export const SERVICE_LABEL: Record<ServiceStatus, string> = { running: 'Running', waiting: 'Waiting', stopped: 'Stopped', failed: 'Failed', restarting: 'Crash loop', starting: 'Starting' }
export const SERVICE_DOT: Record<ServiceStatus, string> = { running: 'ok', waiting: 'idle', stopped: 'idle', failed: 'failed', restarting: 'failed', starting: 'busy' }
export const short = (unit: string) => unit.replace(/\.(service|timer)$/, '')
export const serviceBroken = (status: ServiceStatus) => status === 'failed' || status === 'restarting'

/** Memory counts in 1024s, as every computer tells its own: 64 GB are not 69. Room on a disk does not (`room`). */
export const memoryRoom = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
export const wholeMemory = (bytes: number) => `${Math.round(bytes / 1024 ** 3)} GB`
export const room = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`
