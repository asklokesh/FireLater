# FireLater modernization roadmap and acceptance record

The release target is a locally running, multi-tenant IT service management platform. Acceptance follows an operator, requester, approver or administrator from a browser or authenticated API request to a persisted outcome. The release includes the personal workspace assistant. Production deployment and tenant-owned accounts have separate verification steps.

## Release stories

| Story | User outcome and acceptance criteria | Evidence or outstanding verification |
| --- | --- | --- |
| FL-01 · Local installation | An operator can build and launch both applications, sign in with a generated sample account, restart without losing data, and check PostgreSQL and Redis readiness. | Native compiled release exercised. Release rebuild, sample login, API readiness, and data-preserving restart use the [native launcher](../scripts/local.py). |
| FL-02 · Workspace design | An operator can use the redesigned shell, search, keyboard navigation, real overview metrics and assigned work queue on desktop and mobile. The sample tenant shows real records. | Browser sign-in, dashboard and navigation checks, including a 390 px viewport. [Appearance and breadcrumb checks](../backend/tests/e2e/workspace-design.browser.ts), [saved layout and data-source checks](../backend/tests/e2e/workspace.browser.ts), and [owner/tenant isolation checks](../backend/tests/integration/dashboard-views.db.test.ts) cover the personalized workspace. |
| FL-03 · Tenant identity | A user can register a workspace, sign in, refresh and end a session. Joining an existing tenant requires authorization. Concurrent refresh attempts cannot reuse the same token. | Fresh database acceptance test, auth API and UI suites. |
| FL-04 · Service operations | A service desk operator can create and edit issues, assign work, attach and retrieve files, link assets, track problems and review changes. A request or change appears in the assigned operator’s queue. | Issue, problem, change and asset suites. Live multipart upload, quota check and assigned work smoke. |
| FL-05 · Requests and approvals | A requester can order an item. An eligible approver can view an assigned approval, decide or delegate it using the correct record, see failures and handle concurrent decisions safely. | Ordering and decisions pass real [HTTP workflows](../backend/tests/e2e/critical-flows.e2e.ts), the mobile/browser assignment journey, and [concurrent decision and delegation checks](../backend/tests/integration/request-approval-race.test.ts). |
| FL-06 · Knowledge | An author can draft, submit, publish, revise, link, archive and restore an article. Linked record titles and publication rights respect the reader’s permissions. | A [multi-role HTTP journey](../backend/tests/e2e/knowledge-access.e2e.ts) verifies published, internal, restricted, review and draft visibility in lists, detail, history, feedback, search, autocomplete and record links. Authors and designated reviewers retain access to their assigned articles. |
| FL-07 · Application and cloud operations | Operators can edit service metadata and health, configure cloud accounts, and inspect resources and costs. Provider credentials stay scoped and encrypted. | Application/cloud routes, provider adapter tests and browser forms. The registry filters before pagination and shows the live distribution of fleet health. Live customer cloud billing requires a connected account. |
| FL-08 · On-call and service levels | An on-call engineer can manage schedules, acknowledge escalation and track SLA deadlines with pauses, calendars and holidays. Jobs survive process restarts. | Five [rotation tests](../backend/tests/integration/oncall-recurrence.db.test.ts), [paging worker checks](../backend/tests/integration/oncall-alerts.test.ts) and [business-hour SLA tests](../backend/tests/integration/sla-business-hours.test.ts) use real PostgreSQL and Redis. Booked coverage and overrides precede generated shifts. External delivery uses configured destinations. |
| FL-09 · Reports and delivery | An analyst can preview, execute, export and schedule reports against workspace data. Reprocessing a schedule occurrence produces one workspace result. | Eight built-in templates, preview and export UI. Real [HTTP and database journeys](../backend/tests/e2e/release-records.e2e.ts) verify CSV, XLSX and PDF downloads, concurrent dispatch and one delivered execution. |
| FL-10 · Personal AI connections | A signed-in user can connect a model from OpenAI, Anthropic or OpenRouter, change the model and remove the key. The API never returns the saved secret. | The [three-provider lifecycle](../backend/tests/integration/assistant-lifecycle.db.test.ts) uses the installed SDKs, a controlled provider response, real encrypted PostgreSQL settings, a Redis proposal, native incident creation and actor-attributed audit records. Browser settings and disconnect checks pass. Live model inference requires a provider key. |
| FL-11 · Assistant action coverage | An operator can reach the assistant throughout signed-in screens, discover permitted operations, read records, navigate and review mutations. An expired, canceled, replayed or unauthorized proposal cannot change data. Sensitive entry and file selection use protected controls. | The [live action inventory and SDK protocols](ASSISTANT-COVERAGE.md) cover all registered versioned routes. A [browser round trip](../backend/tests/e2e/assistant-private.browser.ts) verifies an actual private upload and byte-identical download with zero model requests. |
| FL-12 · Administration and audit | An administrator can manage users, groups, roles, policies, integrations and audit records. Restricted users and users in other tenants cannot perform protected mutations. | Admin browser routes, request authorization tests and real PostgreSQL audit-chain verification. |
| FL-13 · Imports | An administrator can upload supported source data, preview a mapping, execute it and see the resulting records. Another tenant cannot read, execute or modify the job. | ServiceNow XML/JSON, Jira JSON/CSV, BMC Remedy CSV and generic CSV are supported. The [import contract](IMPORT.md), [database tests](../backend/tests/integration/workspace-import.db.test.ts) and [browser upload](../backend/tests/e2e/workspace.browser.ts) cover the supported sources, execution and tenant isolation. |
| FL-14 · Enterprise sign-in | An administrator can configure an identity provider. Its users can sign in through the browser, with session and tenant checks applied at callback. | Real [signed SAML and OIDC fixtures](../backend/tests/integration/sso-lifecycle.db.test.ts) validate protocol and replay behavior. A [Chrome journey](../backend/tests/e2e/enterprise-login.browser.ts) configures OIDC, signs in a new requester, checks the session cookie, disables sign-in and removes the issuer. Customer IdP enrollment is open. |
| FL-15 · Integrations | A workspace can configure inbound email, webhooks and notification channels, authenticate incoming requests, and surface delivery failures. Keys stay server-side. | A [transactional webhook test](../backend/tests/integration/webhook-delivery.db.test.ts) verifies filtering, rollback, key encryption, concurrent leasing, retry, signature and stable delivery ID. [HTTP tests](../backend/tests/e2e/webhook-notifications.e2e.ts) exercise configuration and failure reporting. Live mail, messaging and cloud deliveries require authorized destinations. |
| FL-16 · Release quality | Maintainers can reproduce unit, contract, browser and real-database tests, lint and production builds. Regressions found in release checks must be fixed or listed with impact. | The [release runner](../scripts/test-local.py) provisions fresh infrastructure, checks the database, real HTTP and Chrome, and rehearses PostgreSQL backup/restore. The run record below identifies the exact gates. |
| FL-17 · Deployment | Developers can run the native release on loopback. A container deployment builds the same sources, applies migrations and provisions object storage. | Native and container builds ran on loopback. The compiled containers applied migrations, authenticated the operator, and persisted attachments in SeaweedFS S3. Signed and API downloads matched the original binary bytes. [Docker verification](../scripts/test-docker-storage.mjs) |

