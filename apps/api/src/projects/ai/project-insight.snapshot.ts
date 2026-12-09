import { createHash } from 'node:crypto';
import { Prisma, TaskStatus } from '@prisma/client';

export const insightTaskLimit = 50;
const taskSelect = {
  id: true, title: true, status: true, priority: true, deadline: true, updatedAt: true,
} satisfies Prisma.TaskSelect;

type SnapshotTask = Prisma.TaskGetPayload<{ select: typeof taskSelect }>;
type ModelTask = Omit<SnapshotTask, 'updatedAt' | 'deadline'> & { deadline: string | null; overdue: boolean };
type ProjectMetrics = {
  total: number;
  statusCounts: Record<TaskStatus, number>;
  completionPercent: number;
  overdueCount: number;
  overdue: { taskId: string; title: string; deadline: string }[];
};

export type ProjectInsightInput = {
  project: { name: string; description: string | null };
  asOf: string;
  metrics: ProjectMetrics;
  tasks: ModelTask[];
};

function compareDeadlines(a: string | null, b: string | null) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a.localeCompare(b);
}

export function buildInsightSnapshot(project: { name: string; description: string | null }, tasks: SnapshotTask[], now: Date) {
  const statusCounts = { TODO: 0, IN_PROGRESS: 0, DONE: 0 };
  const overdue: ProjectMetrics['overdue'] = [];
  const modelTasks: ModelTask[] = [];
  for (const task of tasks) {
    statusCounts[task.status]++;
    const deadline = task.deadline?.toISOString() ?? null;
    const isOverdue = task.status !== TaskStatus.DONE && task.deadline !== null && task.deadline < now;
    if (isOverdue && deadline) overdue.push({ taskId: task.id, title: task.title, deadline });
    modelTasks.push({ id: task.id, title: task.title, status: task.status, priority: task.priority, deadline, overdue: isOverdue });
  }

  // Open tasks with the nearest deadlines receive the limited model context first.
  modelTasks.sort((a, b) =>
    Number(a.status === TaskStatus.DONE) - Number(b.status === TaskStatus.DONE) ||
    compareDeadlines(a.deadline, b.deadline) || a.id.localeCompare(b.id));
  overdue.sort((a, b) => a.deadline.localeCompare(b.deadline) || a.taskId.localeCompare(b.taskId));

  const metrics: ProjectMetrics = {
    total: tasks.length,
    statusCounts,
    completionPercent: tasks.length ? Math.round(statusCounts.DONE / tasks.length * 100) : 0,
    overdueCount: overdue.length,
    overdue: overdue.slice(0, insightTaskLimit),
  };
  const input: ProjectInsightInput = {
    project: { name: project.name, description: project.description?.slice(0, 4000) ?? null },
    asOf: now.toISOString(), metrics, tasks: modelTasks.slice(0, insightTaskLimit),
  };
  // Keep the revision stable while time passes, except when an unfinished deadline crosses into overdue.
  const revision = createHash('sha256').update(JSON.stringify({
    project, tasks, overdue: overdue.map(({ taskId }) => taskId),
  })).digest('hex');
  return { revision, input };
}

export function insightTasks(tx: Prisma.TransactionClient, organizationId: string, projectId: string) {
  return tx.task.findMany({ where: { organizationId, projectId }, select: taskSelect, orderBy: { id: 'asc' } });
}
