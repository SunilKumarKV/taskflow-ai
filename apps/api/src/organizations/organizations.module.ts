import { Module } from '@nestjs/common';
import { BillingPlanEventsService } from '../billing/billing-plan-events.service';
import { EntitlementsModule } from '../billing/entitlements.module';
import { PlanUsageController } from '../billing/plan-usage.controller';
import { AuthModule } from '../auth/auth.module';
import { ObservabilityModule } from '../observability/observability.module';
import { PrismaModule } from '../prisma.module';
import { OrganizationAccessGuard } from './organization-access.guard';
import { OrganizationScope } from './organization-scope';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';

@Module({
  imports: [AuthModule, PrismaModule, EntitlementsModule, ObservabilityModule],
  controllers: [OrganizationsController, PlanUsageController],
  providers: [OrganizationAccessGuard, OrganizationScope, OrganizationsService, BillingPlanEventsService],
  exports: [OrganizationAccessGuard, OrganizationScope],
})
export class OrganizationsModule {}