## Acceptance status

| State | Release stories | Meaning |
| --- | --- | --- |
| Local acceptance | FL-01 through FL-17 | The native and Docker deployments run independently. Evidence includes compiled browser, database, recovery and S3 checks. |
| Extended local acceptance | FL-18 through FL-23 | Both mobile builds, simulated providers, Entra, archive migration and failover were exercised. Workflow packaging was verified locally. Publishing on GitHub requires a workflow run in the destination repository. |
| Local regression acceptance | FL-24 through FL-29 | Record formatting, concurrent edits, state transitions, queues, workflow execution and packaged deployment have dedicated regression suites. |

## Extended release stories

| Story | Acceptance criteria |
| --- | --- |
| FL-18 · Native mobile | Sign in, browse assigned work, open a record, take an action and reach the assistant on iOS and Android. Build a generic APK, iPhone package and Simulator app. |
| FL-19 · Entra provisioning | An administrator can connect a directory, preview and reconcile users and groups, and disable access. A mock identity provider exercises provisioning and tenant isolation. |
| FL-20 · Legacy record archives | Preview and import incidents, requests, changes, historical events and attachment bytes. Preserve authors, times, source identities and visibility across retries. |
| FL-21 · Provider simulations | Verify three AI protocols, signed corporate sign-in, cloud inventory and costs, and message receipts using synthetic credentials. |
| FL-22 · Resilience rehearsal | Measure concurrent authenticated requests, remove an application replica, promote replicated data services and retrieve acknowledged data after failover. Record workload, timings and limits. |
| FL-23 · Release artifacts | GitHub Actions runs release checks, builds web and API images and attaches the Android and iOS artifacts with SHA-256 checksums. |

