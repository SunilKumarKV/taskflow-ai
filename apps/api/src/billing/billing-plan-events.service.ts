import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { OrganizationPlan, Prisma } from '@prisma/client';
import { OrganizationScope } from '../organizations/organization-scope';
import { PrismaService } from '../prisma.service';

// Provider adapters must authenticate the event and resolve their account to an organization before calling this service.
export type BillingPlanChange = {
  provider: string;
  eventId: string;
  organizationId: string;
  plan: OrganizationPlan;
  occurredAt: Date;
};

@Injectable()
export class BillingPlanEventsService {
  constructor(private readonly db: PrismaService, private readonly scope: OrganizationScope) {}

  apply(event: BillingPlanChange): Promise<'applied' | 'duplicate' | 'stale'> {
    return this.db.$transaction(async (tx) => {
      const { provider, eventId, organizationId, plan, occurredAt } = event;
      await this.scope.lock(tx, organizationId);
      const org = await tx.organization.findUnique({ where: { id: organizationId }, select: { planChangedAt: true } });
      if (!org) throw new NotFoundException('Organization not found');

      const inserted = await tx.billingPlanEvent.createMany({
        data: { provider, eventId, organizationId, plan, occurredAt }, skipDuplicates: true,
      });
      if (!inserted.count) {
        const existing = await tx.billingPlanEvent.findUniqueOrThrow({ where: { provider_eventId: { provider, eventId } } });
        if (existing.organizationId !== organizationId || existing.plan !== plan ||
          existing.occurredAt.getTime() !== occurredAt.getTime()) {
          throw new ConflictException('Billing event does not match the recorded event');
        }
        return 'duplicate';
      }
      if (org.planChangedAt && occurredAt <= org.planChangedAt) return 'stale';
      await tx.organization.update({ where: { id: organizationId }, data: { plan, planChangedAt: occurredAt } });
      return 'applied';
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
