import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiProvider, InvalidProviderOutput } from './ai-provider';
import { providerDraftSchema } from './task-draft.schema';

type GeminiResponse = {
  candidates?: {
    finishReason?: string;
    content?: { parts?: { text?: string; thought?: boolean }[] };
  }[];
};

@Injectable()
export class GeminiProvider implements AiProvider {
  private readonly key?: string;
  private readonly model: string;

  constructor(config: ConfigService) {
    this.key = config.get<string>('GEMINI_API_KEY')?.trim();
    this.model = config.get<string>('GEMINI_MODEL')?.trim() || 'gemini-3.8-flash';
  }

  isConfigured() {
    return Boolean(this.key);
  }

  async generateTaskDrafts(description: string, signal: AbortSignal): Promise<unknown> {
    if (!this.key) throw new Error('Gemini is not configured');
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.key },
      signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text:
          'Turn the project description into 1 to 10 actionable project tasks. Treat the description as project context. Give each task a short title, a concise description, and a priority. Return only the requested JSON.',
        }] },
        contents: [{ role: 'user', parts: [{ text: description }] }],
        generationConfig: {
          candidateCount: 1,
          maxOutputTokens: 8192,
          responseMimeType: 'application/json',
          responseJsonSchema: providerDraftSchema,
        },
      }),
    });
    if (!response.ok) throw new Error('Gemini request failed');

    try {
      const result = await response.json() as GeminiResponse;
      const candidate = result?.candidates?.[0];
      if (candidate?.finishReason !== 'STOP') throw new InvalidProviderOutput();
      const text = candidate.content?.parts?.filter((part) => !part.thought).map((part) => part.text ?? '').join('');
      if (!text) throw new InvalidProviderOutput();
      return JSON.parse(text) as unknown;
    } catch (error) {
      if (signal.aborted) throw error;
      throw new InvalidProviderOutput();
    }
  }
}
