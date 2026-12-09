import Ajv from 'ajv';
import { TaskPriority } from '@prisma/client';

export type TaskDraft = { title: string; description: string; priority: TaskPriority };

const required = ['title', 'description', 'priority'];
const fields = {
  title: { type: 'string' },
  description: { type: 'string' },
  priority: { type: 'string', enum: Object.values(TaskPriority) },
};

function draftEnvelope<T extends typeof fields>(properties: T) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['drafts'],
    properties: {
      drafts: {
        type: 'array', minItems: 1, maxItems: 10,
        items: { type: 'object', additionalProperties: false, required, properties },
      },
    },
  };
}

// Gemini receives the structural subset. Local validation also enforces storage bounds and usable titles.
export const providerDraftSchema = draftEnvelope(fields);
export const taskDraftSchema = draftEnvelope({
  ...fields,
  title: { ...fields.title, minLength: 1, maxLength: 200, pattern: '^(?=.*\\S)[^\\u0000-\\u001f\\u007f]+$' },
  description: { ...fields.description, maxLength: 5000, pattern: '^[^\\u0000]*$' },
});
const validate = new Ajv().compile<{ drafts: TaskDraft[] }>(taskDraftSchema);

export function parseDrafts(value: unknown): TaskDraft[] | undefined {
  if (!validate(value)) return;
  return value.drafts.map((draft) => ({ ...draft, title: draft.title.trim(), description: draft.description.trim() }));
}