## Record and release regression stories

| Story | Acceptance criteria | Repeatable verification |
| --- | --- | --- |
| FL-24 · Formatted records and note audiences | Existing and new comments show paragraphs, emphasis, line breaks and literal code. Read-only accounts receive public comments. Staff can post and retrieve internal notes. Problem worklogs retain time and text after a reload. | [Chrome record journeys](../backend/tests/e2e/record-activity.browser.ts), [note audience API tests](../backend/tests/e2e/comment-audience.e2e.ts), [problem worklog journey](../backend/tests/e2e/problem-worklog.browser.ts) |
| FL-25 · Concurrent edits | An issue can be saved after a comment arrives. Unrelated field edits survive. Competing edits preserve the draft and let the user resolve the conflict. Application metadata edits preserve unrelated keys. | [Issue, change and application browser journeys](../backend/tests/e2e/record-activity.browser.ts), [problem and knowledge API tests](../backend/tests/e2e/editor-conflicts.e2e.ts), [concurrent database writes](../backend/tests/integration/record-concurrency.db.test.ts) |
| FL-26 · Operational state and history | Each supported issue and problem state pair, change action and request fulfillment action produces the expected outcome from every starting state in the test matrix. Rejected decisions preserve the record and its history. Two distinct CAB approvals permit scheduling. Concurrent rollback attempts produce one terminal decision. | [205 state and action combinations](../backend/tests/e2e/lifecycle-matrix.e2e.ts), [CAB, date and rollback API checks](../backend/tests/e2e/change-lifecycle.e2e.ts) |
| FL-27 · Queues and record lookup | Search, assignment, application and calendar filters apply before pagination. Totals and links reflect the same filtered records. | [Queue and calendar API checks](../backend/tests/e2e/queue-filters.e2e.ts) |
| FL-28 · Workflow execution | A configured rule reacts to its record event and records its result. Retrying an event preserves successful effects. Failure leaves no partially applied rule. | [Workflow guide](WORKFLOW-AUTOMATION.md), [database and worker suite](../backend/tests/integration/workflow-events.db.test.ts), [admin configuration in Chrome](../backend/tests/e2e/workflow-editor.browser.ts) |
| FL-29 · Published images | The packaged web application and API work through the configured public origin. A new deployment migrates its database, and replacing the API container preserves uploaded files. | [Published Compose smoke test](../scripts/test-published-compose.py), [CI workflow](../.github/workflows/ci.yml) |

## Milestones

1. **Workspace and data foundation.** FL-01 through FL-04 cover local startup, design, account isolation and service records.
2. **Service delivery.** FL-05 through FL-09 cover decisions, knowledge, applications, scheduling and reporting.
3. **Enterprise access and assistant.** FL-10 through FL-15 cover AI, permissions, onboarding and integrations.
4. **Release verification.** FL-16 and FL-17 cover repeatable checks and the running release.

5. **Native and extended integrations.** FL-18 through FL-21 deliver the native clients, directory provisioning, migration archives and simulated provider validation.
6. **Operational acceptance and distribution.** FL-22 and FL-23 exercise capacity and recovery and build the downloadable release artifacts.

## Release verification

On December 11, the individual gates passed **9,599 automated checks**.

| Gate | Passed |
| --- | ---: |
| Backend tests in the standard run | 6,521 |
| Frontend tests | 2,869 |
| Real PostgreSQL and Redis acceptance checks | 124 |
| HTTP journeys against the compiled API | 56 |
| Chrome journeys against the compiled web application | 25 |
| Recovery drill retry and write-verification tests | 4 |

The 124 tests that need a real database were skipped by the default backend command and then run on disposable infrastructure. Each check appears once in the total. The Chrome site-wide sweep visits 45 static signed-in pages. Additional journeys create records and follow their detail links.

The isolated native test runner used Node.js 26.5.0. The running Docker release uses Node.js 24.24.0, Next.js 16.5.1, Fastify 5.12.9, PostgreSQL 16.16 and Redis 7.4.12. The native launcher keeps the demo workspace and credentials across rebuilds. Chrome verified sign-in, queue filtering, detail navigation and a 390 px viewport using the compiled application.

