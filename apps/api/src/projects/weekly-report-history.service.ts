import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OrganizationScope } from '../organizations/organization-scope';
import { requireAiProject } from './ai/ai-requests.service';
import type { PageQuery, ProjectPath } from './project.dto';
import { weeklyReportRange } from './weekly-report';

const metadata = {
  from: true, to: true, updatedAt: true, version: true,
  editor: { select: { email: true } },
} satisfies Prisma.WeeklyReportSnapshotSelect;
const snapshotFields = { ...metadata, text: true } satisfies Prisma.WeeklyReportSnapshotSelect;

type Period = { from: string; to: string };
type SaveDraft = Period & { text: string; version: number };

@Injectable()
export class WeeklyReportHistoryService {
  constructor(private readonly scope: OrganizationScope) {}

  list(actor: string, path: ProjectPath, { limit, offset }: PageQuery) {
    return this.scope.read(actor, path.orgId, async (tx) => {
      await requireAiProject(tx, path);
      const where = { organizationId: path.orgId, projectId: path.projectId };
      const items = await tx.weeklyReportSnapshot.findMany({
        where, select: metadata, skip: offset, take: limit,
        orderBy: [{ updatedAt: 'desc' }, { from: 'desc' }, { to: 'desc' }],
      });
      return { items, total: await tx.weeklyReportSnapshot.count({ where }), limit, offset };
    });
  }

  read(actor: string, path: ProjectPath, period: Period) {
    return this.scope.read(actor, path.orgId, async (tx) => {
      await requireAiProject(tx, path);
      const { from, to } = weeklyReportRange(period, 'UTC', new Date());
      return tx.weeklyReportSnapshot.findUnique({
        where: { organizationId_projectId_from_to: { organizationId: path.orgId, projectId: path.projectId, from, to } },
        select: snapshotFields,
      });
    });
  }

  save(actor: string, path: ProjectPath, input: SaveDraft) {
    return this.scope.write(actor, path.orgId, async (tx) => {
      await requireAiProject(tx, path);
      const { from, to } = weeklyReportRange(input, 'UTC', new Date());
      if (!input.text.trim()) throw new BadRequestException('Enter nonblank report text before saving.');
      const identity = { organizationId: path.orgId, projectId: path.projectId, from, to };
      const where = { organizationId_projectId_from_to: identity };
      const current = await tx.weeklyReportSnapshot.findUnique({ where, select: { ...snapshotFields, editorId: true } });
      const version = current?.version ?? 0;
      if (version !== input.version) {
        if (current && version === input.version + 1 && current.editorId === actor && current.text === input.text) {
          return tx.weeklyReportSnapshot.findUniqueOrThrow({ where, select: snapshotFields });
        }
        throw new ConflictException('Someone saved a newer version of this report. Your edits are still in the editor.');
      }

      if (!current) return tx.weeklyReportSnapshot.create({
        data: { ...identity, text: input.text, editorId: actor }, select: snapshotFields,
      });
      return tx.weeklyReportSnapshot.update({
        where, data: { text: input.text, editorId: actor, version: { increment: 1 } }, select: snapshotFields,
      });
    });
  }
}
