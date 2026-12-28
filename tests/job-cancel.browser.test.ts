import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-in-view.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90000)
afterAll(async () => { if (f) await f.stop() })

async function fixture() {
  const t = await f.demo.kimaki.threads.create({ name: 'Cancel checks' })
  const message = await t.send('Review files')
  const run = `review_${message.id}`
  const path = `/client/threads/${t.id}/jobs/review/cancel`
  let at = 1
  const report = async (fields: Record<string, unknown>) => {
    const r = await fetch(`${f.origin}/hub/jobs/${t.id}/review`, {
      method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Review files', message_id: message.id, run_id: run, at: at++, ...fields }),
    })
    expect(r.status).toBe(200)
    return (await r.json()).job
  }
  await report({ value: 7, max: 16, cancellable: true })
  return { report, run, path, hash: `#/c/${t.id}`, card: `#m-${message.id} .job-card` }
}

for (const mode of ['desktop', 'phone', 'phone-app', 'tablet', 'tablet-app']) {
  test.skipIf(!ready)(`${mode}: Cancel stays separate from jump and waits for the machine`, async () => {
    const x = await fixture()
    const touch = mode !== 'desktop'
    const p = await f.page(mode.startsWith('tablet') ? { width: 1024, height: 768 } : touch ? 'phone' : 'desktop', {}, { touch, ios: mode.endsWith('app') })
    const card = p.locator(x.card)
    const list = p.locator('.waiting-jobs')
    const requests: unknown[] = []
    p.on('request', r => { if (r.url().endsWith(x.path)) requests.push(r.postDataJSON()) })
    const capture = async (phase: string, el = card) => {
      if (!stage) return
      for (const theme of ['vocorum','dark']) {
        await p.evaluate(t => { document.documentElement.dataset.theme = t }, theme)
        await el.screenshot({ path: `${shots}/${stage}-${mode}-${phase}-${theme}.png`, animations: 'disabled' })
      }
    }
    try {
      await f.go(p, x.hash)
      await card.waitFor()
      await capture('card')
      const box = p.locator('.composer textarea').first()
      await box.fill('Keep draft')
      await box.blur()
      await p.locator('.strip-count').click()
      await list.waitFor()
      await capture('list', list)
      // On touch the row has Cancel once, as its quick button (the most used action stands on the
      // row); a hold on it opens Cancel Job in the menu too, and neither sends nor opens the job.
      if (touch) {
        expect(await list.getByRole('button', { name: 'Cancel Review files' }).count()).toBe(1)
        await holdRow(list.locator('.job-row').first())
        expect(requests).toHaveLength(0)
        expect(await list.locator('.job-line').getAttribute('aria-expanded')).toBe('false')
      }
      const stop = touch ? p.locator('.sheet[role=menu]').getByRole('menuitem', { name: 'Cancel Job', exact: true }) : list.getByRole('button', { name: 'Cancel Review files' })
      await stop.waitFor()
      if (touch) expect((await stop.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      const response = p.waitForResponse(`**${x.path}`)
      if (touch) {
        // A cancelled job is gone for good, so on touch it asks first (the quick button and the menu's item alike); the answer sends it.
        await stop.tap()
        const answer = p.locator('.sheet.confirm').getByRole('menuitem', { name: 'Cancel Job', exact: true })
        await answer.waitFor()
        expect(requests).toHaveLength(0)
        await answer.tap()
      }
      else await stop.press('Enter')
      const { job } = await (await response).json()
      expect(job.cancel.state).toBe('requested')
      await list.locator('.job-cancel button [data-on]').waitFor()
      await capture('pending', list)
      expect(await card.locator('.job-cancel button').isDisabled()).toBe(true)
      await card.locator('.job-cancel button').dispatchEvent('click')
      expect(requests).toEqual([{ run_id: x.run }])
      expect(await box.inputValue()).toBe('Keep draft')
      await p.reload()
      await card.locator('.job-cancel button [data-on]').waitFor()
      await x.report({ state: 'failed', cancel_result: 'cancelled', cancel_id: job.cancel.id })
      await card.locator('summary').getByText('Cancelled').waitFor()
      expect(await card.innerText()).not.toContain('Failed')
      await capture('confirmed')
      expect(await p.locator('.job-cancel button, .strip-count').count()).toBe(0)
      expect(requests).toHaveLength(1)
    } finally { await p.context().close() }
  }, 45000)
}

for (const mode of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${mode}: Cancel stands through a restart of the hub, and pressed in it goes once the hub is back`, async () => {
  const x = await fixture(), touch = mode === 'phone', p = await f.page(mode, {}, { touch, ios: touch })
  const sent: unknown[] = []
  try {
    const hub = await hubGap(f, p, touch)
    await p.route(`**${x.path}`, (r) => { sent.push(r.request().postDataJSON()); return r.fallback() })
    await f.go(p, x.hash)
    const card = p.locator(x.card), stop = card.getByRole('button', { name: 'Cancel Review files' })
    await stop.waitFor()
    expect(await hub.restart(`${x.card} .job-cancel button`)).toEqual(['Cancel Review files'])
    // On a phone it asks first: the question stands through the next restart, and its answer is as good as the press.
    if (touch) {
      await p.locator('.strip-count').tap()
      const list = p.locator('.waiting-jobs')
      await list.getByRole('button', { name: 'Cancel Review files' }).tap()
      const answer = p.locator('.sheet.confirm').getByRole('menuitem', { name: 'Cancel Job', exact: true })
      await answer.waitFor()
      const said = await hub.watch('.sheet.confirm')
      await hub.away({ update: true })
      await p.waitForTimeout(500)
      expect(await said()).toHaveLength(1)
      await answer.tap()
    } else {
      await hub.away({ update: true })
      await stop.click()
    }
    await card.locator('.job-cancel button [data-on]').waitFor()
    await p.waitForTimeout(500)
    expect(sent).toEqual([])
    await hub.back()
    await expect.poll(() => sent).toEqual([{ run_id: x.run }])
    await expect.poll(() => f.hub.jobs['open'].get(`${x.hash.slice(4)}\nreview`)?.job.cancel?.state).toBe('requested')
    expect(await card.locator('.job-error').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('failed POST, explicit retry from the card, machine refusal and ordinary finish', async () => {
  const x = await fixture()
  const p = await f.page('desktop')
  try {
    await p.route(`**${x.path}`, r => r.abort(), { times: 1 })
    await f.go(p, x.hash)
    const card = p.locator(x.card)
    const stop = card.getByRole('button', { name: 'Cancel Review files' })
    await stop.click()
    await card.getByText('Cancellation not confirmed').waitFor()
    const response = p.waitForResponse(`**${x.path}`)
    await stop.click()
    const { job } = await (await response).json()
    await x.report({ state: 'running', cancel_result: 'failed', cancel_id: job.cancel.id, cancel_error: 'Worker refused' })
    await card.getByText('Worker refused').waitFor()
    expect(await card.locator('.job-cancel button').count()).toBe(0)
    await x.report({ state: 'running', cancellable: false, label: 'Continuing work' })
    for (const reload of [false, true]) {
      if (reload) await p.reload()
      await card.getByText('Continuing work').waitFor()
      await p.locator('.strip-count').click()
      const list = p.locator('.waiting-jobs')
      await list.getByText('Continuing work').waitFor()
      for (const view of [card, list]) {
        expect(await view.getByText('Worker refused').isVisible()).toBe(true)
        expect(await view.locator('.job-cancel button').count()).toBe(0)
      }
    }
    await x.report({ state: 'done' })
    await card.locator('summary').getByText('Done').waitFor()
  } finally { await p.context().close() }
}, 30000)

test.skipIf(!ready)('jobs cannot retain a prior listing when access changes and refresh fails',async()=>{
  const x=await fixture(), p=await f.page('desktop')
  try {
    await f.go(p,x.hash)
    await p.locator(x.card).locator('.job-cancel button').waitFor()
    const thread=x.hash.slice(4)
    await p.route(`**/client/threads/${thread}/jobs`, r=>r.fulfill({status:503}))
    f.hub.events.send('ACCESS_CHANGED',{guild_id:f.demo.thread.guildId})
    await expect.poll(()=>p.locator('.job-cancel button').count(),{timeout:2500}).toBe(0)
  }finally{await p.context().close()}
})

test.skipIf(!ready)('a delayed gateway snapshot cannot restore an old attempt or undo refusal', async () => {
  const x=await fixture(), p=await f.page('desktop')
  try {
    const old=await x.report({value:4})
    const replay=(job:typeof old)=>f.hub.events.send('THREAD_JOB',{thread_id:job.thread_id,job},{channelId:job.thread_id})
    await f.go(p,x.hash)
    const card=p.locator(x.card)
    await card.locator('.job-cancel button').waitFor()
    await x.report({state:'done'})
    await card.locator('summary').waitFor()
    const next=await x.report({label:'Replacement',run_id:x.run+'new',cancellable:true,value:1})
    await card.getByText('Replacement').waitFor()
    const barrier=async(label:string)=>{
      const snapshot=await x.report({run_id:x.run+'new',label,detail:label, value:5})
      await card.getByText(label,{exact:true}).first().waitFor()
      return snapshot
    }
    replay(old)
    await p.waitForTimeout(200)
    expect(await card.getByText('Replacement').count()).toBe(1)
    const moving=await barrier('Moving')
    replay({...next,updated_at:moving.updated_at})
    await p.waitForTimeout(200)
    expect(await card.getByText('Moving').count()).toBeGreaterThan(0)
    const response=p.waitForResponse(`**${x.path}`)
    await card.locator('.job-cancel button').click()
    const {job}=await (await response).json()
    await x.report({run_id:x.run+'new',cancel_result:'failed',cancel_id:job.cancel.id,cancel_error:'Cannot stop',cancellable:false})
    await card.getByText('Cannot stop').waitFor()
    replay(job)
    await p.waitForTimeout(200)
    expect(await card.getByText('Cannot stop').count()).toBe(1)
    expect(await card.locator('.job-cancel button').count()).toBe(0)
  } finally {await p.context().close()}
},30000)

test.skipIf(!ready)('finish and replacement run win over a delayed acknowledgement', async () => {
  const x = await fixture()
  const p = await f.page('desktop')
  let release = () => {}, held = false
  const gate = new Promise<void>(resolve => { release = resolve })
  try {
    await p.route(`**${x.path}`, async r => {
      const response = await r.fetch()
      held = true
      await gate
      await r.fulfill({ response })
    })
    await f.go(p, x.hash)
    const card = p.locator(x.card)
    await card.locator('.job-cancel button').click()
    await expect.poll(() => held).toBe(true)
    await x.report({ state: 'done' })
    await card.locator('summary').getByText('Done').waitFor()
    await x.report({ state: 'running', run_id: x.run + 'new', value: 1, cancellable: true })
    await card.getByText('Cancel', { exact: true }).waitFor()
    const response = p.waitForResponse(`**${x.path}`)
    release()
    await (await response).finished()
    expect(await card.locator('.job-cancel button').isEnabled()).toBe(true)
    await x.report({ state: 'running', run_id: x.run + 'new', cancellable: false })
    await card.locator('.job-cancel button').waitFor({ state: 'detached' })
  } finally { release(); await p.context().close() }
}, 30000)

test.skipIf(!ready)('no control without owner permission or capability, offline disables it', async () => {
  const x = await fixture()
  for (const missing of ['owner','feature','socket']) {
    const p = await f.page('desktop')
    try {
      if (missing === 'socket') await p.routeWebSocket('**/client/events', ws => ws.close())
      else await p.route('**/client/state*', async route => {
        const response = await route.fetch({ headers: { ...route.request().headers(), 'x-vocorum-state': '' } })
        const json = await response.json()
        if (!json.features) return route.fulfill({ response })
        if (missing === 'owner') json.hub_owner = false
        else json.features = json.features.filter((name: string) => name !== 'job-cancel')
        await route.fulfill({ json })
      })
      await f.go(p, x.hash)
      const card = p.locator(x.card)
      await card.waitFor()
      if (missing === 'socket') expect(await card.getByText('Offline').isDisabled()).toBe(true)
      else expect(await card.locator('.job-cancel button').count()).toBe(0)
    } finally { await p.context().close() }
  }
}, 45000)
