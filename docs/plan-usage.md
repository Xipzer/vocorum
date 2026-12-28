# Plans and keys

How much of each limit an agent's login or API key has used, as its provider last said. The
machines hold the logins; their hub bots report what they read, and the hub never sees a token.
The Usage page shows them under Limits, beside the owner's own [usage counts](usage-counts.md).
`GET /client/state` lists `plan-usage` in `features` on a hub that has this.

## Reporting (a machine's hub bot)

```http
PUT /hub/usage/plans
Authorization: Bot <the machine's hub bot credential>

{"accounts": [{
  "id": "claude:someone@example.com", "provider": "Claude", "kind": "plan", "name": "Max",
  "hint": "someone@example.com", "status": "ok",
  "limits": [{"id": "5h", "label": "5-hour limit", "used": 42, "window": 18000000, "resets_at": 1800000000000}],
  "threads": [{"id": "123", "working": true}], "read_at": 1800000000000
}]}
```

Everything the machine runs on now: a report replaces the machine's last one. Per account:

- `id`: stable, the same on every machine that uses the account, never the secret (a long unbroken
  run of characters is refused). `kind`: `plan` (a signed-in login) or `key` (an API key).
- `name`: the plan's name or the key's label. `hint`: a masked key or the login, optional.
- `account`: the login's email, optional. Machines that name the same account (same provider and
  kind) are one line for the owner, whatever their ids. A login without it, as an expired one often is,
  belongs to the mail address in its `hint`, without the `(2)` a second copy is saved with. `active`:
  sessions run on it now.
