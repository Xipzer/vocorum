# The Discord copy

Vocorum can also copy a channel's conversation to Discord, so the same threads work in both. That
copy is the one place your messages leave your own machines: whatever is said there, a pasted
password included, is then on Discord's servers too.

- **One switch for the hub**, and an override for any channel or thread. A thread with no setting of
  its own follows its channel; a channel follows the hub.
- **New hubs start with the copy off.** A hub that already copies Discord starts with it on, so
  nothing changes until its owner says so.
- **Only the hub's owner** turns it on or off (Server settings): the copy goes through the owner's
  own Discord bots.
- With the copy off, the machines' Kimaki posts nothing to Discord there, and the hub takes nothing
  mirrored from Discord into it.

## Routes

| Route | |
| --- | --- |
| `GET /client/discord-copy` | `{ hub, channels: { <id>: true \| false } }` |
| `PUT /client/discord-copy {scope: 'hub' \| <channel id>, copy: true \| false \| null}` | the owner; `null` makes a channel follow again |
| `GET /hub/discord-copy` (bot token) | the same settings, for a machine |
| gateway `DISCORD_COPY_UPDATE` | the same, to every connected machine on each change |
