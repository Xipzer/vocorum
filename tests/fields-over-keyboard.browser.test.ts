// Every surface with a field of its own, with the iPhone and iPad app's keyboard up: the field stands between the top of the
// screen and the keyboard, the head of what it stands in stays in view, and all is where it was once the keyboard has gone.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { fillSurfaces, walkSurfaces, type Filled } from './surfaces-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => { if (!behaviour) return; f = await startFold({ motion: true }); s = await fillSurfaces(f) }, 180_000)
afterAll(async () => { await f?.stop() })

for (const [screen, keyboard] of [['phone', 336], ['iPad', 420]] as const)
  test.skipIf(!behaviour)(`${screen}: no field goes under the keyboard, nor off the top of the screen`, async () => {
    const wrong = new Set<string>()
    let fields = 0
    const missed = await walkSurfaces(f, s, screen, async (p, name) => {
      const found = await p.evaluate(async (keyboard) => {
        const root = document.documentElement, wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
        const say = (up: number) => { root.dataset['kbAt'] = String(Date.now()); for (const [k, v] of [['duration', '60ms'], ['height', `${up}px`], ['cover', `${up}px`]] as const) root.style.setProperty(`--kb-${k}`, v); root.dataset['kb'] = up ? 'open' : 'closed' }
        const shown = [...document.querySelectorAll<HTMLElement>('textarea, input:not([type=checkbox], [type=radio], [type=file], [type=range], [type=color])')].filter((e) => {
          const b = e.getBoundingClientRect(), over = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
          return b.width > 20 && b.top >= 0 && b.bottom <= innerHeight && !e.matches(':disabled, [readonly], .composer *') && !!over && (e.contains(over) || !!e.closest('label')?.contains(over))
        })
        const out = []
        for (const field of shown.slice(0, 2)) {
          const box = field.closest<HTMLElement>('.sheet, [role=dialog], .side-panel, .workspace-pop, .chat') ?? document.body
          const head = box.querySelector<HTMLElement>(':scope > .panel-head, :scope > .chat-header') ?? box
          const at = () => [head.getBoundingClientRect().top, field.getBoundingClientRect().top, field.getBoundingClientRect().bottom].map(Math.round) as [number, number, number]
          // Measured at rest: a chat that has just come is on its way to its end, a list glides to what is written in it.
          const still = async () => {
            let was = at()
            for (let n = 0, same = 0; n < 40 && same < 4; n++) { await wait(100); same = at().join() === was.join() ? same + 1 : 0; was = at() }
            return was
          }
          const rest = await still()
          field.focus({ preventScroll: true }); say(keyboard); await wait(500)
          const up = await still()
          field.blur(); say(0); await wait(400)
          out.push({ what: `${box.className.split(' ')[0]}, ${field.getAttribute('aria-label') ?? field.className}`, rest, up, back: await still(), high: innerHeight })
        }
        return out
      }, keyboard)
      fields += found.length
      for (const { what, rest, up, back, high } of found) {
        if (up[0] < 0 || up[1] < 0 || up[2] > high - keyboard + 1) wrong.add(`${name}: ${what}: head ${up[0]}, field ${up[1]} to ${up[2]} of ${high - keyboard}`)
        if (back.some((y, i) => Math.abs(y - rest[i]!) > 1)) wrong.add(`${name}: ${what}: afterwards at ${back} and not ${rest}`)
      }
    }, /^(machines|workspace|passes)$/)
    expect([...wrong]).toEqual([])
    expect(missed).toEqual([])
    expect(fields).toBeGreaterThan(4)
  }, 240_000)
