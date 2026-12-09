import Ajv from 'ajv';
import { TaskPriority, TaskStatus } from '@prisma/client';
import type { ProjectInsightInput } from './project-insight.snapshot';

type PrioritySuggestion = { taskId: string; priority: TaskPriority; reason: string };
type DelayFlag = { taskId: string; reason: string };
export type ProjectInsights = {
  summary: string;
  progress: string;
  suggestedPriorities: PrioritySuggestion[];
  potentialDelays: DelayFlag[];
};

const text = { type: 'string' };
const boundedText = (maxLength: number) => ({ ...text, minLength: 1, maxLength, pattern: '\\S' });
const priority = { type: 'string', enum: Object.values(TaskPriority) };

function suggestionList(properties: Record<string, object>) {
  return {
    type: 'array', maxItems: 10,
    items: { type: 'object', required: Object.keys(properties), additionalProperties: false, properties },
  };
}

function insightSchema(summary: object, progress: object, reason: object) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['summary', 'progress', 'suggestedPriorities', 'potentialDelays'],
    properties: {
      summary,
      progress,
      suggestedPriorities: suggestionList({ taskId: text, priority, reason }),
      potentialDelays: suggestionList({ taskId: text, reason }),
    },
  };
}

export const providerInsightSchema = insightSchema(text, text, text);
const validate = new Ajv().compile<ProjectInsights>(insightSchema(boundedText(1200), boundedText(1200), boundedText(500)));

export function parseProjectInsights(value: unknown, tasks: ProjectInsightInput['tasks']): ProjectInsights | undefined {
  if (!validate(value)) return;
  const open = new Map(tasks.filter(({ status }) => status !== TaskStatus.DONE).map((task) => [task.id, task]));
  const { suggestedPriorities, potentialDelays } = value;
  if (suggestedPriorities.some(({ taskId, priority }) => !open.has(taskId) || open.get(taskId)?.priority === priority) ||
    potentialDelays.some(({ taskId }) => !open.has(taskId)) ||
    new Set(suggestedPriorities.map(({ taskId }) => taskId)).size !== suggestedPriorities.length ||
    new Set(potentialDelays.map(({ taskId }) => taskId)).size !== potentialDelays.length) return;
  return {
    summary: value.summary.trim(), progress: value.progress.trim(),
    suggestedPriorities: suggestedPriorities.map((item) => ({ ...item, reason: item.reason.trim() })),
    potentialDelays: potentialDelays.map((item) => ({ ...item, reason: item.reason.trim() })),
  };
}
