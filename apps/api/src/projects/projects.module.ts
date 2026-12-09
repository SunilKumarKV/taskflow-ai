import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { AiProvider } from './ai/ai-provider';
import { AiTasksController } from './ai/ai-tasks.controller';
import { AiTasksService } from './ai/ai-tasks.service';
import { GeminiProvider } from './ai/gemini.provider';
import { CollaborationController } from './collaboration.controller';
import { CollaborationService } from './collaboration.service';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

@Module({
  imports: [AuthModule, OrganizationsModule, PrismaModule],
  controllers: [ProjectsController, CollaborationController, AiTasksController],
  providers: [ProjectsService, CollaborationService, AiTasksService, { provide: AiProvider, useClass: GeminiProvider }],
})
export class ProjectsModule {}
