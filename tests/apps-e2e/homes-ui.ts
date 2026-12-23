// Two hubs in one app, by the buttons he sees (`homes.ts --ui`): homes.ts asks the shell itself, this presses what
// web/src/hubs draws on it. For the apps with a rail on the screen (a computer, an iPad).

import assert from 'node:assert/strict'
import type { Kit, Page } from './homes.ts'

export async function buttons({ A, B, work, room, ownerUserId, on, until, state, list, seen, sleep, check, open, signedIn, lid, stop }: Kit) {
  // What he sees and presses, by the words on it. The press comes after the answer: it may take the page away.
  const FIND = `const vis = (el) => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'; const named = (el) => (el.getAttribute('aria-label') || el.innerText || el.title || '').trim(); const btn = (w, root = document) => [...root.querySelectorAll('button, [role=menuitem], a')].filter(vis).find((el) => w instanceof RegExp ? w.test(named(el)) : named(el) === w);`
  const ui = <T>(page: Page, body: string) => on<T>(page, `(() => { ${FIND} ${body} })()`)
  const press = (page: Page, w: string, within = '') => until('press ' + w, () => ui<number>(page, `const root = ${within ? `[...document.querySelectorAll(${JSON.stringify(within)})].filter(vis).pop()` : 'document'}; const b = root && btn(${w.startsWith('/') ? w : JSON.stringify(w)}, root); if (!b || b.disabled) return 0; setTimeout(() => b.click(), 60); return 1`), 15)
  const menu = (page: Page, w: string) => until('menu of ' + w, () => ui<number>(page, `const b = btn(${JSON.stringify(w)}, document.querySelector('.rail-hubs') || document.body); if (!b) return 0; const r = b.getBoundingClientRect(); b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.x + 9, clientY: r.y + 9 })); return 1`), 15)
  const type = (page: Page, sel: string, v: string) => until('field ' + sel, () => ui<number>(page, `const i = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(vis).pop(); if (!i) return 0; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1`), 15)
  const text = (page: Page, sel = 'body') => ui<string>(page, `return [...document.querySelectorAll(${JSON.stringify(sel)})].filter(vis).map((e) => e.innerText).join(' / ').replace(/\\s+/g, ' ')`)
  const says = (page: Page, w: string, sel = 'body') => until('words ' + w, async () => (await text(page, sel))?.includes(w), 15)
  // Which one he has in front, by the app; and that page is seen. A Mac with its lid closed says of a window opened anew
  // that it is not seen, so there the app's word is enough.
  const front = async () => {
    const page: Page = (await list()).some((h) => h.own && h.front) ? 'own' : 'further'
    return lid || (await seen(page)) === 'visible' ? page : null
  }
  const born = async (page: Page) => (await state(page))?.born

  await check('one hub: no switch, the title without a hub, and the plus offers another', async () => {
    assert.equal(await ui('own', `return document.querySelectorAll('.rail-hub').length`), 0)
    return `title "${await on('own', 'document.title')}"`
  })
  await check('from the plus: the first screen for another Vocorum, and Cancel leads back', async () => {
    await press('own', '/^Add a/', '.rail')
    await sleep(600)
    if (!(await list()).some((h) => !h.here)) await press('own', 'Add another Vocorum', '[role=dialog]')
    await says('further', 'Add another Vocorum', 'h1'); await says('further', 'Its owner sends you a link or a code.')
    await press('further', 'Cancel')
    await until('his own in front, alone', async () => (await front()) === 'own' && (await list()).length === 1)
  })
  await check('a pairing link: asked first, with the address; his yes adds it under his name', async () => {
    await on('link', await B.link('of B'))
    await says('own', 'beside', '[role=dialog]')
    assert.equal((await B.devices()).length, 0)
    const said = await text('own', '[role=dialog]')
    await type('own', '[role=dialog] input', 'Bob'); await press('own', 'Add', '[role=dialog]')
    await until('signed in there', async () => (await state('further'))?.text.includes('work'), 60)
    assert.equal(await front(), 'further')
    assert.deepEqual(await ui('further', `return [...document.querySelectorAll('.rail-hub-name')].map((e) => e.textContent)`), ['hub', 'Bob'])
    assert.match((await on<string>('further', 'document.title'))!, /\| Bob$/)
    return said!.slice(0, 160)
  })
  const first = await born('own')
  await check('back by the rail: his own hub asks once for its name, now that he sees it', async () => {
    assert.equal(await ui('own', `return document.querySelectorAll('[role=dialog]').length`), 0, 'asked behind the other')
    await press('further', 'hub', '.rail-hubs')
    await until('his own in front', async () => (await front()) === 'own')
    await says('own', 'Name this Vocorum', '[role=dialog]')
    await type('own', '[role=dialog] input', 'Bob'); await press('own', 'Save', '[role=dialog]')
    await says('own', 'Another hub in this app has that name.')
    await type('own', '[role=dialog] input', 'Attic'); await press('own', 'Save', '[role=dialog]')
    await until('the new name', async () => (await list())[0]!.name === 'Attic')
    await until('no dialog', async () => (await ui('own', `return document.querySelectorAll('[role=dialog]').length`)) === 0)
    assert.equal(await born('own'), first, 'the page was loaded again')
  })
  await check('a press on the open hub does nothing; its menu renames, the other hub\'s only leads there', async () => {
    await press('own', 'Attic', '.rail-hubs'); await sleep(400)
    assert.equal(await ui('own', `return document.querySelectorAll('[role=dialog], [role=menu]').length`), 0)
    await menu('own', 'Attic'); await says('own', 'Remove from this app', '[role=menu]')
    await press('own', 'Rename'); await type('own', '[role=dialog] input', 'Loft'); await press('own', 'Save', '[role=dialog]')
    await until('renamed', async () => (await list())[0]!.name === 'Loft')
    await menu('own', 'Bob')
    assert.equal((await text('own', '[role=menu]'))!.trim(), 'Go to Bob')
    await press('own', 'Go to Bob')
    await until('there', async () => (await front()) === 'further')
    await until('the new name there too', async () => (await ui<string[]>('further', `return [...document.querySelectorAll('.rail-hub-name')].map((e) => e.textContent)`))!.includes('Loft'))
  })
  await check('a link of a hub he has: Already added, and the way there', async () => {
    await press('further', 'Loft', '.rail-hubs'); await until('his own', async () => (await front()) === 'own')
    await on('link', await B.link('again')); await says('own', 'Already added', '[role=dialog]')
    await press('own', 'Go to Bob', '[role=dialog]'); await until('there', async () => (await front()) === 'further')
    assert.equal((await B.devices()).length, 1)
  })
  await check('unread at the hub behind shows in the rail', async () => {
    await A.post(work, `<@${ownerUserId}> NEWS OF A`)
    await until('the count', () => ui('further', `return !!btn(/^Loft, \\d+ unread/, document.querySelector('.rail-hubs'))`))
  })
  await check('the page behind knows it is not seen, and reads nothing for him', async () => {
    assert.deepEqual(await on('own', `[document.visibilityState, document.hidden, document.hasFocus()]`), ['hidden', true, false])
  })
  await check('a call at one: joining at the other asks, and his yes moves him over', async () => {
    await on('further', `(location.hash = '#/c/${room}', 1)`); await press('further', '/^Join voice/')
    await until('the call', async () => (await list())[1]!.call, 20)
    await press('further', '/^Loft/', '.rail-hubs'); await until('his own', async () => (await front()) === 'own')
    await until('the rail says so', () => ui('own', `return !!btn(/^Bob.*in a call/, document.querySelector('.rail-hubs'))`))
    await on('own', `(location.hash = '#/c/${room}', 1)`); await press('own', '/^Join voice/')
    await says('own', 'Leave the call at Bob?', '[role=dialog]')
    await press('own', 'Cancel', '[role=dialog]'); assert.ok((await list())[1]!.call)
    await sleep(500); await press('own', '/^Join voice/'); await press('own', 'Leave and join', '[role=dialog]')
    await until('moved', async () => { const [a, b] = await list(); return a!.call && !b!.call }, 20)
    await press('own', 'Leave voice'); await until('no call', async () => (await list()).every((h) => !h.call))
  })
  await check('a third one begun and the app closed: at the next start it is gone, the two are there', async () => {
    await on('own', `(location.hash = '#/c/${work}', 1)`)
    assert.equal(await front(), 'own')
    await press('own', '/^Add a/', '.rail'); await sleep(600)
    if ((await front()) === 'own') await press('own', 'Add another Vocorum', '[role=dialog]')
    const fresh = async () => { const rows = await list(); return rows.length === 2 && !rows.some((h) => h.front) }
    await until('the new place in front', fresh)
    await stop(); await open(true); await signedIn()
    await until('begun and never added: gone at the next start', async () => (await list()).length === 2)
  })
  await check('thrown out by that hub: its screen has its name, the way to the other, and Remove takes it alone', async () => {
    if ((await front()) !== 'further') await press('own', '/^Bob/', '.rail-hubs')
    await until('there', async () => (await front()) === 'further' && (await state('further'))?.text.includes('work'), 40)
    await B.hub.store.revokeDevice((await B.devices())[0]!.id); B.hub.disconnectDevice?.((await B.hub.store.listDevices())[0]!.id)
    await until('its first screen', () => ui('further', `return !!document.querySelector('.login-card') && !!btn('Go to Loft')`), 60)
    const said = await text('further', '.login-card')
    await press('further', 'Go to Loft'); await until('his own', async () => (await front()) === 'own')
    await press('own', '/^Bob/', '.rail-hubs'); await until('there', async () => (await front()) === 'further')
    await press('further', 'Remove Bob from this app'); await says('further', 'Only this app forgets it', '[role=dialog]')
    await press('further', 'Remove', '[role=dialog]')
    await until('one hub', async () => (await list()).length === 1 && (await front()) === 'own')
    await until('no switch', async () => (await ui('own', `return document.querySelectorAll('.rail-hub').length`)) === 0)
    assert.doesNotMatch((await on<string>('own', 'document.title'))!, /Loft|Bob/)
    assert.equal((await A.devices()).length, 1)
    return said!.slice(0, 200)
  })
}
