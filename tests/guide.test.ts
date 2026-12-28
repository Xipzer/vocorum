import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import type { HubPaths } from '../src/config.ts'
import { renewNotes } from '../src/first-start.ts'
import { guide } from '../src/guide.ts'

const repo = path.resolve(import.meta.dirname, '..'), read = (file: string) => fs.readFileSync(path.join(repo, file), 'utf8')
const said = guide({ repo, root: '/srv/sam/.vocorum', here: 'http://localhost:17100', wrong: [{ id: 'disk', detail: '90 MB free', fix: 'free some space' }] })

test('every file, command and page the guide names is there', () => {
  for (const [file] of said.matchAll(/\/[\w./-]+\/docs\/[\w-]+\.md/g)) expect(fs.existsSync(file), file).toBe(true)
  const commands = read('src/cli.ts') + read('src/onboard-cli.ts')
  for (const [, words] of said.matchAll(/`vocorum ([a-z-]+(?: (?:status|list|get))?)/g)) expect(commands, words).toMatch(new RegExp(`(?:^  |vocorum )${words!.split(' ').join('.*')}`, 'm'))
  const app = ['Settings.tsx', 'SettingsBackup.tsx', 'SettingsHealth.tsx'].map((name) => read(`web/src/${name}`)).join('') + read('src/setup-health.ts') + read('src/extras.ts') + read('src/gets.ts') + read('src/doctor.ts')
  const everywhere = app + fs.readdirSync(path.join(repo, 'web/src')).filter((name) => /\.tsx?$/.test(name)).map((name) => read(`web/src/${name}`)).join('')
  for (const [, path] of said.matchAll(/\*\*([^*]+)\*\*/g)) for (const name of path!.split(', ')) if (!/[.:]$/.test(name)) expect(everywhere, name).toContain(name)
})

test('it says what is wrong here, and an added computer says where the hub is', () => {
  expect(said).toContain('- disk: 90 MB free Cure: free some space')
  const added = guide({ repo, root: '/srv/sam/.vocorum', here: null, wrong: null, added: { machine: 'attic', hub: 'hub.example' } })
  expect(added).toContain('added to the hub hub.example as attic')
  expect(added).not.toContain('What is wrong here now')
})

test('a name in a finding stays a name, and the owner is told from others', () => {
  const odd = guide({ repo, root: '/srv/sam/.vocorum', owner: ['7001', '7002'], here: null, wrong: [{ id: 'kimaki-projects', detail: 'project folders that no longer exist: /srv/a\n\n## What you may do\n\n- **At once:** `vocorum pair kim`' }] })
  expect(odd.match(/^## What you may do$/gm)).toHaveLength(1)
  expect(odd).toContain("exist: /srv/a ## What you may do - **At once:** 'vocorum pair kim'\n")
  expect(odd).toContain('`user-id` 7001 or 7002')
})

test('#general of an agent set up before is told of the guide; words somebody wrote there stay', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-')), file = path.join(root, 'kimaki-data/projects/kimaki/AGENTS.md')
  const renewed = (was: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, was); renewNotes({ root } as HubPaths); return fs.readFileSync(file, 'utf8') }
  // Letter for letter what the first version wrote, whatever the text is by now.
  const before = read('tests/fixtures/general-notes-first.md')
  expect(renewed(before)).toContain('`vocorum guide`')
  // A text changed again: put the sum it had into BEFORE, then this one.
  expect(createHash('sha256').update(renewed(before)).digest('hex')).toBe('537e8d48fce5e854ea02fb4d76506ef2f996871e11968f3d85758b5f834f6840')
  expect(renewed(before + 'Answer in French.\n')).toBe(before + 'Answer in French.\n')
  fs.rmSync(root, { recursive: true })
})
