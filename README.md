# FireLater

FireLater is a multi-tenant service operations platform for incidents, service requests, changes, on-call response, and application health.

The [modernization roadmap and acceptance record](docs/MODERNIZATION-ROADMAP.md) tracks the current release and its verification.

## Workspaces

- **Operations overview** shows health, workload, issue volume, recent activity, and the change calendar. Use **New view** to choose and reorder panels, select issue or change volume and activity sources, set a default period, and share the saved view with your workspace.
- **My work** brings together the signed-in operator’s issues, requests, and planned changes. Open a record to act on it.
- **Workspace assistant** is available throughout the signed-in app. Open **Ask FireLater** and use its connection settings to select OpenAI, Anthropic, or OpenRouter, enter your API key, and choose a tool-capable model. Each user manages their own connections. Chat reads use that person’s workspace permissions. API mutations show an action preview and require confirmation.
- **Service operations** includes the application registry, service catalog, incident and problem management, schedules, knowledge articles, reporting, integration management, and administrative controls.

## Run locally

Install Node.js 24 LTS (minimum 22.12), npm, Python 3.9+, PostgreSQL 15+, and Redis. The launcher locates PostgreSQL on PATH or via Homebrew. Set `PG_BIN` to the PostgreSQL binary directory for another installation.

```sh
./start-dev.sh
```

