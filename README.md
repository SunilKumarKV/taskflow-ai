# TaskFlow AI

TaskFlow AI is a project and task management app for teams. Each organization manages its own members and work. Team members can collaborate on a live Kanban board and review AI-generated task drafts before adding them to a project.

[Demo and portfolio notes](docs/portfolio.md) · [Deployment and recovery runbook](docs/release.md)

## Implemented features

- Email verification, password reset, short-lived access tokens, and rotating refresh sessions.
- Organization roles, email invitations, workspaces, and teams. Project, task, and analytics requests are scoped to the organization.
- Projects and tasks with assignees, subtasks, priorities, labels, deadlines, and a Kanban board with drag-and-drop and keyboard moves.
- Task comments, mentions, notifications, and an activity feed. Authorized browser sessions receive live board updates over Socket.IO.
- Queued AI task drafts and project insights. Users can edit and approve drafts before any tasks are created.
- Workload and progress reports, plus plan limits for projects, active members, and daily AI usage.

## Architecture

```mermaid
flowchart LR
    Web["React + Vite frontend"]
    API["NestJS REST API"]
    Socket["Socket.IO gateway in NestJS"]
    PG[("PostgreSQL")]
    Redis[("Redis · BullMQ queue")]
    Worker["NestJS · BullMQ worker"]
    Gemini["Gemini API"]

    Web <-->|REST and job polling| API
    Web <-->|Authorized subscriptions| Socket
    API -->|Tenant data and job reservations| PG
    PG -->|Committed change signals| Socket
    API -->|Job IDs| Redis
    Redis -->|Job delivery and retries| Worker
    Worker <-->|Claim, authorize, and store results| PG
    Worker <-->|Structured generation| Gemini
```

## Prerequisites

- Node.js 22 or later and npm
- Docker with the Compose plugin, or reachable PostgreSQL and Redis instances
- An SMTP test mailbox for interactive registration and invitations
- A Gemini key for real AI requests. The [local demo](docs/portfolio.md) supplies fake AI and email adapters.

## Local setup

Run from the repository root. Keep an existing `.env` if you already have a local setup.

```sh
test -f .env || cp .env.example .env
openssl rand -hex 32
npm ci
npm run db:up
```

Put the generated secret in `AUTH_JWT_SECRET` and configure `AUTH_SMTP_URL` and `AUTH_MAIL_FROM` for your test mailbox. Wait for `docker compose ps` to show PostgreSQL and Redis healthy. Then migrate and start the services.

```sh
npm run db:migrate
npm run dev
```

Open <http://localhost:5173>. The API listens on <http://localhost:3000> and serves OpenAPI at <http://localhost:3000/docs>. Compose exposes PostgreSQL on port 5434 and Redis on port 6379. Update the connection URL alongside any port change. If Vite selects another port because 5173 is occupied, set `FRONTEND_ORIGIN` to the URL Vite prints and restart the API.

`npm run dev` starts all three application processes. To run them separately, first build the API with `npm run build -w @taskflow/api`, then start each command from the repository root in its own terminal.

| Process | Command |
| --- | --- |
| React frontend | `npm run dev -w @taskflow/web` |
| NestJS API | `npm run dev -w @taskflow/api` |
| AI worker | `npm run dev:worker` |

