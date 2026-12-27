# Testing FireLater

## The gate

Backend and frontend are each held to **80% of statements, branches, functions and lines**, measured by
Vitest's V8 provider over every file in `src/`, including files no test imports. CI fails below that.

| Package  | Command (what CI runs)                  | Needs                                 |
| -------- | --------------------------------------- | ------------------------------------- |
| Frontend | `cd frontend && npm run test:coverage`  | nothing                               |
| Backend  | `python3 scripts/test-local.py coverage`| PostgreSQL 15+, Redis, Chrome for PDFs |

The thresholds live in `backend/vitest.config.ts` and `frontend/vitest.config.ts`. A plain
`npm run test:coverage` in `backend/` fails the gate on purpose: without a database the suites that
need one skip themselves, and their coverage is missing.

## Layers

| Layer       | Where                                             | Run with                                      |
| ----------- | ------------------------------------------------- | --------------------------------------------- |
| Unit        | `backend/tests/unit`, `frontend/src/**/__tests__` | `npm test`                                    |
| Integration | `backend/tests/integration` (`*.db.test.ts`)      | `python3 scripts/test-local.py database`      |
| Contract    | `backend/tests/contract`                          | same                                          |
| Security    | `backend/tests/security`, `tests/e2e/*security*`, `tests/e2e/csrf.e2e.ts` | `database` and `http` stages |
| End to end  | `backend/tests/e2e` (`*.e2e.ts` API, `*.browser.ts` UI) | `test-local.py http`, `test-local.py browser` |
| Performance | `backend/tests/perf`                              | `python3 scripts/test-local.py performance`   |

`scripts/test-local.py` creates a throwaway database, starts a private Redis, runs the stage and drops
the database. To run one database file by hand, point `RELEASE_TEST_DATABASE_URL` and
`RELEASE_TEST_REDIS_URL` at disposable servers and run `npx vitest run <file>`.

## Writing a database test

Start a private stack and build data through the product's API:

```ts
vi.unmock('../../src/config/redis.js'); // tests/setup.ts replaces Redis with a stand-in

describe.skipIf(!servicesAvailable)('…', () => {
  beforeAll(async () => {
    stack = await startStack('label');             // tests/helpers/stack.ts
    make = createFactories(stack);                  // tests/helpers/factories.ts
    ({ admin } = await make.tenant('acme'));
  }, 180_000);
  afterAll(() => stack?.close(), 60_000);
});
```

- Each file gets its own PostgreSQL database, and a Redis database numbered after its Vitest worker.
- List a new file in `ISOLATED_SUITES` (`backend/vitest.config.ts`), or put it in a folder already
  listed, so that it runs in parallel.
- Factories call real routes, so they cannot create a record the product would refuse. Insert with SQL
  only for volume or for states the product cannot reach, and say why.
- Assert stored rows, response bodies and refusals. A test that only checks "no error" covers lines
  without protecting anything.
- `tests/helpers/stack.ts` serves the same route table as the server (`src/routes/register.ts`). Register
  new modules there. Headers, CSRF and rate limits live in `src/index.ts`; test those end to end.

## Frontend tests

- Drive the real hooks and API client and replace only the transport (`src/test/page-api.tsx`), then
  assert what the user sees and what request was sent.
- `useApi-requests` and `api-requests` snapshot every request the client sends. Review a snapshot change
  as an API change: the backend contract test reads these files and requires a route for each request.
  Update with `npx vitest run -u`, then run the contract test.

## Performance baselines

`tests/perf/baseline.json` holds the median for each critical operation. A run fails when a median
exceeds `tolerance` × baseline (and `floorMs`). This catches gross regressions only. After an intended
change, re-record with `PERF_RECORD=1 python3 scripts/test-local.py performance` and commit the file.

## Test run time

The backend config has three Vitest projects, run in this order:

| Project    | What it holds                                  | How files run |
| ---------- | ---------------------------------------------- | ------------- |
| `unit`     | everything that needs no database              | in parallel   |
| `database` | older suites that share one database           | one at a time: parallel migrations exhaust a default PostgreSQL lock table |
| `isolated` | suites on `tests/helpers/stack.ts`             | four at a time |

Measured on one Apple silicon laptop, all 239 files with coverage took 268 s one at a time and 124 to
158 s with this layout. Moving a `database` suite onto the helper lets it run in parallel too;
`ticket-notifications.test.ts` is the slowest one left.

## Known defects the tests record

Found while raising coverage and **not fixed here**. Where a test is marked `it.fails`, or a list is
compared exactly, fixing the defect makes it fail: then turn it into an ordinary test.

Frontend and backend disagree:

- No route answers these client requests (`tests/contract`): CAB meeting action items (list, update,
  delete), agenda, decisions list, minutes (read, update, distribute); knowledge-base category create,
  update and delete; issue delete. The CAB meetings page uses several of them.
- Compliance reports page: sends date-only `from`/`to` where datetimes are required, does not unwrap
  `{ report }`, reads `.data` for schedules and runs, and toggles with `PATCH { is_active }` where the
  route is `PUT` with `isActive`.
- Access recertification page reads `.data`; the API answers `{ campaigns }` and `{ items }`.
- Vendor activate/deactivate sends `is_active`; the schema expects `isActive`.
- A wrong password shows "Please sign in to continue." instead of saying the password was wrong.

Backend:

- Only an existing account is told how many sign-in attempts remain, which reveals that it exists
  (`tests/security`).
- Webhook registration accepts a bracketed IPv6 loopback URL. Delivery still refuses it (`tests/security`).
- `POST /integrations/api-keys/validate` returns the stored row including `key_hash`.
- Creating or testing an integration uses columns no migration adds.
- Application health by tier and critical-application endpoints answer 500 (ambiguous `tier`).
- A duplicate role name answers 500 instead of 409.
- Staff can attach a file to a record that does not exist.
- Recertification launch answers 500 (`users.role` and `users.manager_id` do not exist).
- The unauthorized-change and emergency-usage compliance reports are always empty (missing columns, error
  swallowed).
- An application can be linked to the same vendor twice.
- The SCIM schema-by-URN route is unreachable.
- A background alert evaluation can re-cache the old rule list just after a rule is created.

Frontend:

- A `<select>` wrapped in a `<label>` takes all option text as its name in the assistant's page controls.
- Three on-call shift mutations do not refresh a date-filtered shift query.
- `catalogApi.listRequests` accepts `state` and never sends it.
- Errors are swallowed when creating API keys, webhooks, integrations and email configurations.
- The on-call swap dialog keeps the previous swap's state after closing.

## Not covered

- `backend/src/index.ts` (server start-up) is exercised by the end-to-end stages, which run it as a
  separate process, so it counts as uncovered in the Vitest numbers.
- End-to-end runs do not contribute to the coverage percentages.
- Load testing is separate: `python3 scripts/test-local.py capacity`.
