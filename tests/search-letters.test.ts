// A word is found as it is typed, in every script: one Chinese or Thai word inside a sentence, which has no space around it;
// an Arabic or a Hebrew one with its vowels or without; a Latin one without its accents.
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { asIndexed, asTyped, TYPED_NAME } from '../src/letters.ts'
import { ftsExpression, parseQuery, SearchIndex, snippet } from '../src/search.ts'
import type { Channel } from '../web/src/api.ts'
import { score } from '../web/src/Switcher.tsx'
import { titled } from '../web/src/thread-names.ts'
import { fit } from '../src/finder.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

test('plain English is taken as it is', () => {
  const text = 'The lamps along the pier are lit from dusk… 80% of 12 ✅ ⚠️ “Harbour” – café'
  expect(asIndexed(text)).toBe(text)
  expect(asTyped('Harbour PLAN')).toBe('harbour plan')
})

test('what is typed with and without its marks is the same word', () => {
  for (const [written, typed] of [['مُهِمّ', 'مهم'], ['الجِسْرٌ', 'الجسر'], ['أحمد', 'احمد'], ['שָׁלוֹם', 'שלום'], ['Łódź', 'lodz'], ['Đường', 'duong'], ['café', 'cafe'], ['Ærø', 'aero'], ['Ａｂｃ', 'abc'], ['ёлка', 'елка'], ['λιμάνι', 'λιμανι']] as const) expect(asTyped(written), written).toBe(asTyped(typed))
  // Another letter, not the same with a mark.
  for (const [a, b] of [['นํา', 'นา'], ['ที่', 'ทา'], ['की', 'का'], ['が', 'か'], ['й', 'и'], ['ผู้', 'ผ']] as const) expect(asTyped(a), `${a} ${b}`).not.toBe(asTyped(b))
})

test('a snippet marks the word that was looked for, and no more', () => {
  expect(snippet('港口报告已经发布。', parseQuery('报告'))).toBe('港口**报告**已经发布。')
  expect(snippet('ไปท่าเรือที่ญี่ปุ่นกับเพื่อน', parseQuery('ท่าเรือ'))).toBe('ไป**ท่าเรือ**ที่ญี่ปุ่นกับเพื่อน')
  expect(snippet('هذا مُهِمّ جدا', parseQuery('مهم'))).toBe('هذا **مُهِمّ** جدا')
  expect(snippet('サーバーの時刻表です', parseQuery('時刻表'))).toBe('サーバーの**時刻表**です')
  expect(snippet('नई सूचना आई', parseQuery('सूचना'))).toBe('नई **सूचना** आई')
  // As many signs as make a line, not sixteen of them.
  expect(snippet(`${'港口城市海洋'.repeat(20)}报告${'光线书籍表格'.repeat(20)}`, parseQuery('报告'))!.length).toBeGreaterThan(48)
  expect(ftsExpression(parseQuery('报告 footer'))).toBe('"报 告"* AND "footer"*')
})

test('the lists of the app find a name as the search does', () => {
  const thread = (name: string) => ({ id: '1', type: 11, name }) as Channel
  for (const [name, typed] of [['Łódź', 'lodz'], ['خطة مُهِمّة', 'مهمة'], ['港口报告', '报告'], ['Café plan', 'cafe'], ['ผู้ใหญ่บ้าน', 'บ้าน'], ['Harbour', 'HARB']] as const) {
    expect(score(name, typed), name).toBeGreaterThan(20)
    expect(fit(typed, titled(thread(name))), name).toBeGreaterThan(0)
  }
  expect(fit('مهم', titled(thread('Harbour')))).toBe(0)
})

