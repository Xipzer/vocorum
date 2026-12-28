// `vocorum` on a computer that was added to a hub (join-computer.ts). Runs without the packages, by bin/vocorum.js.

import os from 'node:os'
import path from 'node:path'
import { hubPaths } from './config.ts'
import { withOwnGit } from './git.ts'
import { AGAIN, join, joined, leave } from './join-computer.ts'
import { WINDOWS } from './platform.ts'

process.env['PATH'] = withOwnGit(process.env['PATH'] ?? '')
const paths = hubPaths()
const repo = path.resolve(import.meta.dirname, '..')
const [command, ...args] = process.argv.slice(2)

async function main() {
  const state = joined(paths)
  if (command === 'join') {
    const { machine, online } = await join(paths, args[0] ?? null, repo, { name: os.hostname() })
    if (!online) throw new Error(`This computer is added as ${machine}, but its agent is not online yet. Its log: ${path.join(paths.root, 'kimaki.log')}. Run the line again to go on; it needs no code.`)
    console.log(`\nThis computer is ${machine} in Vocorum now, and its agent is online.`)
    await (await import('./discord/added.ts')).offerAdded(paths)
    return
  }
  if (command === 'discord' && args[0] === 'connect') {
    const { connectAdded, said } = await import('./discord/added.ts')
    said(await connectAdded(paths))
    return
  }
  if (command === 'discord' && args[0] === 'disconnect') {
    const { disconnectDiscord } = await import('./discord/theirs.ts')
    console.log((await disconnectDiscord(paths)) ? 'Your own Kimaki runs on Discord again. What came over stays in Vocorum.' : 'Discord is not connected.')
    return
  }
  if (command === 'uninstall') {
    const doIt = args.includes('--yes')
    if (doIt && !(await leave(paths))) console.log(`The hub did not hear it. ${AGAIN}, and remove ${state?.machine} there.`)
    const { uninstall } = await import('./leave.ts')
    const { steps } = await uninstall(null, paths, { execute: doIt, deleteData: true, repo })
    if (!doIt) console.log('vocorum uninstall would:')
    for (const s of steps) console.log(`  ${s.done ? 'done' : '-'} ${s.detail}`)
    if (!doIt) console.log('\nNothing changed. Run again with --yes to do it.')
    return
  }
  if (command === 'guide' && state) {
    if (args.length) {
      console.log((await import('./help/say.ts')).howTo(args.join(' '), state.address))
      return
    }
    console.log((await import('./guide.ts')).guide({ repo, root: paths.root, here: null, wrong: null, added: { machine: state.machine ?? 'a new computer', hub: state.hub } }))
    return
  }
  console.log(state ? `This computer was added to the hub ${state.hub} (${state.address})${state.machine ? ` as ${state.machine}` : ', not to its end yet'}.\nIts agent's log: ${path.join(paths.root, 'kimaki.log')}\n\n  vocorum join              get the newest agent, or go on where it stopped\n  vocorum uninstall --yes   take it away from here and from the hub` : `This computer was not added to a hub. ${AGAIN}.`)
  if (command && !['help', '--help', '-h', 'status', 'doctor'].includes(command)) process.exitCode = 2
}

main().catch((error: Error) => {
  console.error(`\n${error.message}`)
  process.exitCode = 1
}).finally(() => { if (WINDOWS) process.stdin.unref?.() })
