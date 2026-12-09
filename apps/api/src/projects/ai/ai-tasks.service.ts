import { BadRequestException, Injectable } from '@nestjs/common';
import { AiRequestKind, AiTaskStatus, Prisma } from '@prisma/client';
import { OrganizationScope } from '../../organizations/organization-scope';
import { PageQuery, ProjectPath } from '../project.dto';
import { ProjectsService } from '../projects.service';
import { AiRequestsService, requireAiProject } from './ai-requests.service';
import { AiRequestPath } from './ai-tasks.dto';
import { parseDrafts } from './task-draft.schema';

const historySelect = {
  id: true, actorId: true, status: true, draftCount: true, approvedCount: true,
  createdAt: true, completedAt: true, approvedAt: true, jobExpiresAt: true,
} satisfies Prisma.AiTaskRequestSelect;

@Injectable()
export class AiTasksService {
  constructor(
    private readonly scope: OrganizationScope,
    private readonly projects: ProjectsService,
    private readonly requests: AiRequestsService,
  ) {}

  generate(actorId: string, path: ProjectPath, description: string, correlationId: string) {
    return this.requests.enqueue(actorId, path, AiRequestKind.TASK_DRAFTS, correlationId, description);
  }

  approve(actorId: string, path: AiRequestPath, input: unknown) {
    const drafts = parseDrafts({ drafts: input });
    if (!drafts) throw new BadRequestException('Selected task drafts are invalid');
    return this.projects.approveDraftTasks(actorId, path, path.requestId, drafts);
  }

  history(actorId: string, path: ProjectPath, { limit, offset }: PageQuery) {
    return this.scope.read(actorId, path.orgId, async (tx) => {
      await requireAiProject(tx, path);
      const where = { organizationId: path.orgId, projectId: path.projectId, kind: AiRequestKind.TASK_DRAFTS };
      const records = await tx.aiTaskRequest.findMany({
        where, select: historySelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: offset, take: limit,
      });
      const staleBefore = Date.now() - 120000;
      const items = records.map(({ jobExpiresAt, ...record }) => {
        const pending = record.status === AiTaskStatus.PENDING || record.status === AiTaskStatus.RUNNING;
        const expired = jobExpiresAt ? jobExpiresAt <= new Date() : record.createdAt.getTime() < staleBefore;
        return pending && expired ? { ...record, status: AiTaskStatus.INTERRUPTED } : record;
      });
      return { items, total: await tx.aiTaskRequest.count({ where }), limit, offset };
    });
  }

}
