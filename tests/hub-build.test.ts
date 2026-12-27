// The built hub (dist/, scripts/build.mjs) has all its packages in it: in a folder of its own, with none beside it, it starts,
// signs a passkey in and answers. Skipped when it has not been built.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { initHub } from '../src/config.ts'
import type { Hub } from '../src/hub.ts'
import { startTestHub, TestDevice, waitFor } from './helpers.ts'

const DIST = path.resolve(import.meta.dirname, '../dist')
const FILES = ['hub.mjs', 'query-compiler.wasm', 'schema.sql']

test.skipIf(!FILES.every((file) => fs.existsSync(path.join(DIST, file))))('the built hub starts, signs in and answers with no packages beside it', async () => {
  const t = await startTestHub(), code = await t.hub.store.createPairing('phone'), root = path.join(t.paths.root, 'alone')
  await t.hub.stop()
  initHub(t.paths, { port: 0 })
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true })
  for (const file of FILES) fs.copyFileSync(path.join(DIST, file), path.join(root, 'dist', file))
  // NODE_PATH: the tests' own start leads to every package there is.
  const hub = spawn(process.execPath, [path.join(root, 'dist/hub.mjs'), 'start'], { cwd: root, env: { ...process.env, NODE_PATH: undefined, VOCORUM_DIR: t.paths.root, VOCORUM_KIMAKI_DIRS: root }, stdio: ['ignore', 'pipe', 'pipe'] })
  const over = new Promise((resolve) => hub.once('exit', resolve))
  try {
    let said = ''
    for (const out of [hub.stdout, hub.stderr]) out.setEncoding('utf8').on('data', (text) => (said += text))
    const localUrl = await waitFor(() => {
      if (hub.exitCode !== null) throw new Error(`it ended:\n${said}`)
      return /listening on (http:\S+)/.exec(said)?.[1]
    }, { timeout: 60_000 })
    const phone = new TestDevice({ localUrl, port: Number(new URL(localUrl).port) } as Hub)
    await phone.pair(code)
    phone.cookie = null
    await phone.login()
    expect((await phone.json('/client/state')).guilds).toHaveLength(1)
  } finally {
    hub.kill()
    await over
    fs.rmSync(t.paths.root, { recursive: true, force: true })
  }
}, 90_000)
