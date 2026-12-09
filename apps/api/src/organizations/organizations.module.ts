import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma.module';
import { OrganizationAccessGuard } from './organization-access.guard';
import { OrganizationScope } from './organization-scope';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [OrganizationsController],
  providers: [OrganizationAccessGuard, OrganizationScope, OrganizationsService],
  exports: [OrganizationAccessGuard, OrganizationScope],
})
export class OrganizationsModule {}
