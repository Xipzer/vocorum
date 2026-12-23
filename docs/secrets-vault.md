# Secrets vault

Store a password or key once, in Settings, Secrets. Your agents use it by name, like `GITHUB_TOKEN`,
and the value never appears in a chat, a transcript, a log or Discord.

- **Stored encrypted** on the hub (AES-256-GCM). The key is the file `vault-key` in the hub's folder
  (0600), not in the database, so a copy of the database alone shows nothing. Backups hold the key
  too, so a restored hub keeps its secrets; keep backups as safe as the hub. Whoever controls the hub
  machine itself can read the vault.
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

## Secrets pasted into a message

A message or edit from a Vocorum app whose text looks like a key or password (the high-confidence
kinds of the rotate list: API keys, tokens, private keys, `NAME_TOKEN=...` lines) is held back by the
hub before any agent or Discord gets it: `409 { reason: 'looks_secret', spans: [{ kind, start, end }] }`.
The app offers to move it into the vault and sends the message with `[secret: NAME]` in its place,
or sends it as it is with `secret_ok: true`. That name in
brackets holds no value: it is never masked, whole or in part, and does not hold a message back; what
stands beside it is judged as ever (`src/secret-patterns.ts`). An app that does not know this puts the words back in
the message box with the hub's reason. A secret typed straight into Discord has already left.
