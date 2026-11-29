// Running git and the build tools for the updater, and reading commits as releases: every
// published commit is one, and its title and "- " lines are the change log people read.

import { execFile } from 'node:child_process'
import path from 'node:path'

export type Release = { commit: string; date: string; title: string; notes: string[] }

// A failed command's whole output, for the update log.
export class CommandError extends Error {
  constructor(message: string, readonly output: string) {
    super(message)
  }
}

export function run(cmd: string, args: string[], cwd: string, timeout = 600_000, PATH = process.env['PATH'] ?? ''): Promise<string> {
  // git must never stop to ask for a password: a hub nobody is watching would hang.
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, PATH, GIT_TERMINAL_PROMPT: '0', CI: '1' }, shell: process.platform === 'win32' && cmd !== 'git' }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout)
      const what = `${path.basename(cmd).replace(/\.cmd$/, '')} ${args.find((a) => !a.startsWith('-')) ?? ''}`.trim()
      const said = (stderr || '').trim().split('\n').filter(Boolean)
      reject(new CommandError(`${what} failed${(error as NodeJS.ErrnoException).code === 'ENOENT' ? ': not found (ENOENT)' : said.length === 1 ? `: ${said[0]}` : ''}`, `$ ${cmd} ${args.join(' ')}\n${stdout}\n${stderr}`))
    }),
  )
}
export const git = (repo: string, args: string[], timeout = 60_000) => run('git', args, repo, timeout).then((out) => out.trim())

// Commits as releases, newest first: git log's own arguments say which.
export async function history(repo: string, ...range: string[]): Promise<Release[]> {
  const log = await git(repo, ['log', '--format=%H%x1f%cI%x1f%s%x1f%b%x1e', ...range])
  return log.split('\x1e').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const [commit = '', date = '', title = '', body = ''] = entry.split('\x1f')
    return { commit, date, title, notes: bullets(body) }
  })
}

// The "- " lines of a commit message, each with the indented lines it wraps onto.
function bullets(body: string): string[] {
  const notes: string[] = []
  let open = false
  for (const line of body.split('\n')) {
    if (line.startsWith('- ')) notes.push(line.slice(2).trim())
    else if (open && /^\s+\S/.test(line)) notes[notes.length - 1] += ` ${line.trim()}`
    open = line.startsWith('- ') || (open && /^\s+\S/.test(line))
  }
  return notes
}
