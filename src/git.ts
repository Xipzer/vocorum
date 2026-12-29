// Running git and the build tools for the updater, and reading commits as releases: every
// published commit is one. The change log people read is its "News: " lines (newsIn); where nobody wrote any, its title
// and "- " lines.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { News, Release } from './release-types.ts'

export type { Release } from './release-types.ts'

// A failed command's whole output, for the update log.
export class CommandError extends Error {
  readonly output: string
  readonly exit: number | null
  constructor(message: string, output: string, exit: number | null = null) {
    super(message)
    this.output = output
    this.exit = exit
  }
}

export function run(cmd: string, args: string[], cwd: string, timeout = 600_000, PATH = process.env['PATH'] ?? ''): Promise<string> {
  // git must never stop to ask for a password: a hub nobody is watching would hang.
  // pnpm is a .cmd on Windows, which only a shell starts; given one line, as Node warns about arguments beside a shell.
  const shell = process.platform === 'win32' && cmd !== 'git'
  return new Promise((resolve, reject) =>
    execFile(shell ? [cmd, ...args].join(' ') : cmd, shell ? [] : args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, PATH, GIT_TERMINAL_PROMPT: '0', CI: '1' }, shell }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout)
      const what = `${path.basename(cmd).replace(/\.cmd$/, '')} ${args.find((a) => !a.startsWith('-')) ?? ''}`.trim()
      const said = (stderr || '').trim().split('\n').filter(Boolean)
      reject(new CommandError(`${what} failed${(error as NodeJS.ErrnoException).code === 'ENOENT' ? ': not found (ENOENT)' : said.length === 1 ? `: ${said[0]}` : ''}`, `$ ${cmd} ${args.join(' ')}\n${stdout}\n${stderr}`, typeof error.code === 'number' ? error.code : null))
    }),
  )
}
/** The PATH with the git the install script got for a computer that has none (scripts/install.sh, install.ps1). First: a new Mac's own `git` only asks for the developer tools. */
export function withOwnGit(PATH: string, home = os.homedir()): string {
  const [dir, name] = process.platform === 'win32' ? [path.join(process.env['LOCALAPPDATA'] ?? '', 'vocorum-git', 'cmd'), 'git.exe'] : [path.join(home, '.vocorum-git', 'cmd'), 'git']
  return !fs.existsSync(path.join(dir, name)) || PATH.split(path.delimiter).includes(dir) ? PATH : [dir, PATH].filter(Boolean).join(path.delimiter)
}
export const git = (repo: string, args: string[], timeout = 60_000) => run('git', args, repo, timeout).then((out) => out.trim())

/** Fetches what `here` asks for. The hub and its updater, a process of its own, can look for a new version at one moment: git
 *  lets one of them move the branch and fails the other, for which it is there a moment later. */
export async function fetchFor(here: () => Promise<boolean>, repo: string, args: string[], timeout: number) {
  try {
    await git(repo, ['fetch', '--quiet', '--no-tags', ...args], timeout)
  } catch (error) {
    const until = performance.now() + 2000
    while (!(await here())) {
      if (performance.now() > until) throw error
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
}

// Commits as releases, newest first: git log's own arguments say which.
export async function history(repo: string, ...range: string[]): Promise<Release[]> {
  // Both update sources ask for a two-dot range. Notes and tests can travel
  // with a real update but cannot justify restarting a hub on their own.
  const span = range.find((arg) => /^(?:HEAD|[a-f0-9]{40,64})\.\.[a-f0-9]{40,64}$/.test(arg))
  if (span) {
    const paths = range.indexOf('--')
    const changed = await git(repo, ['diff', '--no-renames', '--name-only', span, ...(paths < 0 ? ['--', '.'] : range.slice(paths)), ':(exclude)apps/desktop/release-notes', ':(exclude)tests'])
    if (!changed) return []
  }
  const log = await git(repo, ['log', '--format=%H%x1f%cI%x1f%s%x1f%b%x1e', ...range])
  let told = false
  const takenBack = new Set<string>()
  return log.split('\x1e').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const [commit = '', date = '', title = '', body = ''] = entry.split('\x1f')
    // The newest first, so what a later one takes back is known before the one that said it.
    for (const [, said] of body.matchAll(/^Not news: *(\S.*?) *$/gm)) takenBack.add(said!)
    const news = takenBack.has(title) ? [] : newsIn(body) ?? (told ? [] : undefined)
    told ||= news !== undefined
    return { commit, date, title, notes: bullets(body), ...(news && { news }) }
  })
}

// What somebody who uses the hub gets, a line for each thing: "News: …", or "Top news: …" for what matters most. Written on
// the last commit of a piece of work, for all of it: the commits before it say nothing by themselves. "News: none" for
// work with nothing in it to see; a line that says so of itself is none either. "Not news: <title>" in a later commit takes back
// what the one of that title said.
function newsIn(body: string): News[] | undefined {
  const lines = [...body.matchAll(/^(Top news|News): *(\S.*)$/gm)]
  if (!lines.length) return undefined
  return lines.filter(([, , text]) => !/^(?:none\s*$|nothing to see\b)/i.test(text!)).map(([, kind, text]) => ({ text: text!.trim(), ...(kind === 'Top news' && { top: true as const }) }))
}

// Commits that change nothing a person using the hub sees, named by the area before the
// subject's colon: "Tests:", "Panels test:", "Docs:", "README:", "CI:", "Deploy:", "Plans:",
// "Hub ledger:". A bare "Ledger:" is the app's request ledger, which people do see. The notes
// file written for a build ("Apps 0.2.29: release notes") is bookkeeping too.
const BACKSTAGE = /^(?:tests?|docs|readme|ci|deploy|plans?|tests?\s.*|.*\s(?:tests?|ledger))$/i
export function backstage(title: string) {
  if (/^[\w .-]+ v?\d+\.\d+\.\d+: release notes$/i.test(title)) return true
  const colon = title.indexOf(': ')
  return colon > 0 && colon <= 40 && BACKSTAGE.test(title.slice(0, colon))
}

/** The releases worth an update: with news, or not backstage by their title. */
export const listed = (releases: Release[]) => releases.filter((r) => r.news?.length || !backstage(r.title))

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
