import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AiRequestKind } from '@prisma/client';
import { IsBoolean, IsInt, IsString, Matches, Max, MaxLength, Min, NotContains, ValidateIf } from 'class-validator';
import type { Request } from 'express';
import { requestId } from '../observability/telemetry';
import { ActorId, OrganizationAccessGuard } from '../organizations/organization-access.guard';
import { OrganizationScope } from '../organizations/organization-scope';
import { AiRequestsService } from './ai/ai-requests.service';
import { PageQuery, ProjectPath } from './project.dto';
import { WeeklyReminderService } from './weekly-reminder.service';
import { WeeklyReportHistoryService } from './weekly-report-history.service';
import { weeklyReport } from './weekly-report';

class WeeklyReportDates {
  @ValidateIf((_object, value) => value !== undefined)
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
}

class ReportPeriod {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to!: string;
}

class SaveReportSnapshot extends ReportPeriod {
  @IsString()
  @MaxLength(16000)
  @NotContains(String.fromCharCode(0))
  text!: string;

  @IsInt()
  @Min(0)
  version!: number;
}

class ReminderSettings {
  @IsBoolean()
  enabled!: boolean;

  @IsInt()
  @Min(0)
  @Max(6)
  weekday!: number;

  @IsInt()
  @Min(0)
  @Max(1439)
  minuteOfDay!: number;
}

@ApiTags('weekly client reports')
@ApiBearerAuth()
@Controller('organizations/:orgId/projects/:projectId/weekly-report')
@UseGuards(ThrottlerGuard, OrganizationAccessGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class WeeklyReportController {
  constructor(
    private readonly scope: OrganizationScope,
    private readonly requests: AiRequestsService,
    private readonly history: WeeklyReportHistoryService,
    private readonly reminders: WeeklyReminderService,
  ) {}

  @Get('reminder')
  reminder(@ActorId() actor: string, @Param() path: ProjectPath) {
    return this.reminders.get(actor, path);
  }

  @Put('reminder')
  setReminder(@ActorId() actor: string, @Param() path: ProjectPath, @Body() settings: ReminderSettings) {
    return this.reminders.set(actor, path, settings);
  }

  @Get('history')
  list(@ActorId() actor: string, @Param() path: ProjectPath, @Query() page: PageQuery) {
    return this.history.list(actor, path, page);
  }

  @Get('snapshot')
  async snapshot(@ActorId() actor: string, @Param() path: ProjectPath, @Query() period: ReportPeriod) {
    return { snapshot: await this.history.read(actor, path, period) };
  }

  @Put('snapshot')
  save(@ActorId() actor: string, @Param() path: ProjectPath, @Body() draft: SaveReportSnapshot) {
    return this.history.save(actor, path, draft);
  }

  @Get()
  preview(@ActorId() actor: string, @Param() path: ProjectPath, @Query() dates: WeeklyReportDates) {
    return this.scope.read(actor, path.orgId, (tx, membership) =>
      weeklyReport(tx, path, dates, membership.organization.timezone));
  }

  @Post('draft')
  @HttpCode(202)
  async draft(@ActorId() actor: string, @Param() path: ProjectPath, @Body() dates: WeeklyReportDates, @Req() request: Request) {
    const { summary: { from, to } } = await this.preview(actor, path, dates);
    return this.requests.enqueue(actor, path, AiRequestKind.WEEKLY_CLIENT_REPORT, requestId(request), JSON.stringify({ from, to }));
  }
}
