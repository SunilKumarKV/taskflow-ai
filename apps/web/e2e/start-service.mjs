import { setTimeout as pause } from 'node:timers/promises';
import process from 'node:process';
import testing from '@nestjs/testing';
import api from '../../api/dist/app.module.js';
import worker from '../../api/dist/jobs/ai-worker.module.js';
import provider from '../../api/dist/projects/ai/ai-provider.js';
import bootstrap from '../../api/dist/start-api.js';

const fake = {
  isConfigured: () => true,
  async generateClientReport({ completed }) {
    return { introduction: `The team completed ${completed} item during this period.` };
  },
  async generateTaskDrafts() {
    return { drafts: [
      { title: 'Prepare the launch checklist', description: 'Draft the steps for release day.', priority: 'HIGH' },
      { title: 'Schedule a review', description: 'Find a time to review the checklist.', priority: 'MEDIUM' },
    ] };
  },
  async generateProjectInsights() {
    await pause(2600);
    return {
      summary: 'Launch tasks are complete.', progress: 'The checklist has been reviewed.',
      suggestedPriorities: [], potentialDelays: [],
    };
  },
};

const isWorker = process.argv[2] === 'worker';
const module = await testing.Test.createTestingModule({
  imports: [isWorker ? worker.AiWorkerModule : api.AppModule],
}).overrideProvider(provider.AiProvider).useValue(fake).compile();

if (isWorker) {
  module.enableShutdownHooks();
  await module.init();
} else {
  await bootstrap.startApi(module.createNestApplication({ logger: false }));
}