| Check | What the check exercises |
| --- | --- |
| Backend and frontend unit and integration suites | Run `npm test` in each application. The backend's database-dependent suites are counted in the isolated database gate. |
| Database and workers | [Test runner](../scripts/test-local.py) migrates a new database, starts an independent Redis instance, and runs the database suite serially. This covers concurrent writes, tenant isolation, identity, alerting, approvals, report views, CAB invitations, the personal assistant, imports and webhooks. |
| Native HTTP and full Chrome journeys | `python3 scripts/test-local.py all --compiled` builds both production bundles against the isolated database. Browser checks include all 45 static signed-in pages, linked record journeys, private uploads and downloads, SSO, dashboard data sources, imports, invitations, themes and mobile layouts. |
| Recovery and local read sample | A real dump restored into an empty database reproduced the tenant, assigned user, incident and migration count. A short run of 160 authenticated reads at concurrency 16 returned 160 successes across four endpoints. The extended capacity run and replica-loss drill are recorded below. [Recovery exercise](../scripts/verify_recovery.py) |
| Packaging and dependency checks | Both lints, both TypeScript checks and both production builds run locally. Each package's `npm audit` reported zero known vulnerabilities on December 11. The Docker release applied migrations 001 through 056 and passed sign-in and authenticated object-store checks. Independent readers recovered all 54 records from container-generated CSV, XLSX and three-page PDF exports, including accented and Japanese text. |
| Deployed assistant inventory | The running server exposed 566 operations for the sample administrator and 62 destination templates. Its deployment-level queue controls require separately designated operator access. [Route modes and verification](ASSISTANT-COVERAGE.md) |

### Extended verification

- Both native clients signed in, opened an assigned incident, posted a comment, opened the assistant and restored a session after relaunch. The test APK was installed on Android Emulator. The Simulator package was installed on iOS Simulator, and the unsigned IPA contained a native arm64 iPhone executable. [Mobile builds and tests](../mobile/README.md)
- The Entra fixture reconciled Graph records and tested SCIM users, groups, membership, deactivation and session revocation. The browser exercised administrator credential issuance and revocation. [Directory provisioning](ENTRA-DIRECTORY.md)
- All four import sources were exercised on Docker. The fixture preserved seven source events and four original binary attachments. Each binary matched its checksum through the authorized API and a signed object-store URL. Browser tests covered preview, result navigation and record detail. [Supported sources and archive contract](IMPORT.md)
- The three model SDK paths completed a read and a confirmed write against simulated HTTP providers. Corporate sign-in used signed tokens and assertions. AWS, Azure and Google inventory and billing were reconciled with repeat runs. A loopback destination received email, Slack, Teams and signed webhook messages. [Provider rehearsal commands](RELEASE-LAB.md)
- One 60-second local load test opened **10,000 client connections** for 10,000 provisioned identities and served **60,000 authenticated requests at 1,000 requests/second**. All 57,000 reads and 3,000 writes succeeded. Latency from scheduled arrival was 2.4 ms at p50, 9.7 ms at p95 and 21.8 ms at p99. The test seeded 10,000 incidents, used one tenant and capped in-flight requests at 256. [Load generator](../backend/scripts/capacity-sample.mjs)
- HAProxy continued to serve requests after an API replica stopped. The rehearsal fenced the PostgreSQL primary, promoted its streaming standby, observed Redis Sentinel elect its replica, restored an attachment to a second store and recovered the original credentials and session. The complete rehearsal on the final Docker image took 51.8 seconds including setup, verification and teardown. PostgreSQL promotion and a subsequent confirmed write took 6.2 seconds. Redis election and marker verification took 9.6 seconds. Each of the five write probes produced exactly one persisted issue and the API could read it back. The failure domains were simulated on one Docker host. [Rehearsal and recovery steps](../scripts/lab/resilience/README.md)
- The reusable mobile workflow produces the test-signed APK, unsigned IPA and ad hoc signed Simulator ZIP. The release workflow runs the platform and native checks, builds the web and API images and attaches the files with checksums. The local release was packaged and the workflow files passed static validation. [GitHub release workflow](../.github/workflows/release.yml)

The packaged release repeated six API journeys on port 3001 and six Chrome journeys on port 3000. A separate HTTPS deployment tested login, secure session refresh, CSRF, a WebSocket connection and a persisted issue on a second hostname. Replacing its backend container preserved the test attachment. A read-only Chrome verification also opened the existing Northstar issue ISS-00062 and checked that its stored HTML paragraph displayed as a paragraph. [Packaged deployment test](../scripts/test-published-compose.py)

