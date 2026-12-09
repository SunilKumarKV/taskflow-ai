import {
  BadGatewayException, BadRequestException, GatewayTimeoutException, HttpException, HttpStatus, Injectable,
  NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiTaskStatus, Prisma } from '@prisma/client';
import { OrganizationScope } from '../../organizations/organization-scope';
import { PrismaService } from '../../prisma.service';
import { PageQuery, ProjectPath } from '../project.dto';
import { ProjectsService } from '../projects.service';
import { AiProvider, InvalidProviderOutput } from './ai-provider';
import { AiRequestPath } from './ai-tasks.dto';
import { parseDrafts } from './task-draft.schema';

const historySelect = {
  id: true, actorId: true, status: true, draftCount: true, approvedCount: true,
  createdAt: true, completedAt: true, approvedAt: true,
} satisfies Prisma.AiTaskRequestSelect;

function limitSetting(config: ConfigService, name: string, fallback: number, maximum: number) {
  const value = Number(config.get<string>(name)?.toString().trim() || fallback);
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum}`);
  }
  return value;
}

@Injectable()
export class AiTasksService {
  private readonly dailyLimit: number;
  private readonly timeoutMs: number;

  constructor(
    config: ConfigService,
    private readonly db: PrismaService,
    private readonly scope: OrganizationScope,
    private readonly provider: AiProvider,
    private readonly projects: ProjectsService,
  ) {
    this.dailyLimit = limitSetting(config, 'AI_DAILY_LIMIT', 20, 1000);
    this.timeoutMs = limitSetting(config, 'AI_TIMEOUT_MS', 15000, 60000);
  }

  async generate(actorId: string, path: ProjectPath, description: string) {
    const organizationId = path.orgId;
    const projectId = path.projectId;
    const { id } = await this.scope.write(actorId, organizationId, async (tx) => {
      await this.requireProject(tx, path);
      if (!this.provider.isConfigured()) {
        throw new ServiceUnavailableException('AI task generation is unavailable');
      }
      const today = new Date();
      today.setUTCHours(0, 0, 0, 0);
      const used = await tx.aiTaskRequest.count({ where: { organizationId, createdAt: { gte: today } } });
      if (used >= this.dailyLimit) {
        const resetsAt = new Date(today.getTime() + 86400000).toISOString();
        throw new HttpException({ message: 'Daily AI generation limit reached', resetsAt }, HttpStatus.TOO_MANY_REQUESTS);
      }
      return tx.aiTaskRequest.create({ data: { organizationId, projectId, actorId }, select: { id: true } });
    });

    const signal = AbortSignal.timeout(this.timeoutMs);
    let onTimeout: () => void = () => undefined;
    const timedOut = new Promise<never>((_, reject) => {
      onTimeout = () => reject(signal.reason);
      signal.addEventListener('abort', onTimeout, { once: true });
    });
    let output: unknown;
    try {
      output = await Promise.race([this.provider.generateTaskDrafts(description, signal), timedOut]);
    } catch (error) {
      if (signal.aborted) {
        await this.finish(id, AiTaskStatus.TIMED_OUT);
        throw new GatewayTimeoutException('AI task generation timed out. Please try again.');
      }
      if (error instanceof InvalidProviderOutput) {
        await this.finish(id, AiTaskStatus.INVALID_OUTPUT);
        throw new BadGatewayException('AI returned incomplete or invalid task drafts. Please try again.');
      }
      await this.finish(id, AiTaskStatus.PROVIDER_FAILED);
      throw new BadGatewayException('AI task generation failed. Please try again.');
    } finally {
      signal.removeEventListener('abort', onTimeout);
    }

    const drafts = parseDrafts(output);
    if (!drafts) {
      await this.finish(id, AiTaskStatus.INVALID_OUTPUT);
      throw new BadGatewayException('AI returned incomplete or invalid task drafts. Please try again.');
    }

    try {
      await this.scope.write(actorId, organizationId, async (tx) => {
        await this.requireProject(tx, path);
        await tx.aiTaskRequest.update({
          where: { id, organizationId, projectId }, data: {
            status: AiTaskStatus.SUCCEEDED, draftCount: drafts.length, completedAt: new Date(),
          },
        });
      });
    } catch (error) {
      await this.finish(id, AiTaskStatus.INTERRUPTED);
      throw error;
    }
    return { requestId: id, drafts };
  }

  approve(actorId: string, path: AiRequestPath, input: unknown) {
    const drafts = parseDrafts({ drafts: input });
    if (!drafts) throw new BadRequestException('Selected task drafts are invalid');
    return this.projects.approveDraftTasks(actorId, path, path.requestId, drafts);
  }

  history(actorId: string, path: ProjectPath, { limit, offset }: PageQuery) {
    return this.scope.read(actorId, path.orgId, async (tx) => {
      await this.requireProject(tx, path);
      const where = { organizationId: path.orgId, projectId: path.projectId };
      const records = await tx.aiTaskRequest.findMany({
        where, select: historySelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: offset, take: limit,
      });
      const staleBefore = Date.now() - 120000;
      const items = records.map((record) =>
        record.status === AiTaskStatus.PENDING && record.createdAt.getTime() < staleBefore ?
          { ...record, status: AiTaskStatus.INTERRUPTED } : record);
      return { items, total: await tx.aiTaskRequest.count({ where }), limit, offset };
    });
  }

  private async requireProject(tx: Prisma.TransactionClient, path: ProjectPath) {
    const project = await tx.project.findUnique({
      where: { organizationId_id: { organizationId: path.orgId, id: path.projectId } }, select: { id: true },
    });
    if (!project) throw new NotFoundException('Project not found');
  }

  private async finish(id: string, status: AiTaskStatus) {
    await this.db.aiTaskRequest.updateMany({
      where: { id, status: AiTaskStatus.PENDING }, data: { status, completedAt: new Date() },
    });
  }
}
