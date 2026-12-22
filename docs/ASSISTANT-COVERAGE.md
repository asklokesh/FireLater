# Workspace assistant coverage

The December 11, 2026 registration check found **574 distinct versioned HTTP operations** across 44 API areas. A workspace administrator can discover 566 of them. The remaining eight manage the deployment’s shared job queues and require a separately configured deployment operator. These counts include the assistant’s own API, authentication protocols and compatibility routes. Infrastructure health probes, documentation, CSRF helpers, transport preflights and automatic HEAD handlers fall outside the versioned operation count.

Of the 566 workspace-administrator operations, **227 read directly, 231 require a confirmed write, and 60 open a private browser form**. Six of the 231 writes also offer private forms for sensitive inputs, for a total of 66 private forms. Thirteen operations lead to native directory administration, calendar or file workflows, 29 serve authentication, assistant, telemetry and transport protocols, and six preserve older compliance-report URLs. The response from `GET /v1/assistant/coverage` supplies every method, path template and mode for the caller’s role.

## User stories and acceptance

| Story | Acceptance condition | Verification |
| --- | --- | --- |
| FL-10 · Personal model connection | A user chooses OpenAI, Anthropic Claude or OpenRouter, sets the model, rotates a key, switches provider and disconnects. Settings expose connection status and model. | Live PostgreSQL verification checked independently encrypted provider entries. The actual SDK adapters and their configured origins were exercised with a substituted local test transport. |
| FL-11 · Read workspace records | A question such as “Which incidents are assigned to me?” can discover the My Work API, read it as the signed-in user and return workspace results. | Route tests check actor forwarding, native authorization and removal of credential fields. A live workspace check covered My Work discovery. |
| FL-11 · Perform a change | A user asks to create an incident, reviews the API method, exact target, query and body, then confirms or cancels. A second confirmation cannot repeat the write. | The [PostgreSQL and Redis lifecycle tests](../backend/tests/integration/assistant-lifecycle.db.test.ts) exercise all three SDKs with local provider responses. For each provider, the tests use registered workspace accounts, check encrypted private settings, block another user’s confirmation, persist one incident through its native handler, verify audit attribution and reject replay. |
| FL-11 · Handle private input and files | A user can ask for an import, upload, download, integration connection, password change or another private action. Chat opens an empty form. The browser sends values and files directly to the native API after user review. | The private action catalog exposes only registered descriptors and effective input schemas. Tests reject a model-supplied form payload, unavailable native operations and a dynamic parameter that selects a different static route. |
| FL-11 · Navigate and operate a screen | The assistant links to a known page or record, including create and edit forms, CAB meetings, recipient-specific invitations, approvals, reporting schedules, identity providers, directory provisioning and data import. | A regression test compares the destination registry to every signed-in App Router page. Local navigation validates destinations. Reviewed local control commands apply to visible eligible controls on non-admin screens and do not send DOM content or field values to a model. |
| FL-11 · Respect the user’s identity | Discovery respects declared permission and role guards. A tenant administrator cannot inspect another tenant’s job, submit someone else’s proposal or access deployment-wide queue controls. | Route tests cover denied discovery, current role checks on execution, tenant/user ownership, scoped job lookup and retry, and operator identity allowlisting. |

## Registered operation inventory

An operation has one primary mode. The counts below were generated from registered Fastify routes with a workspace administrator identity. The 13 native handoffs cover eight Entra directory administration operations, a calendar subscription feed and signed file-transfer exchanges. The private calendar and direct file upload/download forms support their interactive equivalents. A private preset, where present, carries the canonical operation identifier. The model receives neither form values nor private response data from that mechanism.

