import {
  BadGatewayException, GatewayTimeoutException, HttpException, HttpStatus, Injectable, ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiRequestKind, AiTaskStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma.service';
import { AiProvider, InvalidProviderOutput } from './ai-provider';

function limitSetting(config: ConfigService, name: string, fallback: number, maximum: number) {
  const value = Number(config.get<string>(name)?.toString().trim() || fallback);
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum}`);
  }
  return value;
}

@Injectable()
export class AiRequestsService {
  private readonly dailyLimit: number;
  private readonly timeoutMs: number;

  constructor(config: ConfigService, private readonly db: PrismaService, private readonly provider: AiProvider) {
    this.dailyLimit = limitSetting(config, 'AI_DAILY_LIMIT', 20, 1000);
    this.timeoutMs = limitSetting(config, 'AI_TIMEOUT_MS', 15000, 60000);
  }

  // Run inside the caller's authorized organization write transaction.
  async reserve(
    tx: Prisma.TransactionClient,
    data: { organizationId: string; projectId: string; actorId: string; kind: AiRequestKind },
  ) {
    if (!this.provider.isConfigured()) throw new ServiceUnavailableException('AI generation is unavailable');
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const used = await tx.aiTaskRequest.count({ where: { organizationId: data.organizationId, createdAt: { gte: today } } });
    if (used >= this.dailyLimit) {
      const resetsAt = new Date(today.getTime() + 86400000).toISOString();
      throw new HttpException({ message: 'Daily AI generation limit reached', resetsAt }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return tx.aiTaskRequest.create({ data, select: { id: true } });
  }

  async run<T>(
    id: string, work: (signal: AbortSignal) => Promise<unknown>, parse: (value: unknown) => T | undefined,
  ): Promise<T> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let onTimeout!: () => void;
    const timedOut = new Promise<never>((_, reject) => {
      onTimeout = () => reject(signal.reason);
      signal.addEventListener('abort', onTimeout, { once: true });
    });
    try {
      const output = await Promise.race([work(signal), timedOut]);
      const result = parse(output);
      if (result === undefined) throw new InvalidProviderOutput();
      return result;
    } catch (error) {
      if (signal.aborted) {
        await this.finish(id, AiTaskStatus.TIMED_OUT);
        throw new GatewayTimeoutException('AI generation timed out. Please try again.');
      }
      if (error instanceof InvalidProviderOutput) {
        await this.finish(id, AiTaskStatus.INVALID_OUTPUT);
        throw new BadGatewayException('AI returned incomplete or invalid results. Please try again.');
      }
      await this.finish(id, AiTaskStatus.PROVIDER_FAILED);
      throw new BadGatewayException('AI generation failed. Please try again.');
    } finally {
      signal.removeEventListener('abort', onTimeout);
    }
  }

  async finish(id: string, status: AiTaskStatus) {
    await this.db.aiTaskRequest.updateMany({
      where: { id, status: AiTaskStatus.PENDING }, data: { status, completedAt: new Date() },
    });
  }
}
