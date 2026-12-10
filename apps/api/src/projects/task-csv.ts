import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CsvError, parse } from 'csv-parse/sync';
import { CreateTask } from './project.dto';

const maxBytes = 16 * 1024;
const maxRows = 100;
const aliases = {
  title: ['title', 'name', 'task', 'task name', 'task title'],
  description: ['description', 'details', 'task description'],
  status: ['status', 'state', 'task status'],
  priority: ['priority', 'task priority'],
  due_date: ['due date', 'deadline', 'due'],
} as const;
const fields = Object.keys(aliases) as (keyof typeof aliases)[];
export type TaskCsvMapping = Record<keyof typeof aliases, number | null>;

function resolveMapping(headers: string[], requested?: TaskCsvMapping) {
  const normalized = headers.map((header) => header.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' '));
  const candidates = Object.fromEntries(fields.map((field) =>
    [field, normalized.flatMap((value, index) => aliases[field].some((alias) => alias === value) ? [index] : [])],
  )) as Record<keyof typeof aliases, number[]>;
  const suggested = Object.fromEntries(fields.map((field) =>
    [field, candidates[field].length === 1 ? candidates[field][0] : null],
  )) as TaskCsvMapping;
  const ambiguous = fields.filter((field) => candidates[field].length > 1);
  const mapping = requested ?? suggested;
  if (requested && (Object.keys(requested).length !== fields.length ||
      fields.some((field) => requested[field] !== null &&
        (!Number.isInteger(requested[field]) || requested[field]! < 0 || requested[field]! >= headers.length)))) {
    throw new BadRequestException('Map each task field to a valid column position or ignore it');
  }
  const used = fields.map((field) => mapping[field]).filter((column) => column !== null);
  const mappingErrors = [];
  if (mapping.title === null) mappingErrors.push('Choose a column for Title.');
  if (new Set(used).size !== used.length) mappingErrors.push('Use each CSV column for only one task field.');
  if (!requested && ambiguous.length) mappingErrors.push('Review ambiguous headers and apply your mapping.');
  return { mapping, suggested, ambiguous, candidates, mappingErrors };
}

type PreviewRow = {
  row: number;
  title: string;
  task?: CreateTask;
  errors: string[];
};

export function previewTaskCsv(csv: string, requested?: TaskCsvMapping) {
  if (Buffer.byteLength(csv, 'utf8') > maxBytes) {
    throw new PayloadTooLargeException('CSV must be 16 KiB or smaller');
  }

  let records: string[][];
  try {
    records = parse(csv, { bom: true, relax_column_count: true, skip_empty_lines: true });
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    throw new BadRequestException(`Malformed CSV near line ${error.lines ?? 1}. Check the quoting and delimiters.`);
  }
  const [header, ...rows] = records;
  if (!header?.some((name) => name.trim())) throw new BadRequestException('CSV needs a header row');
  if (!rows.length || rows.length > maxRows) {
    throw new BadRequestException('CSV must contain between 1 and 100 task rows');
  }
  const headers = header.map((name) => name.trim());
  const { suggested, ...settings } = resolveMapping(headers, requested);
  const { mapping, mappingErrors } = settings;
  const legacyColumns = headers.map((name) => name.toLowerCase());
  const legacy = legacyColumns.includes('title') && new Set(legacyColumns).size === headers.length &&
    legacyColumns.every((name) => fields.some((field) => field === name)) &&
    fields.every((field) => mapping[field] === suggested[field]);
  const preview: PreviewRow[] = mappingErrors.length ? [] : rows.map((record, index) => {
    const values = Object.fromEntries(fields.map((field) => [field, record[mapping[field] ?? -1] ?? '']));
    const row = index + 1;
    const title = values.title.trim();
    if (record.length !== headers.length) {
      return { row, title, errors: ['Column count does not match the header.'] };
    }
    const date = values.due_date?.trim();
    const task = plainToInstance(CreateTask, {
      title, description: values.description || undefined,
      status: values.status?.trim() || 'TODO',
      priority: values.priority?.trim() || 'MEDIUM',
      deadline: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date + 'T00:00:00Z' : date || undefined,
    });
    const labels: Record<string, string> = { deadline: 'due_date' };
    const errors = validateSync(task, { validationError: { target: false, value: false } }).map(({ property, constraints }) =>
      `${labels[property] ?? property}: ${Object.values(constraints ?? {}).join('. ')}`);
    if (task.deadline && !Number.isFinite(Date.parse(task.deadline)) && !errors.some((error) => error.startsWith('due_date:'))) {
      errors.push('due_date: Enter a valid date or timestamp.');
    }
    return { row, title, errors, ...(errors.length ? {} : { task }) };
  });
  return {
    legacy,
    preview: { ...settings, headers, rows: preview, validCount: preview.filter(({ errors }) => !errors.length).length },
  };
}
