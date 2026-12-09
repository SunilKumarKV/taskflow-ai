# TaskFlow AI

TaskFlow AI is a TypeScript monorepo with a React + Vite web app in `apps/web`
and a NestJS API in `apps/api`. The API uses Prisma to connect to PostgreSQL.

## Prerequisites

- Node.js 22 or later and npm
- Docker Compose

## Local setup

From the repository root, copy the environment template and fill in its auth settings before starting the app. Generate `AUTH_JWT_SECRET` with `openssl rand -hex 32`. Set `AUTH_SMTP_URL` and `AUTH_MAIL_FROM` to enable email delivery.

```sh
cp .env.example .env
npm ci
npm run db:up
npx prisma migrate deploy --schema apps/api/prisma/schema.prisma
npm run dev
```

The frontend is available at <http://localhost:5173> and the API health check
at <http://localhost:3000/health>. OpenAPI documentation is available at
<http://localhost:3000/docs>. The web app reads the backend base URL from
`VITE_API_URL`; the API validates `DATABASE_URL`, `PORT`, and `FRONTEND_ORIGIN`
at startup. PostgreSQL is published on port `5434` by default; update both
`POSTGRES_PORT` and the port in `DATABASE_URL` if you need a different port.
Update `DATABASE_URL` if you change the sample PostgreSQL credentials.

`npm run db:down` stops the local database. To remove its persisted data as
well, run `docker compose down --volumes`.

## Verify connectivity

Open <http://localhost:5173>; the status badge should show **Connected**. The
API can also be checked directly:

```sh
curl --fail http://localhost:3000/health
```

It should return `{"status":"ok"}`. To verify the unavailable state, run
`npm run db:down` and refresh the web page; the badge should show
**Unavailable** and the health endpoint should return HTTP 503. Restore the
database with `npm run db:up`.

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

## Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

GitHub Actions runs lint, type-check, tests, and builds on pushes to `main` and
pull requests.

The auth integration suite uses a test email adapter and a real PostgreSQL database. CI
provides the database and applies migrations. To run it locally, apply the Prisma migrations
to a disposable PostgreSQL database, then run `AUTH_TEST_DATABASE_URL=<connection-url> npm test`.
The integration suite is skipped when that variable is unset.
