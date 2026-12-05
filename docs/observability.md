# Observability

What FixFlow reports, where it goes, and what is deliberately never sent. P13-T5
wired the Sentry SDK into all three processes; before that, `SENTRY_DSN` was
provisioned and read by the API and worker but nothing ever initialised a client.

---

## 1. What is wired

| Process    | File                          | Reports                                                                                  | Release tag            |
| ---------- | ----------------------------- | ---------------------------------------------------------------------------------------- | ---------------------- |
| **API**    | `apps/api/src/lib/sentry.ts`  | an unhandled or deliberate `5xx` (never a `4xx`), rejected promises, uncaught exceptions | `RELEASE_VERSION`      |
| **Worker** | `apps/worker/src/reporter.ts` | a failed job, a dead letter, a failed SLA scan or sweep, rejected promises               | `RELEASE_VERSION`      |
| **Web**    | `apps/web/src/lib/sentry.ts`  | a render crash caught by the route boundary, a `5xx` from any query or mutation          | `VITE_RELEASE_VERSION` |

Every report carries the **request id** that the client was given:

- The API tags `request_id`, `http_method`, and `route`, copied from the request
  that failed. The id is already in the response body and in every log line.
- The web app tags `request_id` when the failure is an `ApiError` — which it is
  for any API response — so the browser event and the API event for one incident
  share a tag rather than being two unrelated errors.
- The worker tags `queue`, `jobId`, `jobName`, `tenantId`, and `source`.

A DSN is **optional everywhere**. No DSN means the structured logs are the
record; nothing throws, nothing opens a transport, and the behaviour of the
system is identical.

---

## 2. What is never sent

Two layers, both switched on:

1. **The SDK's collection options** (`dataCollection`): no user, no cookies, no
   HTTP headers, no request or response bodies, no URL query strings, no GraphQL
   documents or variables, no bound SQL parameters, no queue job arguments, no
   stack-frame local variables, and **no source context lines**.
2. **`scrubSentryEvent`** in `@fixflow/shared`: applied as the SDK's `beforeSend`
   in all three processes. It removes the `user` object, request headers, cookies,
   bodies and query strings; redacts e-mail addresses anywhere in a message,
   breadcrumb, tag, or extra; strips the query string and fragment from any URL
   (a signed attachment link is a working credential); filters a value whose key
   names a credential or a person; and truncates a payload deeper than six levels
   or longer than 100 array entries.

The scrubber is in the shared package rather than in each app on purpose: three
copies would drift, and the first one to drift would be the one that leaked.

What this does **not** do: it cannot recognise an arbitrary secret with no
recognisable shape (a bare password inside prose). The durable rule is unchanged
— never build an error message from a secret value in the first place.

---

## 3. Environment

| Variable                    | Process     | Default       | Meaning                                                             |
| --------------------------- | ----------- | ------------- | ------------------------------------------------------------------- |
| `SENTRY_DSN`                | api, worker | empty         | empty = telemetry off (a supported production state)                |
| `SENTRY_ENVIRONMENT`        | api, worker | `development` | Sentry's environment dimension; the worker falls back to `NODE_ENV` |
| `SENTRY_TRACES_SAMPLE_RATE` | api         | `0`           | errors only by default                                              |
| `RELEASE_VERSION`           | api, worker | empty         | the image tag; filters a regression by release                      |
| `VITE_SENTRY_DSN`           | web         | empty         | **build-time**: a Vite build bakes it into the bundle               |
| `VITE_SENTRY_ENVIRONMENT`   | web         | build mode    | `production`, `preview`, `development`                              |
| `VITE_RELEASE_VERSION`      | web         | empty         | the web release, when it differs from the API's                     |

The `VITE_*` values must be set in the **Vercel project** (Settings →
Environment Variables) and applied to a new deployment; setting them at runtime
changes nothing, because the value is compiled in.

---

## 4. Alerts

Two rules are what the plan asks for. They are created in the Sentry and Render
UIs, not in this repository, because neither service is reachable from here —
the configuration is written down so it can be done without guessing.

### 4.1 Error rate

In the Sentry project for each process: **Alerts → Create Alert → Issues**, on
the `error` level, with a metric of **number of events** over **5 minutes**,
criteria **> 20 events**, action **notify the on-call e-mail**. A second rule on
the same page for **new issues** should be on by default; keep it.

Thresholds are per process because their traffic is not comparable: the API
answers thousands of requests an hour, the worker a few hundred jobs.

### 4.2 Queue backlog

`GET /health/queues` answers a machine-readable report:

```json
{
  "status": "ok",
  "threshold": 500,
  "totalBacklog": 0,
  "queues": {
    "email": { "waiting": 0, "delayed": 0, "active": 0, "failed": 0, "backlog": 0 }
  },
  "unreadable": []
}
```

It answers **`503`** when the total `waiting + delayed` backlog exceeds
`QUEUE_BACKLOG_ALERT_THRESHOLD` (default **500**) or when any queue could not be
read, and **`200`** otherwise. `active` is deliberately excluded: a busy worker
is not a backlog. The dead-letter queue is included, because a growing one is an
incident in its own right.

Point a monitor at it — Render's own health check only takes a path, so use a
Sentry **Cron Monitor** or any uptime checker:

```sh
curl -fsS https://<api-host>/health/queues | jq '.status, .totalBacklog'
```

The endpoint reports queue names and counts only, never a payload. It is
unauthenticated, like `/health/ready`, and carries no tenant data.

---

## 5. Verifying locally

All three suites take their proof at the SDK's transport — a recording transport
in place of the HTTP one — so what is asserted is the event Sentry would store,
after normalisation and after `beforeSend`. No account and no network are needed.

```sh
pnpm -C apps/api test src/lib/sentry        # 7 tests
pnpm -C apps/worker test src/reporter       # 6 tests
pnpm -C apps/web test src/lib/sentry        # 9 tests
pnpm -C packages/shared test observability  # 19 tests
pnpm -C apps/api test src/lib/queue-depth   # 8 tests
pnpm -C apps/api test src/routes/health     # 10 tests
```

Each of those also pins the negative case: a `4xx` is not reported (it is the
caller's mistake, and an alert for it is noise), and an unreadable queue is
`unavailable` rather than a healthy zero.

To watch the API's reporter against a real DSN, set it and throw something:

```sh
SENTRY_DSN=https://<key>@<host>/<project> RELEASE_VERSION=dev \
  pnpm -C apps/api dev
# then request a route that throws, and read the request id off the response
```

---

## 6. Deliberately not in this task

- **No tracing.** `SENTRY_TRACES_SAMPLE_RATE` defaults to `0`; performance
  tracing is a separate budget and a separate decision.
- **No session replay** on the web. It would record the DOM of a page that
  contains a resident's request history; enabling it needs its own PII review.
- **Alert rules are not code.** Sentry's alert configuration lives in the Sentry
  project. The thresholds above are the recorded decision; applying them is a
  five-minute UI step on the account that owns the projects.
