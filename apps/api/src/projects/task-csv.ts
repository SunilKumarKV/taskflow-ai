import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CsvError, parse } from 'csv-parse/sync';
import { CreateTask } from './project.dto';

const maxBytes = 16 * 1024;
const maxRows = 100;
const allowed = new Set(['title', 'description', 'status', 'priority', 'due_date']);

type PreviewRow = {
  row: number;
  title: string;
  task?: CreateTask;
  errors: string[];
};

export function previewTaskCsv(csv: string) {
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
  const columns = header?.map((name) => name.trim().toLowerCase());
  if (!columns?.includes('title') || new Set(columns).size !== columns.length || columns.some((name) => !allowed.has(name))) {
    throw new BadRequestException('CSV needs a title header and may include description, status, priority, and due_date once each');
  }
  if (!rows.length || rows.length > maxRows) {
    throw new BadRequestException('CSV must contain between 1 and 100 task rows');
  }
  const preview: PreviewRow[] = rows.map((record, index) => {
    const values = Object.fromEntries(columns.map((column, offset) => [column, record[offset] ?? '']));
    const row = index + 1;
    const title = values.title.trim();
    if (record.length !== columns.length) {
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
  return { rows: preview, validCount: preview.filter(({ errors }) => !errors.length).length };
}
