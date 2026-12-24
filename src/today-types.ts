// What the hub tells of the day (today.ts), for the hub and the app.

/** Work that is in place, by an extension that knows it. */
export type Outcome = { thread: string; at: number; text: string; state: 'live' | 'landed' }
export type TodayRun = { at: number; text: string; message_id?: string; state?: Outcome['state'] }
export type TodayThread = TodayRun & { id: string; title: string; project: string | null; machine: string | null; runs: number }
export type TodayProgress = { label: string; value: number; max: number | null; unit: string | null }
export type TodayReply = { since: number; threads: TodayThread[]; /** How far the work of a thread is, where a job of it counts. */ jobs: Record<string, TodayProgress> }