test('a name is asked for in the box with the letters it is written in', () => {
  const typed = (text: string) => { const m = TYPED_NAME.exec(text); return m && [m[1] ?? ':', m[2] ?? m[3]] }
  expect(typed('look @sam')).toEqual(['@', 'sam'])
  expect(typed('look #plan-2')).toEqual(['#', 'plan-2'])
  expect(typed('@')).toEqual(['@', ''])
  expect(typed('look :boa')).toEqual([':', 'boa'])
  for (const name of ['سارة', 'שרה', 'ผู้ใหญ่', '小明', 'हिन्दी', 'José', '🚢-boats', '👨‍👩‍👧‍👦']) expect(typed(`see @${name}`), name).toEqual(['@', name])
  // A sentence with no spaces, a letter that ends in one, and a mark that has its space inside.
  expect(typed('看@小明')).toEqual(['@', '小明'])
  expect(typed('ไปหา@สม')).toEqual(['@', 'สม'])
  expect(typed('好的，#港口')).toEqual(['#', '港口'])
  expect(typed('好的！:boa')).toEqual([':', 'boa'])
  // "And" and "to" stand at the next word.
  expect(typed('شكرا @سارة و@أحمد')).toEqual(['@', 'أحمد'])
  expect(typed('תודה ל@שרה')).toEqual(['@', 'שרה'])
  for (const text of ['sam@example', 'josé@example', 'issue#12', '12@sam', 'look @sam and', 'it is 12:30', 'http://boat', '模型:opus', 'ผล:ok', 'итог:ok']) expect(typed(text), text).toBeNull()
})

let t: Awaited<ReturnType<typeof startTestHub>>, bot: Client, phone: TestDevice, general: TextChannel
beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('laptop')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  phone = await pairedDevice(t.hub)
  general = [...bot.channels.cache.values()].find((c) => c.type === ChannelType.GuildText && c.name === 'general') as TextChannel
})
afterAll(async () => { await bot?.destroy(); await t?.cleanup() })
const found = async (q: string) => {
  await t.hub.search.flush()
  return ((await phone.json(`/client/search?q=${encodeURIComponent(q)}`)).results as Array<{ message: { content: string } }>).map((r) => r.message.content).sort()
}

const SAID = ['港口报告已经发布', '报纸告诉我们', 'ไปท่าเรือที่ญี่ปุ่นกับเพื่อน', 'ทางเรอ', 'هذا التقرير مُهِمّ جدا', 'שָׁלוֹם לכולם', 'नई सूचना आई', 'नया सूचक', 'ガレージの時刻表', 'カレンダー', 'Wrocław i Łódź', 'the harbour café']
test('the hub finds them', async () => {
  for (const content of SAID) await general.send(content)
  for (const [q, want] of [
    ['报告', ['港口报告已经发布']], ['"报告"', ['港口报告已经发布']], ['港口 发布', ['港口报告已经发布']], ['告', ['报纸告诉我们', '港口报告已经发布']],
    ['ท่าเรือ', ['ไปท่าเรือที่ญี่ปุ่นกับเพื่อน']], ['เพื่อน', ['ไปท่าเรือที่ญี่ปุ่นกับเพื่อน']],
    ['مهم', ['هذا التقرير مُهِمّ جدا']], ['مُهِمّ', ['هذا التقرير مُهِمّ جدا']], ['שלום', ['שָׁלוֹם לכולם']],
    ['सूचना', ['नई सूचना आई']], ['ガレージ', ['ガレージの時刻表']], ['カレージ', []], ['時刻', ['ガレージの時刻表']],
    ['lodz', ['Wrocław i Łódź']], ['wroclaw', ['Wrocław i Łódź']], ['cafe', ['the harbour café']], ['harb', ['the harbour café']],
  ] as Array<[string, string[]]>) expect(await found(q), q).toEqual(want)
})

test('what was written before is taken in once more, at the next start', async () => {
  const { db } = t.hub.store
  // As the index had it: the words as they were written.
  const id = (await general.send('旧港口的报告')).id
  await t.hub.search.flush()
  await db.execute({ sql: 'DELETE FROM message_fts WHERE rowid = CAST(? AS INTEGER)', args: [id] })
  await db.execute({ sql: 'INSERT INTO message_fts (rowid, body) VALUES (CAST(? AS INTEGER), ?)', args: [id, '旧港口的报告'] })
  await db.execute("DELETE FROM search_meta WHERE key = 'letters'")
  expect(await found('报告')).toEqual(['港口报告已经发布'])
  const again = new SearchIndex(t.hub)
  await again.start()
  await again.flush()
  await again.stop()
  expect(await found('报告')).toEqual(['旧港口的报告', '港口报告已经发布'])
  expect((await db.execute("SELECT value FROM search_meta WHERE key = 'letters'")).rows[0]).toMatchObject({ value: 'all' })
})