Run the Prisma migration command once per target database before startup. The [demo seed command](docs/portfolio.md#seed-and-record-the-local-demo) creates synthetic accounts, memberships, projects, and tasks through the app on a disposable database. Normal local startup begins with an empty database. Use `npm run db:down` to stop the Compose services.

## Environment variables

Set values in the root [environment template](.env.example) copied to `.env`. The API and worker share the database, Redis connection, and queue prefix. Keep credentials out of Git and the frontend bundle.

| Variables | Purpose |
| --- | --- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT`, `REDIS_PORT` | Local Compose configuration |
| `DATABASE_URL`, `REDIS_URL`, `AI_QUEUE_PREFIX` | Shared application database and queue configuration |
| `PORT`, `FRONTEND_ORIGIN`, `VITE_API_URL` | API port, exact allowed frontend origin, and public browser API origin |
| `VITE_SUPPORT_EMAIL` | Optional public support mailbox for the Send feedback link |
| `AUTH_JWT_SECRET`, `AUTH_SMTP_URL`, `AUTH_MAIL_FROM` | Local token signing and email delivery |
| `GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_TIMEOUT_MS`, `AI_DAILY_LIMIT` | Server-side Gemini configuration and optional plan quota ceiling |
| `REALTIME_DATABASE_URL`, `SENTRY_DSN` | Optional direct PostgreSQL connection for realtime and backend error reporting |

## Verify connectivity

```sh
curl --fail http://localhost:3000/health
curl --fail http://localhost:3000/health/ready
```

The first endpoint checks PostgreSQL. The second checks PostgreSQL and Redis and returns `{"status":"ok","postgres":"up","redis":"up"}`. It returns HTTP 503 and identifies which dependency is down when either check fails.

## Web workflows

Open <http://localhost:5173> to create an account, verify your email, and sign in. Create or join an organization to see its dashboard and projects. Use the organization switcher in the navigation and the workspace switcher in the header. Workspaces show their teams, and projects are listed for the selected organization.

Open a project to see its board. Drop a card on another card to insert it before that card, or drop on the column background to append it. The card's **Move** button also opens a keyboard-accessible form for choosing a column and position. The board updates immediately and restores its previous order if the move fails. If another update wins, the browser loads the latest order so you can retry.

### Pilot onboarding

The dashboard and workspace pages share one checklist based on live organization records. It marks project and task setup complete while at least one project and task exist, including approved drafts. The invitation step is complete when a usable invitation is pending or the organization has at least two verified members. Progress can change if records are deleted or a pending invitation expires. The checklist reveals no invite addresses or tokens.

Activation logs use the existing structured telemetry. Project creation, draft approval, and new membership through invitation acceptance are logged after commit. The first successful transition into Done per organization is tracked from this release onward, whether it comes from the board or task details. The log includes only the event name and organization identifier alongside standard log metadata. Creating a task directly in Done does not count as a move.

## Authentication API

All auth endpoints are under `/auth`. Send request bodies as JSON.

| Method and path | Input | Success |
| --- | --- | --- |
| POST `/register` | `email`, `password` | 202, emails a verification code |
| POST `/verify-email` | `token` from the verification email | 204 |
| POST `/login` | `email`, `password` | 200, access JWT and refresh cookie |
| POST `/refresh` | Refresh cookie | 200, new access JWT and refresh cookie |
| POST `/logout` | Refresh cookie | 204, clears the cookie and revokes the session |
| POST `/forgot-password` | `email` | 202, emails a reset code for a verified account |
| POST `/reset-password` | `token` from the reset email, new `password` | 204, revokes all sessions |
| GET `/me` | `Authorization: Bearer <accessToken>` | 200, account ID and email |

Verification codes expire after 24 hours and password reset codes after 30 minutes. A repeat registration with the same credentials can resend verification after one minute. Login requires a verified email.

Use `credentials: 'include'` and `X-CSRF-Protection: 1` on login, refresh, and logout. The browser's `Origin` must match `FRONTEND_ORIGIN` exactly. Host the web app and API on the same site so the `SameSite=Strict` refresh cookie works. Production requires HTTPS for the Secure cookie. Keep the returned `accessToken` in memory and send it as a Bearer token. It expires after five minutes. The refresh session has a 30-day absolute lifetime. Coordinate refresh requests so only one is in flight per session. Reuse of a rotated refresh token revokes that session.

Auth routes enforce per-IP limits in each API process, and the database enforces a per-account cooldown for auth emails. For a multi-instance deployment, configure shared throttler storage and set Express proxy trust to match the deployment topology.

## Organization API

Send `Authorization: Bearer <accessToken>` on all organization requests. Creating an organization with a verified account makes that account its first owner. Organization membership is required for all reads and writes within an existing organization. A workspace belongs to one organization, and a team belongs to one workspace. Teams group verified members of that organization. Team membership grants no additional permissions.

| Operation within an organization | Owner | Admin | Member |
| --- | --- | --- | --- |
| Read the organization, its members, workspaces, and teams | Yes | Yes | Yes |
| Rename the organization | Yes | Yes | No |
| Create, rename, or delete workspaces and teams | Yes | Yes | No |
| Add or remove team members | Yes | Yes | No |
| Issue, list, replace, or cancel invitations | Admin and member invitations | Member invitations | No |
| Remove organization members | Any role, subject to the final-owner rule | Members only | No |
| Change an organization member's role | Yes, subject to the final-owner rule | No | No |

Only owners can promote an existing member to owner. Removal and demotion return HTTP 409 when the organization would lose its final verified owner. Removing an organization member also clears their team assignments.

Paths in this table are relative to `/organizations`.

| Method and path | Request body or result |
| --- | --- |
| `POST /` | `name` |
| `GET /` | Organizations where the caller has verified membership, with their roles |
| `GET /:orgId` | Organization, caller role, and workspaces |
| `PATCH /:orgId` | `name` |
| `GET /:orgId/members` | Verified organization members |
| `PATCH /:orgId/members/:userId` | `role`, one of `OWNER`, `ADMIN`, or `MEMBER` |
| `DELETE /:orgId/members/:userId` | Remove an organization member |
| `POST /:orgId/workspaces` | `name` |
| `GET /:orgId/workspaces/:workspaceId` | Workspace and its teams |
| `PATCH /:orgId/workspaces/:workspaceId` | `name` |
| `DELETE /:orgId/workspaces/:workspaceId` | Delete the workspace and its teams |
| `POST /:orgId/workspaces/:workspaceId/teams` | `name` |
| `GET /:orgId/workspaces/:workspaceId/teams/:teamId` | Team and its assigned members |
| `PATCH /:orgId/workspaces/:workspaceId/teams/:teamId` | `name` |
| `DELETE /:orgId/workspaces/:workspaceId/teams/:teamId` | Delete the team |
| `PUT /:orgId/workspaces/:workspaceId/teams/:teamId/members/:userId` | Assign a verified organization member |
| `DELETE /:orgId/workspaces/:workspaceId/teams/:teamId/members/:userId` | Remove a team assignment |
| `POST /:orgId/invitations` | `email` and `role`, either `ADMIN` or `MEMBER` |
| `GET /:orgId/invitations` | Invitation history visible to the caller |
| `POST /:orgId/invitations/:invitationId/resend` | Replace a pending or expired code and request another email |
| `DELETE /:orgId/invitations/:invitationId` | Revoke an unaccepted invitation |
| `POST /invitations/accept` | `token` from the email, submitted by the intended recipient after signing in |

Invitations expire after 48 hours and use the same SMTP settings as auth emails. **Settings** shows pending, accepted, expired, and revoked invitations. Owners can manage member and admin invitations. Admins can manage member invitations. A replacement restarts the 48-hour validity period and invalidates the previous code. Email requests for the same organization and recipient share a 60-second cooldown. The email status distinguishes a request, submission to the mail adapter, and failure. Submission leaves mailbox delivery unconfirmed.

Acceptance requires the exact verified email and an issuer who still has permission to grant the role. PostgreSQL stores only the code digest. Acceptance marks the invitation used and grants membership in the same transaction. The existing pilot acceptance event is emitted once for a new membership, including when the invite was resent. Earlier accepted or revoked invitations were deleted under the previous behavior and do not appear in history.

### Platform administration

Organization roles apply only within their organization. Platform administration is a separate permission boundary. Any future platform administration API requires independent platform credentials or grants, explicit authorization on its own routes and services, and audit logging for cross-organization actions. This API defines organization roles only.

## Project and task API

All routes below are relative to `/organizations/:orgId/projects` and require a bearer access token and verified membership in that organization. The [OpenAPI UI](http://localhost:3000/docs) includes request and response schemas.

| Method and path | Operation | Roles |
| --- | --- | --- |
| GET `/`, GET `/:projectId` | List or read projects | Owner, admin, member |
| POST `/`, PATCH `/:projectId` | Create or update a project | Owner, admin |
| DELETE `/:projectId` | Delete a project and its tasks and labels | Owner, admin |
| GET `/:projectId/tasks`, GET `/:projectId/tasks/:taskId` | List or read tasks | Owner, admin, member |
| POST `/:projectId/tasks`, PATCH `/:projectId/tasks/:taskId` | Create or update a task | Owner, admin, member |
| DELETE `/:projectId/tasks/:taskId` | Delete a task without subtasks | Owner, admin |
| GET `/:projectId/labels`, GET `/:projectId/labels/:labelId` | List or read project labels | Owner, admin, member |
| POST `/:projectId/labels`, PATCH or DELETE `/:projectId/labels/:labelId` | Create, rename, or delete a project label | Owner, admin |

Projects have a `name` and optional `description`. Tasks have a `title`, optional `description`, and the following fields.

| Field | Values |
| --- | --- |
| `status` | `TODO` (default), `IN_PROGRESS`, or `DONE` |
| `priority` | `LOW`, `MEDIUM` (default), `HIGH`, or `URGENT` |
| `deadline` | ISO 8601 timestamp with an offset, or `null` to clear it |
| `parentId` | Another task in the same project, or `null` for a top-level task |
| `assigneeIds` | User IDs of verified organization members |
| `labelIds` | IDs of labels in the same project |

Omitted PATCH fields retain their values. A supplied assignee or label array replaces the existing assignments. Use an empty array to clear assignments. Move or delete subtasks before deleting their parent. Deleting a project label removes its assignments from tasks.

List responses contain `items`, `total`, `limit`, and `offset`. The default page size is 25 and the maximum is 100. Projects and tasks sort by newest first with an ID tie-breaker. Projects accept a case-insensitive name filter `q`. Task filters include `status`, `priority`, `assigneeId`, `labelId`, `parentId` (use `root` for top-level tasks), and inclusive deadline bounds `dueFrom` and `dueTo`. Task filters combine with AND.

### Board and task moves

`GET /organizations/:orgId/projects/:projectId/board` returns the project ID, board `version`, and the `TODO`, `IN_PROGRESS`, and `DONE` columns, including empty columns. Each column includes its tasks and subtasks in stored position order. Verified organization members can read and move tasks within that project.

Send `POST /organizations/:orgId/projects/:projectId/tasks/:taskId/move` with `{ "status": "IN_PROGRESS", "position": 0, "expectedVersion": 12 }`. Position is the zero-based index in the destination after removing the moving task from its source column. Use the destination size at that point to append. The response contains the moved `task` and the new board `version`. Reload the board to read the other cards' updated positions.

Moves use the existing organization write lock and compare the supplied version to the current project board version. The first move with a matching version commits the task, adjacent positions, and incremented version in one transaction. A competing move with the old version receives HTTP 409 and makes no changes. Reload the board and recompute the destination before retrying. Task creation and status changes through the task API append to the destination column and also increment the board version. Deletion closes the gap and increments the version. Edits that leave the column and order unchanged through the task PATCH endpoint do not increment the version.

### Comments, notifications, and activity

All routes are relative to `/organizations/:orgId` and require verified organization membership.

| Method and path | Behavior |
| --- | --- |
| GET `/projects/:projectId/tasks/:taskId/comments` | List comments on the specified task |
| POST `/projects/:projectId/tasks/:taskId/comments` | Create a comment with `body`, a client-generated UUID `requestId`, and optional `mentionIds` |
| GET `/notifications` | List the caller's mention notifications. Use `unread=true` for unread items only |
| PATCH `/notifications/:notificationId/read` | Mark one of the caller's notifications as read and preserve its first read time on retry |
| GET `/projects/:projectId/activity` | List events for the project, including its recorded history after deletion |

Lists accept `limit` and `offset` and return `items`, `total`, `limit`, and `offset`. They sort by newest first with an ID tie-breaker. The notification inbox also returns `unreadCount`.

Mention IDs must identify verified members of the same organization. Each mentioned account gets one notification per comment. Self-mentions generate no notification. Reuse the original request ID when retrying a comment. The same body and mention set return the original comment. Changed content under that ID receives HTTP 409. The comment, notifications, and activity event commit together. Deleting a task removes its comments and the notifications tied to them.

Project activity starts when this migration is deployed. It records the actor, affected resource, action, and time for project and task changes, board moves, labels, and new comments. The feed omits comment text. Active organization members can read the history.

In the web app, post comments and choose mentions from the task detail screen. Open **Notifications** from the organization navigation to read mentions, or **Project activity** from the board to see the change history.

### Realtime subscriptions

Socket.IO uses WebSocket transport on the API's `/socket.io` path. Pass the current access JWT in the handshake as `auth.token`. After connecting, emit `subscribe` with `{ orgId, projectId? }` and wait for the acknowledgement. A subscription replaces the previous scope on that socket. Verified organization membership is required for notifications, and a project subscription also requires that the project exists in that organization.

`project:changed` carries the organization, project, activity action, and affected resource ID. `notifications:changed` carries the organization ID and goes only to the recipient's connections. These events tell the browser to invalidate its existing TanStack Query entries. The REST API remains the source of record data.

PostgreSQL publishes change signals on commit. Rolled-back writes produce no signals. Membership removal leaves the organization rooms, and session revocation or expiry disconnects the socket. The browser reconnects with an active token, requests authorization again, and refetches its subscribed data to recover changes it missed while offline. Signals are transient and have no replay history.

Apply the realtime migration before deploying, and allow WebSocket upgrades at the API proxy. Each API instance listens on PostgreSQL using a session connection. If `DATABASE_URL` uses transaction pooling, set `REALTIME_DATABASE_URL` to a direct connection to the same database.

### AI task drafts

From a project board, open **Generate tasks**. Enter or edit the project description, then review, edit, or deselect the drafts. **Save selected tasks** adds the selection to the end of the project's To do column in one transaction. Each saved task gets the standard project activity record. Only the member who generated a preview can approve it, and each request can be approved once.

Set `GEMINI_API_KEY` on the API server to enable generation. `GEMINI_MODEL` selects a model that supports structured JSON output. The default is `gemini-3.8-flash`. Format details are in [Google's structured-output documentation](https://ai.google.dev/gemini-api/docs/structured-output).

AI requests use the organization’s plan allowance. The API reserves quota in PostgreSQL before queueing work. `AI_TIMEOUT_MS` defaults to 15,000. Approving a preview does not call the provider.

All routes are relative to `/organizations/:orgId/projects/:projectId/ai/task-drafts` and require verified membership.

| Method and path | Operation |
| --- | --- |
| POST `/` | Queue a preview from a `description` of 1 to 4,000 characters |
| GET `/` | List request metadata with `limit` and `offset` |
| POST `/:requestId/approve` | Save a nonempty selection of edited `drafts` |

The draft schema allows up to ten items with `title`, `description`, and `priority`. The server validates both Gemini output and edits submitted for approval. Submission returns HTTP 429 and a reset timestamp when quota is exhausted, or 503 when the provider is unconfigured. Worker failures appear in the job status response.

Task-draft generation sends the supplied description to Gemini. Leave out confidential information. The unsaved edits in the preview are local to the page.

### AI project insights

Open **Project insights** from the board. The API calculates status totals, completion percentage, and overdue deadlines from the project's tasks. An unfinished task becomes overdue once its deadline has passed. Completed tasks never count as overdue. Empty projects return zero-valued metrics without contacting Gemini.

`GET /organizations/:orgId/projects/:projectId/ai/insights` returns the metrics and a snapshot revision. `POST` on the same path generates a summary, progress commentary, suggested priority changes, and potential delay flags for verified project members. It shares the existing AI quota and timeout settings with task drafts.

The model receives the project's name and description, the calculated metrics, and up to 50 task entries with IDs, titles, status, priority, and deadline. Open tasks with nearer deadlines are included first. Suggestions and flags must reference open tasks from that input. The UI links each suggestion to its task. Task changes go through the existing authorized task editor.

A job fails with a stale-report message if project data or overdue state changes before the report completes. The page marks an already displayed report as stale when its revision differs from current project data. Empty projects return a completed response with zero metrics immediately and use no quota.

### AI job processing and observability

Both generation endpoints return HTTP 202 with `{ "jobId": "...", "state": "queued" }` for queued work. Poll `GET /organizations/:orgId/projects/:projectId/ai/jobs/:jobId` for `queued`, `running`, `completed`, or `failed`. The caller must have current project access and must be the requester. Completed responses include `result`. Failed responses include a safe error message. For draft jobs, the job ID is also the draft approval request ID.

The API reserves quota and records the job in one PostgreSQL transaction. The worker forwards the job ID to BullMQ and retries transient failures up to three total attempts with exponential backoff. A database claim and conditional completion protect against duplicate processing and retries use the original quota reservation. The worker checks project access before calling Gemini and again before saving a result.

Redis carries only job IDs. PostgreSQL temporarily holds draft input until the job finishes or expires after 15 minutes. Generated previews and reports are available for 24 hours. A running worker clears expired payloads. Request metadata remains available for history and quota accounting.

Set `SENTRY_DSN` on the API and worker to report operational failures. JSON logs and Sentry events include allowlisted error codes and request and job IDs. They omit provider error text, credentials, prompts, project descriptions, and generated results. API responses include an `X-Request-Id` header for correlation.

## Analytics

Open **Analytics** in the organization navigation. The API endpoint is `GET /organizations/:orgId/analytics`. Use optional `projectId` to limit the report to one project. Verified organization membership grants the same project visibility as the projects API. Reports use a consistent database snapshot.

Supply both `from` and `to` as `YYYY-MM-DD`, or omit them for the most recent 30 UTC calendar dates including today. The date range includes both dates and is capped at 366 days. The server uses the half-open interval from midnight on `from` to midnight after `to`. The application has no organization timezone setting yet, so UTC is the fallback for all reports.

| Metric | Formula |
| --- | --- |
| Completed in range | Distinct task IDs recorded entering Done during the range, including tasks created in Done. Reopening or deleting a task does not erase its completion while its project exists. Multiple completions of the same task count once per range. |
| Overdue in range | Current To do or In progress tasks whose deadline falls within the range and is strictly before the report time. Tasks without deadlines are excluded. |
| Open per assignee | Current To do or In progress tasks assigned to each verified organization member. A task with multiple assignees counts once for each. An open task without a verified assignee counts as unassigned. |
| Project progress | Current Done tasks divided by all current tasks in the project, rounded to the nearest whole percent. Empty projects show “No tasks.” |

Workload and project progress are current snapshots, so the date filter applies to completions and overdue deadlines only. All metrics include subtasks. Completion history begins when the analytics migration is applied. Preexisting Done tasks count toward current progress, but their historical completion dates are unknown.

## CSV task import

Open **Import CSV** on a project's board and download the example. Verified organization members who can create tasks can import. Use a UTF-8, comma-delimited file of at most 16 KiB and 100 task rows. The first record must contain headers. Common names such as Name and Deadline are suggested for Title and Due date. Choose a Title column, review ambiguous matches by column number, and override or ignore optional fields before previewing. Extra columns can be left unmapped. Preview row numbers count task records after the header, so a quoted description can span several lines without changing the row count.

| Header | Accepted values |
| --- | --- |
| `title` | Required, 1–200 characters after trimming |
| `description` | Optional, at most 5,000 characters |
| `status` | `TODO`, `IN_PROGRESS`, or `DONE`. Blank defaults to `TODO` |
| `priority` | `LOW`, `MEDIUM`, `HIGH`, or `URGENT`. Blank defaults to `MEDIUM` |
| `due_date` | Blank, `YYYY-MM-DD` (midnight UTC), or an ISO timestamp with seconds and an explicit offset, such as `2027-01-15T09:30:00+05:30` |

Quote fields containing commas or line breaks and escape a literal double quote by doubling it. Correct and re-upload files with validation errors. Malformed quoting can make row boundaries ambiguous and returns a file-level error with a line number. Confirmation saves every row together. Retries with the same confirmation key, CSV, and effective mapping return the original count. Starting a new upload creates a new confirmation, which can import the same rows again.

## Weekly client reports

Open **Weekly Report** from a project board to preview, edit, and copy a plain-text report. It defaults to the previous completed Monday through Sunday in the organization's timezone. Owners and admins can set an IANA timezone in **Settings**. New and existing organizations default to UTC.

- **Completed work** counts each task once when its recorded completion falls between the first local day and the end of the last local day, even if the task was reopened. The report uses current titles and summarizes deleted tasks as a count.
- **Current blockers** are possible blockers identified from tasks that are open and overdue at preview time, regardless of when they were created.
- **Upcoming work** lists tasks that are open at preview time and due in the seven local calendar days after the selected end date. Deadlines already past appear under current blockers.

The text uses the project name and task titles. It excludes project briefs, task descriptions, assignees, comments, and activity details. Optional AI drafting queues a suggested introduction based on report dates and counts through the existing worker and quota. The project-data report is available without AI. Review and edit the text before sharing.

Use **Save draft** to store an edited plain-text snapshot of up to 16,000 characters. **Report history** lists the shared draft for each project and pair of dates, with its last editor and update time. Open a date range from the history to retrieve that saved text. Task and timezone changes leave it intact. A newer save blocks a stale write and leaves local edits in the editor. Review the latest saved version, keep your edits, then save again to replace the shared draft.

### Weekly report reminders

Weekly reminders are off by default. Organization owners and admins can set a weekday and local time from a project's Weekly Report page. The next occurrence uses the organization's timezone. A timezone or schedule edit recalculates the next occurrence, skips periods already notified, and invalidates queued jobs for the previous schedule. Disabling a reminder prevents future delivery.

The worker checks PostgreSQL every 15 seconds and dispatches due jobs through BullMQ. Each occurrence covers the previous completed Monday through Sunday relative to its scheduled time. During a DST gap, a skipped time uses the first later minute of that day. A repeated hour uses its first occurrence. After downtime, the worker processes the persisted due occurrence and advances to the next future time.

At delivery, the worker checks current verified owner and admin membership inside the same transaction that creates notifications and advances the schedule. This makes retries safe and prevents a second notification for an already processed period. Open the in-app notification to see the saved draft for that period, or start from the generated preview. Editing and client sharing remain manual.

## Organization plans and usage

| Plan | Projects | Active members | AI requests per UTC day |
| --- | ---: | ---: | ---: |
| Free | 5 | 10 | 20 |
| Pro | 50 | 50 | 200 |

The subscription entitlements migration assigns Free to existing and new organizations. It keeps every project, membership, and AI usage record. Apply it with `npm run db:migrate` before starting the updated API and worker.

Owners and admins can view **Plan & Usage** in organization settings or call `GET /organizations/:orgId/plan-usage`. Project and seat usage count existing projects and accepted organization memberships, including owners. Pending invitations use no seats. Deleting a project or removing a member frees capacity immediately. An invitation blocked by the seat limit can still be accepted before expiry after a seat is freed.

The AI allowance resets at midnight UTC. Pending, successful, and failed jobs each use one request when reserved. Worker retries and duplicate deliveries reuse the same reservation. An explicitly configured `AI_DAILY_LIMIT` caps every plan at the lower of its allowance and the configured value. On a downgrade, existing data and accepted jobs remain available. Additional writes that would consume an over-limit resource are blocked until capacity is available.

The integration tests use a test billing adapter that sends normalized plan changes to `BillingPlanEventsService`. A future payment adapter should verify webhook signatures, resolve the provider account to its mapped organization, then pass the provider name, event ID, organization ID, normalized plan, and effective timestamp to that service. The service stores the event and updates the plan in one transaction. Identical deliveries are idempotent, reused IDs with different data are rejected, and events at or before the last applied timestamp are recorded without changing the plan. There is no public plan-change endpoint.

## Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

GitHub Actions runs lint, type-check, tests, and builds on pushes to `main` and
pull requests.

The auth, organization, and project integration suites use a test email adapter and a real PostgreSQL database. CI
provides the database and applies migrations. To run it locally, apply the Prisma migrations
to a disposable PostgreSQL database, then run `AUTH_TEST_DATABASE_URL=<connection-url> npm test`.
The integration suites are skipped when that variable is unset.

Set `AI_TEST_REDIS_URL` and `AUTH_TEST_DATABASE_URL` to disposable services to exercise the real BullMQ integration with a fake AI provider. CI sets both variables.

The Playwright workflow uses the real frontend, NestJS API, PostgreSQL, and a local SMTP mailbox. Apply migrations to a disposable database, then run the following commands. CI provisions this database automatically.

```sh
npx playwright install chromium
E2E_DATABASE_URL=<connection-url> E2E_REDIS_URL=<redis-url> npm run test:e2e --workspace @taskflow/web
```

## Release

See the [release runbook](docs/release.md) for hosting configuration, migration ordering, staging smoke checks, and recovery.
