// A machine's name on the hub, and the two that carry rights of their own there: "talk" posts as the person who
// spoke (talk-post.ts), "admin" alone is in the Admin server (admin.ts).

import os from 'node:os'

import { plainName } from './category-machine.ts'

export const ADMIN_MACHINE = 'admin'
export const TALK_MACHINE = 'talk'
export const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/

/** A machine name from the computer's: lower case letters, digits and dashes. */
export function machineName(hostname = os.hostname()): string {
  const name = plainName(hostname)
  return !name || name === ADMIN_MACHINE || name === TALK_MACHINE ? 'my-computer' : name
}

/** What Kimaki must be told to call this computer, where the hub knows it by another name than its own: two computers can have one. */
export const kimakiName = (machine: string, hostname = os.hostname()): string | undefined =>
  plainName(hostname) === machine ? undefined : `${machine.charAt(0).toUpperCase()}${machine.slice(1)}`
