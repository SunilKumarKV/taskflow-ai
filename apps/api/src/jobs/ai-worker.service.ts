import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiTaskStatus, Prisma } from '@prisma/client';
import { Queue, Worker } from 'bullmq';
import { Telemetry } from '../observability/telemetry';
import { PrismaService } from '../prisma.service';
import { AiJobProcessor } from '../projects/ai/ai-job.processor';
import { jobBackoffMs, maxJobAttempts } from '../projects/ai/ai-requests.service';
import { redisConnection } from './redis';

type QueueData = { id: string };

@Injectable()
export class AiWorkerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly writer: ReturnType<typeof redisConnection>;
  private readonly reader: ReturnType<typeof redisConnection>;
  private queue?: Queue<QueueData, void, 'generate'>;
  private worker?: Worker<QueueData, void, 'generate'>;
  private timer?: NodeJS.Timeout;
  private dispatch?: Promise<void>;
  private stopped = false;
  private degraded = false;

  constructor(
    private readonly config: ConfigService, private readonly db: PrismaService,
    private readonly processor: AiJobProcessor, private readonly telemetry: Telemetry,
  ) {
    this.writer = redisConnection(config);
    this.reader = redisConnection(config, true);
  }

  onApplicationBootstrap() {
    const prefix = this.config.get<string>('AI_QUEUE_PREFIX') || 'taskflow';
    this.queue = new Queue('ai-generation', { connection: this.writer, prefix, defaultJobOptions: {
      attempts: maxJobAttempts,
      backoff: { type: 'exponential', delay: jobBackoffMs },
      removeOnComplete: true,
      removeOnFail: true,
    } });
    this.worker = new Worker('ai-generation', async ({ data }) => {
      try {
        if (await this.processor.process(data.id) === 'done') return;
      } catch {
        this.telemetry.record('job_failed', { jobId: data.id, code: 'INTERNAL' }, 'error');
      }
      // Only a fixed error string may become part of BullMQ metadata.
      throw new Error('AI job attempt failed');
    }, { connection: this.reader, prefix, concurrency: 2, maxStalledCount: 1 });
    this.queue.on('error', () => this.unavailable());
    this.worker.on('error', () => this.unavailable());
    this.telemetry.record('worker_started');
    this.tick();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.dispatch;
    await this.worker?.close();
    await this.queue?.close();
    this.reader.disconnect();
    this.writer.disconnect();
  }

  private tick() {
    if (this.stopped) return;
    this.dispatch = this.reconcile().then(() => { this.degraded = false; })
      .catch(() => this.unavailable()).finally(() => {
        if (!this.stopped) this.timer = setTimeout(() => this.tick(), 500);
      });
  }

  private unavailable() {
    if (this.degraded || this.stopped) return;
    this.degraded = true;
    this.telemetry.record('queue_unavailable', { code: 'QUEUE_UNAVAILABLE' }, 'error');
  }

  private async reconcile() {
    const now = new Date();
    await this.db.aiTaskRequest.updateMany({
      where: {
        status: { in: [AiTaskStatus.PENDING, AiTaskStatus.RUNNING] },
        OR: [
          { jobExpiresAt: { lte: now } },
          { status: AiTaskStatus.RUNNING, leaseUntil: { lte: now }, attempts: { gte: maxJobAttempts } },
        ],
      },
      data: {
        status: AiTaskStatus.INTERRUPTED, completedAt: now, jobError: 'INTERRUPTED', jobInput: null,
        availableAt: null, leaseUntil: null, claimToken: null,
      },
    });
    await this.db.aiTaskRequest.updateMany({
      where: { resultExpiresAt: { lte: now }, jobResult: { not: Prisma.DbNull } },
      data: { jobResult: Prisma.DbNull },
    });

    const pending = await this.db.aiTaskRequest.findMany({
      where: {
        jobExpiresAt: { gt: now }, attempts: { lt: maxJobAttempts },
        OR: [
          { status: AiTaskStatus.PENDING, availableAt: { lte: now } },
          { status: AiTaskStatus.RUNNING, leaseUntil: { lte: now } },
        ],
      },
      select: { id: true }, orderBy: { createdAt: 'asc' }, take: 100,
    });
    if (pending.length) {
      await this.queue?.addBulk(pending.map(({ id }) => ({ name: 'generate', data: { id }, opts: { jobId: id } })));
    } else {
      await this.writer.ping();
    }
  }
}