| API area | Read | Confirm | Private | Handoff | Protocol | Alias |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| applications | 4 | 6 | 0 | 0 | 0 | 0 |
| assets | 6 | 8 | 0 | 0 | 0 | 0 |
| assistant | 0 | 0 | 0 | 0 | 9 | 0 |
| attachments | 3 | 1 | 2 | 4 | 0 | 0 |
| audit | 15 | 6 | 3 | 0 | 0 | 0 |
| auth | 2 | 0 | 1 | 0 | 8 | 0 |
| bulk | 1 | 4 | 0 | 0 | 0 | 0 |
| catalog | 4 | 6 | 0 | 0 | 0 | 0 |
| changes | 18 | 39 | 1 | 0 | 0 | 0 |
| client-errors | 0 | 0 | 0 | 0 | 1 | 0 |
| cloud | 9 | 6 | 3 | 0 | 0 | 0 |
| compliance-reports | 3 | 1 | 2 | 0 | 0 | 6 |
| dashboard | 14 | 0 | 0 | 0 | 0 | 0 |
| data-security | 2 | 2 | 1 | 0 | 0 | 0 |
| directory | 0 | 0 | 0 | 8 | 0 | 0 |
| email | 2 | 1 | 5 | 0 | 3 | 0 |
| emergency-changes | 3 | 2 | 0 | 0 | 0 | 0 |
| groups | 3 | 5 | 0 | 0 | 0 | 0 |
| health | 6 | 2 | 0 | 0 | 0 | 0 |
| integrations | 3 | 1 | 18 | 0 | 0 | 0 |
| issues | 7 | 12 | 1 | 0 | 0 | 0 |
| jobs | 1 | 0 | 1 | 0 | 0 | 0 |
| kb | 8 | 9 | 0 | 0 | 0 | 0 |
| maker-checker | 3 | 4 | 0 | 0 | 0 | 0 |
| migration | 2 | 2 | 1 | 0 | 0 | 0 |
| my-work | 1 | 0 | 0 | 0 | 0 | 0 |
| notifications | 5 | 4 | 3 | 0 | 0 | 0 |
| oncall | 16 | 25 | 3 | 1 | 0 | 0 |
| pam | 5 | 5 | 0 | 0 | 0 | 0 |
| problems | 6 | 10 | 0 | 0 | 0 | 0 |
| recertification | 5 | 4 | 0 | 0 | 0 | 0 |
| regulatory-sla | 4 | 4 | 0 | 0 | 0 | 0 |
| reports | 24 | 14 | 4 | 0 | 0 | 0 |
| requests | 9 | 10 | 1 | 0 | 0 | 0 |
| roles | 3 | 3 | 0 | 0 | 0 | 0 |
| search | 7 | 7 | 0 | 0 | 0 | 0 |
| settings | 1 | 1 | 0 | 0 | 0 | 0 |
| sla | 7 | 12 | 0 | 0 | 0 | 0 |
| sod | 1 | 4 | 0 | 0 | 0 | 0 |
| sso | 0 | 0 | 4 | 0 | 7 | 0 |
| users | 3 | 3 | 1 | 0 | 0 | 0 |
| vendor-risk | 6 | 7 | 1 | 0 | 0 | 0 |
| workflows | 5 | 1 | 4 | 0 | 0 | 0 |
| ws | 0 | 0 | 0 | 0 | 1 | 0 |
| **Workspace administrator** | 227 | 231 | 60 | 13 | 29 | 6 |

The eight deployment-only operations are queue summary, scheduler summary, queue detail, triggering a scheduled task, pausing a queue, resuming a queue, removing failed jobs and retrying a queue’s failed jobs. Deployment owners can configure `DEPLOYMENT_OPERATORS` with comma-separated `tenant-UUID:user-UUID` pairs. The default list is empty. These identities must also pass the underlying admin permission check. Deployment-wide actions remain outside the model and private form catalog. Tenant administrators can inspect and retry an individual job carrying their tenant slug. An authorized report owner can enqueue a due schedule belonging to that workspace.

Directory configuration, connection checks, token rotation, previews and apply actions open **Administration → Directory provisioning** for administrators. The model cannot submit these forms or receive credentials, SCIM bearers or reconciliation results. Directory clients use a separate machine bearer at `/scim/v2/{tenant}`. Its 16 user, group and service discovery operations sit outside the signed-in workspace `/v1` catalog.

