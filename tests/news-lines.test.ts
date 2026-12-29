// What a new version brings, in the words its makers wrote for the people who use it: "News: " lines of its commits.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { history, listed } from '../src/git.ts'
import { changesOf, topLines } from '../web/src/changelog.ts'

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'news-lines-'))
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }))
let at = Date.parse('2026-11-29T09:00:00Z')
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sam', '-c', 'user.email=sam@example.com', ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: new Date(at).toISOString(), GIT_COMMITTER_DATE: new Date(at).toISOString() } }).trim()
const commit = (message: string) => {
  at += 60_000
  fs.writeFileSync(path.join(repo, 'file'), message)
  git('add', '-A')
  git('commit', '-qm', message)
  return git('rev-parse', 'HEAD')
}
git('init', '-q')

test('a version says its news, and a first line only where nobody wrote any', async () => {
  const from = commit('Start')
  commit('The row joins the read a press began')
  commit('Test: the row is measured once it is in sight\n\nNews: A chat opens at once when you press it\nTop news: You can search in pictures')
  commit('Hold the lock while the list is read\n\nIt was read twice.\n\nNews: none')
  const said = await history(repo, `${from}..${git('rev-parse', 'HEAD')}`)
  expect(said.map((r) => r.news)).toEqual([[], [{ text: 'A chat opens at once when you press it' }, { text: 'You can search in pictures', top: true }], []])
  // Named after a test, and yet something to see.
  expect(listed(said)).toHaveLength(3)
  // One that says of itself that there is nothing in it is no news, and no reason to fall back on its title.
  const last = git('rev-parse', 'HEAD')
  commit('The alert goes as its chat is read\n\nNews: Nothing to see: the alert goes as its chat is read\nNews: none')
  expect((await history(repo, `${last}..${git('rev-parse', 'HEAD')}`)).map((r) => r.news)).toEqual([[]])
  commit('Test: what a part of ours says\n\nNews: A page you do not have looks better')
  commit('Words that are for everybody\n\nNot news: Test: what a part of ours says\nNews: none')
  commit('Colours come from the theme')
  commit('Tests: one less')
  const all = listed(await history(repo, `${from}..${git('rev-parse', 'HEAD')}`))
  const days = changesOf(all, null)
  expect(days.flatMap((d) => d.lines.map((l) => l.text))).toEqual(['Colours come from the theme', 'A chat opens at once when you press it', 'You can search in pictures'])
  expect(topLines(days, 2).map((l) => l.text)).toEqual(['You can search in pictures', 'Colours come from the theme'])
})

test('a day with nothing to see in it is not on the list', () => {
  const r = (commit: string, date: string, news: string[]) => ({ commit, date, title: 'Inner work', notes: [], news: news.map((text) => ({ text })) })
  expect(changesOf([r('a', '2026-11-28T12:00:00Z', ['One']), r('b', '2026-11-29T12:00:00Z', [])], null).map((d) => d.key)).toEqual(['2026-11-28'])
})
