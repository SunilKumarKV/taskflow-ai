import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as Sentry from '@sentry/node';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const eventNames = [
  'api_started', 'worker_started', 'request_failed', 'job_queued', 'job_running',
  'job_completed', 'job_retry', 'job_failed', 'queue_unavailable', 'startup_failed',
  'project_created', 'ai_drafts_approved', 'invitation_accepted', 'first_task_moved_to_done',
] as const;
type EventName = typeof eventNames[number];
type Context = { organizationId?: string; requestId?: string; jobId?: string; attempt?: number; code?: string };
const safeCodes = new Set([
  'INVALID_OUTPUT', 'TIMED_OUT', 'PROVIDER_FAILED', 'ACCESS_REVOKED', 'PROJECT_CHANGED',
  'INTERRUPTED', 'INTERNAL', 'QUEUE_UNAVAILABLE', 'BOOTSTRAP',
]);

function safeId(value: unknown) {
  return typeof value === 'string' && uuid.test(value) ? value : undefined;
}

function safeCode(value: unknown) {
  return typeof value === 'string' && safeCodes.has(value) ? value : undefined;
}

export function requestId(request: Request): string {
  const existing = request.res?.getHeader('X-Request-Id');
  return safeId(existing) ?? randomUUID();
}

@Injectable()
export class Telemetry implements OnApplicationShutdown {
  private readonly enabled: boolean;

  constructor(config: ConfigService) {
    const dsn = config.get<string>('SENTRY_DSN')?.trim();
    this.enabled = Boolean(dsn);
    if (dsn && !Sentry.isInitialized()) {
      Sentry.init({
        dsn,
        defaultIntegrations: false,
        sendDefaultPii: false,
        tracesSampleRate: 0,
        beforeSend: (event) => ({
          type: undefined,
          event_id: event.event_id,
          timestamp: event.timestamp,
          level: 'error',
          message: 'TaskFlow operational error',
          tags: {
            event: eventNames.find((name) => name === event.tags?.event),
            requestId: safeId(event.tags?.requestId),
            jobId: safeId(event.tags?.jobId),
            code: safeCode(event.tags?.code),
          },
        }),
      });
    }
  }

  record(event: EventName, context: Context = {}, level: 'info' | 'warn' | 'error' = 'info') {
    // Never accept exception objects, request bodies, or provider payloads.
    const identifiers = {
      requestId: safeId(context.requestId),
      jobId: safeId(context.jobId),
      code: safeCode(context.code),
    };
    process.stdout.write(JSON.stringify({
      time: new Date().toISOString(), level, event, ...identifiers, organizationId: safeId(context.organizationId),
      attempt: Number.isInteger(context.attempt) ? context.attempt : undefined,
    }) + '\n');
    if (level === 'error' && this.enabled) {
      Sentry.captureMessage('TaskFlow operational error', { level: 'error', tags: { event, ...identifiers } });
    }
  }

  async onApplicationShutdown() {
    if (this.enabled) await Sentry.flush(1500);
  }
}
