# Thread names that last

A thread keeps one living name, usually "<Hook> <Role>". The hub keeps every title a thread has had,
so the first one stays findable after renames, a one-line role under the name, and the thread's
lifecycle. Renames themselves are ordinary thread renames (Discord's `PATCH /channels/{id}`, or
`PATCH /client/channels/{id} {name}` from a device).

## What devices get

Every thread in `GET /client/state` (`features` includes `thread-names`), and every `THREAD_CREATE`
and `THREAD_UPDATE`, carries:

- `original_title`: the first title the hub knows, also when the thread was never renamed (hide a
  "was:" line when it equals `name`). `null` only for threads renamed before the hub kept titles
  and not filled in since.
- `title_history`: `[{name, at}]`, oldest first.
- `role_line`: one line saying what the thread is for, or `null`.
- `lifecycle`: `"live"` while its agent works or has messages queued, `"done"` when archived,
  `"routine"` when a scheduled routine started it, else `null`. The hub works it out; a change
  comes as a `THREAD_UPDATE`.
- `output`: `true` for a thread that only reports. Apps show it as an output feed (no message box,
  look-alike posts folded behind the newest), unless the person chose to read it as a conversation.

Search's `in:` filter also takes a name the thread had before.

## Setting the role line, marking a routine or a feed

From a machine's hub bot, for a thread in its servers (not another machine's session):

```http
PUT /hub/threads/{thread}/meta
Authorization: Bot <the machine's hub bot credential>
Content-Type: application/json

{"role_line": "Keeps the hub's deploys green", "routine": true, "output": false}
```

Every field is optional and one left out stays as it was; `role_line: null` clears it. White space is folded to single spaces and
there is no length limit. The answer is the thread's fields as above.

From a device, the thread's starter or anyone with Manage Threads:
`PATCH /client/channels/{thread} {"role_line": "..."}`.

A bot reads them back with `GET /hub/threads/meta` (`?thread=<id>` for one): `{threads: [{thread,
name, original_title, role_line, lifecycle, output, machine}]}` for every thread in its servers, so it also
knows a role line set from a device.

## First titles from before

Threads renamed before the hub kept titles can get their first title once:

```http
POST /hub/threads/titles
{"titles": [{"thread": "123", "name": "can you look at the deploy script", "at": "2026-11-20T10:00:00Z"}]}
```

A title is added only when it is older than every title the hub has for that thread and not one of
them; `at` defaults to when the thread was made. The answer says how many were added.
