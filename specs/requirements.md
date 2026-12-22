# FireLater Platform - Requirements Specification

See the [current modernization stories and acceptance record](../docs/MODERNIZATION-ROADMAP.md) for the running local release.

## 1. Overview

FireLater is a multi-tenant IT Service Management (ITSM) platform providing:
- Incident/Issue Management
- Change Management
- Service Request Management
- Service Catalog
- Cloud Resource Management
- On-Call Scheduling
- Reporting and Analytics

## 2. Architecture

### 2.1 Multi-Tenancy
- Schema-per-tenant isolation in PostgreSQL
- Tenant slug used in authentication and routing
- Public schema for tenant metadata only
- Each tenant has isolated: users, applications, issues, changes, requests

### 2.2 Technology Stack

**Backend:**
- Node.js 22.12+ with Fastify 5
- PostgreSQL 15+ with pg client
- Redis for caching and session storage
- BullMQ for background jobs
- S3/MinIO for file storage

**Frontend:**
- Next.js 16 with App Router
- Tailwind CSS for styling
- Zustand for state management
- Axios for API communication
- Lucide React for icons

## 3. Feature Requirements

### 3.1 Authentication
- [x] JWT-based authentication
- [x] Multi-tenant login with organization slug
- [x] User registration with tenant creation
- [x] Password reset flow
- [x] Email verification
- [x] Session management with Redis

### 3.2 User Management
- [x] User CRUD operations
- [x] Role-based access control (RBAC)
- [x] Multiple roles per user
- [x] Permission-based authorization
- [x] Groups management UI
- [x] Roles management UI

### 3.3 Issues Module
- [x] Issue creation and editing
- [x] Status workflow (New -> In Progress -> Resolved -> Closed)
- [x] Priority levels (Low, Medium, High, Critical)
- [x] Assignment to users
- [x] Comments and activity timeline
- [x] SLA tracking
- [x] Related changes linking

### 3.4 Changes Module
- [x] Change request creation
- [x] Type classification (Standard, Normal, Emergency)
- [x] Risk assessment (Low, Medium, High)
- [x] Approval workflow
- [x] Implementation scheduling
- [x] Comments and activity
- [x] Calendar view

### 3.5 Service Catalog
- [x] Catalog categories
- [x] Catalog items with forms
- [x] Request submission
- [x] My requests view
- [x] Request tracking detail page

### 3.6 Applications
- [x] Application registry
- [x] Health score tracking
- [x] Related issues and changes
- [x] Create/edit forms

### 3.7 Cloud Management
- [x] Cloud account management (AWS, Azure, GCP)
- [x] Resource inventory
- [x] Cost reporting
- [x] Resource detail pages
- [x] AWS, Azure and Google Cloud SDK integrations. Live tenant verification requires a connected account.

### 3.8 On-Call Management
- [x] Schedule viewing
- [x] Active incidents
- [x] My shifts
- [x] Create and edit on-call schedules, automatic local-time rotations, coverage shifts and temporary overrides

New schedules start repeating when their first primary booking ends. The next active member takes over in roster order. The schedule’s time zone determines the handoff wall time. Rotation length counts days for daily and custom rotations, weeks for weekly rotations, and two-week periods for biweekly rotations. For an off-cycle booking, the next handoff aligns to the selected day and time. During a daylight-saving gap the handoff advances by the gap, and during a repeated hour it uses the earlier occurrence.

Booked primary shifts take precedence over calculated coverage. An override replaces its named original responder, or every primary responder when the original is unspecified. The calendar, calendar subscriptions and incident paging share the coverage calculation. Preexisting schedules remain manually booked until a manager enables automatic rotation and adds a primary shift.

### 3.9 Reporting
- [x] Report templates
- [x] Scheduled reports
- [x] Report execution UI
- [x] Export to CSV/PDF
- [x] Custom report builder

### 3.10 Admin Settings
- [x] User management
- [x] Tenant settings
- [x] Notification preferences
- [x] Cloud integrations

### 3.11 Dashboard
- [x] Overview statistics
- [x] Quick actions
- [x] Issue trends chart
- [x] Health distribution chart
- [x] Live PostgreSQL-backed dashboard metrics with automatic refresh
- [x] Saved personal or workspace-shared dashboard layouts with ordered panels

## 4. API specifications

The running server publishes its installed endpoints in the [local API reference](http://localhost:3001/docs/). The assistant exposes a role-filtered inventory of registered methods, paths and handling modes. [Assistant coverage](../docs/ASSISTANT-COVERAGE.md)

## 5. Database Schema

### 5.1 Public Schema (Shared)
- tenants: Organization metadata
- tenant_settings: Per-tenant configuration

### 5.2 Tenant Schema (Isolated per tenant)
- users: Tenant users
- groups: User groups
- roles: Role definitions
- permissions: Permission grants
- user_roles: User-role assignments
- user_groups: User-group memberships

- applications: IT applications
- app_health_scores: Health metrics

- issues: Incident/problem records
- issue_comments: Issue discussion
- issue_history: Change tracking

- changes: Change requests
- change_approvals: Approval records
- change_comments: Change discussion

- catalog_categories: Service catalog categories
- catalog_items: Service offerings
- service_requests: Request submissions
- request_tasks: Fulfillment tasks

- cloud_accounts: Cloud provider accounts
- cloud_resources: Discovered resources
- cloud_cost_reports: Cost data

- oncall_schedules: On-call rotations
- oncall_shifts: Individual shifts
- oncall_incidents: Active incidents

- report_templates: Report definitions
- scheduled_reports: Report schedules
- report_executions: Execution history

- notifications: User notifications
- attachments: File metadata
- audit_logs: Activity tracking

## 6. Non-Functional Requirements

### 6.1 Security
- JWT tokens with short expiration (15 min)
- Refresh tokens with longer expiration (7 days)
- Password hashing with bcrypt
- SQL injection prevention via parameterized queries
- XSS prevention in frontend
- CORS configuration
- Rate limiting on auth endpoints

### 6.2 Performance
- Database connection pooling
- Redis caching for frequently accessed data
- Background job processing for heavy tasks
- Pagination on all list endpoints

### 6.3 Scalability
- Horizontal scaling via container orchestration
- Stateless backend design
- Redis for session storage (shared across instances)
- S3 for file storage (shared)

### 6.4 Reliability
- Health check endpoints
- Graceful shutdown handling
- Job retry mechanisms
- Database transaction management

## 7. Release acceptance

The [modernization roadmap](../docs/MODERNIZATION-ROADMAP.md) records the release stories, evidence and outstanding deployment or customer-account checks. The browser checks exercise saved dashboard layouts, themes, role-scoped navigation, recurring on-call coverage, exports, enterprise sign-in and the workspace assistant. Cloud and external message delivery require authorized provider connections. CI workflows and monitoring configuration are available under [.github/workflows](../.github/workflows) and [monitoring](../monitoring).
