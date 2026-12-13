# Live jobs: a long job's progress with no model turn

A download, a copy or a training run takes hours. To learn how far it is, a person should not have to
ask the agent and pay for a model turn. A script beside the job tells the machine's hub bot how far it
is; the bot tells the hub; the hub sends each change to the windows that show the thread, which draw a
card. No model runs anywhere on that path.

The hub stores jobs, so a hub update loses none. It also decides by itself when a job has stalled: a
dead script or a dead machine cannot say so.

## Hello

`POST /hub/hello {features: [..., "jobs"]}` answers `jobs` among `features` when the hub has these
routes.

## Sending

```http
PUT /hub/jobs/{thread}/{id}
Authorization: Bot <the machine's hub bot credential>
Content-Type: application/json

{
  "label": "Model downloads",
  "state": "running",
  "value": 33.2,
  "max": 304.5,
  "unit": "GB",
  "detail": "8 files",
  "stale_after_s": 120,
  "message_id": "1234567890123456790",
  "at": 1796817000000
}
```

`id` is the job's name in its thread: 1 to 64 of `A-Z a-z 0-9 _ . : -`. The first PUT makes the job;
each later one changes what it carries and keeps the rest. Only the machine whose agent works in the
thread may write its jobs.

| Field | |
|---|---|
| `label` | Text, 1 to 200. Needed for a new job. |
| `state` | `running` (the default), `stalled`, `done` or `failed`. |
| `value`, `max` | Numbers; `max` above 0. Without `max` there is no bar, only the value and the time. |
| `unit` | Text, up to 16. |
| `detail` | Text, up to 500: one line under the bar, such as the last log line. |
| `error` | Text, up to 500: why it failed. |
| `stale_after_s` | 10 to 86400. Unset, a job is stalled after three times the longest of its last five gaps between PUTs, from 10 to 120 s (120 s until its second PUT); the field still reads 120. |
| `message_id` | The bot's own message for this job in the thread, if it posted one. An app draws its card in that message's place. |
| `at` | When the bot measured this, in ms. A PUT with an older `at` than the last is answered `{"job", "stale": true}` and changes nothing. |

`null` clears `value`, `max`, `unit`, `detail`, `error` or `message_id`. `label`, `detail` and `error`
pass the hub's secret masking.

The answer is `{"job": Job}`.

`GET /hub/jobs/{thread}` gives the machine's jobs in a thread and `GET /hub/jobs` its unfinished jobs
in every thread, for a bot that restarted. `DELETE /hub/jobs/{thread}/{id}` removes a job and its card.

## A job

```json
{
  "id": "models",
  "thread_id": "1234567890123456789",
  "machine": "workstation",
  "label": "Model downloads",
  "state": "running",
  "value": 33.2,
  "max": 304.5,
  "unit": "GB",
  "detail": "8 files",
  "error": null,
  "message_id": "1234567890123456790",
  "stale_after_s": 120,
  "started_at": 1796816000000,
  "updated_at": 1796817000000,
  "ended_at": null
}
```

Times are ms by the hub's clock. `updated_at` is when the last PUT arrived, so neither the time a card
says ("No update since 04:12") nor the pace its bar moves at (the time between the last two PUTs)
depends on the machine's clock. A running card says nothing about how fresh it is.

## Stalled

The hub checks for stalled jobs every two seconds while any jobs are open. Checks stop when
the last job ends or is removed. They resume when a job starts or the hub restores unfinished
jobs after a restart.

- A `running` job with no PUT for `stale_after_s` (or, when the job set none, three of its own
  recent intervals, as above) becomes `stalled`: the hub changes the state and tells the readers.
- The next PUT with `running` makes it `running` again.
- The bot may PUT `stalled` itself.
- After a hub restart the wait starts again: the bot could not reach the hub meanwhile.
- `done` and `failed` end the job (`ended_at`). Saying so again changes nothing but the fields sent. A
  PUT with `running` under the same id starts a new job with that name.
  A retry on the same message updates its card in place. When a new run uses a different
  message, the earlier result stays with its original message. The app receives that result
  under a read-only `@`-prefixed id. It is not a separate job for the bot to manage.

## Reading

An app knows the hub has these routes from `jobs` in `features` of `GET /client/state`.

- `GET /client/threads/{thread}/jobs` gives `{"jobs": [Job]}`: the unfinished first, then the
  finished, newest first. Who may read the thread may read its jobs.
- Gateway event `THREAD_JOB`, to the windows that can see the thread: `{"thread_id", "job"}` on every
  change, and `{"thread_id", "id", "deleted": true}` when a job is removed.

The chat reads the job list once per thread and refreshes it after a reconnect. Each progress
report updates the affected cards and the thread-wide job list. Other messages do not need to
check the list. If a job moves to a different message, both the old and new cards update.

## Kept, and guards

- Finished jobs stay with their thread. Deleting the thread removes its jobs; deleting the message a
  job names in `message_id` removes that job.
- There is no rate limit on PUTs. Two runaway guards: readers get a job's progress at most once a
  second (the newest state last; a change of state goes at once; no PUT is refused), and a thread
  holds 50 unfinished jobs (a new id beyond that is answered 409).
