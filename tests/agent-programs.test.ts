// What the hub downloads for a computer without an agent: fixed versions, every file checked, no
// script of a package run; and the hub's own OpenCode is used only where the computer has none.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { hubPaths, loadConfig } from '../src/config.ts'
import { fetchPrograms, findKimaki, hasPrograms, installPrograms, kimakiSetup, runBy } from '../src/kimaki-setup.ts'
import { startTestHub } from './helpers.ts'

const dir = path.resolve(import.meta.dirname, '../src/agent-programs')
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))

// Kimaki comes from the releases of its Vocorum version (docs/install.md), everything else from npm.
const KIMAKI = /^https:\/\/github\.com\/Xipzer\/vocorum-kimaki\/releases\/download\/v(\d+\.\d+\.\d+-vocorum\.\d+)\/kimaki-vocorum-\1\.tgz$/

test('fixed versions, each file with its checksum, none that runs a script to install', () => {
  const { dependencies, optionalDependencies } = read('package.json')
  const { packages } = read('package-lock.json') as { packages: Record<string, { version?: string; resolved?: string; integrity?: string; hasInstallScript?: boolean }> }
  for (const [name, version] of Object.entries({ ...dependencies, ...optionalDependencies })) {
    if (name !== 'kimaki') expect(version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(packages[`node_modules/${name}`]?.version).toBe(name === 'kimaki' ? KIMAKI.exec(String(version))?.[1] : version)
  }
  for (const [name, p] of Object.entries(packages)) {
    if (!name) continue
    expect(p.integrity, name).toMatch(/^sha512-/)
    if (name === 'node_modules/kimaki') expect(p.resolved).toBe(dependencies['kimaki'])
    else expect(p.resolved, name).toMatch(/^https:\/\/registry\.npmjs\.org\//)
    expect(p.hasInstallScript, name).toBeUndefined()
  }
  // Tried for real, the way back too: node scripts/try-agent-programs.mjs --from <the last release>
  expect(read('tried.json')).toMatchObject({ lock: crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'package-lock.json'))).digest('hex'), to: { kimaki: dependencies['kimaki'] } })
  // One OpenCode for each kind of computer: npm takes the one that fits.
  expect(Object.keys(optionalDependencies)).toHaveLength(6)
})

test('a download that breaks off is carried on by the next try; a cancelled one leaves nothing', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-programs-'))
  const paths = hubPaths(root), own = path.join(root, 'kimaki.part')
  // A registry that answers nothing, then one that has nothing: npm asks it, not the internet.
  let answers = false
  const registry = http.createServer((_req, res) => { if (answers) res.writeHead(404).end() }).listen(0, '127.0.0.1')
  const saved = process.env['npm_config_registry'], computer = { PATH: process.env['PATH'], HOME: process.env['HOME'] }
  try {
    await new Promise((r) => registry.once('listening', r))
    process.env['npm_config_registry'] = `http://127.0.0.1:${(registry.address() as AddressInfo).port}/`
    let cancelled = false
    const during = installPrograms(paths, () => {}, () => cancelled)
    during.catch(() => {})
    await expect.poll(() => fs.existsSync(path.join(own, 'download')), { timeout: 10_000 }).toBe(true)
    cancelled = true
    await expect(during).rejects.toThrow()
    // npm has ended too, or it would write its files again.
    if (process.platform === 'linux') {
      const at = fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid)).map((pid) => { try { return fs.readlinkSync(`/proc/${pid}/cwd`) } catch { return '' } })
      expect(at.filter((dir) => dir.startsWith(own))).toEqual([])
    }
    expect(fs.existsSync(own)).toBe(false)
    answers = true
    registry.closeAllConnections()
    await expect(installPrograms(paths)).rejects.toThrow()
    expect(fs.existsSync(path.join(own, 'download'))).toBe(true)
    // Half of it, as a computer turned off leaves it, is not taken for a Kimaki.
    fs.mkdirSync(path.join(own, 'node_modules/kimaki/dist'), { recursive: true })
    fs.writeFileSync(path.join(own, 'node_modules/kimaki/dist/cli.js'), '')
    // (Whatever this computer has of its own is not looked at.)
    Object.assign(process.env, { PATH: root, HOME: root })
    expect(await hasPrograms(paths)).toBe(false)
    fs.renameSync(own, path.join(root, 'kimaki'))
    expect(await findKimaki(paths)).toBe(path.join(root, 'kimaki/node_modules/kimaki/dist/cli.js'))
  } finally {
    Object.assign(process.env, computer)
    if (saved === undefined) delete process.env['npm_config_registry']
    else process.env['npm_config_registry'] = saved
    registry.closeAllConnections()
    registry.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test.skipIf(process.platform !== 'linux')('what has come in never counts back, also while it is put on the disk', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-programs-')), bin = path.join(root, 'bin')
  const saved = { PATH: process.env['PATH'], node: process.execPath }
  fs.mkdirSync(bin)
  // An npm that brings 5 MB, and a disk that takes its time. The try before was cut in the middle of a file, which npm begins anew.
  const half = path.join(root, 'kimaki.part/download/_cacache/tmp'), kept = path.join(root, 'kept')
  fs.mkdirSync(half, { recursive: true })
  fs.writeFileSync(path.join(half, 'half'), Buffer.alloc(9_000_000))
  fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\nmkdir -p download && head -c 5000000 /dev/zero > download/file && sleep 3\n', { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'sync'), `#!/bin/sh\nsleep 3\n[ -f "$2/download/file" ] && touch '${kept}'\nexit 0\n`, { mode: 0o755 })
  const got: number[] = []
  try {
    process.env['PATH'] = `${bin}:${saved.PATH}`
    process.execPath = path.join(bin, 'node')
    const dir = await fetchPrograms(hubPaths(root), (mb) => got.push(mb))
    // Turned off before all of it is on the disk, it need not download it again.
    expect(fs.existsSync(kept)).toBe(true)
    expect(fs.existsSync(path.join(dir, 'download'))).toBe(false)
  } finally {
    process.env['PATH'] = saved.PATH
    process.execPath = saved.node
    fs.rmSync(root, { recursive: true, force: true })
  }
  expect(new Set(got)).toEqual(new Set([5]))
}, 30_000)

