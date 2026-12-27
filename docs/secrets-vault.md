# Secrets vault

Store a password or key once, in Settings, Secrets. Your agents use it by name, like `GITHUB_TOKEN`,
and the value never appears in a chat, a transcript, a log or Discord.

- **Stored encrypted** on the hub (AES-256-GCM). The key is the file `vault-key` in the hub's folder
  (0600), not in the database, so a copy of the database alone shows nothing. Backups hold the key
  too, so a restored hub keeps its secrets. The nightly one in a folder of yours is locked, the one on
  the hub's computer is not; a secret you remove stays in both for up to five weeks. Keep every backup as
  safe as the hub. Whoever controls the hub machine itself can read the vault.
- **Seeing or changing a value** needs a fresh passkey, or Face ID, Touch ID or Windows Hello in the
  app. Adding, listing names and removing do not.
- **Which agents**: each secret lists the machines whose agents may use it. A secret of someone who
  is not the hub's owner works only in threads that person can see.
- **Every use is recorded**: machine, thread and time, never the value. Settings shows the last use.

## For agents (machines, with their bot token)

| Route | Answer |
| --- | --- |
| `GET /hub/secrets?thread=<id>` | `{ names }`: the secrets an agent in that thread on this machine may use |
| `POST /hub/secrets/use {name, thread}` | `{ name, value }`, recorded as a use; 404 when not allowed |

The machine's Kimaki puts the value in one command's environment and masks it in everything the
command prints. The agent itself only ever sees the name.

## Keys an agent asks for

An agent that needs a key asks for it by name (`kimaki secret ask RENDER_API_KEY RENDER_SERVICE_ID --for
'to deploy the shop'`). The hub posts a card in its thread: a row for each key, with the name (he may
change it) and a covered field. Save puts all of them into the vault of the person who fills it in, or
none; the card then folds to one line with the names. The values go from the field to the vault. They
are never a message, a draft or a line in a log, and the agent hears only the names.

- **Who may answer**: whom the agent works for in that thread (the last person who wrote there) and the
  hub's owner, while they may write in the thread. Others see what is asked, without the fields.
- **Whose agents may use them**: the machine that asked, and others he switches on in the card.
- **A name he already has**: he takes the one he has (when that machine may use it already, or after his
  passkey), gives the key another name, or replaces the value with his passkey. The card never opens or
  changes a secret he has without one.
- **One answer**: the first device that saves or dismisses wins, the card folds on all the others. Asking
  again in the same thread takes the place of a card that is still open.
- **No text can pass for a card**: it is a message of the hub itself with a field that nothing from outside
  can carry (a bot's own message, a copy from Discord, a member's words), and a save is taken only for an
  ask in the hub's own table.
- What he typed stays in the page's memory while he looks elsewhere, and goes when the card is saved,
  dismissed, answered on another device, or when he signs out.

| Route (machines) | Answer |
| --- | --- |
| `POST /hub/secret-asks {thread, names, for?, new?}` | `{ id, message_id, url?, names, had }`. 1 to 12 names. `url`: the card in Vocorum, for a link elsewhere (only on a hub with a public name: an address of a private network opens nothing from there, and is not told). `had`: those an agent there may use already, which are not asked for again unless `new: true` (the old value is no good). `id: null` when none are left to ask for |
| `GET /hub/secret-asks/ended` | `{ asks: [{ id, thread, state: 'saved' \| 'dismissed', saved: [{ asked, name }], missing, user: { id, name } }] }`: those of this machine it has not taken yet, oldest first. `asked: null`: a key he added himself. A card that was deleted while it waited counts as dismissed, with `user.id: null` |
| `POST /hub/secret-asks/<id>/told` | takes it off that list |

A bot that says `secret-ask` in its hello gets `SECRET_ASK_SETTLED {id}` on its gateway when one ends. It
is only a wake: read `ended` then, and after every hello, so that nothing is lost while it was away.

| Route (a signed-in device) | |
| --- | --- |
| `POST /client/threads/<id>/secret-asks/<ask>/save {rows, machines}` | `rows`: `{asked, name, value}` or `{asked, name, kept: true}` for a secret that machine may use already; `asked: null` for one nobody asked for. `409 {reason: 'taken', names}` saves nothing; `409 {reason: 'settled', ask}`: another device was first |
| `POST /client/threads/<id>/secret-asks/<ask>/dismiss` | the agent hears that he dismissed it |

The message carries `secret_ask: { id, machine, names, why, user_id, state, saved? }`.

## For apps (a signed-in device)

| Route | |
| --- | --- |
| `GET /client/secrets` | `{ secrets: [{ name, machines, created_at, updated_at, last_used }] }` |
| `POST /client/secrets {name, value, machines?}` | add; 409 when the name is taken |
| `POST /client/secrets/<name>/confirm {action: 'reveal' \| 'change'}` | a passkey challenge (`{challengeId, options}`), or for an app `{challengeId, challenge, purpose}` to sign as an approval with `purpose` as its id |
| `POST /client/secrets/<name>/reveal {challengeId, response \| keyId+signature}` | `{ name, value }` |
| `PUT /client/secrets/<name> {challengeId, ..., value?, machines?}` | change |
| `DELETE /client/secrets/<name>` | remove |
| `GET /client/secrets/<name>/uses` | the last 200 uses |

## Passwords and keys in the chat

Passwords and keys in a message stand as `••••••`, whoever wrote it, and one press shows that one value until the chat is
left. What is hidden is decided by the rule the logs and boards use (`src/mask-secrets.ts`): the shape of a key, or the name
beside, above or in the head of the table. `src/hidden-words.ts` finds the places and `web/src/markdown.tsx` draws them.
Copy on a code block, Copy Text, an edit and what an agent reads have the text as it was written, and a link keeps its whole
address. Where nothing can be pressed (a list's line, a search hit, a pin, an alert on the lock screen) the dots stay.

## Secrets pasted into a message

A message or edit from a Vocorum app whose text looks like a key or password (the high-confidence
kinds of the rotate list: API keys, tokens, private keys, `NAME_TOKEN=...` lines) is held back by the
hub before any agent or Discord gets it: `409 { reason: 'looks_secret', spans: [{ kind, start, end }] }`.
The app offers to move it into the vault and sends the message with `[secret: NAME]` in its place,
or sends it as it is with `secret_ok: true`. That name in
brackets holds no value: it is never masked, whole or in part, and does not hold a message back; what
stands beside it is judged as ever (`src/secret-patterns.ts`). An app that does not know this puts the words back in
the message box with the hub's reason. A secret typed straight into Discord has already left.
