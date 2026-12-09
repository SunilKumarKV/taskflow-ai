export abstract class AiProvider {
  abstract isConfigured(): boolean;
  abstract generateTaskDrafts(description: string, signal: AbortSignal): Promise<unknown>;
}

export class InvalidProviderOutput extends Error {}
