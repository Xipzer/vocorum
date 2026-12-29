// The tabs of Agents and of Machines, and how many services run: for the bar's buttons and for the lists they open (Dashboard.tsx).

import type { Service, SessionSummary } from './api.ts'
import { store, useStore } from './store.ts'

export const hasToday = () => store.data.state?.features?.includes('today') === true
export const hasAsked = () => store.data.state?.features?.includes('asks') === true

// Only the visible tab watches a machine, log or account feed.
export type AgentTab = Exclude<SessionSummary['state'], 'idle'> | 'scheduled' | 'today' | 'asked'
// Today has what got done too, so it takes the place of Done where the hub can tell it.
export const agentTabs = (): readonly AgentTab[] => (hasToday() ? ['today', ...(hasAsked() ? ['asked'] as const : []), 'busy', 'waiting', 'failed', 'scheduled'] : ['busy', 'waiting', 'failed', 'done', 'scheduled'])
export const firstAgentTab = (): AgentTab => agentTabs()[0]!
// `chosen: false`: the tab was picked for him (Waiting while something waits), so it is not his last tab.
// This filters the viewer's schedules, including those in a chat they lost.
// App uses `channelId` for panels that follow or close with the current chat.
export type DashboardView = { kind: 'agents'; tab?: AgentTab; scheduledChannelId?: string; chosen?: false } | { kind: 'machines'; tab?: MachineTab; chosen?: false }
export type DashboardKind = DashboardView['kind']

// The alert on Machines and the two counts in Services always describe the same fleet,
// even when the list below is narrowed to the open thread or agent.
type ServiceCounts = { failed: number; broken: string[]; healthy: number; label: string }
// Worked out once for each list, and the same while it says the same: the list is another one with each reading of how
// much memory a service takes, which no count says.
const counted = new WeakMap<Service[], ServiceCounts>()
const NOTHING: ServiceCounts = { failed: 0, broken: [], healthy: 0, label: '' }
function countServices(services: Service[] | null): ServiceCounts {
  if (!services) return NOTHING
  let counts = counted.get(services)
  if (!counts) {
    const broken = services.filter(s => s.status === 'failed' || s.status === 'restarting').map(s => s.unit), failed = broken.length
    const healthy = services.filter(s => s.status === 'running' || s.status === 'waiting').length
    const last = healthy || failed
    counted.set(services, counts = { failed, broken, healthy, label: last ? `${[failed && `${failed} failed`, healthy && `${healthy} healthy`].filter(Boolean).join(', ')} ${last === 1 ? 'service' : 'services'}` : '' })
  }
  return counts
}
export const useServiceCounts = () => useStore(d => countServices(d.services), (a, b) => a.healthy === b.healthy && a.broken.join() === b.broken.join())

export type MachineTab = 'stats' | 'services' | 'logs' | 'usage'
export const MACHINE_TABS: readonly MachineTab[] = ['stats', 'services', 'logs', 'usage']

// Scheduled, open beside the chat on a computer, is there again after a reload of the window.
export const SCHEDULED_KEY = 'scheduledPanel'
export const scheduledStood = () => sessionStorage.getItem(SCHEDULED_KEY) === 'on'
