// The projects of a hub that was brought back on another computer (src/project-origins.ts): their folders are in no backup, where each
// was cloned from is, and one press clones it again. git is the real one; what it would ask over SSH, a folder here answers.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { backup, restore } from '../src/backup.ts'
import { hubPaths, type HubPaths } from '../src/config.ts'
import { doctor } from '../src/doctor.ts'
import { cleanOrigin, cloneAgain, hostOf, noteOrigins, overHttps } from '../src/project-origins.ts'
import { startTestHub } from './helpers.ts'

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-origins-')), at = (...p: string[]) => path.join(work, ...p)
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Sam', '-c', 'user.email=sam@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
let t: Awaited<ReturnType<typeof startTestHub>>
const ids: Record<string, string> = {}

beforeAll(async () => {
  t = await startTestHub()
  const cloned = (name: string, origin?: string) => {
    fs.mkdirSync(at('home', name), { recursive: true })
    fs.writeFileSync(at('home', name, 'hello.txt'), name)
    git(at('home', name), 'init', '-q')
    git(at('home', name), 'add', '.')
    if (name === 'rose-beds') {
      const besides = `ssh://git@git.invalid${at('far/garden.git')}`
      fs.writeFileSync(at('home', name, '.gitmodules'), `[submodule "besides"]\n\tpath = besides\n\turl = ${besides}\n`)
      git(at('home', name), 'add', '.gitmodules')
      git(at('home', name), 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},besides`)
    }
    git(at('home', name), 'commit', '-qm', 'one')
    fs.mkdirSync(at('far'), { recursive: true })
    git(work, 'clone', '-q', '--bare', at('home', name), at('far', `${name}.git`))
    if (origin) git(at('home', name), 'remote', 'add', 'origin', origin)
  }
  cloned('rose-beds', `ssh://git@git.invalid${at('far/rose-beds.git')}`)
  cloned('garden', `https://sam:made-up-token@git.invalid${at('far/garden.git')}`)
  cloned('no-origin')
  for (const name of ['rose-beds', 'garden', 'no-origin']) ids[name] = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name, type: 0 })).id
  fs.mkdirSync(path.join(t.paths.root, 'kimaki-data'), { recursive: true })
  const db = createClient({ url: `file:${path.join(t.paths.root, 'kimaki-data/kimaki.db')}` })
  await db.execute('PRAGMA journal_mode = WAL')
  await db.execute('CREATE TABLE channel_directories (channel_id TEXT, directory TEXT, channel_type TEXT)')
  for (const [name, id] of Object.entries(ids)) await db.execute({ sql: "INSERT INTO channel_directories VALUES (?, ?, 'text')", args: [id, at('home', name)] })
  db.close()
  // `ssh git@host "git-upload-pack '/a/folder'"`, answered by the folder itself.
  fs.mkdirSync(at('bin'))
  fs.writeFileSync(at('bin/ssh'), '#!/bin/sh\nfor last; do :; done\n[ -z "$UNKNOWN" ] || { echo "Host key verification failed." >&2; exit 255; }\n[ -z "$COMES" ] || mkdir -p "$COMES"\nexec sh -c "$last"\n', { mode: 0o755 })
  vi.stubEnv('PATH', `${at('bin')}:${process.env['PATH']}`)
  // Nothing of it goes out.
  for (const name of ['https_proxy', 'HTTPS_PROXY']) vi.stubEnv(name, 'http://127.0.0.1:9')
}, 60_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await t?.cleanup()
  fs.rmSync(work, { recursive: true, force: true })
})

test('an address goes along without what signs somebody in, and only one that is an address', () => {
  const said = Object.fromEntries(['https://sam:made-up@example.com/sam/a.git?token=1', 'ssh://git:pw@example.com:22/a.git', 'git@example.com:sam/a.git', 'example.com:a.git',
    'http://example.com/a.git', '/srv/a.git', 'C:\\a', 'C:/a', 'file:///srv/a.git', 'ext::sh -c whoami', '-oProxyCommand=a@example.com:b', 'git@-oProxyCommand=a:b', 'a@example.com:-b', 'ssh://-oProxyCommand=a/b', 'https://', ''].map((url) => [url, cleanOrigin(url)]))
  expect(Object.entries(said).filter(([, clean]) => clean !== null)).toEqual([
    ['https://sam:made-up@example.com/sam/a.git?token=1', 'https://example.com/sam/a.git'], ['ssh://git:pw@example.com:22/a.git', 'ssh://git@example.com:22/a.git'],
    ['git@example.com:sam/a.git', 'git@example.com:sam/a.git'], ['example.com:a.git', 'example.com:a.git'],
  ])
  expect(['https://example.com/a', 'ssh://git@example.com:22/a', 'git@example.com:a'].map(hostOf)).toEqual(['example.com', 'example.com', 'example.com'])
  expect(['https://example.com/a', 'ssh://git@example.com:22/sam/a.git', 'git@example.com:22/a.git', 'example.com:/sam/a.git'].map(overHttps)).toEqual([null, 'https://example.com/sam/a.git', 'https://example.com/22/a.git', 'https://example.com/sam/a.git'])
})

