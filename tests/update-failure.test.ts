// What the Updates page says of an update that did not go in: one plain reason, with nothing of the command behind it.
import { expect, test } from 'vitest'
import { CommandError } from '../src/git.ts'
import { failureOutput, UpdateFailed, updateSaid, whyFailed } from '../src/update-failure.ts'

const failed = (output: string) => Object.assign(Object.create(CommandError.prototype) as CommandError, { message: 'deploy.sh switch failed', output, exit: 1 })

test('the reason is found where it is known, and else by the step the update was at', () => {
  const plain = new Error('exit 1')
  expect((['backup', 'build', 'check', 'rollback', 'download', 'restart'] as const).map((step) => whyFailed(plain, step))).toEqual(['backup', 'build', 'trial', 'start', 'other', 'other'])
  expect(whyFailed(new UpdateFailed('pnpm', 'spawn pnpm ENOENT'), 'build')).toBe('pnpm')
  expect(whyFailed(failed('fatal: unable to access: Could not resolve host: example.com'), 'download')).toBe('offline')
  // A trial's error ends with the new hub's own log.
  for (const line of ['getaddrinfo ENOTFOUND example.com', 'Failed to connect to bus: No such file or directory']) expect(whyFailed(new Error(`The new version did not start on a copy.\n${line}`), 'check')).toBe('trial')
  // The service manager that did not answer outranks what the command around it made of that.
  const bus = failed('[deploy] could not stop the hub\nFailed to connect to bus: Connection refused\n')
  for (const error of [bus, new UpdateFailed('other', bus)]) expect(whyFailed(error, 'restart')).toBe('manager')
})

test('a reason names no file, command or path, and the log is told all of it', () => {
  for (const why of ['backup', 'offline', 'pnpm', 'build', 'trial', 'start', 'stuck', 'oneWay', 'manager', 'busy', 'changed', 'stopped', 'other'] as const) {
    expect(updateSaid(why)).toMatch(/\.$/)
    expect(updateSaid(why)).not.toMatch(/\/|\.(?:sh|log|ts|md|json)\b|\bgit\b|checkout|commit|exit|Error/)
  }
  expect(failureOutput(new UpdateFailed('other', failed('line one\nline two')))).toBe('deploy.sh switch failed\nline one\nline two')
})
