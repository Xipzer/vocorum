// Loaded into a hub under trial (node --import), before anything of it: counts what the hub writes, one after another, and ends
// the program without a word right after the one it is told (tests/hard-stop-kit.ts). Between any two of them is where a computer goes off.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { DatabaseSync, StatementSync } from 'node:sqlite'

let on = false, at = 0
const steps = []
function step(what) {
  if (!on) return
  steps.push(what.replace(/\s+/g, ' ').slice(0, 110))
  if (steps.length === at) process.kill(process.pid, 'SIGKILL')
}
const WRITES = /^\s*(insert|update|delete|replace|commit|release)\b/i
for (const name of ['run', 'all', 'get']) {
  const was = StatementSync.prototype[name]
  StatementSync.prototype[name] = function (...args) { const answer = was.apply(this, args); if (on && WRITES.test(this.sourceSQL)) step(this.sourceSQL); return answer }
}
const exec = DatabaseSync.prototype.exec
DatabaseSync.prototype.exec = function (sql) { const answer = exec.call(this, sql); if (on && WRITES.test(sql)) step(sql); return answer }
for (const name of ['rename', 'writeFile', 'rm', 'copyFile', 'mkdir']) {
  const later = fs.promises[name], now = fs[`${name}Sync`]
  fs.promises[name] = async (...args) => { const answer = await later.apply(fs.promises, args); step(`${name} ${args[0]}`); return answer }
  fs[`${name}Sync`] = (...args) => { const answer = now.apply(fs, args); step(`${name} ${args[0]}`); return answer }
}
syncBuiltinESMExports()
process.on('message', ({ arm, report }) => {
  if (arm !== undefined) { on = true; at = arm; steps.length = 0; process.send({ armed: true }) }
  if (report) { on = false; process.send({ steps }) }
})
process.channel?.unref()
