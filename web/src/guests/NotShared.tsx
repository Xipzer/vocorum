import type { Message } from '../api.ts'

const LINES = { files: 'A file here is not shared with you.', forward: 'A forwarded message here is not shared with you.' }

/** Where a guest does not get all of a message, so that what is said about it is not a riddle to him. */
export const NotShared = ({ what }: { what: NonNullable<Message['not_shared']> }) =>
  <p className="not-shared">{what.length > 1 ? 'Files and a forwarded message here are not shared with you.' : LINES[what[0]!]}</p>
