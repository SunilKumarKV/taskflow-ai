export const clientReportSchema = {
  type: 'object',
  properties: { introduction: { type: 'string', maxLength: 600 } },
  required: ['introduction'],
  additionalProperties: false,
};

export function parseClientReport(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1 ||
    !('introduction' in value) || typeof value.introduction !== 'string') return;
  const introduction = value.introduction.trim();
  if (!introduction || introduction.length > 600 || /\p{Cc}/u.test(introduction)) return;
  return introduction;
}
