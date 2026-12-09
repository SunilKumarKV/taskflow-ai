import {
  HttpException, HttpStatus, Injectable, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiRequestKind, AiTaskStatus, Prisma } from '@prisma/client';
import { OrganizationScope } from '../../organizations/organization-scope';
import { Telemetry } from '../../observability/telemetry';
import type { ProjectPath } from '../project.dto';
import { AiProvider, InvalidProviderOutput } from './ai-provider';

export const maxJobAttempts = 3;
export const jobBackoffMs = 500;
export const jobLifetimeMs = 15 * 60_000;
export const resultLifetimeMs = 24 * 60 * 60_000;
export const leaseDurationMs = 90_000;

const failures = {
  INVALID_OUTPUT: 'AI returned incomplete or invalid results. Please try again.',
  TIMED_OUT: 'AI generation timed out. Please try again.',
  PROVIDER_FAILED: 'AI generation failed. Please try again.',
  INTERRUPTED: 'This AI request could not finish. Submit a new request.',
} as const;

type Failure = keyof typeof failures;

export class AiJobError extends Error {
  constructor(readonly status: Failure, readonly code: string = status) { super(status); }
  get retryable() { return this.status === 'TIMED_OUT' || this.status === 'PROVIDER_FAILED'; }
}

function limitSetting(config: ConfigService, name: string, fallback: number, maximum: number) {
  const value = Number(config.get<string>(name)?.toString().trim() || fallback);
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum}`);
  }
  return value;
}

export async function requireAiProject(tx: Prisma.TransactionClient, path: ProjectPath) {
  const project = await tx.project.findUnique({
    where: { organizationId_id: { organizationId: path.orgId, id: path.projectId } },
    select: { name: true, description: true },
  });
  if (!project) throw new NotFoundException('Project not found');
  return project;
}

@Injectable()
export class AiRequestsService {
  private readonly dailyLimit: number;
  private readonly timeoutMs: number;

  constructor(
    config: ConfigService, private readonly provider: AiProvider,
    private readonly scope: OrganizationScope, private readonly telemetry: Telemetry,
  ) {
    this.dailyLimit = limitSetting(config, 'AI_DAILY_LIMIT', 20, 1000);
    this.timeoutMs = limitSetting(config, 'AI_TIMEOUT_MS', 15000, 60000);
  }

  // The durable request doubles as a queue outbox. Only the API reserves quota.
  async enqueue(actorId: string, path: ProjectPath, kind: AiRequestKind, correlationId: string, jobInput?: string) {
    const job = await this.scope.write(actorId, path.orgId, async (tx) => {
      await requireAiProject(tx, path);
      if (kind === AiRequestKind.PROJECT_INSIGHTS && !await tx.task.count({
        where: { organizationId: path.orgId, projectId: path.projectId },
      })) return null;
      if (!this.provider.isConfigured()) throw new ServiceUnavailableException('AI generation is unavailable');
      const now = new Date();
      const today = new Date(now);
      today.setUTCHours(0, 0, 0, 0);
      const used = await tx.aiTaskRequest.count({ where: { organizationId: path.orgId, createdAt: { gte: today } } });
      if (used >= this.dailyLimit) {
        const resetsAt = new Date(today.getTime() + 86400000).toISOString();
        throw new HttpException({ message: 'Daily AI generation limit reached', resetsAt }, HttpStatus.TOO_MANY_REQUESTS);
      }
      return tx.aiTaskRequest.create({
        data: {
          actorId, organizationId: path.orgId, projectId: path.projectId, kind, correlationId, jobInput,
          availableAt: now, jobExpiresAt: new Date(now.getTime() + jobLifetimeMs),
        },
        select: { id: true },
      });
    });
    if (!job) return null;
    this.telemetry.record('job_queued', { requestId: correlationId, jobId: job.id });
    return { jobId: job.id, state: 'queued' as const };
  }

  status(actorId: string, path: ProjectPath, jobId: string) {
    return this.scope.read(actorId, path.orgId, async (tx) => {
      await requireAiProject(tx, path);
      const job = await tx.aiTaskRequest.findUnique({
        where: {
          id: jobId, organizationId: path.orgId, projectId: path.projectId, actorId, correlationId: { not: null },
        },
        select: {
          id: true, status: true, kind: true, jobResult: true, resultExpiresAt: true, jobExpiresAt: true, jobError: true,
        },
      });
      if (!job) throw new NotFoundException('AI job not found');
      const identity = { jobId: job.id, kind: job.kind };
      if (job.status === AiTaskStatus.SUCCEEDED) {
        if (job.jobResult && job.resultExpiresAt && job.resultExpiresAt > new Date()) {
          return { ...identity, state: 'completed', result: job.jobResult };
        }
        return { ...identity, state: 'failed', error: 'This AI result expired. Submit a new request.' };
      }
      if (job.status === AiTaskStatus.PENDING || job.status === AiTaskStatus.RUNNING) {
        if (job.jobExpiresAt && job.jobExpiresAt <= new Date()) {
          return { ...identity, state: 'failed', error: failures.INTERRUPTED };
        }
        return { ...identity, state: job.status === AiTaskStatus.RUNNING ? 'running' : 'queued' };
      }
      const error = job.jobError === 'PROJECT_CHANGED' ?
        'Project data changed during generation. Generate a fresh report.' : failures[job.status];
      return { ...identity, state: 'failed', error };
    });
  }

  async run<T>(work: (signal: AbortSignal) => Promise<unknown>, parse: (value: unknown) => T | undefined): Promise<T> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let onTimeout!: () => void;
    const timedOut = new Promise<never>((_, reject) => {
      onTimeout = () => reject(signal.reason);
      signal.addEventListener('abort', onTimeout, { once: true });
    });
    try {
      const result = parse(await Promise.race([work(signal), timedOut]));
      if (result === undefined) throw new InvalidProviderOutput();
      return result;
    } catch (error) {
      if (signal.aborted) throw new AiJobError('TIMED_OUT');
      if (error instanceof InvalidProviderOutput) throw new AiJobError('INVALID_OUTPUT');
      throw new AiJobError('PROVIDER_FAILED');
    } finally {
      signal.removeEventListener('abort', onTimeout);
    }
  }
}
