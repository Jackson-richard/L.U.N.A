import {
  buildBackendHeaders,
  normalizeBackendError,
  resolveBackendUrl,
} from '@/core/backendClient';
import { AppConfig } from '@/core/config';
import type { CognitiveLanguagePreference, EngineModule } from '@/core/types';
import { authService } from '@/engines/auth/authService';
import { memoryEngine } from '@/engines/memory/memoryEngine';
import { buildContextSnapshot, type BackendContextSnapshot } from './contextSnapshot';
import {
  clientToolBridge,
  type ClientToolBridge,
  type ClientToolResult,
  type PendingToolCall,
} from './toolBridge';

export interface BackendCognitiveStatus {
  reachable: boolean;
  configured: boolean;
  model: string;
  error?: string;
}

export interface CognitiveChatApiResponse {
  conversation_id: string;
  turn_id: string;
  status: 'completed' | 'tool_calls_required';
  reply: string;
  tool_calls: PendingToolCall[];
  model: string;
  finish_reason?: string | null;
}

export interface CognitiveTurnOutcome {
  status: 'completed' | 'confirmation_required';
  turnId: string;
  reply: string;
  model: string;
  executedTools: { toolName: string; success: boolean; summary: string }[];
  pendingConfirmations: PendingToolCall[];
  autoExecutedResults: ClientToolResult[];
  hadTaskMutation: boolean;
}

export interface SendMessageOptions {
  conversationId: string;
  message: string;
  languagePreference: CognitiveLanguagePreference;
  history: { role: 'user' | 'assistant'; text: string; timestamp?: string }[];
  summary: string | null;
  signal?: AbortSignal;
  onPartialText?: (partial: string) => void;
  onToolExecution?: (toolNames: string[]) => void;
}

export interface ICognitiveEngine extends EngineModule {
  checkStatus(signal?: AbortSignal): Promise<BackendCognitiveStatus>;
  sendMessage(options: SendMessageOptions): Promise<CognitiveTurnOutcome>;
  resolvePendingConfirmations(params: {
    conversationId: string;
    turnId: string;
    languagePreference: CognitiveLanguagePreference;
    history: { role: 'user' | 'assistant'; text: string; timestamp?: string }[];
    summary: string | null;
    pendingCalls: PendingToolCall[];
    priorAutoResults: ClientToolResult[];
    confirmed: boolean;
    signal?: AbortSignal;
  }): Promise<CognitiveTurnOutcome>;
}

const MUTATING_TOOLS = new Set([
  'create_task',
  'update_task',
  'complete_task',
  'reopen_task',
  'delete_task',
  'schedule_reminder',
  'snooze_reminder',
  'reschedule_task',
]);

function formatExecutedToolSummary(result: ClientToolResult): string {
  const label = result.tool_name.replace(/_/g, ' ');
  return result.success ? `${label}: OK` : `${label}: ${result.error ?? 'failed'}`;
}

async function parseErrorResponse(response: Response): Promise<string> {
  try {
    const json = (await response.json()) as {
      error?: { message?: string; code?: string };
      detail?: string;
    };
    if (json.error?.message) {
      return json.error.message;
    }
    if (json.detail) {
      return json.detail;
    }
  } catch {
    // ignore JSON parse errors
  }
  return `Backend error (${response.status}).`;
}

export class Phase3CognitiveEngine implements ICognitiveEngine {
  readonly id = 'cognitive' as const;
  readonly name = 'Cognitive Engine';
  readonly readiness = 'active_cloud' as const;
  readonly summary = 'Connected to FastAPI + Gemini API with validated client SQLite tool calling.';

  constructor(
    private readonly bridge: ClientToolBridge = clientToolBridge,
    private readonly getContextSnapshot: () => Promise<BackendContextSnapshot> = () =>
      buildContextSnapshot(),
  ) {}

  async checkStatus(signal?: AbortSignal): Promise<BackendCognitiveStatus> {
    try {
      const headers = await buildBackendHeaders();
      const response = await fetch(resolveBackendUrl('/api/v1/cognitive/status'), {
        method: 'GET',
        headers,
        signal,
      });
      if (!response.ok) {
        return {
          reachable: false,
          configured: false,
          model: 'unavailable',
          error: await parseErrorResponse(response),
        };
      }
      const data = (await response.json()) as {
        configured: boolean;
        model: string;
      };
      return {
        reachable: true,
        configured: Boolean(data.configured),
        model: data.model,
      };
    } catch (err) {
      const normalized = normalizeBackendError(err, 'Unable to reach LUNA.');
      return {
        reachable: false,
        configured: false,
        model: 'offline',
        error: normalized.message,
      };
    }
  }

