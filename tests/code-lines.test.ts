import { expect, test } from 'vitest'
import { diffLines, partsOf } from '../web/src/code-lines.ts'

const change = `diff --git a/src/harbour.ts b/src/harbour.ts
index 1f2e3d4..5a6b7c8 100644
--- a/src/harbour.ts
+++ b/src/harbour.ts
@@ -10,3 +10,4 @@ export function leave() {
 const pier = 4
-- early
+- late
+++ count
 done
diff --git a/old.ts b/old.ts
deleted file mode 100644
--- a/old.ts
+++ /dev/null
@@ -1 +0,0 @@
-gone`.split('\n')

test('a change is read by file: one name for the lines git writes, what changed, and each line by its own number', () => {
  const lines = diffLines(change)
  expect(lines.map((one) => one.kind).join(' ')).toBe('file head head head hunk ctx del add add ctx file head head head hunk del')
  expect(lines[0]).toEqual({ kind: 'file', name: 'src/harbour.ts', add: 2, del: 1 })
  expect(lines[10]).toEqual({ kind: 'file', name: 'old.ts', add: 0, del: 1 })
  expect(lines.slice(5, 10).map((one) => one.n)).toEqual([10, 11, 11, 12, 13])
  expect(lines[15]!.n).toBe(1)
})

test('a change without heads, or by hand, keeps every line', () => {
  expect(diffLines(['+ added', '- gone', ' same', 'words']).map((one) => one.kind)).toEqual(['add', 'del', 'ctx', 'ctx'])
  expect(diffLines(['--- a/one.ts', '+++ b/one.ts', '@@ -1 +1 @@', '-a', '+b'])[0]).toEqual({ kind: 'file', name: 'one.ts', add: 1, del: 1 })
  // Counts that are not true do not swallow the next file.
  expect(diffLines(['diff --git a/a b/a', '@@ -1,9 +1,9 @@', ' x', 'diff --git a/b b/b'])[3]).toMatchObject({ kind: 'file', name: 'b' })
})

test('the parts of a file begin where a line stands at the left, and none is over a hundred lines long', () => {
  const lines = Array.from({ length: 500 }, (_, i) => (i % 7 ? '  within' : 'function one() {'))
  const starts = partsOf(lines, 'ts')
  expect(starts[0]).toBe(0)
  expect(starts.slice(1).every((at) => at % 7 === 0)).toBe(true)
  const deep = partsOf(Array.from({ length: 500 }, () => '  within'), 'ts')
  expect(deep).toEqual([0, 100, 200, 300, 400])
  expect(partsOf(['```', ...Array.from({ length: 300 }, () => 'x'), '```'], 'md')).toEqual([0])
})
