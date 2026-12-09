import { type ActivityAction, type Prisma } from '@prisma/client';

export async function recordActivity(
  tx: Prisma.TransactionClient,
  { organizationId, projectId }: { organizationId: string; projectId: string },
  actorId: string,
  action: ActivityAction,
  resourceId: string,
  resourceName: string,
) {
  const { email: actorEmail } = await tx.user.findUniqueOrThrow({
    where: { id: actorId }, select: { email: true },
  });
  await tx.projectActivity.create({
    data: { organizationId, projectId, actorId, actorEmail, action, resourceId, resourceName },
  });
}
