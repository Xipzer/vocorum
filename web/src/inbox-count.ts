import { hubNow } from './hub-clock.ts'
import { useInboxAlerts } from './inbox-alerts.ts'
import { useWaits } from './Overview.tsx'
import { directTotal, mentionTotal, useStore } from './store.ts'

// Everything waiting on you across every server. Each waiting thing is counted on one badge, where it
// belongs (lesser point 2): an agent waiting on you (a question, an approval, a form) on the robot
// (useWaits, as its badge counts it), on the bell what people sent you in the servers, requests, reminders
// due and failed runs, and on its own row and the rail what stands in a direct chat. `all`, the app's icon
// and the tab's title, is their sum, from the same counts the badges show, so it says what they say even
// after the Inbox or Agents lets one go. The hub counts the same for a window that is closed (icon-number.ts):
// `beside`, `threads` are what it cannot know, his dismissals here and an edition's own.
export function useInboxCount() {
  const mentions = useStore((d) => mentionTotal(d.mentions))
  const direct = useStore((d) => directTotal(d))
  const alerts = useInboxAlerts()
  const requests = useStore((d) => d.requests.filter((r) => r.status === 'pending' && r.expires_at > hubNow()).length)
  const due = useStore((d) => (d.reminders ?? []).filter((r) => r.due).length)
  const { rows } = useWaits()
  const beside = alerts.count - alerts.waits + requests + due
  return { all: mentions + beside + rows.length, bell: mentions - direct + beside, beside, rows, failed: alerts.needs }
}

/** The same for the button that leads back to the lists: all of it but what is in this chat. */
export function useElsewhere(channelId: string) {
  const { all, rows, failed } = useInboxCount(), here = useStore((d) => d.mentions[channelId] ?? 0)
  const waits = rows.some((r) => r.id === channelId) || failed.some((need) => need.kind === 'session' && need.session.state === 'failed' && need.session.id === channelId)
  return all - here - Number(waits)
}
