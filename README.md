# TaskFlow AI

TaskFlow AI is a small monorepo with a React + TypeScript frontend and a NestJS
API. PostgreSQL is used for database connectivity through Prisma.

## Prerequisites

- Node.js 22 or later and npm
- Docker Compose

## Local setup

From the repository root:

```sh
cp .env.example .env
npm install
npm run db:up
npm run dev
```

The frontend is available at <http://localhost:5173> and the API health check
at <http://localhost:3000/health>. The frontend reads the backend base URL from
`VITE_API_URL` in the root `.env`. The API reads `DATABASE_URL` from that same
file. PostgreSQL is published on port `5434` by default; update both
`POSTGRES_PORT` and the port in `DATABASE_URL` if you need a different port.
Update `DATABASE_URL` if you change the sample PostgreSQL credentials.

`npm run db:down` stops the local database. To remove its persisted data as
well, run `docker compose down --volumes`.

## Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

The health endpoint returns `{"status":"ok"}` when PostgreSQL is reachable and
HTTP 503 with a generic error when it is not. The landing screen displays the
API connection state.
