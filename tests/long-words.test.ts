// The glyph of a linked chat never parts from the name's first word. That word alone can be wider than a phone: forty letters of
// German, or a whole Chinese or Thai sentence, which has no spaces. Then the glyph holds the first signs, and the rest can break.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { Markdown } from '../web/src/markdown.tsx'

vi.stubGlobal('location', new URL('http://localhost'))

const chip = (name: string) => {
  const drawn = renderToStaticMarkup(createElement(Markdown, { text: '<#1001>', ctx: { userName: () => null, channelName: () => name } }))
  const [, lead, rest] = /class="chip-lead">.*?<\/svg>([^<]*)<\/span><span>([^<]*)<\/span>/.exec(drawn)!
  return [lead, rest]
}

test('a first word as long as most stays whole', () => {
  expect(chip('harbour-plan')).toEqual(['harbour-plan', ''])
  expect(chip('Internationalization of names')).toEqual(['Internationalization', ' of names'])
  expect(chip('港口报告')).toEqual(['港口报告', ''])
})

test('one too long for a line gives the glyph its first signs alone', () => {
  expect(chip('Donaudampfschifffahrtsgesellschaft')).toEqual(['Donaud', 'ampfschifffahrtsgesellschaft'])
  expect(chip('港口报告已经发布明天早上八点开会')).toEqual(['港口报告已经', '发布明天早上八点开会'])
  // Not through a sign: a letter with its marks, a family.
  expect(chip('ผู้'.repeat(30))[0]).toBe('ผู้'.repeat(6))
})
