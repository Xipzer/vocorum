// The OpenCode that runs on this computer already is somebody's own, and the agent shares it. When that one is older than
// Kimaki takes, Kimaki ends at its first start with the reason in its log alone.

export type OldOpencode = { version: string; needs: string }

const OLD = /^OpenCode (\d+\.\d+\.\d+) is older than the minimum (\d+\.\d+\.\d+)\b/gm

/** What the last start in Kimaki's log ended with. `connected`: what the log says of one that did start. */
export function oldInLog(log: string, connected: string): OldOpencode | null {
  const last = [...log.slice(log.lastIndexOf(connected) + 1).matchAll(OLD)].at(-1)
  return last ? { version: last[1]!, needs: last[2]! } : null
}

export const oldOpencodeWords = ({ version, needs }: OldOpencode, where = 'this computer', then = 'try again') =>
  `OpenCode ${version} is running on ${where}, and your agent needs ${needs} or newer. Run "opencode upgrade" and "opencode service restart" there, then ${then}.`
