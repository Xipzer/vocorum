// A machine's name on the hub, and the two that carry rights of their own there: "talk" posts as the person who
// spoke (talk-post.ts), "admin" alone is in the Admin server (admin.ts).

import os from 'node:os'

export const ADMIN_MACHINE = 'admin'
export const TALK_MACHINE = 'talk'
export const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/

/** A machine name from the computer's: lower case letters, digits and dashes. */
export function machineName(hostname = os.hostname()): string {
  const name = hostname.replace(/\.(local|lan|home)$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '')
  return !name || name === ADMIN_MACHINE || name === TALK_MACHINE ? 'my-computer' : name
}
