# TaskFlow AI

TaskFlow AI is a TypeScript monorepo with a React + Vite web app in `apps/web`
and a NestJS API in `apps/api`. The API uses Prisma to connect to PostgreSQL.

## Prerequisites

- Node.js 22 or later and npm
- Docker Compose

## Local setup

From the repository root:

```sh
cp .env.example .env
npm ci
npm run db:up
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

## Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

GitHub Actions runs lint, type-check, tests, and builds on pushes to `main` and
pull requests.
