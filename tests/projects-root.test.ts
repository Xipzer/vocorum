// Where new projects go (the owner's rule, onboarding-plan.md): a folder the person keeps code in
// already (a JetBrains IDE's <Ide>Projects, ~/Projects or ~/Code, in that order), else ~/Projects. The hub Kimaki is told it
// in its env file, so the hub and Kimaki agree.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { initHub, loadConfig } from '../src/config.ts'
import { projectsRootFor } from '../src/machine-projects.ts'
import { startTestHub } from './helpers.ts'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-home-'))
let t: Awaited<ReturnType<typeof startTestHub>>

beforeAll(async () => {
  t = await startTestHub()
})

afterAll(async () => {
  await t?.cleanup()
  fs.rmSync(home, { recursive: true, force: true })
})

test('a folder the person keeps code in already wins, in that order; else ~/Projects', () => {
  expect(projectsRootFor(home)).toBe(path.join(home, 'Projects'))
  fs.mkdirSync(path.join(home, 'Code'))
  expect(projectsRootFor(home)).toBe(path.join(home, 'Code'))
  fs.mkdirSync(path.join(home, 'Projects'))
  expect(projectsRootFor(home)).toBe(path.join(home, 'Projects'))
  fs.mkdirSync(path.join(home, 'IdeaProjects'))
  expect(projectsRootFor(home)).toBe(path.join(home, 'IdeaProjects'))
  // A file of that name is no folder for projects.
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-home-'))
  fs.writeFileSync(path.join(other, 'IdeaProjects'), '')
  expect(projectsRootFor(other)).toBe(path.join(other, 'Projects'))
  fs.rmSync(other, { recursive: true, force: true })
})

test('the hub Kimaki is told the projects folder the hub uses', async () => {
  initHub(t.paths, { projectsRoot: path.join(home, 'Code') })
  const { kimakiSetup } = await import('../src/kimaki-setup.ts')
  const made = await kimakiSetup(loadConfig(t.paths)!, t.paths, { machine: 'desk', guilds: [], kimaki: '/usr/bin/true', service: false, extraArgs: [] })
  expect(fs.readFileSync(made.envFile, 'utf8')).toMatch(new RegExp(`^KIMAKI_PROJECTS_ROOT=${path.join(home, 'Code').replace(/[/\\]/g, '\\$&')}$`, 'm'))
})
