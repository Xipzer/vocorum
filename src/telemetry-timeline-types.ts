// What the hub tells of how his devices were used over time (telemetry-timeline.ts), for the hub and the app.

export type Span = { from: number; to: number }
/** One device's day. `slow` and `wrong`: where the app did not keep up, and where he said it felt wrong. */
export type TimelineLane = { id: string; name: string; minutes: number; used: Span[]; offline: Span[]; slow: Span[]; wrong: number[] }
export type TimelineCount = { what: string; n: number }
export type TimelineDays = { days: Array<{ since: number; devices: Array<{ name: string; minutes: number }> }> }
export type TimelineDay = { since: number; lanes: TimelineLane[]; most: TimelineCount[]; again: TimelineCount[] }
export type TimelineLine = { at: number; text: string; tone?: 'wrong' | 'slow' | 'offline' }
export type TimelineLines = { lines: TimelineLine[]; total: number }
