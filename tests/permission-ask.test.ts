// The approval card shows what an agent asks for, whole, in both wordings Kimaki has used; what it does not know for
// certain stays the message as it was written (src/permission-ask.ts).
import { expect, test } from 'vitest'
import { parsePermission, permissionButtons, permissionWords } from '../src/permission-ask.ts'

const now = (lines: string[], end?: string) => ['**Permission required**', ...lines, ...(end ? [end] : [])].join('\n')
const once = (lines: string[], end?: string) => ['⚠️ **Permission Required**', ...lines, ...(end ? [end] : [])].join('\n')

test('the present wording: who, what kind, and each thing asked for', () => {
  expect(parsePermission(now(['**From:** `Shop Backend`', '**Type:** `bash`', '**Pattern:** `git status`, `ls a, b`']))).toEqual({
    type: 'bash', from: 'Shop Backend', patterns: ['git status', 'ls a, b'], outside: false, cut: false, above: null, outcome: null,
  })
  expect(parsePermission(now(['**Type:** `external_directory`', 'The agent is accessing files outside the project.', '**Pattern:** `/srv/*`']))).toMatchObject({ outside: true, patterns: ['/srv/*'] })
  expect(parsePermission(now(['**Type:** `doom_loop`']))).toMatchObject({ type: 'doom_loop', patterns: [] })
  const script = "python3 - <<'EOF'\nprint(1)\n\nprint(2)\nEOF"
  expect(parsePermission(now(['**Type:** `bash`', `**Pattern:** \`${script}\``]))?.patterns).toEqual([script])
})

test('how it ended, in both wordings', () => {
  const lines = ['**Type:** `bash`', '**Pattern:** `ls pier`']
  for (const [end, outcome] of [['✓ _Accepted_', 'accepted'], ['✓ _Accepted always_', 'always'], ['✗ _Denied_', 'rejected'], ['_no longer pending_', 'over'], ['\n-# No longer pending', 'over']] as const)
    expect(parsePermission(now(lines, end))).toMatchObject({ outcome, patterns: ['ls pier'], cut: false })
  for (const [end, outcome] of [['✅ Permission **accepted**', 'accepted'], ['✅ Permission **accepted** (auto-approve similar requests)', 'always'], ['❌ Permission **rejected**', 'rejected'], ['_Permission expired after 10 minutes and was rejected._', 'expired'], ['_Permission dismissed - user sent a new message._', 'dismissed']] as const)
    expect(parsePermission(once(lines, end))).toMatchObject({ outcome, patterns: ['ls pier'] })
})

test('a command that holds those words itself has not ended', () => {
  for (const words of ['rm expired.log', 'echo "✓ _Accepted_"', "cat <<'E'\n✓ _Accepted_\nE", 'grep -r "outside the project"']) {
    expect(parsePermission(now(['**Type:** `bash`', `**Pattern:** \`${words}\``]))).toMatchObject({ outcome: null, outside: false, patterns: [words] })
    expect(parsePermission(once(['**Type:** `bash`', `**Pattern:** \`${words}\``]))).toMatchObject({ outcome: null, outside: false })
  }
})

test('a request too long for the message says so', () => {
  const long = now(['**Type:** `bash`', `**Pattern:** \`ls\`, \`${'x'.repeat(3000)}\``]).slice(0, 1900)
  expect(parsePermission(long)).toMatchObject({ cut: true, outcome: null })
  expect(parsePermission(`${long}\n✗ _Denied_`)).toMatchObject({ cut: true, outcome: 'rejected' })
})

test('a request in the messages above the card: whole, or how much of it is not there', () => {
  const lines = (said: string) => ['**From:** `Shop Backend`', '**Type:** `bash`', `**Pattern:** ${said}`]
  expect(parsePermission(now(lines('the text above, whole'), '✓ _Accepted_'))).toMatchObject({ patterns: [], above: { missing: 0 }, outcome: 'accepted' })
  expect(parsePermission(now(lines('the text above. **Its last 2000 of 20000 characters are not shown.** If in doubt, deny it and ask the agent for a shorter one.')))).toMatchObject({ patterns: [], above: { missing: 2000, of: 20000 }, outcome: null })
  const lost = '**Part of the text above could not be sent.** If in doubt, deny it.'
  expect(parsePermission(now([...lines('the text above, whole'), lost]))).toMatchObject({ patterns: [], above: { missing: 0, lost: true } })
  expect(parsePermission(now([...lines('`ls`'), lost]))).toBeNull()
  // The same words in a command are a command.
  expect(parsePermission(now(lines('`the text above, whole`')))).toMatchObject({ patterns: ['the text above, whole'], above: null })
  expect(parsePermission(now(lines('the text above, whole, and the backups')))).toBeNull()
})

test('what it does not know is left as it was written', () => {
  expect(parsePermission('Permission required for this')).toBeNull()
  expect(parsePermission(now(['**Pattern:** `ls`']))).toBeNull()
  expect(parsePermission(now(['**Type:** `bash`', 'It also deletes the backups.', '**Pattern:** `ls`']))).toBeNull()
  expect(parsePermission(now(['**Type:** `bash`', '**Pattern:** `ls` and then the backups']))).toBeNull()
})

test('in one line it reads as its card, and says so when it could not', () => {
  expect(permissionWords(once(['**Type:** `bash`', '**Pattern:** `ls pier`']))).toBe('Run this command? `ls pier`')
  expect(permissionWords(now(['**From:** `Shop Backend`', '**Type:** `read`', '**Pattern:** `a.txt`, `b.txt`'], '✗ _Denied_'))).toBe('Read these files? for Shop Backend `a.txt`, `b.txt` · Denied')
  // Its end is not shown: never as if it were the whole.
  expect(permissionWords(now(['**Type:** `bash`', '**Pattern:** `ls pier && rm']))).toBe('Run this command? `ls pier && rm` Cut short: this is not all of it.')
  expect(permissionWords(now(['**Type:** `some_tool`']))).toBe('Allow some tool?')
  expect(permissionWords(now(['**Type:** `bash`', '**Pattern:** the text above, whole']))).toBeNull()
  expect(permissionWords('Run the tests')).toBeNull()
})

test('its buttons, by either kind of id; one that is off is none', () => {
  const row = (...ids: string[]) => [{ type: 1, components: ids.map((custom_id) => ({ type: 2, custom_id })) }]
  expect(permissionButtons(row('perm:per_1:once', 'perm:per_1:always', 'perm:per_1:reject'))).toEqual({ once: 'perm:per_1:once', always: 'perm:per_1:always', reject: 'perm:per_1:reject' })
  expect(permissionButtons(row('permission_once:a', 'permission_reject:a'))).toEqual({ once: 'permission_once:a', reject: 'permission_reject:a' })
  expect(permissionButtons([{ type: 1, components: [{ type: 2, custom_id: 'perm:per_1:once', disabled: true }, { type: 2, custom_id: 'perm:per_1:else' }] }])).toEqual({})
})
