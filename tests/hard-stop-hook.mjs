// Loaded into a hub under trial (node --import), before anything of it: counts what the hub writes, one after another, and ends
// the program without a word right after the one it is told (tests/hard-stop-kit.ts). Between any two of them is where a computer goes off.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { Socket } from 'node:net'
import os from 'node:os'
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
// Its computer comes back slowly: the clock is wrong (HARD_CLOCK, in ms), and nothing outside answers (HARD_NET=off), until it is told.
let off = Number(process.env['HARD_CLOCK'] ?? 0), net = process.env['HARD_NET'] !== 'off'
const Real = Date, now = Date.now
globalThis.Date = class extends Real {
  constructor(...args) { args.length ? super(...args) : super(now() + off) }
  static now() { return now() + off }
}
// It was turned on so many seconds ago.
if (process.env['HARD_UP']) os.uptime = () => Number(process.env['HARD_UP']) + process.uptime()
const asked = [], connect = Socket.prototype.connect, own = /^(127\.|::1$|localhost$|\/)/
Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0], host = typeof first === 'object' ? (first.path ?? first.host ?? 'localhost') : typeof args[1] === 'string' ? args[1] : String(first).startsWith('/') ? first : 'localhost'
  if (own.test(host)) return connect.apply(this, args)
  asked.push(`${net ? 'on' : 'off'} ${host}`)
  if (process.env['HARD_NET'] === undefined) return connect.apply(this, args)
  setImmediate(() => this.destroy(Object.assign(new Error(`connect ENETUNREACH ${host}`), { code: 'ENETUNREACH' })))
  return this
}
syncBuiltinESMExports()
process.on('message', ({ arm, report, comes }) => {
  if (arm !== undefined) { on = true; at = arm; steps.length = 0; process.send({ armed: true }) }
  if (comes) { off = 0; net = true; process.send({ asked }) }
  if (report) { on = false; process.send({ steps }) }
})
process.channel?.unref()
// Who tries it is gone: it does not stay behind.
process.on('disconnect', () => process.exit())
