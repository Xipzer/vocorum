// Stands in for the program of the hub's own way into Tailscale (crates/way): the same lines, and no network. `folder`: `in.json` says who has
// signed in there, `start.json` what the hub said first, `orders` every order.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const at = (name) => path.join(process.argv[2], name), say = (v) => console.log(JSON.stringify(v))
let was = '', first = true
const state = () => {
  const now = fs.existsSync(at('in.json')) ? fs.readFileSync(at('in.json'), 'utf8') : ''
  if (now === was && !first) return
  was = now
  first = false
  say(now ? { is: 'state', state: 'Running', ips: ['100.64.0.1'], name: 'vocorum.tail1.ts.net.', phones: [], expires: null, ...JSON.parse(now) } : { is: 'state', state: 'NeedsLogin', ips: [], name: '', phones: [] })
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const order = JSON.parse(line)
  if (!order.do) {
    fs.writeFileSync(at('start.tmp'), line)
    fs.renameSync(at('start.tmp'), at('start.json'))
    state()
    return setInterval(state, 30)
  }
  fs.appendFileSync(at('orders'), `${line}\n`)
  if (order.do === 'sign-in') say({ is: 'sign-in', url: 'https://login.example.com/a/1' })
  if (order.do === 'listen') say(fs.existsSync(at('shut')) ? { is: 'shut', port: order.port, why: 'taken' } : { is: 'listening', port: order.port })
  if (order.do === 'cert') say(fs.existsSync(at('cert.json')) ? { is: 'cert', name: order.name, ...JSON.parse(fs.readFileSync(at('cert.json'), 'utf8')) } : { is: 'failed', at: 'cert', why: 'not yet' })
  if (order.do === 'leave') { fs.rmSync(at('in.json'), { force: true }); say({ is: 'left' }) }
}).on('close', () => process.exit(0))
