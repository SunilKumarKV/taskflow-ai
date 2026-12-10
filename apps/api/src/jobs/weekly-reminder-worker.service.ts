import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import { Telemetry } from '../observability/telemetry';
import { type ReminderJob, WeeklyReminderService } from '../projects/weekly-reminder.service';
import { redisConnection } from './redis';

@Injectable()
export class WeeklyReminderWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly writer: ReturnType<typeof redisConnection>;
  private readonly reader: ReturnType<typeof redisConnection>;
  private queue?: Queue<ReminderJob>;
  private worker?: Worker<ReminderJob>;
  private timer?: NodeJS.Timeout;
  private dispatch?: Promise<void>;
  private stopped = false;
  private degraded = false;

  constructor(
    private readonly config: ConfigService, private readonly reminders: WeeklyReminderService, private readonly telemetry: Telemetry,
  ) {
    this.writer = redisConnection(config);
    this.reader = redisConnection(config, true);
  }

  onApplicationBootstrap() {
    const prefix = this.config.get<string>('AI_QUEUE_PREFIX') || 'taskflow';
    const name = 'weekly-report-reminders';
    this.queue = new Queue(name, { prefix, connection: this.writer, defaultJobOptions: {
      attempts: 3, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: true, removeOnFail: true,
    } });
    this.worker = new Worker(name, async ({ data }) => {
      try {
        await this.reminders.deliver(data);
      } catch {
        this.telemetry.record('job_failed', { code: 'INTERNAL' }, 'error');
        throw new Error('Weekly report reminder job failed');
      }
    }, { prefix, connection: this.reader });
    this.queue.on('error', () => this.unavailable());
    this.worker.on('error', () => this.unavailable());
    this.tick();
  }

  private tick() {
    if (this.stopped) return;
    this.dispatch = this.reminders.dueJobs(new Date()).then(async (jobs) => {
      if (jobs.length) await this.queue?.addBulk(jobs.map((data) => ({
        name: 'deliver', data, opts: { jobId: `${data.projectId}-${data.due}` },
      })));
      this.degraded = false;
    }).catch(() => this.unavailable()).finally(() => {
      if (!this.stopped) this.timer = setTimeout(() => this.tick(), 15_000);
    });
  }

  private unavailable() {
    if (this.degraded || this.stopped) return;
    this.degraded = true;
    this.telemetry.record('queue_unavailable', { code: 'QUEUE_UNAVAILABLE' }, 'error');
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
}
