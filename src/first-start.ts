// A new agent's first words. On its first start Kimaki greets with an answer of a model: a request to a service on the
// internet before the person has written anything, and often its first words were that the free model takes no more.
// So its channel is there before it starts, with a greeting that stands in this file; Kimaki then does nothing by
// itself, and the first message to it starts the first session. Any Kimaki from npm or our fork: a version this does
// not fit starts as it always did.
//
// Loaded by join-computer.ts too, so it needs no package.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { TRUSTED, type HubPaths } from './config.ts'
import { kimakiName } from './machine-names.ts'
import { readEnv } from './platform.ts'

// Named as the app names it.
export const greeting = (machine: string) => [
  `Hello, I am your AI agent on **${machine.charAt(0).toUpperCase()}${machine.slice(1)}**. Write here what you want done, or ask me anything.`,
  'To work on a project, tell me its folder, or ask me to find your projects. Each one gets a channel of its own.',
  '`/login` connects your own AI plan. Without one I use OpenCode\'s free model, which soon reaches its limit.',
].join('\n')

// What Kimaki's own first session was told, for the first message that asks for it.
const PROJECTS = `# This channel

It is for anything on this computer that has no project of its own. A project gets a channel of its own, mapped to its
folder: a message there starts a session in that folder.

When the user wants channels for their projects:

1. Skip folders that have a channel already: \`kimaki project list\`
2. Not told which folder? Look for git repositories in the usual places of the home folder (Documents, Projects, code,
   dev, src, repos, GitHub), at most 3 folders deep. Show at most 15 that exist, most recently changed first, as a
   numbered list, and ask for the numbers to add.
3. Add each one chosen with its absolute path: \`kimaki project add <folder>\`. It prints the new channel as a mention
   like <#123>: answer with those.

Never add a channel the user did not choose. Keep these messages short.
`

const STUCK = `# Where you are

The user writes to you in **Vocorum**, not in Discord: an app of its own, which runs on a computer of theirs. Channels, threads
and calls look like Discord's and are not. Never send them to Discord. "This", "all this", "it", "the app", "here" mean
Vocorum, never the folder you are in, which they do not know of.

About Vocorum itself, run \`vocorum guide\` first, before any other command or skill, and answer by it. How something is done:
\`vocorum guide "<their words>"\`. Else by its table: something does not work, "how do I remove all this", a phone or laptop, who
can read or is signed in, voice notes, calls, notifications, messages, a deleted channel, backups, updates and versions, a
friend, their AI plan or a different AI, a chat that stopped, slowness, the disk, a new computer, coming back
tomorrow.

`
const NOTES = STUCK + PROJECTS
// The sums of what agents set up before were told: a changed text adds the sum it had. Somebody's own words in that file are never touched.
const BEFORE = ['69eae338e22970d9ee8899c245ab2bf0abca4a34a6959ae5bb129f38aa4b5650', '33763b9aa06b4475d12880bf2b92b55755e5373a8816afd24040d85351871a5c']

/** An agent that was set up by an earlier version is told what this one tells. */
export function renewNotes(paths: HubPaths) {
  const file = path.join(paths.root, 'kimaki-data', 'projects', 'kimaki', 'AGENTS.md')
  try {
    if (BEFORE.includes(createHash('sha256').update(fs.readFileSync(file)).digest('hex'))) fs.writeFileSync(file, NOTES)
  } catch {}
}

/** The folder of this Kimaki's own files; null for a command that is only a way to one. */
function distOf(command: string[]): string | null {
  const file = command.find((part) => /\.m?js$/.test(part)) ?? command[0]!
  try {
    for (let at = path.dirname(fs.realpathSync(file)); at !== path.dirname(at); at = path.dirname(at)) {
      if (fs.existsSync(path.join(at, 'package.json'))) return fs.existsSync(path.join(at, 'dist/onboarding.js')) ? path.join(at, 'dist') : null
    }
  } catch {}
  return null
}

/** Before the first start of the Kimaki in this folder. `general`: finds the channel it answers in; without, it gets one of its own. */
export async function firstStart(paths: HubPaths, { machine, command, guild, general }: { machine: string; command: string[]; guild: string; general?: (() => Promise<string>) | undefined }): Promise<boolean> {
  const dataDir = path.join(paths.root, 'kimaki-data'), dist = distOf(command)
  renewNotes(paths)
  if (!dist || fs.existsSync(path.join(dataDir, 'kimaki.db'))) return false
  try {
    const channel = await general?.()
    const { KIMAKI_BOT_TOKEN, KIMAKI_GATEWAY_PROXY_URL, [TRUSTED]: ca } = readEnv(path.join(paths.root, `${machine}.env`))
    const child = spawn(process.execPath, [path.resolve(import.meta.dirname, '../src/first-start/make.mjs')], {
      env: { ...process.env, KIMAKI_BOT_TOKEN, KIMAKI_GATEWAY_PROXY_URL, ...(ca && { [TRUSTED]: ca }) },
      stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, timeout: 60_000,
    })
    let said = ''
    child.stderr!.on('data', (data: Buffer) => { said += data })
    child.stdin!.on('error', () => {})
    child.stdin!.end(JSON.stringify({ dist, dataDir, guild, channel, machine: kimakiName(machine), greeting: greeting(machine), notes: { 'AGENTS.md': NOTES, '.gitignore': 'node_modules/\ntmp/\n*.log\n.DS_Store\n' } }))
    const code = await new Promise<number | null>((resolve, reject) => child.on('error', reject).on('close', resolve))
    if (code !== 0) throw new Error(said.trim().split('\n').find((line) => /Error/.test(line)) ?? `it ended with ${code}`)
    return true
  } catch (error) {
    console.error(`[first start] ${machine}'s agent greets by itself: ${(error as Error).message}`)
    return false
  }
}
