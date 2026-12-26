// Runs once, before a new agent's first start, with that agent's own environment (first-start.ts). A program of its
// own: the hub's certificate authority is trusted only from a program's start on, and Kimaki's files are not ours to
// load into the hub. Kimaki makes its own database, and its own channel where it gets one.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const { dist, dataDir, guild, channel, machine, greeting, notes } = JSON.parse(fs.readFileSync(0, 'utf8'))
const kimaki = (file) => import(pathToFileURL(path.join(dist, file)).href)
const [{ openDb }, project, schema] = await Promise.all([kimaki('db.js'), kimaki('project.js'), kimaki('schema.js')])
const whole = (value) => {
  if (value instanceof Error) throw value
  return value
}

const directory = project.defaultProjectDirectory({ dataDir })
fs.mkdirSync(directory, { recursive: true })
for (const [name, text] of Object.entries(notes)) if (!fs.existsSync(path.join(directory, name))) fs.writeFileSync(path.join(directory, name), text)
if (!fs.existsSync(path.join(directory, '.git'))) {
  // Without git it works too, only without the name of a branch.
  try { execFileSync('git', ['init', '-q'], { cwd: directory, timeout: 10_000, windowsHide: true, stdio: 'ignore' }) } catch {}
}

const api = project.createApi({ token: process.env.KIMAKI_BOT_TOKEN, restUrl: new URL('/api', process.env.KIMAKI_GATEWAY_PROXY_URL.replace(/^ws/, 'http')).toString() })
const { db, close } = whole(await openDb({ dataDir, migrate: true }))
try {
  const own = channel ?? whole(await project.addProjectChannel({
    api, db, guildId: guild, directory,
    name: project.defaultChannelName({ botName: 'kimaki', gateway: true }),
    topic: 'For anything that has no project of its own.',
    machine: machine ?? project.defaultMachineName(),
  })).channelId
  // Kimaki takes a channel with a message in it as set up. One where somebody wrote already needs no greeting.
  if (!(await api.channels.getMessages(own, { limit: 1 })).length) await api.channels.createMessage(own, { content: greeting })
  if (channel) await db.insert(schema.channel_directories).values({ channel_id: channel, directory, channel_type: 'text', guild_id: guild })
} finally {
  close()
}
