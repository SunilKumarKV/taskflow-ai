import { Injectable } from '@nestjs/common';
import { AiRequestKind, Prisma } from '@prisma/client';
import { OrganizationScope } from '../../organizations/organization-scope';
import type { ProjectPath } from '../project.dto';
import { AiRequestsService, requireAiProject } from './ai-requests.service';
import { buildInsightSnapshot, insightTasks } from './project-insight.snapshot';

export async function insightSnapshot(tx: Prisma.TransactionClient, path: ProjectPath) {
  const project = await requireAiProject(tx, path);
  return buildInsightSnapshot(project, await insightTasks(tx, path.orgId, path.projectId), new Date());
}

export function presentInsight(snapshot: ReturnType<typeof buildInsightSnapshot>) {
  const { asOf, metrics, tasks } = snapshot.input;
  return { revision: snapshot.revision, asOf, metrics, contextTaskCount: tasks.length };
}

@Injectable()
export class ProjectInsightsService {
  constructor(private readonly scope: OrganizationScope, private readonly requests: AiRequestsService) {}

  facts(actorId: string, path: ProjectPath) {
    return this.scope.read(actorId, path.orgId, async (tx) => presentInsight(await insightSnapshot(tx, path)));
  }

  async generate(actorId: string, path: ProjectPath, correlationId: string) {
    const job = await this.requests.enqueue(actorId, path, AiRequestKind.PROJECT_INSIGHTS, correlationId);
    if (job) return job;
    const facts = await this.facts(actorId, path);
    return { state: 'completed' as const, result: { ...facts, report: null, taskReferences: [] } };
  }
}