## Product story traceability

The original [product requirements](../specs/PRD.md) also describe operating targets and a longer-term product strategy. Each group below links the numbered user stories to the local release and the relevant evidence. An individual message delivery to a customer-owned destination requires a live destination receipt.

| Original stories | Local release and evidence |
| --- | --- |
| US-ISS-001 to 007. Create, transition, assign, comment, escalate, find assigned issues and search | FL-02, FL-04 and FL-08. The [issue and change workflows](../backend/tests/e2e/critical-flows.e2e.ts), [attachment and assignment journey](../backend/tests/e2e/release-records.e2e.ts), [paging suite](../backend/tests/integration/oncall-alerts.test.ts) and [search tests](../backend/tests/unit/services/search.test.ts) cover persistence, workflows and discovery. The issue detail can escalate manually. The server records the actor, reuses an active alert and recognizes retries after resolution. |
| US-CHG-001 to 005. Submit, review, CAB meeting, implement and calendar | FL-04 and FL-05. [Assignment and implementation](../backend/tests/e2e/change-assignment.e2e.ts) exercise separate organizations. CAB and calendar have dedicated screen suites and browser navigation checks. CAB attendees receive a durable workspace invitation with a recipient-scoped meeting link. [Round-trip RSVP in Chrome](../backend/tests/e2e/cab-invitations.browser.ts) and [database delivery tests](../backend/tests/integration/cab-invitations.db.test.ts) cover preferences, retry and withdrawal. External invitation delivery requires a configured channel. |
| US-REQ-001 to 005. Browse, submit, track, approve and fulfill | FL-04 and FL-05. [Catalog workflows](../backend/tests/e2e/critical-flows.e2e.ts), [concurrent approvals](../backend/tests/integration/request-approval-race.test.ts) and the [requester screen](../frontend/src/app/(dashboard)/requests) cover ordering, state and decisions. |
| US-ONC-001 to 004. View schedule, swap, override and escalate | FL-08. Real [rotation and override](../backend/tests/integration/oncall-recurrence.db.test.ts) and [alert-worker](../backend/tests/integration/oncall-alerts.test.ts) tests cover the same coverage calculation used by the calendar and escalation. [Swap tests](../backend/tests/unit/services/shiftSwaps.test.ts) cover offers and decisions. |
| US-RPT-001 to 004. View, generate, schedule and save dashboards | FL-02 and FL-09. [Browser journeys](../backend/tests/e2e/workspace.browser.ts) exercise real metrics, ordered panels, per-view data sources, visibility and persisted layouts. The [real report journey](../backend/tests/e2e/release-records.e2e.ts) checks export formats, workspace delivery and retry behavior. |

## Production and publishing evidence

The original validation stories now have local evidence. Actual provider enrollment, production sizing, distribution signing and contractual service levels have separate operational acceptance.

| Story | Local result | External evidence |
| --- | --- | --- |
| VAL-01 · AI providers | All three installed SDKs read a real assigned record and required confirmation to write through their simulated endpoints. | Paid inference and production model behavior require an authorized provider account. |
| VAL-02 · Corporate identity and cloud | Signed SAML and OIDC, SCIM and Graph lifecycle checks, and cloud inventory and billing fixtures passed. | Customer enrollment, Conditional Access policy and reconciliation with a customer invoice depend on the tenant. |
| VAL-03 · Delivery | The local receiver acknowledged SendGrid, Slack, Teams and a signed webhook. Retry and rejection paths were exercised. | Receipt by an actual external account depends on the configured destination. |
| VAL-04 · Containers | The web/API images, migrations, object store, sample login and signed file round trip passed on Docker Desktop. | Deployment in a customer cluster has its own configuration and acceptance. |
| VAL-05 · Capacity and failover | Local load and injected failures are recorded above. | Multi-zone availability, a full-size production data set and month-long uptime require representative deployment infrastructure and observation. |
| FUT-01 · Migration and directory | The archive importer preserves source changes, history and original files. SCIM and reviewed Graph reconciliation support directory provisioning. | Customers validate their own export mappings and directory assignments. |
| FUT-02 · Mobile and business milestones | Native Android and iOS clients and generic release packages passed local acceptance. | App Store distribution signing, hosted publication, compliance certification and adoption are external milestones. |
