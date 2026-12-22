import { chatCompletion, resolveLlmConfig, type LlmConfig, type LlmMessage, type LlmToolSpec, type LlmUsage } from './llm';
import { BASE_SYSTEM_PROMPT, buildSystemPrompt, type ProfileContext } from './prompt';
import type { AgentTool } from './agent-tools';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export type AgentEvent =
  | { type: 'step'; step: number }
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; data: unknown }
  | { type: 'text'; text: string }
  | { type: 'usage'; usage: LlmUsage }
  | { type: 'error'; message: string }
  | { type: 'done'; steps: number };

export interface RunAgentOptions {
  tools: AgentTool[];
  /** Text-only history (web-style). Ignored when `conversation` is provided. */
  messages?: ChatTurn[];
  /** Full LLM conversation (including tool calls/results) from a previous turn. */
  conversation?: LlmMessage[];
  profile?: ProfileContext;
  systemPrompt?: string;
  llm?: LlmConfig;
  maxSteps?: number;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  onMessages?: (messages: LlmMessage[]) => void;
}

export interface RunAgentResult {
  text: string;
  steps: number;
  toolCalls: Array<{ name: string; args: Record<string, unknown>; ok: boolean; data: unknown }>;
  /** Full history including the system message. */
  messages: LlmMessage[];
  /** History without the system message, ready to pass back as `conversation` next turn. */
  conversation: LlmMessage[];
  usage: LlmUsage;
}

function safeParseArgs(raw: string): Record<string, unknown> | null {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function addUsage(a: LlmUsage, b?: LlmUsage): LlmUsage {
  if (!b) return a;
  return {
    prompt_tokens: (a.prompt_tokens ?? 0) + (b.prompt_tokens ?? 0),
    completion_tokens: (a.completion_tokens ?? 0) + (b.completion_tokens ?? 0),
    total_tokens: (a.total_tokens ?? 0) + (b.total_tokens ?? 0),
  };
}

function errorText(message: string): string {
  return JSON.stringify({ error: { code: 'NOT_FOUND', message }, code: 'NOT_FOUND', message });
}

/**
 * Runs one assistant turn: the model may call tools several times, then produces a final
 * text reply. Tool calls are executed sequentially so cart mutations stay ordered.
 */
export async function runAgent(options: RunAgentOptions): Promise<RunAgentResult> {
  const llm = options.llm ?? resolveLlmConfig();
  const maxSteps = options.maxSteps ?? 8;
  const emit = async (event: AgentEvent) => {
    if (!options.onEvent) return;
    try {
      await options.onEvent(event);
    } catch {
      /* a broken UI stream must never break the agent */
    }
  };

  const toolByName = new Map(options.tools.map((t) => [t.name, t]));
  const specs: LlmToolSpec[] = options.tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));

  const system = options.systemPrompt ?? (options.profile ? buildSystemPrompt(options.profile) : BASE_SYSTEM_PROMPT);
  const history: LlmMessage[] = [{ role: 'system', content: system }];
  if (options.conversation && options.conversation.length > 0) {
    // Copy so callers keep their own array untouched.
    for (const m of options.conversation) history.push({ ...m });
  } else {
    for (const turn of options.messages ?? []) {
      if (!turn.content?.trim()) continue;
      history.push({ role: turn.role, content: turn.content });
    }
  }

  const toolCalls: RunAgentResult['toolCalls'] = [];
  let usage: LlmUsage = {};
  let finalText = '';
  let steps = 0;

  for (let step = 1; step <= maxSteps; step++) {
    steps = step;
    await emit({ type: 'step', step });

    const completion = await chatCompletion(llm, { messages: history, tools: specs });
    usage = addUsage(usage, completion.usage);
    if (completion.usage) await emit({ type: 'usage', usage: completion.usage });

    if (completion.toolCalls.length === 0) {
      finalText = completion.content || '';
      history.push({ role: 'assistant', content: finalText });
      break;
    }

    history.push({
      role: 'assistant',
      content: completion.content || null,
      tool_calls: completion.toolCalls,
    });

    for (const call of completion.toolCalls) {
      const name = call.function.name;
      const args = safeParseArgs(call.function.arguments);
      const tool = toolByName.get(name);
      await emit({ type: 'tool_call', id: call.id, name, args: args ?? {} });

      let ok = false;
      let data: unknown;
      if (!args) {
        data = { error: { code: 'NOT_FOUND', message: `Could not parse arguments for ${name}.` }, code: 'NOT_FOUND', message: 'Bad tool arguments.' };
      } else if (!tool) {
        data = { error: { code: 'NOT_FOUND', message: `Unknown tool ${name}.` }, code: 'NOT_FOUND', message: `Unknown tool ${name}.` };
      } else {
        try {
          const outcome = await tool.execute(args);
          ok = outcome.ok;
          data = outcome.data;
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Tool execution failed.';
          console.error(`[agent] tool ${name} crashed`, err);
          data = { error: { code: 'NOT_FOUND', message: `The ${name} step failed unexpectedly.` }, code: 'NOT_FOUND', message };
        }
      }

      toolCalls.push({ name, args: args ?? {}, ok, data });
      await emit({ type: 'tool_result', id: call.id, name, ok, data });
      history.push({ role: 'tool', tool_call_id: call.id, name, content: JSON.stringify(data) });
    }

    // If this was the last allowed step, stop after reporting; the next turn continues.
    if (step === maxSteps) {
      finalText = completion.content?.trim() || "I've paused here because the request needed several steps. Tell me how you'd like to continue.";
      history.push({ role: 'assistant', content: finalText });
    }
  }

  await emit({ type: 'text', text: finalText });
  await emit({ type: 'done', steps });
  options.onMessages?.(history);

  return { text: finalText, steps, toolCalls, messages: history, conversation: history.slice(1), usage };
}

export function messagesFromHistory(history: LlmMessage[]): ChatTurn[] {
  return history
    .filter((m) => m.role === 'user' || (m.role === 'assistant' && typeof m.content === 'string' && m.content.trim().length > 0))
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content ?? '' }));
}

export { errorText as toolErrorText };
