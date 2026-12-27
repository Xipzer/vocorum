import { knownZone, nextCron, type Schedule, type ScheduledFile } from '../../src/schedule-contract.ts'

export type ScheduleRequest = { channel_id: string; content: string; flags?: number; delivery?: NonNullable<Schedule['delivery']>; message_id?: string; ping?: false; start?: Schedule['start']; attachmentIds?: string[]; descriptions?: Record<string, string> } &
  ({ at: number } | { cron: string; zone: string })

// A create returns the stored row. Once it has fired the original due time
// is gone: last_run_at is execution time and cannot identify the request.
export function matchesSchedule(request: ScheduleRequest, viewer: string | undefined, row: Schedule) {
  if (!viewer || !row || typeof row.id !== 'string' || !row.id.trim() || row.user_id !== viewer ||
      row.kind !== 'message' || row.channel_id !== request.channel_id || row.message_id !== (request.message_id ?? null) || row.ping !== request.ping || row.content !== request.content ||
      row.flags !== ((request.flags ?? 0) & 4096) || row.delivery !== (request.delivery ?? null) ||
      JSON.stringify(request.attachmentIds ?? []) !== JSON.stringify((row.files ?? []).map((f) => f.id)) ||
      JSON.stringify(request.start) !== JSON.stringify(row.start) ||
      row.status !== 'pending' || row.last_run_at !== null || row.last_result !== null ||
      !Number.isSafeInteger(row.created_at) || row.created_at <= 0 || !Number.isFinite(new Date(row.created_at).getTime()) ||
      !Number.isSafeInteger(row.next_at) || row.next_at === null) return false
  if ('at' in request) return row.cron === null && row.zone === null && row.next_at === request.at
  // The Hub reads its clock again at insert. A minute boundary between
  // calculation and insertion can leave the first occurrence unprovable.
  const cron = request.cron.trim()
  if (row.cron !== cron || row.zone !== request.zone || !knownZone(request.zone)) return false
  try {
    return row.next_at === nextCron(cron, row.created_at, request.zone)
  } catch {
    // The returned clock may be outside the range Intl can represent.
    return false
  }
}

/** The files of a scheduled message, as a request names them. */
export const scheduledFiles = (files: ScheduledFile[]) => ({
  attachmentIds: files.map((f) => f.id),
  descriptions: Object.fromEntries(files.flatMap((f) => f.description ? [[f.id, f.description]] : [])),
})