- `status`: `ok`, `limited` (refused for a limit), `credit` (out of credit), `login` (needs a new
  sign-in) or `unreachable` (the provider's token service does not answer), with `since` and `until`
  (ms; `until: null` when the provider did not say) and `limited_by: {limit?, model?}` (the limit's
  name, and the one model when the refusal is not the whole account's). A login's `login` and
  `unreachable` are about this machine's own sign-in, the others about the account.
- `limits`: each `{label, used}` with `used` a percent (0 to 100), or a count with `limit` and
  `unit` ("requests", "tokens"); `window` (ms) and `resets_at` when known; `id` optional.
- `spend: {today, month, counter?}` (this machine's own runs on the key, by UTC day and month;
  `counter` names the count itself and stays when the machine is set up under another name, so it is
  added once. It is kept in `key-spend.json` in the Kimaki data folder: on a copy of that folder run
  beside the first one, remove that file before its first start, or only the newer of the two is
  counted. A machine set up under another name before it sent a `counter` counts twice until its old
  name is revoked or the month ends),
  `balance: {amount, unit?}` (credit a provider reports for a login; no provider gives an API key's
  balance), `extra: {enabled, used?, limit?}` (paid use beyond the plan),
  `last_limited: {at, ms? | until?, limit?, model?}`, `threads` (thread ids, or `{id, working?}`),
  `read_at`: all optional. Leave out what
  cannot be read.

Every shown text is one line and passes the hub's secret scanner: a key sent by mistake shows
masked, never whole.

## Reading (the hub's owner)

`GET /client/usage/plans` answers `{accounts}`: one line per account, with `machines` (every machine
that reported it), the numbers of the machine that read them last, a key's `spend` added up over the
machines (a figure sent on an earlier UTC day or month is left out of `today` or `month`), and
`threads` as `{id, name, machine, working}` for threads the hub has (`machine`: where it runs). A limit or an empty credit one machine met stands for the
account until that machine reports again, its `until` has passed (not every machine tracks refusals),
or the limit was lifted early: a reading of that same limit, by any machine and newer than the refusal's
`since`, is under 95% (right after a refusal a provider can still read 98 or 99%). A refusal of one `model` is lifted only by that model's own limit, and one that
names no `limit` by all of the account's; `credit` is never lifted so; `active` is
true when any machine runs sessions on it, and `active_on` names those machines. Other people get 403. `USAGE_PLANS` is sent to the owner's
devices when a machine reports. Reports are kept over a hub restart; a machine whose bot was removed
no longer counts.

A sign-in belongs to a machine, a limit and the credit to the account. So a line also says where its sign-in does
not work now, while it goes on with the state and the numbers of the machines where it does:

```json
{"accounts": [{
  "id": "claude:sam@example.com", "provider": "Claude", "kind": "plan", "name": "Max", "account": "sam@example.com",
  "status": "ok", "machines": ["desk", "studio"], "active": true, "active_on": ["desk"],
  "out": [{"machine": "studio", "status": "login", "since": 1800000000000}],
  "limits": [{"id": "5h", "label": "5-hour limit", "used": 42}], "threads": [], "read_at": 1800000000000
}]}
```

`out` (`status`: `login` or `unreachable`; `since` when known) is left out when there is nothing to say. The line's
own `status` is one of those two only when no machine's sign-in works, and then it comes before a limit. A machine
can hold two sign-ins of one account, the expired one and the new one: it is in `out` only when neither works.
A key is the same one everywhere and has no `out`: refused on one machine, it is refused.

## Actions (the hub's owner)

`GET /client/state` lists `plan-account` in `features` on a hub that has this.

```http
POST /client/usage/plans/<id>/activate     {"machines": ["desk"]}
DELETE /client/usage/plans/<id>            {"machines": ["desk", "laptop"]}
```

`<id>` is a line's `id` from `GET /client/usage/plans`, URL-encoded (ids hold `:` and `@`).
`machines` is optional: without it every machine on the line is asked; a machine named that does
not have the account is a 400, an unknown id a 404, anyone but the owner a 403. `activate` makes
the account the one each machine's sessions run on; `remove` signs a login out or removes a key on
those machines only. Where a machine has two sign-ins of the account, `activate` goes to one that works and `remove`
takes both. Nothing is revoked at the provider: a removed key still works until it is
revoked on the provider's own keys page.

A key (`kind: key`) is billed by use, so `activate` on a key line also needs `"confirmed_paid": true`
in the body: the app sends it only from the question it asks first ("Use this API key on …?").
Without it the hub answers 409 `{"error": "Reload or reopen the app to switch to an API key"}` and asks no
machine anything, so a page from before the app asked cannot switch to a key in one tap. A login
needs no such word, and `remove` is unchanged.

A login may say when its sign-in on that machine ends: `ends_at` (ms), with `ends_about: true` where only its age says
so. A provider ends one some weeks after it was made, however often it is renewed. From three days before, the
login's line has `ends`: `[{"machine": "desk", "at": 1799…, "then": "claude:…"}]`, `then` being the line that machine
goes on with. A machine set not to change by itself (`KIMAKI_NEXT_LOGIN=0`) reports `stays: true` with its logins: its
`ends` then has `"stays": true` instead of `then` when it has another login. Where a machine goes on with none, the hub tells its owner, once for the account: a notification and a row in his
Inbox (`login_news` in the state, event `LOGIN_NEWS`) when all logins of a maker its agents use have ended there, or
end within a day. It goes away by itself once one works again. A renewal is never told, nor a login another takes over from.

### Signing a computer in

On a hub that lists `sign-in`, the owner signs one computer in to an account from any of his devices. No login is copied:
the bot of that computer makes one of its own, and the hub passes the steps on.

```http
POST /client/usage/sign-ins                {"account": "claude:sam@example.com", "machine": "desk"}
POST /client/usage/sign-ins/<id>/answer    {"answer": "http://localhost:53692/callback?code=…&state=…"}
GET /client/usage/sign-ins/<id>
DELETE /client/usage/sign-ins/<id>
```

`account` is a line's `id` of a Claude or ChatGPT login. The first answers `{id, url, paste, until}`: `url` is the maker's page
to open (the hub takes no other from a computer), and `paste` says that `answer` takes the whole address the browser ended on,
or the code Claude shows. Where the computer cannot, it answers `{error}`: `offline`, `unsupported` (a bot from before this),
`timeout`, or a sentence.

`answer` and `GET` say `{state, account?, error?}`. `waiting`: not over, also when the computer takes long; `error: "offline"` with it means
that the answer was not handed on and can be sent again. `done`: signed in, `account` is its line. `other`: approved with
another account than the one asked for; it is saved, and not made the one in use. `failed`: `error` says why (`stopped`,
`timeout` or a sentence). `expired`: ten minutes are over. An answer is taken once: the second is a 409, and one for a
sign-in that is over gets its state. After a start of the hub an open one is a 404. The event `SIGN_IN {id, state}` goes to the
owner's devices when one ends, also when he approved it in a browser on that computer and pasted nothing.

In the app "Sign in on all computers" (`web/src/sign-in-all.ts`) does this for one computer after another, and begins the next while he
still approves this one. Where the hub says `sign-in-all` to a bot, its message can offer it: a row with the one button `vocorum:sign-in-all:<account>`. The app
takes the press itself, and draws the button only while a computer can still be signed in.

What the computer's sessions run on stays, unless that login has ended. An ended login of the same account goes.

An app that lists `sign-in-page` opens `url` itself and hears the answer, for the page of his own hub only. A friend's hub that was the
first one paired in an app counts as his own there, since the app cannot tell the two apart.

Between hub and bot (bot feature `sign-in`): the event `SIGN_IN {ref}` says only that a step waits, since events are kept for a bot that
comes back. `GET /hub/usage/sign-ins/<ref>` hands the step out once, to that computer alone: `{step: "begin", provider, account?}`,
`{step: "finish", answer}` or `{step: "cancel"}`. `PUT /hub/usage/sign-ins/<ref>` says `{url, paste}`, or `{state, account?, error?}` with
the bot's own id of the account, after it reported. The answer is in memory for that one step, at most 15 seconds, and in no
log and no file.

A key also takes a monthly limit in US dollars, on a hub that lists `key-limit`:

```http
PUT /client/usage/plans/<id>/limit         {"month": 25}
```

`null` takes it off. It is the owner's own number and is only shown, as `spend_limit: {month}` on the
key's line, beside what its `spend` adds up to: nothing stops when it is reached. It belongs to the key
on every machine, and holds when the key was away for a while. The answer is `{"spend_limit": {"month": 25}}`.

A login takes a limit of its owner's own, on a hub that lists `own-limit` (once the bot of a machine says it): how
much of its week, in whole per cents, agents use before they go on with another login. The week is the login's longest
window over every model.

```http
PUT /client/usage/plans/<id>/limit         {"week": {"all": 70, "on": {"laptop": 50, "desk": null}}}
```

`all` holds on every machine, one under `on` goes before it there. Without `all` there is none for every machine; a
machine under `on` with `null` has none of its own, one that is not named keeps it. `"week": null` takes all of it off.
The answer is `{"own_limit": {"all": 70, "on": {"laptop": 50}}}`, or `null`. The login's line has the same as
`own_limit`, with `own_limit_on`, the machines that go by it, and `at_own_limit`, those where it is reached. Such a
login keeps `status: ok`: nothing is wrong with it, agents pass it over until its week starts again or the limit is
raised.

A bot that says `own-limit` in its hello gets the event `OWN_LIMITS {"limits": {"<its own id>": 50}}`: the whole set
for its logins, as it connects, on a change, and once it reports a login that has one. It keeps the set and goes by it
without the hub. A login at its limit is not failed over to, and one in use there is left at once for one with room;
with every login at its limit the one with most left is used. Where `activate` put one in use that is over its limit,
the bot's answer names the account it went on with, and the result has it as `moved_to`, a line's id.

For `activate` and `remove` the answer is one result per machine, by name:

```json
{"results": [{"machine": "desk", "ok": true}, {"machine": "laptop", "ok": false, "error": "unsupported"}]}
```

`error` is `unsupported` (its bot does not do this yet), `offline` (its bot is not connected),
`timeout` (no answer within 15 s, the one deadline for all of them), `gone` (the machine no longer
has the account), `signed-out` (`activate` where the sign-in is `login`: agents put on it would stop, so the hub does
not ask that machine), or the bot's own words. Each action is written to the hub's log (who, line, action,
results).

### The machine's hub bot

A bot that says `plan-account` in its hello is sent `PLAN_ACCOUNT {request, account, action}` on the
gateway, where `account` is the id that machine reported for the account. It acts, reports its
accounts again (`PUT /hub/usage/plans`, so the owner's devices get `USAGE_PLANS` with the change),
then answers:

```http
PUT /hub/usage/plans/actions/<request>
{"ok": false, "error": "gone"}
```

Only the machine that was asked can answer, once. Removing an account that is already gone is `ok`;
making one active that is gone is `gone`. The error passes the secret masker.
