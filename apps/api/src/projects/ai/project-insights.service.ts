import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AiRequestKind, AiTaskStatus, Prisma } from '@prisma/client';
import { OrganizationScope } from '../../organizations/organization-scope';
import type { ProjectPath } from '../project.dto';
import { AiProvider } from './ai-provider';
import { AiRequestsService } from './ai-requests.service';
import { parseProjectInsights } from './project-insight.schema';
import { buildInsightSnapshot, insightTasks } from './project-insight.snapshot';

@Injectable()
export class ProjectInsightsService {
  constructor(
    private readonly scope: OrganizationScope,
    private readonly provider: AiProvider,
    private readonly requests: AiRequestsService,
  ) {}

  async facts(actorId: string, path: ProjectPath) {
    return this.scope.read(actorId, path.orgId, async (tx) => this.present(await this.snapshot(tx, path)));
  }

  async generate(actorId: string, path: ProjectPath) {
    const { snapshot, request } = await this.scope.write(actorId, path.orgId, async (tx) => {
      const snapshot = await this.snapshot(tx, path);
      const request = snapshot.input.metrics.total ? await this.requests.reserve(tx, {
        organizationId: path.orgId, projectId: path.projectId, actorId, kind: AiRequestKind.PROJECT_INSIGHTS,
      }) : undefined;
      return { snapshot, request };
    });
    if (!request) return { ...this.present(snapshot), report: null, taskReferences: [] };

    const report = await this.requests.run(request.id,
      (signal) => this.provider.generateProjectInsights(snapshot.input, signal),
      (output) => parseProjectInsights(output, snapshot.input.tasks),
    );

    try {
      await this.scope.write(actorId, path.orgId, async (tx) => {
        const latest = await this.snapshot(tx, path);
        if (latest.revision !== snapshot.revision) {
          throw new ConflictException('Project data changed during generation. Generate a fresh report.');
        }
        await tx.aiTaskRequest.update({
          where: { id: request.id, organizationId: path.orgId, projectId: path.projectId },
          data: { status: AiTaskStatus.SUCCEEDED, completedAt: new Date() },
        });
      });
    } catch (error) {
      await this.requests.finish(request.id, AiTaskStatus.INTERRUPTED);
      throw error;
    }

    const referencedIds = new Set([...report.suggestedPriorities, ...report.potentialDelays].map(({ taskId }) => taskId));
    const taskReferences = snapshot.input.tasks.filter(({ id }) => referencedIds.has(id));
    return { ...this.present(snapshot), report, taskReferences };
  }

  private present(snapshot: ReturnType<typeof buildInsightSnapshot>) {
    const { asOf, metrics, tasks } = snapshot.input;
    return { revision: snapshot.revision, asOf, metrics, contextTaskCount: tasks.length };
  }

  private async snapshot(tx: Prisma.TransactionClient, path: ProjectPath) {
    const project = await tx.project.findUnique({
      where: { organizationId_id: { organizationId: path.orgId, id: path.projectId } },
      select: { name: true, description: true },
    });
    if (!project) throw new NotFoundException('Project not found');
    return buildInsightSnapshot(project, await insightTasks(tx, path.orgId, path.projectId), new Date());
  }
}