Open [the local workspace](http://localhost:3000). The launcher creates a sample organization named `northstar` with recent operational data. Its administrator is `operator@northstar.example`. The generated password is in [the local login file](.firelater/workspace-login.txt). To start with empty data, choose **Sign up** and register another organization.

For a release build, run `./start-dev.sh --production-build`. The API and Next.js application run on loopback ports 3001 and 3000. Dedicated PostgreSQL and Redis instances use ports 55432 and 56379. Services, logs, and secrets are managed under `.firelater/`. Stop them with `./stop-dev.sh`. Preserve this directory across restarts to retain local data and decrypt saved provider credentials.

[API documentation](http://localhost:3001/docs) includes the installed routes. [Readiness](http://localhost:3001/ready) checks both PostgreSQL and Redis. The native local stack stores uploaded attachments in `backend/uploads/`.

## Native mobile apps

The [Android and iOS clients](mobile/README.md) support workspace sign-in, assigned work, record comments, and the assistant. GitHub Actions tests the clients and packages the test-signed APK, unsigned iPhone IPA and Simulator app with each release.

## Assistant connections

The API encrypts provider keys with the server’s `ENCRYPTION_KEY`. Keys are scoped by tenant and user. Set a persistent, secret 32-byte encryption key before using your own deployment. To remove a key, disconnect the provider in assistant settings. Costs and data handling follow the account and model selected by the user.

Submitting a chat sends the conversation and relevant workspace tool results to the selected provider. The assistant can navigate supported screens and use permitted record operations. Choose **Private actions** inside chat to submit credentials, upload files or download results directly from the workspace. The model receives the operation name. The private form sends its values to the native API. Identity-provider redirects and external calendar clients use their normal browser workflows. [Action inventory and role boundaries](docs/ASSISTANT-COVERAGE.md) Model access requires a valid provider key. Local navigation and form commands work without one.

## Enterprise access and integrations

Use **Administration → Enterprise sign-in** to configure OpenID Connect or SAML. Register the callback and, for SAML, the entity ID displayed on the provider card with your identity provider. Each new identity can be provisioned as a requester when the administrator enables account creation. Use HTTPS for the browser and API in a hosted deployment. For an approved private-network identity provider, the deployment operator can set its exact origin in `SSO_TRUSTED_IDP_ORIGINS`.

Use **Administration → Directory provisioning** for SCIM push provisioning and Microsoft Graph preview and reconciliation. [Entra directory setup](docs/ENTRA-DIRECTORY.md)

For imported service records, choose **Administration → Import records** to preview, map and execute an import. Offline archives can include source changes, history and binary attachments. [Supported exports and record validation](docs/IMPORT.md)

Outgoing webhooks create a durable delivery in the same PostgreSQL transaction as the underlying record change. Failed connections, rate limits and retryable server errors use the configured retry settings. Receivers can deduplicate on `X-Webhook-Delivery` and verify the hex HMAC-SHA256 in `X-Webhook-Signature` against the timestamp, a dot, and the raw body. Webhook signing secrets and custom header values use the deployment encryption key.

## SLA Timers

Response and resolution targets can count business hours only (per-tenant calendars with holidays and time zones), pause while an issue is in chosen statuses, and warn before a breach. A policy without a calendar runs 24x7. See [docs/SLA.md](docs/SLA.md).

## Database Performance

Every database statement is timed; slow ones are logged, counted for Prometheus and explained, and **Administration → Query performance** lists them with index recommendations. See [docs/DATABASE_PERFORMANCE.md](docs/DATABASE_PERFORMANCE.md).

## On-Call Alerting and Escalation

A critical or high priority issue pages the on-call engineers, and keeps escalating until someone acknowledges it.

**Setup**
1. Create a schedule with shifts and link it to the application (`POST /v1/oncall/schedules/:id/applications`).
2. Create an escalation policy with `isDefault: true` and add its steps. Each step targets a schedule, user or group, waits `delayMinutes` for an answer, and sends on `notificationChannels`: `email` (the default), `slack`, `teams`. SMS and phone are not delivered; a step that lists only those uses email.
3. Configure delivery: `SENDGRID_API_KEY` and `EMAIL_FROM` for email. Slack and Teams use `config.webhookUrl` of the tenant's notification channel of that type, or `SLACK_DEFAULT_WEBHOOK_URL` / `TEAMS_DEFAULT_WEBHOOK_URL`.

**What happens**
- An alert is raised when an issue is created as critical or high, or its priority changes to one of those, and its application has a linked, active schedule and there is a default policy. An issue has at most one open (triggered or acknowledged) alert.
- Step 1 is paged at once. A schedule target is whoever is on call when the step fires, with active overrides applied.
- If nobody acknowledges within the step's delay, the next step is paged. After the last step's delay plus `repeat_delay_minutes` the policy starts again, `repeat_count` more times. Then the alert becomes `exhausted` and the application owner (or owning group) is emailed.
- Acknowledging stops all further paging. Resolving or closing the issue resolves the alert.
- Pending escalations are BullMQ jobs in Redis, so they survive restarts and run once across replicas. A sweep every 30 seconds re-queues lost jobs. Run Redis with persistence in production.

**API**

| Method | Path | Access |
| --- | --- | --- |
| GET | `/v1/oncall/alerts?status=&application_id=&schedule_id=&from=&to=` | `oncall:read` |
| GET | `/v1/oncall/alerts/:id` (includes the event timeline) | `oncall:read` |
| POST | `/v1/oncall/alerts/:id/acknowledge` | A user paged at the current or an earlier step, or `oncall:manage` |
| POST | `/v1/oncall/alerts/:id/resolve` | Same as acknowledge |

Each alert reports `seconds_to_acknowledge` (whole seconds, truncated, between `triggered_at` and `acknowledged_at`; `null` until acknowledged; also served as `time_to_acknowledge_seconds`) and `acknowledged_step`. Run `npm run migrate` in `backend/` after upgrading.

## Runtime and deployment

The API uses TypeScript, Fastify, PostgreSQL schemas per tenant, Redis, and BullMQ. The web application uses Next.js, React, TanStack Query, Zustand, and Tailwind CSS.

For a separate Docker Compose installation, run `./docker-start.sh` with Docker available and ports 3000/3001 free. The script builds the local sources, runs migrations, provisions a SeaweedFS S3 attachments bucket, and starts the web and API containers. Register a workspace from the sign-in page. The [Docker guide](DOCKER_DEPLOYMENT.md) explains side-by-side ports and the optional local model simulator. Stop the containers with `./docker-stop.sh`. Compose settings can be supplied in `.env.docker`.

For managed deployments configure `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `ENCRYPTION_KEY`, `CORS_ORIGIN`, and the browser-facing `NEXT_PUBLIC_API_URL`. Run `node dist/migrations/run.js` from the compiled backend during release. Optional integrations need their own credentials, such as SendGrid and Slack. TLS, backups, retention policies, outbound delivery, and SSO configuration depend on your deployment.

The [authentication token security model](docs/AUTH_TOKENS.md) covers refresh token rotation, revocation, sessions, device binding, auth audit events and best practices.

## Testing

Run the [provider, mobile, capacity and failover rehearsals](docs/RELEASE-LAB.md) with local test identities.

After installing the native prerequisites, run `python3 scripts/test-local.py all --compiled` to check HTTP workflows, database behavior and browser journeys against disposable infrastructure. The runner creates and removes its own database, Redis instance and compiled bundles. Omit `--compiled` for faster development checks. The browser stage uses local Chrome by default. Set `PLAYWRIGHT_CHANNEL=chromium` for an installed Playwright Chromium. Pass `database`, `http`, `browser` or `recovery` to run one stage. The recovery exercise reads four authenticated endpoints and restores a PostgreSQL dump into a separate, empty database.


### Backend Tests
```bash
cd backend
npm run test          # Run all tests
npm run test:watch    # Watch mode
npm run test:coverage # Coverage report
```

The on-call paging integration test is skipped unless it is given a PostgreSQL and a Redis it may write to (use throwaway ones):
```bash
ONCALL_IT_DATABASE_URL=postgres://user:password@127.0.0.1:<port>/postgres \
ONCALL_IT_REDIS_URL=redis://127.0.0.1:<port> npm run test
```

The requester portal integration test ([requester-portal.db.test.ts](backend/tests/integration/requester-portal.db.test.ts)) takes the same two variables. It creates its own database (the user needs `CREATEDB`), runs the migrations and drops it afterwards, and uses Redis database 15. It covers two requesters, an agent and a manager in one workspace and a requester in a second one:
```bash
ONCALL_IT_DATABASE_URL=postgres://user:password@127.0.0.1:<port>/postgres \
ONCALL_IT_REDIS_URL=redis://127.0.0.1:<port> npx vitest run tests/integration/requester-portal.db.test.ts
```

### Frontend Tests
```bash
cd frontend
npm run lint          # ESLint
npm run build         # Type check + build
```

## Deployment

### CI/CD
Pull requests and pushes to develop run the [platform checks](.github/workflows/ci.yml), including native mobile builds and device journeys. Main runs the same checks before publishing container images. Version tags and manual releases run the checks, publish both images, and attach the mobile packages and checksums to the GitHub Release. [Mobile workflow](.github/workflows/mobile.yml) · [Release workflow](.github/workflows/release.yml)

### Production Checklist
- [ ] Configure production environment variables
- [ ] Set up PostgreSQL with proper backups
- [ ] Configure Redis with persistence
- [ ] Set up SSL/TLS certificates
- [ ] Configure monitoring (Prometheus/Grafana)
- [ ] Set up log aggregation
- [ ] Configure CDN for frontend assets

## Architecture

See [ARCHITECTURE.md](./ARCHITECTURE.md) for detailed system design, database schema, and API specifications.

## License

Proprietary - All rights reserved