Workspace import supports issues, service requests and changes. Archive uploads open a private file picker. Job reads and confirmed executions expose operational totals in chat. File bytes, source event bodies, results links and original metadata stay in the private workflows. The three record-specific imported-history endpoints open private browser views and apply the reader's permissions. The evidence components also opt out of the assistant's local page-control discovery. [Workspace import guide](IMPORT.md)

## Discovering actions

The server records routes as Fastify registers them. It combines their registered authorization declarations with the current user’s workspace permissions and reads effective request schemas from the validation middleware. `GET /v1/assistant/operations` searches direct operations, with 32 entries per page, `offset` and `nextOffset`. Use the exact `operation` parameter for the input schema. For bulk operations, select an allowed `entity` to retrieve that entity’s exact payload shape. Native handlers continue to enforce ownership, record-level policies and permitted state transitions when called.

`GET /v1/assistant/private-operations` lists eligible browser actions. An exact `operation` returns its canonical method and template, input schemas, request encoding and response type. The browser’s `X-FireLater-Private-Action` header must match the method and template Fastify actually selected. Final submission and receipt of output stay within the browser workflow. The assistant API accepts a private-form opening request containing only the operation name. It provides no model tool for submitting a private form.

For an authorized local test session with its access token in `FIRELATER_ACCESS_TOKEN`, this command prints the caller’s actual coverage counts without printing the token.

```sh
node --input-type=module - <<'JS'
const response = await fetch('http://127.0.0.1:3001/v1/assistant/coverage', {
  headers: { authorization: 'Bearer ' + process.env.FIRELATER_ACCESS_TOKEN },
});
if (!response.ok) throw new Error('Coverage request returned ' + response.status);
const { routes, destinations } = await response.json();
console.table(routes.reduce((counts, row) => {
  counts[row.mode] = (counts[row.mode] ?? 0) + 1;
  return counts;
}, {}));
console.log(routes.length, 'operations', new Set(Object.values(destinations)).size, 'destination templates');
JS
```

The current route tree contains 61 signed-in page files and 62 distinct destination templates. Report scheduling accepts both a new-schedule URL and an existing-schedule URL from one Next.js page file. Several API areas share a destination, which accounts for the 68 navigation keys. Administrative page links follow the UI’s administrator-role boundary. Custom roles retain direct API actions granted by their permissions. File pickers, protected fields, identity-provider redirects and calendar clients retain their native interaction. Signed-out authentication pages operate before a personal assistant session exists.

## Verification commands

From the repository root, run `python3 scripts/test-local.py database` to exercise the registered accounts, credential persistence, confirmation and audit records against a fresh database and private Redis.

```sh
cd backend
npx vitest run tests/unit/routes/assistant.test.ts tests/unit/services/assistant-providers.test.ts tests/unit/services/assistant-navigation.test.ts tests/unit/routes/job-isolation.test.ts
npm run build
cd ../frontend
npx vitest run src/components/assistant
```

On the local Docker stack, `node scripts/test-docker-storage.mjs --migration --coverage` uses a disposable administrator, reports the live coverage breakdown, exercises packaged fixtures for the four supported sources, verifies the authenticated and signed file bytes against the originals and cleans up the test workspace and its objects. It prints aggregate inventory counts and file checksums. It uses `http://127.0.0.1:3001` by default. Set `API_BASE_URL=http://127.0.0.1:3101` for a side-by-side installation on port 3101. The packaging helper uses the Python 3 standard library.

The provider tests construct the installed OpenAI and Anthropic SDK clients, with OpenRouter using its OpenAI-compatible endpoint. A substituted fetch transport returns provider-specific protocol messages and captures tool round-trips. The tests make no external requests. Live generation, account billing and availability of a particular model still require a valid key authorized by its owner. Record text can contain personal or confidential information and authorized direct reads become model context. The privacy boundary for a private form applies to its separate browser flow. Users should enter credentials and protected values in those forms.