test.skipIf(process.platform !== 'linux')('Kimaki is told of the hub\'s own OpenCode only where the computer has none it can use', async () => {
  const t = await startTestHub({ extensions: [] })
  const saved = { PATH: process.env['PATH'], HOME: process.env['HOME'] }
  try {
    const bin = path.join(t.paths.root, 'bin')
    const put = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, { mode: 0o755 }) }
    const opencode = (version: string) => put(path.join(bin, 'opencode'), `#!/bin/sh\necho "opencode v${version}"\n`)
    const own = path.join(t.paths.root, 'kimaki/node_modules/@opencode/cli-linux-x64-baseline/bin/opencode')
    fs.mkdirSync(bin)
    for (const tool of ['sh', 'cat']) fs.symlinkSync(`/bin/${tool}`, path.join(bin, tool))
    Object.assign(process.env, { PATH: bin, HOME: t.paths.root })
    expect(await hasPrograms(t.paths)).toBe(false)
    // A Kimaki of his own is of any version: the hub gets one all the same, and he can still set his up by hand.
    const his = path.join(bin, 'kimaki'), ours = path.join(t.paths.root, 'kimaki/node_modules/kimaki/dist/cli.js')
    put(his, '#!/bin/bash\n')
    opencode('2.6.6')
    expect(await hasPrograms(t.paths)).toBe(false)
    expect(await findKimaki(t.paths)).toBe(his)
    put(ours, '')
    expect(await hasPrograms(t.paths)).toBe(true)
    expect(await findKimaki(t.paths)).toBe(ours)
    fs.rmSync(path.join(bin, 'opencode'))
    expect(await hasPrograms(t.paths)).toBe(false)
    put(own, '#!/bin/sh\n')
    expect(await hasPrograms(t.paths)).toBe(true)
    const env = async (machine: string) => fs.readFileSync((await kimakiSetup(loadConfig(t.paths)!, t.paths, { machine, guilds: [], service: false, extraArgs: [] })).envFile, 'utf8')
    expect(await env('none')).toContain(`\nOPENCODE_PATH=${own}\n`)
    // One it cannot run with is left alone.
    for (const [n, version] of ['1.19.6', '2.0.28'].entries()) {
      opencode(version)
      expect(await env(`old${n}`)).toContain('OPENCODE_PATH=')
    }
    // One that ran by his Kimaki and is now started by the hub's: its file says so, and names an OpenCode that one can use.
    const was = `KIMAKI_LOCK_PORT=29990\n# kimaki: ${his}\n`, now = await runBy(t.paths, was, [process.execPath, ours])
    expect(now).toBe(`KIMAKI_LOCK_PORT=29990\nOPENCODE_PATH=${own}\n# kimaki: ${process.execPath} ${ours}\n`)
    expect(await runBy(t.paths, now, [process.execPath, ours])).toBe(now)
    opencode('2.0.29')
    expect(await env('oldest')).not.toContain('OPENCODE_PATH')
    opencode('2.6.6')
    expect(await env('his')).not.toContain('OPENCODE_PATH')
  } finally {
    Object.assign(process.env, saved)
    await t.cleanup()
  }
}, 60_000)
