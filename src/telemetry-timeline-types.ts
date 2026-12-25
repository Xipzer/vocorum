// What the hub tells of how his devices were used over time (telemetry-timeline.ts), for the hub and the app.

export type Span = { from: number; to: number }
/** One device's day. `slow` and `wrong`: where the app did not keep up, and where he said it felt wrong. */
export type TimelineLane = { id: string; name: string; minutes: number; used: Span[]; offline: Span[]; slow: Span[]; wrong: number[] }
export type TimelineCount = { what: string; n: number }
export type TimelineDays = { days: Array<{ since: number; devices: Array<{ name: string; minutes: number }> }> }
export type TimelineDay = { since: number; lanes: TimelineLane[]; most: TimelineCount[]; again: TimelineCount[] }
export type TimelineLine = { at: number; text: string; tone?: 'wrong' | 'slow' | 'offline' }
export type TimelineLines = { lines: TimelineLine[]; total: number }

/** A wait he can feel, on the page Speed: a chat opened (its messages in memory, kept on the device, asked of the hub), the
 *  app started, a list that follows the finger or the wheel, the longest gap between two frames under a finger or as the
 *  keyboard comes, a sheet, the drawer of +, the microphone. */
export type SpeedId = 'open-here' | 'open-kept' | 'open-hub' | 'start-kept' | 'start-hub' | 'list' | 'wheel' | 'touch' | 'keyboard' | 'sheet' | 'drawer' | 'mic'
/** What has a number and no time: a chat left before it stood or that could not be opened, older messages waited for, a load that needed several tries,
 *  one that failed, something that could not be drawn. */
export type SpeedCount = 'left' | 'older' | 'retried' | 'failed' | 'broken'
/** Of the `n` newest: `mid`, `tenth`: the middle one and where the slowest tenth begins, in ms; not there when there are too few.
 *  `was`: the middle one of those before them. */
export type SpeedRow = { id: SpeedId; n: number; mid?: number; tenth?: number; was?: number }
export type SpeedDevice = { name: string; rows: SpeedRow[]; counts: Partial<Record<SpeedCount, number>>; wrong: number }
export type SpeedReply = { days: number; devices: SpeedDevice[] }
