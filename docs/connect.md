# Connect

Two people, each with a Vocorum of their own, write to each other in one chat among their direct messages. Neither is let into the
other's Vocorum, and no agent sees the chat. Nobody needs an account, a port or a network in common.

Off unless the config names the relay the two meet over:

```json
{ "connect": { "relays": ["https://relay.example.com"] } }
```

## Connecting

1. Sam presses Connect and sends the link to Robin. It works for one day, for the first who uses it. His hub keeps only a hash of it.
   A link can also be for up to ten people. Each has a key of their own and can be put out alone; the database counts them, nobody comes in
   twice with one link, and the time is the same day. He sees who came, and one press ends the rest.
2. Robin pastes it and says Yes. Her hub knocks at his with it, and each hub writes down the key of the other.
3. From then on the key alone counts. Either hub may dial, and both ask on the one line.

A used link, an old one and one that was never made get the same answer. The first link or Yes fetches the program that speaks with
other hubs (`road-….wasm`, 2 MB, from GitHub, which sees this hub's address); its sum stands in the source, and anything else is thrown away.

A link that is written in a chat here is taken out before anybody reads it, as an agent could use it up.

**Disconnect** ends it on both sides, at once or when the other hub is back. The chat stays and can be read. With a new link the two
go on in the same chat.

## The way between

As with [passes](passes.md): a small program locked in by the system (`src/road/door.mjs`) reads what comes from outside, its bytes go
through the hub (`src/road.ts`) to the one relay, and the relay sees sealed bytes. There is one program for all friends. It runs only
while there is a friend or a link somebody may still use. A computer that cannot lock it in is told so at the first link.

A friend's hub can ask five things: `hello` (its name), `take` (what was written), `file` (a piece of a file that this side sent in
this chat), `there` and `bye`.

## Nothing lost, nothing twice, in order

What Sam writes goes into a numbered box in the same database as his hub (`src/connect-box.ts`). Robin's hub writes down what it took
before it says so, and how far it has come. After a restart, a cut line or a restored backup on either side it goes on from there.
Whether a message is there already is told by its writer's own number of it. What is not over there yet is listed as `waiting`.

- What cannot be shown is said in the chat and holds nothing up. Of a poll the question comes across, votes do not.
- Edits, deletions, reactions and replies reach the same message on the other side. Each can change only their own.
- A file is fetched in pieces and checked against its sum before the message with it appears. One with more than 300 KB comes beside the
  chat, so what is written after it does not wait, and goes on after a cut where it was. One file can have up to 500 MB, all of a friend's in a day 5 GB.
- The box keeps 30 days. A backup older than that, put back, leaves out what was said between.
- A backup put back opens no link again. A friend you disconnected since is connected again, unless their hub has heard of it.

## What a friend is here

A person in no server with no device. No code signs anybody in as him, he stands in no list of people, and only his one chat opens for
him while you are connected. His words come in as plain text: mentions, channels and custom emoji of his hub become their names, and a
page he links to is not opened by this hub, as that would tell the page's owner this hub's address.

A file of his is opened by the same programs as a member's: sharp makes the smaller pictures, ffmpeg a film's still, its copy for
every app and a sound's waves. Nothing writes his voice notes down, and no agent is given his files.

| `/client/friends` (the hub's owner only) | |
|---|---|
| `GET /client/friends` | each friend: `user_id`, `name`, `channel_id`, `state` (`on`, `off`: you disconnected, `left`: they did), `since`, `waiting` (message ids not over there yet) |
| `POST /client/friends/link` `{ places }` | a new link, for 1 (or up to 10) people: `id`, `link` (`vocorum://connect/…`, also for a QR code), `until`, `places`, `taken` |
| `GET /client/friends/link`, `GET /client/friends/link/:id` | those of the last day: `id`, `until`, `places`, `taken` (`id` and `name` of each who came). The link itself is kept nowhere |
| `DELETE /client/friends/link/:id` | nobody comes in with it any more; who came stays |
| `POST /client/friends/look` `{ link }` | who it is from, without asking anybody: `name`, `until` |
| `POST /client/friends` `{ link }` | Yes. 410: the link is over. 504: the other hub does not answer |
| `DELETE /client/friends/:user_id` | Disconnect |

Events: `FRIENDS_CHANGED` (read the list again) and `FRIEND_WAITING` `{ channel_id, waiting }`, when something is not delivered after
five seconds and again when it is.
