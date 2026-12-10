import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ActivityAction, Prisma } from '@prisma/client';
import { OrganizationScope, verified } from '../organizations/organization-scope';
import { CreateComment, NotificationPath, NotificationQuery } from './collaboration.dto';
import { recordActivity } from './project-activity';
import { PageQuery, ProjectPath, TaskPath } from './project.dto';

const newestFirst = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.TaskCommentOrderByWithRelationInput[];
const commentSelect = {
  id: true, body: true, mentionIds: true, createdAt: true,
  author: { select: { id: true, email: true } },
} satisfies Prisma.TaskCommentSelect;
const notificationSelect = {
  id: true, readAt: true, createdAt: true,
  reportFrom: true, reportTo: true, reminderProject: { select: { id: true, name: true } },
  comment: {
    select: {
      id: true, projectId: true, taskId: true,
      author: { select: { id: true, email: true } },
      task: { select: { title: true } },
    },
  },
} satisfies Prisma.InAppNotificationSelect;

@Injectable()
export class CollaborationService {
  constructor(private readonly scope: OrganizationScope) {}

  listComments(actor: string, path: TaskPath, { limit, offset }: PageQuery) {
    return this.scope.read(actor, path.orgId, async (tx) => {
      const where = { organizationId: path.orgId, projectId: path.projectId, taskId: path.taskId };
      await this.task(tx, where);
      const items = await tx.taskComment.findMany({
        where, select: commentSelect, orderBy: newestFirst, skip: offset, take: limit,
      });
      return { items, total: await tx.taskComment.count({ where }), limit, offset };
    });
  }

  createComment(actor: string, path: TaskPath, input: CreateComment) {
    return this.scope.write(actor, path.orgId, async (tx) => {
      const where = { organizationId: path.orgId, projectId: path.projectId, taskId: path.taskId };
      const task = await this.task(tx, where);
      const key = { ...where, authorId: actor, requestId: input.requestId };
      const body = input.body.trim();
      const mentionIds = [...new Set(input.mentionIds)].sort();

      const previous = await tx.taskComment.findUnique({
        where: { organizationId_projectId_taskId_authorId_requestId: key }, select: commentSelect,
      });
      if (previous) {
        if (previous.body !== body || JSON.stringify(previous.mentionIds) !== JSON.stringify(mentionIds)) {
          throw new ConflictException('This request ID was already used for a different comment');
        }
        return previous;
      }

      if (mentionIds.length) {
        const count = await tx.organizationMember.count({
          where: { organizationId: path.orgId, userId: { in: mentionIds }, user: verified },
        });
        if (count !== mentionIds.length) {
          throw new BadRequestException('Mentions must refer to verified members of this organization');
        }
      }

      const comment = await tx.taskComment.create({
        data: { ...key, body, mentionIds }, select: commentSelect,
      });
      const recipients = mentionIds.filter((id) => id !== actor);
      if (recipients.length) {
        await tx.inAppNotification.createMany({
          data: recipients.map((recipientId) => ({
            recipientId, organizationId: path.orgId, commentId: comment.id,
          })),
        });
      }
      await recordActivity(tx, where, actor, ActivityAction.TASK_COMMENTED, task.id, task.title);
      return comment;
    });
  }

  listNotifications(actor: string, organizationId: string, { limit, offset, unread }: NotificationQuery) {
    return this.scope.read(actor, organizationId, async (tx) => {
      const recipient = { organizationId, recipientId: actor };
      const where = unread === 'true' ? { ...recipient, readAt: null } : recipient;
      const items = await tx.inAppNotification.findMany({
        where, select: notificationSelect, orderBy: newestFirst, skip: offset, take: limit,
      });
      return {
        items, total: await tx.inAppNotification.count({ where }), limit, offset,
        unreadCount: await tx.inAppNotification.count({ where: { ...recipient, readAt: null } }),
      };
    });
  }

  markRead(actor: string, path: NotificationPath) {
    return this.scope.write(actor, path.orgId, async (tx) => {
      const where = { id: path.notificationId, organizationId: path.orgId, recipientId: actor };
      const notification = await tx.inAppNotification.findFirst({ where, select: notificationSelect });
      if (!notification) throw new NotFoundException('Notification not found');
      if (notification.readAt) return notification;
      return tx.inAppNotification.update({ where, data: { readAt: new Date() }, select: notificationSelect });
    });
  }

  listActivity(actor: string, path: ProjectPath, { limit, offset }: PageQuery) {
    return this.scope.read(actor, path.orgId, async (tx) => {
      const where = { organizationId: path.orgId, projectId: path.projectId };
      const project = await tx.project.findUnique({
        where: { organizationId_id: { organizationId: path.orgId, id: path.projectId } }, select: { id: true },
      });
      if (!project && !await tx.projectActivity.findFirst({
        where: { ...where, action: ActivityAction.PROJECT_DELETED }, select: { id: true },
      })) throw new NotFoundException('Project not found');

      const items = await tx.projectActivity.findMany({ where, orderBy: newestFirst, skip: offset, take: limit });
      return { items, total: await tx.projectActivity.count({ where }), limit, offset };
    });
  }

  private async task(
    tx: Prisma.TransactionClient, { organizationId, projectId, taskId }: { organizationId: string; projectId: string; taskId: string },
  ) {
    const task = await tx.task.findUnique({
      where: { organizationId_projectId_id: { organizationId, projectId, id: taskId } },
      select: { id: true, title: true },
    });
    if (!task) throw new NotFoundException('Task not found');
    return task;
  }
}
