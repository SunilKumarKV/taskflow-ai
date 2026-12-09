# TaskFlow AI release runbook

The repository defines Vercel, a Render API, a separate Render worker, managed PostgreSQL, and Render Key Value for BullMQ. The Render blueprint disables automatic deploys on the application services. Configure the Vercel production project to prevent automatic production deployments from Git, or leave it unlinked until the approved rollout. Only deploy approved commits.

## Hosting setup

- **Vercel**. Use the repository root as the Root Directory, select Node.js 22.x, and use the checked-in Vite build and SPA fallback. Set `VITE_API_URL` for each environment to its public HTTPS API origin. The variable is public and is built into the browser bundle. Rebuild when it changes. [Vercel configuration](https://vercel.com/docs/project-configuration/vercel-json)
- **Render**. Review the paid plans and region in `render.yaml` before applying the Blueprint. Set the API's public custom domain separately. The API and worker share a direct managed PostgreSQL connection, plus the internal Redis-compatible Key Value connection. Public database and Redis access are disabled in the blueprint. The worker has time to drain on shutdown. [Render Blueprint reference](https://render.com/docs/blueprint-spec)
- **Session domains**. Use HTTPS frontend and API hostnames under the same registrable domain, for example `app.example.com` and `api.example.com`. Set `FRONTEND_ORIGIN=https://app.example.com` exactly. The host-only refresh cookie uses `Secure`, `HttpOnly`, `SameSite=Strict`, and `Path=/auth`. Arbitrary Vercel preview domains paired with a Render subdomain are unsuitable for the browser session flow. Socket.IO connects directly to the API over WSS.

## Environment variables

Set private values in the hosting dashboards or secret manager. Keep the API and worker on the same environment's database and queue.

| Variable | Where to set it | Purpose |
| --- | --- | --- |
| `VITE_API_URL` | Vercel | Public HTTPS API origin |
| `VITE_SUPPORT_EMAIL` | Vercel, optional | Public feedback mailbox. Rebuild the frontend after changing it |
| `NODE_ENV`, `NODE_VERSION` | Render runtime group | Production mode and Node.js 22 |
| `PORT` | Render API | Render assigns the listening port |
| `FRONTEND_ORIGIN` | Render runtime group, manually | Exact approved HTTPS frontend origin for CORS, auth CSRF checks, and Socket.IO |
| `DATABASE_URL`, `REDIS_URL` | Render Blueprint | Internal managed service connections |
| `REALTIME_DATABASE_URL` | Render API, optional | Direct PostgreSQL connection if the primary URL uses transaction pooling |
| `AUTH_JWT_SECRET` | Render runtime group | Blueprint generates a secret. Preserve it across routine releases |
| `AUTH_SMTP_URL`, `AUTH_MAIL_FROM` | Render API | Environment-specific mail transport and verified sender |
| `GEMINI_API_KEY` | Render runtime group, manually | Server-only Gemini credential. The API checks availability and the worker calls Gemini |
| `GEMINI_MODEL`, `AI_DAILY_LIMIT`, `AI_TIMEOUT_MS` | Render runtime group, optional | Override the model or 15,000 ms timeout, or cap the per-organization daily AI allowance below its plan limit |
| `AI_QUEUE_PREFIX` | Render runtime group | Same prefix on both processes. Use a distinct prefix for staging |
| `SENTRY_DSN` | Render runtime group, optional | Backend operational errors. Use separate staging and production projects |

## Staging and rollout

Create separate staging resources with distinct names and environment group, database, Redis instance, JWT secret, mail transport and Gemini key. Use a dedicated staging branch or deploy a specific candidate SHA. Use stable same-site HTTPS staging domains and synthetic data. Run CI before any staging deployment.

1. Record the current deployed API, worker and Vercel commit SHAs. Confirm a recent restorable database backup or point-in-time recovery point. Review migrations for compatibility with both the currently running version and the candidate.
2. Manually deploy the candidate API on Render. Its **pre-deploy** step is the only migration runner for the environment. It runs `npm run db:migrate` once for the API release, before startup. A failed step blocks that API deploy. The worker, Vercel, application starts, and replica restarts perform no migration. Do not independently run migrations while the hook is enabled. If the hook is unavailable, use one authorized release runner with direct database access and disable the duplicate hook. [Render deploy lifecycle](https://render.com/docs/deploys)
3. Confirm the API starts with `npm run start:api -w @taskflow/api` and returns HTTP 200 from `/health/ready` with PostgreSQL and Redis both up. Then deploy the worker from the **same SHA**, using `npm run start:worker -w @taskflow/api`. Check for its structured startup log. Readiness checks dependencies and the job smoke confirms a worker is consuming.
4. Deploy the matching Vercel build. Run the live checklist below. Production rollout requires separate approval.

## Live staging checklist

These checks require approved staging URLs, a test mailbox, and test users. Use DevTools or a local script without copying tokens, cookies, email codes, or credentials into shared logs.

| Check | Expected result |
| --- | --- |
| HTTPS and routing | Both certificates are valid. HTTP redirects to HTTPS. Refresh a deep project URL and confirm the React app loads. API `/health/ready` returns 200 with both dependencies up. |
| Session refresh | Register and verify a test user, sign in, and reload with the session established. The browser sends the secure refresh cookie and receives 200 from `POST /auth/refresh`. Confirm that the cookie rotates and logout invalidates refresh. |
| CORS and CSRF | Preflight from the exact staging frontend receives its origin and credentials allowance. An unapproved origin receives no allowance. A refresh request with the staging cookie and no `X-CSRF-Protection: 1`, or with a foreign Origin, returns 403. |
| Socket.IO | Observe WSS handshake and authorized room acknowledgement from the staging frontend. Confirm a task event reaches another authorized session and a foreign-organization test user cannot subscribe. |
| Worker and AI | Queue a synthetic draft request, capture the job ID, poll to completion, approve one edited draft, and reload the board. Correlate the queue and completion logs by ID. Confirm a second organization cannot read the job. |

## Rollback and recovery

If an app release fails, stop the rollout and restore the recorded compatible API, worker, and frontend versions as a set. Pause the worker when changing queue compatibility. Keep the applied schema for an app-only rollback if it remains compatible. A failed migration requires inspecting the migration history and SQL before using `prisma migrate resolve` or applying a corrective migration. Never mark a migration applied without confirming its effects.

When a database restore is required, record the incident time and recovery point and pause API writes and worker processing. Restore into a **new** isolated database using Render point-in-time recovery or a verified export. For a custom-format dump, run the following from an approved environment with access to the new database. Supply the URL through a protected environment variable.

```sh
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$RESTORE_DATABASE_URL" taskflow.dump
```

Validate migration history, row counts, login, tenant isolation and a representative project against the restored database. Point both API and worker at the verified restore and use a fresh Redis namespace so old deliveries cannot mix with restored data. Review restored pending jobs before starting the worker, since they may have run after the recovery point. Keep the original database intact until recovery is signed off. [Render PostgreSQL backup and recovery](https://render.com/docs/postgresql-backups)
