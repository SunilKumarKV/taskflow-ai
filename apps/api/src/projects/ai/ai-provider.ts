import type { ClientReportSummary } from '../weekly-report';
import type { ProjectInsightInput } from './project-insight.snapshot';

export abstract class AiProvider {
  abstract isConfigured(): boolean;
  abstract generateProjectInsights(input: ProjectInsightInput, signal: AbortSignal): Promise<unknown>;
  abstract generateClientReport(input: ClientReportSummary, signal: AbortSignal): Promise<unknown>;
  abstract generateTaskDrafts(description: string, signal: AbortSignal): Promise<unknown>;
}

export class InvalidProviderOutput extends Error {}
