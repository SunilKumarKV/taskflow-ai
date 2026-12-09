import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrganizationPlan, Prisma } from '@prisma/client';

const limits = {
  FREE: { projects: 5, activeMembers: 10, aiRequests: 20 },
  PRO: { projects: 50, activeMembers: 50, aiRequests: 200 },
} satisfies Record<OrganizationPlan, Record<string, number>>;

type Resource = keyof typeof limits.FREE;
type PlanScope = { id: string; plan: OrganizationPlan };

const limitMessages: Record<Resource, string> = {
  projects: 'Project limit reached. Remove a project or contact an organization owner about the plan.',
  activeMembers: 'Active member limit reached. Ask an organization owner or admin to free a seat.',
  aiRequests: 'Daily AI generation limit reached',
};

function aiWindow(now: Date) {
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

@Injectable()
export class EntitlementsService {
  private readonly aiDailyCap: number;

  constructor(config: ConfigService) {
    const configured = config.get<string>('AI_DAILY_LIMIT')?.toString().trim();
    this.aiDailyCap = configured ? Number(configured) : Infinity;
    if (configured && (!Number.isInteger(this.aiDailyCap) || this.aiDailyCap < 1 || this.aiDailyCap > 1000)) {
      throw new Error('AI_DAILY_LIMIT must be an integer between 1 and 1000');
    }
  }

  // The caller holds the organization write lock through the matching write.
  async assertAvailable(tx: Prisma.TransactionClient, org: PlanScope, resource: Resource, now = new Date()) {
    const window = aiWindow(now);
    const used = await this.count(tx, org.id, resource, window);
    const limit = this.limit(org.plan, resource);
    if (used < limit) return;

    const daily = resource === 'aiRequests';
    throw new HttpException({
      code: 'PLAN_LIMIT_REACHED', message: limitMessages[resource],
      plan: org.plan, resource, used, limit,
      ...(daily ? { resetsAt: window.end.toISOString() } : {}),
    }, daily ? HttpStatus.TOO_MANY_REQUESTS : HttpStatus.CONFLICT);
  }

  async summary(tx: Prisma.TransactionClient, org: PlanScope, now = new Date()) {
    const window = aiWindow(now);
    const [projects, activeMembers, aiRequests] = await Promise.all([
      this.count(tx, org.id, 'projects', window),
      this.count(tx, org.id, 'activeMembers', window),
      this.count(tx, org.id, 'aiRequests', window),
    ]);
    return {
      plan: org.plan,
      projects: { used: projects, limit: this.limit(org.plan, 'projects') },
      activeMembers: { used: activeMembers, limit: this.limit(org.plan, 'activeMembers') },
      aiRequests: { used: aiRequests, limit: this.limit(org.plan, 'aiRequests'), resetsAt: window.end.toISOString() },
    };
  }

  private limit(plan: OrganizationPlan, resource: Resource) {
    const planLimit = limits[plan][resource];
    return resource === 'aiRequests' ? Math.min(planLimit, this.aiDailyCap) : planLimit;
  }

  private count(tx: Prisma.TransactionClient, organizationId: string, resource: Resource, window: ReturnType<typeof aiWindow>) {
    switch (resource) {
      case 'projects': return tx.project.count({ where: { organizationId } });
      case 'activeMembers': return tx.organizationMember.count({ where: { organizationId } });
      case 'aiRequests': return tx.aiTaskRequest.count({
        where: { organizationId, createdAt: { gte: window.start, lt: window.end } },
      });
    }
  }
}
