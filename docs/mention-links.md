# Mention links for bots

The hub owner may also have Discord accounts (`ownerDiscordIds` in the hub's config). Messages and
mentions by those accounts are shown as the owner's. A bot that writes mentions of the owner, or
reads them, can ask the hub which Discord ids those are, so it writes `<@hubId>` where it would
have written a Discord id. Source: `src/agent-queues.ts` (`mentionLinks`), with the mapping in
`src/config.ts` (`discordAliases`), the same one the Discord mirror and community import use.

- Hello: `POST /hub/hello {features: [..., "mention-links-v1"]}` (machine credential, on a live
  gateway connection, as every hello). The answer's `features` includes `mention-links-v1`, and the
  answer carries:

  ```json
  { "mentionLinks": [{ "hubId": "1311...", "discordId": "1088...", "name": "owner" }] }
  ```

- One entry per id in `ownerDiscordIds`, in config order: the first is the canonical one. `hubId`
  is the hub owner's user id, `name` the owner's username as the app shows it at the time of the
  hello (a rename shows at the next hello).
- `mentionLinks: []` when the owner has set no Discord ids.
- Only the owner's accounts, from the hub's config. No other member is ever listed, even one who
  came across from Discord.
- A hello without `mention-links-v1` is answered exactly as before: no `mentionLinks` key.
