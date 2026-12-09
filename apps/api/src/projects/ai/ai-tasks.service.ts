import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AiRequestKind, AiTaskStatus, Prisma } from '@prisma/client';
import { OrganizationScope } from '../../organizations/organization-scope';
import { PageQuery, ProjectPath } from '../project.dto';
import { ProjectsService } from '../projects.service';
import { AiProvider } from './ai-provider';
import { AiRequestsService } from './ai-requests.service';
import { AiRequestPath } from './ai-tasks.dto';
import { parseDrafts } from './task-draft.schema';

const historySelect = {
  id: true, actorId: true, status: true, draftCount: true, approvedCount: true,
  createdAt: true, completedAt: true, approvedAt: true,
} satisfies Prisma.AiTaskRequestSelect;

@Injectable()
export class AiTasksService {
  constructor(
    private readonly scope: OrganizationScope,
    private readonly provider: AiProvider,
    private readonly projects: ProjectsService,
    private readonly requests: AiRequestsService,
  ) {}

  async generate(actorId: string, path: ProjectPath, description: string) {
    const organizationId = path.orgId;
    const projectId = path.projectId;
    const { id } = await this.scope.write(actorId, organizationId, async (tx) => {
      await this.requireProject(tx, path);
      return this.requests.reserve(tx, { organizationId, projectId, actorId, kind: AiRequestKind.TASK_DRAFTS });
    });

    const drafts = await this.requests.run(id, (signal) => this.provider.generateTaskDrafts(description, signal), parseDrafts);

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
      await this.requests.finish(id, AiTaskStatus.INTERRUPTED);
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
      const where = { organizationId: path.orgId, projectId: path.projectId, kind: AiRequestKind.TASK_DRAFTS };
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
}
