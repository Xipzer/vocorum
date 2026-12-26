// `pnpm typecheck`: the three projects beside each other, each on one thread. Left to itself tsc gives every project four
// checkers, and each of them works out the shared types anew: a quarter more work and memory. One project after the other,
// the first with an error would hide what is wrong in the next.
import { execFile } from 'node:child_process'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const tsc = path.join(root, 'node_modules/typescript/bin/tsc')
// The hub and its tests; the tests that need the types of a page; the app.
const PROJECTS = ['tsconfig.json', 'tsconfig.dom.json', 'web']

const right = await Promise.all(PROJECTS.map((project) => new Promise((done) => {
  const args = [tsc, '--noEmit', '--singleThreaded', '-p', project, ...(process.stdout.isTTY ? ['--pretty'] : [])]
  // Printed in one piece when it is done: tsc writes bit by bit, and three at once would tear each other's lines.
  execFile(process.execPath, args, { cwd: root, maxBuffer: Infinity }, (error, said, trouble) => {
    process.stdout.write(said)
    process.stderr.write(trouble)
    // It never ran to its end: a computer short of memory ends it, or has no room to start it.
    if (error && !said) console.error(`${project} was not checked: ${error.signal ?? error.message.split('\n')[0]}`)
    done(!error)
  })
})))
process.exitCode = right.every(Boolean) ? 0 : 1