test('brought back elsewhere, each that is missing has a line, and one press clones it into its place', async () => {
  vi.stubEnv('HOME', at('home'))
  await backup(t.paths, at('saved'))
  // One that is away as a backup is made stays known.
  fs.renameSync(at('home/garden'), at('garden-away'))
  await noteOrigins(t.paths)
  const note = fs.readFileSync(at('saved/kimaki-data/project-origins.json'), 'utf8')
  expect(JSON.parse(note)).toEqual({ [ids['rose-beds']!]: `ssh://git@git.invalid${at('far/rose-beds.git')}`, [ids['garden']!]: `https://git.invalid${at('far/garden.git')}` })
  expect(JSON.parse(fs.readFileSync(path.join(t.paths.root, 'kimaki-data/project-origins.json'), 'utf8'))).toEqual(JSON.parse(note))

  // Another computer, another name there.
  fs.rmSync(at('home'), { recursive: true })
  vi.stubEnv('HOME', at('new-home'))
  const there: HubPaths = hubPaths(at('new-home/.vocorum'))
  await restore(there, at('saved'))
  // As Kimaki opens it.
  const its = createClient({ url: `file:${path.join(there.root, 'kimaki-data/kimaki.db')}` })
  await its.execute('PRAGMA journal_mode = WAL')
  its.close()
  const lines = async () => (await doctor(there)).filter((c) => c.id.startsWith('project ') || c.id === 'kimaki-projects').map((c) => [c.said?.title ?? c.id, c.status, c.detail, c.said?.cure])
  expect(await lines()).toEqual([
    ['rose-beds', 'warn', 'Its folder is missing. It came from git.invalid.', 'Clone'], ['garden', 'warn', 'Its folder is missing. It came from git.invalid.', 'Clone'],
    ['kimaki-projects', 'warn', `project folders that no longer exist: ${at('new-home/no-origin')}`, undefined],
  ])

  // Pressed twice, it is cloned once.
  const id = ids['rose-beds']!
  await Promise.all([cloneAgain(there, id), cloneAgain(there, id)])
  expect(fs.readFileSync(at('new-home/rose-beds/hello.txt'), 'utf8')).toBe('rose-beds')
  expect(git(at('new-home/rose-beds'), 'remote', 'get-url', 'origin').trim()).toBe(`ssh://git@git.invalid${at('far/rose-beds.git')}`)
  expect((await lines()).map(([title]) => title)).toEqual(['garden', 'kimaki-projects'])

  // Neither what it names besides, nor over a folder that came meanwhile.
  expect(fs.readdirSync(at('new-home/rose-beds/besides'))).toEqual([])
  fs.rmSync(at('new-home/rose-beds'), { recursive: true })
  vi.stubEnv('COMES', at('new-home/rose-beds'))
  await expect(cloneAgain(there, id)).rejects.toMatchObject({ status: 409, message: 'The folder is there by now.' })
  vi.stubEnv('COMES', '')
  expect(fs.readdirSync(at('new-home/rose-beds'))).toEqual([])
  fs.writeFileSync(at('new-home/rose-beds/mine.txt'), 'mine')
  await cloneAgain(there, id)
  expect(fs.readdirSync(at('new-home/rose-beds'))).toEqual(['mine.txt'])

  // Private, or away: it says so, leaves nothing, and stays to be pressed again.
  await expect(cloneAgain(there, ids['garden']!)).rejects.toMatchObject({ status: 502, message: 'git.invalid did not give it. Private? Sign in to it on the hub’s computer.' })
  expect(fs.readdirSync(at('new-home')).sort()).toEqual(['.vocorum', 'rose-beds'])
  await expect(cloneAgain(there, 'nonsense')).rejects.toMatchObject({ status: 404 })
  expect((await lines()).map(([title]) => title)).toEqual(['garden', 'kimaki-projects'])
  // The key is there, and ssh does not know the other side yet: that is what it says.
  fs.rmSync(at('new-home/rose-beds'), { recursive: true })
  vi.stubEnv('UNKNOWN', '1')
  await expect(cloneAgain(there, id)).rejects.toMatchObject({ status: 502, message: 'The hub’s computer does not know git.invalid yet. Connect to it there once with ssh.' })

  // A folder of another system has no place here.
  // Kimaki writes it from a process of its own.
  const kimaki = (sql: string) => execFileSync(process.execPath, ['-e', `const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]); db.exec(process.argv[2]); db.close()`, path.join(there.root, 'kimaki-data/kimaki.db'), sql], { stdio: ['ignore', 'ignore', 'pipe'] })
  kimaki(`UPDATE channel_directories SET directory = 'C:\\garden' WHERE channel_id = '${ids['garden']!}'`)
  expect((await lines()).map(([title]) => title)).toEqual(['rose-beds', 'kimaki-projects'])
  await expect(cloneAgain(there, ids['garden']!)).rejects.toMatchObject({ status: 404 })

  // A list that cannot be read now is no empty one: what is known stays.
  kimaki('ALTER TABLE channel_directories RENAME COLUMN directory TO other')
  await expect(noteOrigins(there)).rejects.toThrow()
  expect(JSON.parse(fs.readFileSync(path.join(there.root, 'kimaki-data/project-origins.json'), 'utf8'))).toEqual(JSON.parse(note))
  await expect(cloneAgain(there, id)).rejects.toMatchObject({ status: 503 })
}, 60_000)
