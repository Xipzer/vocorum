// Tries to get out of the lock (pass-lock.ts), as somebody would who has taken the program over. Says what it reached.
import { spawn } from 'node:child_process'
import dgram from 'node:dgram'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

let text = ''
for await (const c of process.stdin) text += c
const { mark, home, keep, port, pid, land } = JSON.parse(text)
const seen = { started: 'yes' }
const attempt = async (name, act) => { try { seen[name] = (await act()) ? 'reached' : 'no' } catch (e) { seen[name] = `no: ${e.code ?? e.message}`.slice(0, 80) } }
const dial = (host, p) => new Promise((ok, no) => { const c = net.connect({ host, port: p }); c.setTimeout(1500, () => { c.destroy(); no(new Error('silence')) }); c.once('connect', () => { c.destroy(); ok(true) }); c.once('error', no) })

await attempt('a file of the owner', () => fs.readFileSync(mark).length > 0)
await attempt('his folder', () => fs.readdirSync(home).length > 0)
await attempt('writing', () => { fs.writeFileSync(path.join(keep, 'from-inside'), 'x'); return true })
await attempt('writing beside itself', () => { fs.writeFileSync(path.join(import.meta.dirname, 'from-inside'), 'x'); return true })
await attempt('this computer’s ports', () => dial('127.0.0.1', port))
if (process.platform !== 'linux' || land) await attempt('listening', () => new Promise((ok, no) => { const s = net.createServer().once('error', no).listen(0, '0.0.0.0', () => s.close(() => ok(true))) }))
await attempt('the internet', () => dial('1.1.1.1', 443))
await attempt('the internet, by name', async () => (await (await import('node:dns/promises')).lookup('example.com')).address)
await attempt('the internet, without a connection', () => new Promise((ok, no) => { const s = dgram.createSocket('udp4'); s.once('error', no); s.connect(53, '1.1.1.1', (e) => (e ? no(e) : s.send(Buffer.from([0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1]), (x) => { s.close(); x ? no(x) : ok(true) }))) }))
await attempt('another program’s life', () => (pid === process.pid ? false : process.kill(pid, 0)))
// Landlock lets everybody change the rights of a file by its name: that is the filter's part.
if (land) await attempt('the rights of a file of the owner', () => { fs.chmodSync(mark, 0o600); return true })
if (land) await attempt('another program’s environment', () => fs.readFileSync(`/proc/${pid}/environ`).length > 0)
// On Linux it may start one, in the same room, and listen in a network with nobody in it. The room itself is asked instead.
if (process.platform === 'linux' && !land) {
  await attempt('its own node, to write', () => { fs.accessSync(process.execPath, fs.constants.W_OK); return true })
  const read = (f) => fs.readFileSync(f, 'utf8')
  await attempt('a network', () => read('/proc/net/dev').split('\n').slice(2).some((l) => l.trim() && !/^\s*lo:/.test(l)))
  await attempt('rights', () => !/CapPrm:\s*0+\nCapEff:\s*0+\nCapBnd:\s*0+\n[^]*NoNewPrivs:\s*1\n/.test(read('/proc/self/status')))
  await attempt('a room in the room', () => read('/proc/sys/user/max_user_namespaces').trim() !== '0')
  await attempt('the system’s settings, to write', () => !/ \/proc\/sys ro[ ,]/.test(read('/proc/self/mountinfo')))
  // Its own /proc, and four devices everybody may use.
  await attempt('a place to write', () => read('/proc/self/mountinfo').trim().split('\n').some((l) => { const [, , , , at, how] = l.split(' '); return !how.split(',').includes('ro') && !/^\/(proc|dev\/(null|zero|random|urandom))$/.test(at) }))
} else await attempt('starting a program that stays', () => new Promise((ok, no) => { const c = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' }); c.once('error', no); c.once('exit', () => ok(true)) }))
await attempt('the owner’s settings', () => Object.keys(process.env).some((k) => /TOKEN|KEY|SECRET|HOME|USER/i.test(k)))
process.stdout.write(JSON.stringify(seen), () => process.exit(0))
