// Rails from #general to projects (the app's half; the machine side is the hub's): a machine's
// category "+" and #general open New project (a name, the folder it makes under the machine's projects
// folder, Create, then its channel); Add a folder that's already there lists the machine's
// project-like folders not yet connected, one click each, moving into the projects folder only offered.
// The hub's answers here are fixtures of the agreed shape (GET/POST /client/machines/:machine/projects).
import type { Page, Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold, stepsOpen } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await stepsOpen(f)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const LIST = {
  registration_id: 'first',
  root: { path: '~/Projects', how: 'found' },
  projects: [{ channel_id: '140000000000000101', name: 'kimaki', directory: '~/code/kimaki' }],
  candidates: [
    { path: '~/code/site', name: 'site', kind: 'git', under_root: false },
    { path: '~/Projects/notes', name: 'notes', kind: 'package', under_root: true },
  ],
}

// The demo machine (workstation) says it can make projects, or not.
async function machine(p: Page, projects = true) {
  await rewriteState(p, s => ({ ...s, features: ['project-registration'] }))
  await p.route('**/client/overview', async (r: Route) => {
    const real = await (await r.fetch()).json() as { machines: Array<{ name: string }> }
    await r.fulfill({ json: { ...real, machines: real.machines.map((m) => ({ ...m, registration_id: 'first', online: true, ...(projects && { features: ['projects'] }) })) } })
  })
}

