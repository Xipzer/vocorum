// A box to type in has the forms' own ground and line in every theme: in Light the pairing code's and the
// search of Share to were white on white, without an edge.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'light', 'ash', 'dark', 'onyx'])
  test.skipIf(!ready)(`${theme}: the pairing code and the search of a picker look as a form's field`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const [form, ...others] = await p.evaluate(() => {
        const host = document.createElement('div')
        host.innerHTML = '<div class="field"><input></div><span class="code-place"></span><div class="code-field" data-plain="link"><input></div><input class="forward-search">'
        document.body.append(host)
        const looks = ['.field input', '.code-place', '.code-field input', '.forward-search'].map((s) => { const c = getComputedStyle(host.querySelector(s)!); return [c.backgroundColor, c.boxShadow] })
        host.remove()
        return looks
      })
      expect(others).toEqual([form, form, form])
    } finally { await p.context().close() }
  }, 60_000)
