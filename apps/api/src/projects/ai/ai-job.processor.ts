import { Injectable, NotFoundException } from '@nestjs/common';
import { AiRequestKind, AiTaskStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { OrganizationScope } from '../../organizations/organization-scope';
import { Telemetry } from '../../observability/telemetry';
import { PrismaService } from '../../prisma.service';
import { type ReportDates, weeklyReport } from '../weekly-report';
import { parseClientReport } from './client-report.schema';
import { AiProvider } from './ai-provider';
import {
  AiJobError, AiRequestsService, jobBackoffMs, leaseDurationMs, maxJobAttempts, requireAiProject, resultLifetimeMs,
} from './ai-requests.service';
import { parseProjectInsights } from './project-insight.schema';
import { insightSnapshot, presentInsight } from './project-insights.service';
import { parseDrafts } from './task-draft.schema';

@Injectable()
export class AiJobProcessor {
  constructor(
    private readonly db: PrismaService, private readonly scope: OrganizationScope,
    private readonly requests: AiRequestsService, private readonly provider: AiProvider,
    private readonly telemetry: Telemetry,
  ) {}

  // Return only an instruction to BullMQ. Prompts and results never enter Redis.
  async process(id: string): Promise<'done' | 'retry'> {
    const now = new Date();
    const claimToken = randomUUID();
    const claimed = await this.db.aiTaskRequest.updateMany({
      where: {
        id, jobExpiresAt: { gt: now }, attempts: { lt: maxJobAttempts },
        OR: [
          { status: AiTaskStatus.PENDING },
          { status: AiTaskStatus.RUNNING, leaseUntil: { lte: now } },
        ],
      },
      data: {
        status: AiTaskStatus.RUNNING, attempts: { increment: 1 }, availableAt: null, claimToken,
        leaseUntil: new Date(now.getTime() + leaseDurationMs),
      },
    });
    if (!claimed.count) return 'done';
    const job = await this.db.aiTaskRequest.findUniqueOrThrow({ where: { id } });
    const context = { requestId: job.correlationId ?? undefined, jobId: id, attempt: job.attempts };
    const path = { orgId: job.organizationId, projectId: job.projectId };
    const claim = { id, status: AiTaskStatus.RUNNING, claimToken };
    this.telemetry.record('job_running', context);

    try {
      const { insights, clientReport } = await this.scope.read(job.actorId, path.orgId, async (tx, membership) => {
        if (job.kind === AiRequestKind.PROJECT_INSIGHTS) return { insights: await insightSnapshot(tx, path) };
        if (job.kind === AiRequestKind.WEEKLY_CLIENT_REPORT) {
          if (!job.jobInput) throw new AiJobError('INTERRUPTED');
          const dates = JSON.parse(job.jobInput) as ReportDates;
          return { clientReport: await weeklyReport(tx, path, dates, membership.organization.timezone) };
        }
        await requireAiProject(tx, path);
        return {};
      });

      let jobResult: Prisma.InputJsonObject;
      let draftCount: number | undefined;
      if (clientReport) {
        const introduction = await this.requests.run(
          (signal) => this.provider.generateClientReport(clientReport.summary, signal), parseClientReport,
        );
        jobResult = { introduction, revision: clientReport.revision };
      } else if (insights) {
        const report = insights.input.metrics.total ? await this.requests.run(
          (signal) => this.provider.generateProjectInsights(insights.input, signal),
          (value) => parseProjectInsights(value, insights.input.tasks),
        ) : null;
        const ids = new Set(report ?
          [...report.suggestedPriorities, ...report.potentialDelays].map(({ taskId }) => taskId) : []);
        jobResult = { ...presentInsight(insights), report, taskReferences: insights.input.tasks.filter(({ id }) => ids.has(id)) };
      } else {
        const description = job.jobInput;
        if (!description) throw new AiJobError('INTERRUPTED');
        const drafts = await this.requests.run((signal) => this.provider.generateTaskDrafts(description, signal), parseDrafts);
        draftCount = drafts.length;
        jobResult = { requestId: id, drafts };
      }

      const saved = await this.scope.write(job.actorId, path.orgId, async (tx) => {
        if (insights) {
          const latest = await insightSnapshot(tx, path);
          if (latest.revision !== insights.revision) throw new AiJobError('INTERRUPTED', 'PROJECT_CHANGED');
        } else await requireAiProject(tx, path);
        const completedAt = new Date();
        return tx.aiTaskRequest.updateMany({
          where: { ...claim, jobExpiresAt: { gt: completedAt } },
          data: {
            status: AiTaskStatus.SUCCEEDED, completedAt, jobResult, draftCount,
            resultExpiresAt: new Date(completedAt.getTime() + resultLifetimeMs),
            leaseUntil: null, claimToken: null, jobInput: null,
          },
        });
      });
      if (saved.count) this.telemetry.record('job_completed', context);
      return 'done';
    } catch (error) {
      const failure = error instanceof AiJobError ? error : error instanceof NotFoundException ?
        new AiJobError('INTERRUPTED', 'ACCESS_REVOKED') : new AiJobError('PROVIDER_FAILED', 'INTERNAL');
      const failureTime = new Date();
      const nextAttempt = new Date(failureTime.getTime() + jobBackoffMs * 2 ** (job.attempts - 1));
      const retry = failure.retryable && job.attempts < maxJobAttempts && job.jobExpiresAt && nextAttempt < job.jobExpiresAt;
      const changed = await this.db.aiTaskRequest.updateMany({
        where: claim,
        data: {
          status: retry ? AiTaskStatus.PENDING : failure.status,
          availableAt: retry ? nextAttempt : null, completedAt: retry ? null : failureTime,
          leaseUntil: null, claimToken: null, jobInput: retry ? undefined : null,
          jobError: retry ? null : failure.code,
        },
      });
      if (!changed.count) return 'done';
      const expected = failure.code === 'ACCESS_REVOKED' || failure.code === 'PROJECT_CHANGED';
      this.telemetry.record(retry ? 'job_retry' : 'job_failed', { ...context, code: failure.code },
        retry || expected ? 'warn' : 'error');
      return retry ? 'retry' : 'done';
    }
  }
}