  private async postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), AppConfig.cognitiveRequestTimeoutMs);
    const onParentAbort = () => controller.abort();
    signal?.addEventListener('abort', onParentAbort);

    try {
      const headers = await buildBackendHeaders();
      const response = await fetch(resolveBackendUrl(path), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(await parseErrorResponse(response));
      }
      return (await response.json()) as T;
    } catch (err) {
      if (signal?.aborted) {
        throw new Error('Request cancelled.');
      }
      throw normalizeBackendError(err, 'Unable to reach LUNA right now.');
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  private async postChatWithOptionalStream(
    payload: Record<string, unknown>,
    signal?: AbortSignal,
    onPartialText?: (partial: string) => void,
  ): Promise<CognitiveChatApiResponse> {
    // Use SSE streaming when callbacks are supplied and runtime supports ReadableStream
    const supportsReadableStream =
      typeof ReadableStream !== 'undefined' && typeof TextDecoder !== 'undefined';
    if (onPartialText && supportsReadableStream) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), AppConfig.cognitiveRequestTimeoutMs);
      const onParentAbort = () => controller.abort();
      signal?.addEventListener('abort', onParentAbort);

      try {
        const headers = await buildBackendHeaders();
        const response = await fetch(resolveBackendUrl('/api/v1/cognitive/chat'), {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...payload, stream: true }),
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error(await parseErrorResponse(response));
        }

        const reader = response.body?.getReader?.();
        if (reader) {
          const decoder = new TextDecoder();
          let buffer = '';
          let accumulated = '';
          let finalResponse: CognitiveChatApiResponse | null = null;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n\n');
            buffer = lines.pop() ?? '';

            for (const block of lines) {
              const dataLine = block
                .split('\n')
                .find((l) => l.startsWith('data: '));
              if (!dataLine) continue;
              const event = JSON.parse(dataLine.slice(6)) as {
                type: 'chunk' | 'done' | 'error';
                text?: string;
                response?: CognitiveChatApiResponse;
                message?: string;
              };
              if (event.type === 'chunk' && event.text) {
                accumulated += event.text;
                onPartialText(accumulated);
              } else if (event.type === 'error') {
                throw new Error(event.message ?? 'Streaming error.');
              } else if (event.type === 'done' && event.response) {
                finalResponse = event.response;
              }
            }
          }

          if (finalResponse) {
            return finalResponse;
          }
        }
      } catch (err) {
        if (signal?.aborted) {
          throw new Error('Request cancelled.');
        }
        // Fall through only if stream reader wasn't supported; rethrow normalized API/network errors
        if (err instanceof Error && !err.message.includes('getReader')) {
          throw normalizeBackendError(err, 'Unable to reach LUNA right now.');
        }
      } finally {
        clearTimeout(timeoutId);
        signal?.removeEventListener('abort', onParentAbort);
      }
    }

    return this.postJson<CognitiveChatApiResponse>(
      '/api/v1/cognitive/chat',
      { ...payload, stream: false },
      signal,
    );
  }

  private async processApiResponse(params: {
    apiResponse: CognitiveChatApiResponse;
    conversationId: string;
    languagePreference: CognitiveLanguagePreference;
    history: { role: 'user' | 'assistant'; text: string; timestamp?: string }[];
    summary: string | null;
    signal?: AbortSignal;
    onToolExecution?: (toolNames: string[]) => void;
    accumulatedTools?: { toolName: string; success: boolean; summary: string }[];
    hadMutation?: boolean;
    depth?: number;
  }): Promise<CognitiveTurnOutcome> {
    const {
      apiResponse,
      conversationId,
      languagePreference,
      history,
      summary,
      signal,
      onToolExecution,
      accumulatedTools = [],
      hadMutation = false,
      depth = 0,
    } = params;

    if (apiResponse.status === 'completed' || apiResponse.tool_calls.length === 0) {
      return {
        status: 'completed',
        turnId: apiResponse.turn_id,
        reply: apiResponse.reply,
        model: apiResponse.model,
        executedTools: accumulatedTools,
        pendingConfirmations: [],
        autoExecutedResults: [],
        hadTaskMutation: hadMutation,
      };
    }

    if (depth >= 4) {
      return {
        status: 'completed',
        turnId: apiResponse.turn_id,
        reply: 'Completed the requested task steps.',
        model: apiResponse.model,
        executedTools: accumulatedTools,
        pendingConfirmations: [],
        autoExecutedResults: [],
        hadTaskMutation: hadMutation,
      };
    }

    const needsConfirm = apiResponse.tool_calls.filter((c) => c.requires_confirmation);
    const autoCalls = apiResponse.tool_calls.filter((c) => !c.requires_confirmation);

    const autoResults: ClientToolResult[] = [];
    let nextHadMutation = hadMutation;
    const nextExecuted = [...accumulatedTools];

    if (autoCalls.length > 0) {
      onToolExecution?.(autoCalls.map((c) => c.tool_name));
      for (const call of autoCalls) {
        const res = await this.bridge.executeToolCall(call, false);
        autoResults.push(res);
        nextExecuted.push({
          toolName: res.tool_name,
          success: res.success,
          summary: formatExecutedToolSummary(res),
        });
        if (res.success && MUTATING_TOOLS.has(res.tool_name)) {
          nextHadMutation = true;
        }
      }
    }

    if (needsConfirm.length > 0) {
      return {
        status: 'confirmation_required',
        turnId: apiResponse.turn_id,
        reply: '',
        model: apiResponse.model,
        executedTools: nextExecuted,
        pendingConfirmations: needsConfirm,
        autoExecutedResults: autoResults,
        hadTaskMutation: nextHadMutation,
      };
    }

    const context = await this.getContextSnapshot();
    const followUp = await this.postJson<CognitiveChatApiResponse>(
      '/api/v1/cognitive/tool-result',
      {
        conversation_id: conversationId,
        turn_id: apiResponse.turn_id,
        language_preference: languagePreference,
        context,
        history,
        conversation_summary: summary,
        results: autoResults,
      },
      signal,
    );

    return this.processApiResponse({
      apiResponse: followUp,
      conversationId,
      languagePreference,
      history,
      summary,
      signal,
      onToolExecution,
      accumulatedTools: nextExecuted,
      hadMutation: nextHadMutation,
      depth: depth + 1,
    });
  }

  async sendMessage(options: SendMessageOptions): Promise<CognitiveTurnOutcome> {
    const context = await this.getContextSnapshot();
    const session = await authService.getSession().catch(() => null);
    if (!session) {
      const localMemCtx = await memoryEngine.getPromptContext(options.message, 6).catch(() => '');
      if (localMemCtx) {
        context.memory_context = localMemCtx;
      }
    }

    const apiResponse = await this.postChatWithOptionalStream(
      {
        conversation_id: options.conversationId,
        message: options.message,
        language_preference: options.languagePreference,
        context,
        history: options.history,
        conversation_summary: options.summary,
      },
      options.signal,
      options.onPartialText,
    );

    const outcome = await this.processApiResponse({
      apiResponse,
      conversationId: options.conversationId,
      languagePreference: options.languagePreference,
      history: options.history,
      summary: options.summary,
      signal: options.signal,
      onToolExecution: options.onToolExecution,
    });

    if (outcome.status === 'completed' && outcome.reply) {
      void memoryEngine
        .extractFromTurn({
          userText: options.message,
          assistantText: outcome.reply,
          conversationId: options.conversationId,
          sourceType: 'conversation',
        })
        .catch(() => undefined);
    }

    return outcome;
  }

  async resolvePendingConfirmations(params: {
    conversationId: string;
    turnId: string;
    languagePreference: CognitiveLanguagePreference;
    history: { role: 'user' | 'assistant'; text: string; timestamp?: string }[];
    summary: string | null;
    pendingCalls: PendingToolCall[];
    priorAutoResults: ClientToolResult[];
    confirmed: boolean;
    signal?: AbortSignal;
  }): Promise<CognitiveTurnOutcome> {
    const allResults: ClientToolResult[] = [...params.priorAutoResults];
    const executedTools: { toolName: string; success: boolean; summary: string }[] = [];
    let hadMutation = false;

    for (const call of params.pendingCalls) {
      const res = await this.bridge.executeToolCall(call, params.confirmed);
      allResults.push(res);
      executedTools.push({
        toolName: res.tool_name,
        success: res.success,
        summary: formatExecutedToolSummary(res),
      });
      if (res.success && MUTATING_TOOLS.has(res.tool_name)) {
        hadMutation = true;
      }
    }

    const context = await this.getContextSnapshot();
    const followUp = await this.postJson<CognitiveChatApiResponse>(
      '/api/v1/cognitive/tool-result',
      {
        conversation_id: params.conversationId,
        turn_id: params.turnId,
        language_preference: params.languagePreference,
        context,
        history: params.history,
        conversation_summary: params.summary,
        results: allResults,
      },
      params.signal,
    );

    return this.processApiResponse({
      apiResponse: followUp,
      conversationId: params.conversationId,
      languagePreference: params.languagePreference,
      history: params.history,
      summary: params.summary,
      signal: params.signal,
      accumulatedTools: executedTools,
      hadMutation,
    });
  }
}

export const cognitiveEngine: ICognitiveEngine = new Phase3CognitiveEngine();