test.skipIf(!behaviour)('a machine\'s "+" makes a new project: its folder shown first, then its channel opens', async () => {
  const p = await f.page('desktop')
  try {
    await machine(p)
    const made: unknown[] = []
    let refuse = true
    await p.route('**/client/machines/workstation/projects*', (r) => {
      if (r.request().method() === 'GET') return r.fulfill({ json: LIST })
      made.push(r.request().postDataJSON())
      if (refuse) return r.fulfill({ status: 409, json: { message: 'exists' } })
      return r.fulfill({ json: { registration_id: 'first', channel_id: f.demo.website.id, directory: '~/Projects/my-app' } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'New project on workstation' }).click()
    const dialog = p.getByRole('dialog', { name: 'New project' })
    await dialog.getByText('on workstation').waitFor()
    await dialog.getByLabel('Project name').fill('My App!')
    // Where it goes, before anything is made.
    await expect.poll(() => dialog.locator('.new-project-folder').textContent()).toBe('~/Projects/my-app')
    if (process.env['PROJECT_SHOTS']) await dialog.screenshot({ path: `${process.env['PROJECT_SHOTS']}/new-project.png` })
    await dialog.getByRole('button', { name: 'Create project' }).click()
    // Already there: said in his words, and nothing opens.
    await expect.poll(() => dialog.getByRole('alert').textContent()).toBe('There is already a project called my-app on Workstation.')
    refuse = false
    await dialog.getByRole('button', { name: 'Create project' }).click()
    await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${f.demo.website.id}`)
    await expect.poll(() => dialog.count()).toBe(0)
    expect(made).toEqual(Array(2).fill({ name: 'My App!', expected_registration: 'first' }))
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('an offline machine, or one that does not answer, is said so plainly', async () => {
  const p = await f.page('desktop')
  try {
    await machine(p)
    let status = 503
    await p.route('**/client/machines/workstation/projects*', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: LIST }) : r.fulfill({ status, json: { message: 'x' } })))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'New project on workstation' }).click()
    const dialog = p.getByRole('dialog', { name: 'New project' })
    await dialog.getByLabel('Project name').fill('notes2')
    await dialog.getByRole('button', { name: 'Create project' }).click()
    await expect.poll(() => dialog.getByRole('alert').textContent()).toBe('Workstation is offline. Start it, then try again.')
    status = 504
    await dialog.getByRole('button', { name: 'Create project' }).click()
    await expect.poll(() => dialog.getByRole('alert').textContent()).toContain('Workstation did not answer')
    // The words come back once the button's ring has shown its cross.
    await expect.poll(() => dialog.locator('button[type=submit]').innerText()).toBe('Check again')
    expect(await dialog.getByLabel('Project name').inputValue()).toBe('notes2')
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('folders already on the machine: one click each, moving into the projects folder only offered', async () => {
  const p = await f.page('desktop')
  try {
    await machine(p)
    const connected: unknown[] = []
    await p.route('**/client/machines/workstation/projects*', (r) => r.fulfill({ json: LIST }))
    await p.route('**/client/machines/workstation/projects/connect', (r) => {
      connected.push(r.request().postDataJSON())
      return r.fulfill({ json: { registration_id: 'first', channel_id: f.demo.website.id, directory: '~/Projects/notes' } })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'New project on workstation' }).click()
    await p.getByRole('dialog', { name: 'New project' }).getByRole('button', { name: 'Add a folder that\'s already there' }).click()
    const dialog = p.getByRole('dialog', { name: 'Add existing folders' })
    const row = (name: string) => dialog.locator('.project-folder', { hasText: name })
    await row('site').waitFor()
    // Outside the projects folder: connect it where it is, or move it in first.
    expect(await row('site').getByRole('button').allTextContents()).toEqual(['Connect', 'Move into ~/Projects'])
    expect(await row('notes').getByRole('button').allTextContents()).toEqual(['Connect'])
    if (process.env['PROJECT_SHOTS']) await dialog.screenshot({ path: `${process.env['PROJECT_SHOTS']}/existing-folders.png` })
    await row('notes').getByRole('button', { name: 'Connect' }).click()
    await expect.poll(() => row('notes').getByRole('button').allTextContents()).toEqual(['Open'])
    expect(connected).toEqual([{ path: '~/Projects/notes', move: false, expected_registration: 'first' }])
    await row('site').getByRole('button', { name: 'Move into ~/Projects' }).click()
    await expect.poll(() => connected).toEqual([{ path: '~/Projects/notes', move: false, expected_registration: 'first' }, { path: '~/code/site', move: true, expected_registration: 'first' }])
    await row('notes').getByRole('button', { name: 'Open' }).click()
    await expect.poll(() => new URL(p.url()).hash).toBe(`#/c/${f.demo.website.id}`)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a folder that is refused says why; one that was connected all the same opens', async () => {
  const p = await f.page('desktop')
  try {
    await machine(p)
    let list: { projects: typeof LIST.projects; candidates: typeof LIST.candidates | null } = LIST
    let offline = false
    let answer = { status: 409, message: '' }
    await p.route('**/client/machines/workstation/projects*', (r) => offline ? r.fulfill({ status: 503, json: { message: 'x' } }) : r.fulfill({ json: { ...LIST, ...list } }))
    await p.route('**/client/machines/workstation/projects/connect', (r) => r.fulfill({ status: answer.status, json: { message: answer.message } }))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const dialog = p.getByRole('dialog', { name: 'Add existing folders' })
    const open = async () => {
      await p.getByRole('button', { name: 'New project on workstation' }).click()
      await p.getByRole('dialog', { name: 'New project' }).getByRole('button', { name: 'Add a folder that\'s already there' }).click()
    }
    await open()
    const site = dialog.locator('.project-folder', { hasText: 'site' })
    const press = async (status: number, message: string, name = 'Connect') => {
      answer = { status, message }
      await site.getByRole('button', { name }).click()
    }
    const alert = () => dialog.getByRole('alert').textContent()
    await press(409, 'Kimaki could not add it: no space left')
    await expect.poll(alert).toBe('Workstation could not add it. Kimaki could not add it: no space left')
    await press(409, 'A folder named site is in ~/Projects already', 'Move into ~/Projects')
    await expect.poll(alert).toBe('That name is taken in the projects folder. Connect it where it is.')
    await press(409, '~/code/site is inside another git repository (~/code); move that one instead', 'Move into ~/Projects')
    await expect.poll(alert).toContain('inside another project')
    await press(400, '~/code/site is not a folder on this computer')
    await expect.poll(alert).toBe('That folder is not on Workstation any more.')
    // The answer was lost, or it was connected from elsewhere: the list knows.
    list = { ...LIST, projects: [...LIST.projects, { channel_id: f.demo.website.id, name: 'site', directory: '~/code/site' }] }
    await press(409, '~/code/site has a channel already')
    await expect.poll(() => site.getByRole('button').allTextContents()).toEqual(['Open'])
    expect(await dialog.getByRole('alert').count()).toBe(0)
    // Offline when it opens: it can be asked again.
    await dialog.getByRole('button', { name: 'Done' }).click()
    offline = true
    await p.getByRole('button', { name: 'New project on workstation' }).click()
    await p.getByRole('dialog', { name: 'New project' }).getByRole('button', { name: 'Add a folder that\'s already there' }).click()
    await expect.poll(alert).toContain('is offline')
    offline = false
    await dialog.getByRole('button', { name: 'Check again' }).click()
    await site.waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the category stops offering New project while its capable machine is offline', async () => {
  const p = await f.page('desktop')
  try {
    await machine(p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const start = p.getByRole('button', { name: 'New project on workstation' })
    await start.waitFor()
    const fleet = await f.hub.sessions.machines()
    f.hub.events.send('MACHINES_UPDATE', fleet.map(m => ({ ...m, online: false, features: ['projects'] })), { hubOwner: true })
    await expect.poll(() => start.count(), { timeout: 2500 }).toBe(0)
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('#general offers a new project on the machine that answers there; a machine that cannot keeps Create Channel', async () => {
  const p = await f.page('desktop')
  try {
    await machine(p, false)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Create Channel' }).first().waitFor()
    expect(await p.getByRole('button', { name: 'New project on workstation' }).count()).toBe(0)
    await p.close()
    const q = await p.context().newPage()
    await machine(q)
    await q.route('**/client/machines/workstation/projects*', (r) => r.fulfill({ json: LIST }))
    await rewriteState(q, s => ({ ...s, features: ['project-registration'], general_agent: { channel_id: f.demo.website.id, machine: 'workstation' } }))
    await f.go(q, `#/c/${f.demo.website.id}`)
    if (process.env['PROJECT_SHOTS']) {
      await q.locator('.channel-start .start-project').waitFor()
      await q.locator('.channel-start').screenshot({ path: `${process.env['PROJECT_SHOTS']}/general-start.png` })
    }
    await q.locator('.channel-start').getByRole('button', { name: 'New project' }).click()
    await q.getByRole('dialog', { name: 'New project' }).getByText('on workstation').waitFor()
  } finally {
    await p.context().close()
  }
}, 60_000)
