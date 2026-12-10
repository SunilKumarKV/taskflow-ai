import { Module } from '@nestjs/common';
import { ObservabilityModule } from '../observability/observability.module';
import { PrismaModule } from '../prisma.module';
import { EntitlementsModule } from '../billing/entitlements.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { AiJobProcessor } from './ai/ai-job.processor';
import { AiJobsController } from './ai/ai-jobs.controller';
import { AiProvider } from './ai/ai-provider';
import { AiRequestsService } from './ai/ai-requests.service';
import { AiTasksController } from './ai/ai-tasks.controller';
import { AiTasksService } from './ai/ai-tasks.service';
import { GeminiProvider } from './ai/gemini.provider';
import { ProjectInsightsController } from './ai/project-insights.controller';
import { ProjectInsightsService } from './ai/project-insights.service';
import { CollaborationController } from './collaboration.controller';
import { CollaborationService } from './collaboration.service';
import { ProjectsController } from './projects.controller';
import { WeeklyReminderService } from './weekly-reminder.service';
import { WeeklyReportHistoryService } from './weekly-report-history.service';
import { WeeklyReportController } from './weekly-report.controller';
import { ProjectsService } from './projects.service';

@Module({
  imports: [AuthModule, OrganizationsModule, PrismaModule, ObservabilityModule, EntitlementsModule],
  controllers: [ProjectsController, CollaborationController, AiTasksController, ProjectInsightsController, AiJobsController, WeeklyReportController],
  providers: [
    WeeklyReminderService, WeeklyReportHistoryService, ProjectsService, CollaborationService, AiJobProcessor, AiRequestsService, AiTasksService, ProjectInsightsService,
    { provide: AiProvider, useClass: GeminiProvider },
  ],
  exports: [AiJobProcessor, WeeklyReminderService],
})
export class ProjectsModule {}
