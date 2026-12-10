# FireLater - Lightweight IT Service Management Platform

FireLater is a streamlined ITSM SaaS platform designed for organizations that need core IT operations capabilities without the complexity and cost of enterprise solutions.

## Features

- **Service Catalog** - Drag-and-drop catalog builder with request workflows
- **Issue Management** - Issue tracking, assignment, and resolution
- **On-Call Management** - Calendar-based scheduling with rotations, alert paging with acknowledgement and automatic escalation
- **Application Registry** - Inventory with health scoring
- **Change Management** - Change requests with approval workflows
- **Cloud Integrations** - AWS resource sync and cost reporting
- **AI Assistant** - Chat that looks things up and makes changes for you, using your own Anthropic, OpenAI or OpenRouter API key

## AI Assistant

Open it with the round button on any page (or `⌘J` / `Ctrl+J`), or from **AI Assistant** in the sidebar. Choose Anthropic, OpenAI or OpenRouter, paste your API key and pick a model.

- It works through the same API as the UI with your session, so your permissions, input validation and the audit log apply. Audit records of its actions have a user agent starting with `FireLater-Assistant`.
- Reads run straight away. Every change is shown first and runs only after you approve it.
- It cannot use the sign-in, password, SSO or data unmasking endpoints, and it cannot upload files.
- The key is kept in the browser (for the session, or on the device if you choose) and is not stored by the backend. Your messages and the records it reads are sent to the provider you choose. Fields that look like secrets are removed from those records, not from what you type.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/ai/models?provider=` | Models available to the key in the `x-ai-api-key` header |
| POST | `/v1/ai/chat` | One conversation step; the client keeps the transcript and calls again while `status` is `continue` |

## SLA Timers

Response and resolution targets can count business hours only (per-tenant calendars with holidays and time zones), pause while an issue is in chosen statuses, and warn before a breach. A policy without a calendar runs 24x7. See [docs/SLA.md](docs/SLA.md).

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

Each alert reports `time_to_acknowledge_seconds` and `acknowledged_step`. Run `npm run migrate` in `backend/` after upgrading.

## Tech Stack

### Backend
- Node.js 20+ with Fastify
- PostgreSQL 15+ (multi-tenant schema-per-tenant)
- Redis for caching and queues
- BullMQ for background jobs

### Frontend
- Next.js 14+ (App Router)
- shadcn/ui + Tailwind CSS
- TanStack Query + Zustand

## Quick Start

### Prerequisites
- Node.js 20+
- PostgreSQL 15+
- Redis 7+
- Docker (optional)

### Development Setup

1. **Clone the repository**
```bash
git clone https://github.com/your-org/firelater.git
cd firelater
```

2. **Start infrastructure with Docker**
```bash
docker-compose -f docker-compose.dev.yml up -d
```

3. **Setup Backend**
```bash
cd backend
cp .env.example .env
# Edit .env with your configuration
npm install
npm run dev
```

4. **Setup Frontend**
```bash
cd frontend
cp .env.example .env.local
# Edit .env.local with your configuration
npm install
npm run dev
```

5. **Access the application**
- Frontend: http://localhost:3000
- Backend API: http://localhost:3001
- API Docs: http://localhost:3001/docs

## Docker Deployment

### Build Images
```bash
docker build -t firelater-backend ./backend
docker build -t firelater-frontend ./frontend
```

### Run with Docker Compose
```bash
docker-compose up -d
```

## Environment Variables

See `.env.example` files in `backend/` and `frontend/` directories for all configuration options.

### Required Backend Variables
- `DATABASE_URL` - PostgreSQL connection string
- `REDIS_URL` - Redis connection string
- `JWT_SECRET` - Secret for JWT signing
- `JWT_REFRESH_SECRET` - Secret for refresh tokens

### Required Frontend Variables
- `NEXT_PUBLIC_API_URL` - Backend API URL

## Project Structure

```
firelater/
├── backend/              # Fastify API server
│   ├── src/
│   │   ├── config/       # Configuration
│   │   ├── middleware/   # Auth, logging, etc.
│   │   ├── routes/       # API routes
│   │   ├── services/     # Business logic
│   │   ├── jobs/         # Background jobs
│   │   └── utils/        # Utilities
│   └── tests/            # Test suites
├── frontend/             # Next.js application
│   ├── src/
│   │   ├── app/          # App router pages
│   │   ├── components/   # React components
│   │   ├── hooks/        # Custom hooks
│   │   ├── lib/          # Utilities
│   │   └── services/     # API clients
│   └── public/           # Static assets
├── docker/               # Docker configurations
├── monitoring/           # Prometheus/Grafana
└── docs/                 # Documentation
```

## API Documentation

API documentation is available at `/docs` when running the backend server.

## Testing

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

### Frontend Tests
```bash
cd frontend
npm run lint          # ESLint
npm run build         # Type check + build
```

## Deployment

### CI/CD
GitHub Actions workflows are configured for:
- **CI** (`ci.yml`) - Lint, test, build on every push/PR
- **Deploy** (`deploy.yml`) - Build and push Docker images on main/tags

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
