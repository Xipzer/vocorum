// A signed link that ran out: whoever opened it is told in a page of the hub's own look, and what a page or the app asks for by
// itself gets the bare answer it always got. The page is the same whatever is wrong, so it tells nothing of what is there.
import http from 'node:http'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { refusalPage } from '../src/first-page.ts'
import { LOGIN, startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
beforeAll(async () => { t = await startTestHub({ extensions: [] }) })
afterAll(async () => { await t.cleanup() })

const ask = (path: string, mode?: string, method = 'GET') => new Promise<{ status: number; type: string; policy: string; body: string }>((resolve, reject) => {
  http.request({ host: '127.0.0.1', port: t.hub.port, path, method, headers: { 'tailscale-user-login': LOGIN, ...(mode && { 'sec-fetch-mode': mode }) } }, (res) => {
    let body = ''
    res.on('data', (d) => { body += d }).on('end', () => resolve({ status: res.statusCode!, type: res.headers['content-type'] ?? '', policy: String(res.headers['content-security-policy'] ?? ''), body }))
  }).on('error', reject).end()
})

test('a link that ran out says so to who opens it, and to nobody else', async () => {
  const file = await t.hub.attachments.save({ id: '700000000000000001', filename: 'plan.html', contentType: 'text/html', data: Buffer.from('<p>The plan of the pier'), uploadedBy: 'workspace:1' })
  for (const root of ['/w', '/attachments']) {
    const there = `${root}/${file.id}/plan.html?ex=1&hm=${'0'.repeat(32)}`, gone = `${root}/700000000000000009/plan.html?ex=1&hm=${'0'.repeat(32)}`
    const opened = await ask(there, 'navigate')
    expect([opened.status, opened.type], root).toEqual([404, 'text/html; charset=utf-8'])
    expect(opened.body).toContain('This link no longer works')
    expect(opened.body).not.toMatch(/<script|<link|pier|plan/)
    expect(opened.policy).toBe("default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
    expect((await ask(gone, 'navigate')).body, `${root}: one that never was reads the same`).toBe(opened.body)
    for (const mode of [undefined, 'cors', 'no-cors']) {
      const asked = await ask(there, mode)
      expect([asked.status, asked.type, asked.body], `${root}, ${mode}`).toEqual([404, 'text/plain', 'Not found'])
    }
    expect((await ask(there, 'navigate', 'HEAD')).type, root).toBe('text/plain')
  }
})

test('what a page of the hub repeats is shown as words', () => {
  const page = refusalPage('No <b>site</b> & <script>x</script>', '<i>', 'Mozilla/5.0 "<script>"')
  expect(page).toContain('No &lt;b>site&lt;/b> &amp; &lt;script>x&lt;/script>')
  expect(page).not.toMatch(/<script|<i>/)
})
