# Pilot activation and weekly usage

Run the internal CLI with an authorized PostgreSQL reporting connection and an export of TaskFlow's structured application logs. The CLI starts a read-only transaction. Use a database role with SELECT access to Organization, Project, ProjectActivity, TaskCompletion, OrganizationFirstTaskDone, and AiTaskRequest. The tool exposes no HTTP endpoint.

```sh
npm run build -w @taskflow/api
npm run --silent report:pilot-usage -w @taskflow/api -- \
  --from 2026-11-01 --through 2026-11-30 --asOf 2026-11-15 \
  --pilot 10000000-0000-4000-8000-000000000001=2026-11-01 \
  --pilot 10000000-0000-4000-8000-000000000002=2026-11-10 \
  --events /absolute/path/to/pilot-events.jsonl
```

Set `PILOT_REPORT_DATABASE_URL` in the process environment before running the report. Supply each pilot explicitly as an organization UUID and onboarding date. The database has no pilot enrollment timestamp, so take dates from the enrollment record used to manage the pilot. The inclusive cohort dates filter these supplied onboarding dates. Use UTC calendar dates throughout. Optional `--asOf` sets the observation cutoff to midnight UTC on that date. It defaults to the current instant.

Export the existing JSON log lines without delivery-system prefixes. The CLI reads the existing `time`, `event`, and `organizationId` fields and uses observations at or before the cutoff. An empty file can be used when there are no available logs, in which case invitation acceptance cannot be established. Keep the log export in the approved reporting environment.

## Metrics

| Metric | Window and evidence |
| --- | --- |
| Project created | During days 1–7. A project creation timestamp, project creation activity, or structured creation event qualifies. |
| Teammate accepted | During days 1–7. An `invitation_accepted` event records a new membership through invitation acceptance. Pending invitations and existing members do not qualify. |
| First task completed | During days 1–7. Use the earliest recorded completion, first move to Done marker, or corresponding structured event. A task created directly in Done can qualify through completion history. A completion recorded before onboarding does not qualify. |
| Activation | All three milestones in days 1–7. |
| Retention | Any supported core action in days 8–14. The report lists each observed action type once. |

Day 1 begins at midnight UTC on the onboarding date. Day 8 begins exactly seven days later and belongs to retention. Day 15 begins exactly fourteen days later and is outside retention. A window remains `pending` until its end, even if qualifying activity is already visible.

Supported core actions are project creation, task creation, task updates, task moves, task comments, task completion, AI draft approval, and invitation acceptance. Evidence comes from project activity records, task completion records, first-move markers, AI approval records, and the matching structured events. Read-only actions, sign-ins, and viewing boards are outside the metric.

## Coverage

Invitation acceptance depends on log export coverage. Its acceptance transaction consumes the invitation, and existing membership rows lack an acceptance timestamp. A missing event therefore means no observed acceptance. Database evidence can also be incomplete for historical work. Project deletion removes its task completion history, older tasks may predate completion tracking, and log retention may omit historical actions. As-of cutoffs filter available records by timestamp and cannot recover deleted history.

Output includes selected organization IDs, dates, booleans, statuses, and action names. Emails, names, task content, and client briefs are excluded.
