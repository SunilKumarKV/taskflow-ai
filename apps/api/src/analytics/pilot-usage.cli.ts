import { PrismaClient } from '@prisma/client';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { pilotOptions, pilotUsageReport, readPilotEvents } from './pilot-usage';

async function main() {
  const options = pilotOptions(process.argv.slice(2));
  const datasourceUrl = process.env.PILOT_REPORT_DATABASE_URL;
  if (!datasourceUrl) throw new Error('Set PILOT_REPORT_DATABASE_URL to a read-only reporting connection.');
  const input = createReadStream(options.eventsFile, { encoding: 'utf8' });
  let events;
  try {
    events = await readPilotEvents(createInterface({ input, crlfDelay: Infinity }), options.pilots);
  } finally {
    input.destroy();
  }

  const db = new PrismaClient({ datasourceUrl });
  try {
    const report = await pilotUsageReport(db, options, events);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } catch {
    throw new Error('Unable to query pilot usage. Check report database access and the selected organization IDs.');
  } finally {
    await db.$disconnect();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write((error instanceof Error && !('code' in error) ? error.message : 'Unable to read pilot usage inputs.') + '\n');
  process.exitCode = 1;
});
