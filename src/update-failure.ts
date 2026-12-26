// What an update that did not go in says to the person who reads it: what happened, and what helps. That the version
// before still runs is said by the page around it. Commands, files and their output stand in update.log alone.
// In a file of its own, which loads nothing of the updater: its sources throw UpdateFailed.

const SAID = {
  backup: 'The backup before the update could not be made. Try again.',
  offline: 'The new version could not be fetched. See that the hub’s computer is online, then try again.',
  pnpm: 'The program pnpm is missing on the hub’s computer. Ask your agent to install it, then try again.',
  build: 'The new one could not be built on the hub’s computer. Try again, and if it fails again, ask your agent to look at it.',
  trial: 'The new one did not start on a copy of your data, so it was not put in. Try again later, or wait for the next one.',
  start: 'The new one did not run well, so the one before was put back. Try again later, or wait for the next one.',
  stuck: 'The new one did not run well, and the one before needed help to start again. Ask your agent to look at it before you try again.',
  oneWay: 'There would have been no way back from the new one, so it was not put in. Wait for the next one.',
  manager: 'The hub’s computer did not let Vocorum restart. Restart that computer, then try again.',
  busy: 'Another update was still at work. Try again in a few minutes.',
  changed: 'Somebody changed Vocorum’s own files on the hub’s computer. Ask your agent to update it: it keeps those changes.',
  stopped: 'The update stopped before it was done. Try again.',
  other: 'Something went wrong on the hub’s computer. Try again, and if it fails again, ask your agent to look at it.',
}
export type Why = keyof typeof SAID
export const updateSaid = (why: Why) => SAID[why]

/** Thrown by what knows why; `cause` is what the log is told. */
export class UpdateFailed extends Error {
  readonly why: Why
  constructor(why: Why, cause: Error | string) {
    super(typeof cause === 'string' ? cause : cause.message, { cause })
    this.why = why
  }
}

const AT: Partial<Record<string, Why>> = { backup: 'backup', build: 'build', check: 'trial', rollback: 'start' }

/** Why it did not go in; `step`: where the update was. */
export function whyFailed(error: unknown, step: string): Why {
  const said = failureOutput(error)
  // systemd of this account is gone or cannot be reached: nothing here can be stopped or started.
  // What a trial says holds the last lines of the new hub's own log, which may name either for reasons of its own.
  if (step !== 'check' && /Failed to connect to (?:the )?(?:user scope )?bus|System has not been booted with systemd/i.test(said)) return 'manager'
  if (error instanceof UpdateFailed) return error.why
  if ((step === 'download' || step === 'build') && /\b(?:ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH)\b|Could not resolve host/.test(said)) return 'offline'
  if (step === 'look' && /\bgit (?:ls-remote|fetch) failed(?!: not found)/.test(said)) return 'offline'
  return AT[step] ?? 'other'
}

/** All a failure has to say, for the log: its message, and what the command under it printed. */
export function failureOutput(error: unknown): string {
  const lines: string[] = []
  for (let e = error, i = 0; e instanceof Error && i < 6; e = e.cause, i++) {
    if (!lines.includes(e.message)) lines.push(e.message)
    if ('output' in e && typeof e.output === 'string') lines.push(e.output)
  }
  return lines.join('\n')
}
