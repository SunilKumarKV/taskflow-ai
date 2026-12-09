# TaskFlow AI portfolio guide

## Demo recordings

- [Owner session](demo/owner.webm) shows registration, sending an invitation, moving a card, and reviewing and approving an AI draft.
- [Teammate session](demo/teammate.webm) shows invitation acceptance and the board updating after the owner moves the card.

Both clips come from the same run with synthetic data and fake AI output. Download the WebM files if your viewer does not play them inline.

## Seed and record the local demo

The Playwright workflow doubles as the demo seed. It registers synthetic owner and teammate accounts under `example.test`, creates a Studio organization, a workspace named Design team and a Product launch board, then adds a milestone task and an approved AI draft. Each run uses a unique suffix. The workflow also creates a second organization to check isolation. Never point it at a shared or production database.

After installing dependencies and starting the Compose services as described in the [README](../README.md#local-setup), use a fresh local database. The commands below assume the unmodified Compose credentials and ports. Adjust them if your local settings differ.

```sh
docker compose exec -T db createdb -U taskflow taskflow_demo
export E2E_DATABASE_URL='postgresql://taskflow:change-me@127.0.0.1:5434/taskflow_demo?schema=public'
export E2E_REDIS_URL='redis://127.0.0.1:6379'
DATABASE_URL="$E2E_DATABASE_URL" npm run db:migrate
npx playwright install chromium
PORTFOLIO_VIDEO=1 npm run test:e2e -w @taskflow/web
```

Create the database once. Rerun the workflow to seed a fresh organization without reusing account addresses. Playwright starts and stops the app, worker, and local test mailbox and writes both browser recordings under `apps/web/test-results`. Omit `PORTFOLIO_VIDEO=1` when you only need to run the workflow. The demo uses local SMTP and a deterministic fake AI provider with the real NestJS API, PostgreSQL, Redis, and BullMQ worker.

## Demo script

1. **Invite a teammate.** Sign in as the owner and open **Invitations**. Send a member invitation to a second verified account. In a separate browser profile, sign in as the teammate, open **Accept invitation**, and enter the code from the test mailbox. Invitations grant organization membership. For a workspace team assignment, use [OpenAPI](http://localhost:3000/docs) as an owner or admin. Create a team under the workspace, look up the accepted member in the organization members endpoint, and add that user with the team members endpoint.
2. **Show a live board update.** Open **Product launch** in both sessions with **Publish the first milestone** in **To do**. In the owner session, choose **Move**, select **In progress**, and confirm. In the teammate session, watch the same card move without refreshing.
3. **Review an AI draft.** Open **Generate tasks**, enter “Prepare and review a launch plan,” and choose **Generate drafts**. The worker produces two demo suggestions. Rename the first to “Approve the release checklist,” deselect “Schedule a review,” and save. Return to the board and reload. Only the approved draft should appear as a new task.

## Resume bullet

- Built a multi-tenant React and NestJS project management app with organization-scoped REST and Socket.IO access, retry-safe BullMQ jobs, and a human approval workflow for Gemini-generated tasks.

## Interview talking points

1. **Organization isolation.** Explain how verified membership is checked at the service boundary and how queries constrain records by organization and project. The integration tests use known IDs from a second organization to exercise denied access. Socket.IO checks access before joining rooms and handles revoked access.
2. **Retry-safe background jobs.** Walk through the PostgreSQL reservation and job record, BullMQ delivery, and worker claim. Retries reuse one reservation, and repeated delivery of a finished job leaves the saved result intact.
3. **AI drafts and human review.** The worker validates structured provider output against a draft schema. The user can edit and select drafts. A separate authorized approval action creates the chosen tasks and returns them to the board.

## Hosted verification

For a hosted demo, follow the [release runbook](release.md#live-staging-checklist). The local workflow verifies application behavior with test adapters. Real SMTP delivery, Gemini credentials and responses, and same-site HTTPS cookies and WebSocket connections require authorized staging.
