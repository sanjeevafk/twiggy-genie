/**
 * Small, dependency-free LLM adapter over the OpenAI-compatible Chat Completions API.
 *
 * Supported providers (selected with LLM_PROVIDER):
 *   groq        https://api.groq.com/openai/v1               GROQ_API_KEY, GROQ_MODEL
 *   gemini      https://generativelanguage.googleapis.com/... GOOGLE_GENERATIVE_AI_API_KEY (or GEMINI_API_KEY), GEMINI_MODEL
 *   meta        https://api.meta.ai/v1                       META_API_KEY (or MODEL_API_KEY), META_MODEL
 *   openai      LLM_BASE_URL / OPENAI_BASE_URL, LLM_API_KEY / OPENAI_API_KEY, LLM_MODEL
 *   openai-compatible  alias of openai
 *
 * Every provider speaks the same chat-completions JSON with tool calls, so the agent
 * loop does not care which one is configured. No SDKs, no key ever leaves the server.
 */

export interface LlmToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface LlmToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface LlmUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export interface LlmCompletion {
  content: string;
  toolCalls: LlmToolCall[];
  finishReason: string;
  usage?: LlmUsage;
}

export interface LlmConfig {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  /** Extra headers (some gateways want an HTTP-Referer or similar). */
  headers?: Record<string, string>;
  maxTokens: number;
  /** Optional reasoning effort for reasoning-capable models (Meta / Groq gpt-oss). */
  reasoningEffort?: string;
}

export class LlmError extends Error {
  readonly status?: number;
  readonly retryable: boolean;
  constructor(message: string, opts: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = 'LlmError';
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
  }
}

function env(overrides: Record<string, string | undefined>, key: string): string {
  return (overrides[key] ?? '').trim();
}

/**
 * Resolves the provider configuration from environment variables. Throws a clear error
 * (never prints the key) when the selected provider has no key configured.
 */
export function resolveLlmConfig(overrides: Record<string, string | undefined> = process.env): LlmConfig {
  const provider = (env(overrides, 'LLM_PROVIDER') || 'groq').toLowerCase();
  const maxTokens = Number(env(overrides, 'LLM_MAX_TOKENS')) > 0 ? Number(env(overrides, 'LLM_MAX_TOKENS')) : 3000;

  if (provider === 'groq') {
    const apiKey = env(overrides, 'GROQ_API_KEY');
    if (!apiKey) throw new LlmError('GROQ_API_KEY is not set. Add a free Groq key or switch LLM_PROVIDER.');
    return {
      provider,
      baseUrl: (env(overrides, 'GROQ_BASE_URL') || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
      model: env(overrides, 'GROQ_MODEL') || 'llama-3.3-70b-versatile',
      apiKey,
      maxTokens,
    };
  }

  if (provider === 'gemini' || provider === 'google') {
    const apiKey = env(overrides, 'GOOGLE_GENERATIVE_AI_API_KEY') || env(overrides, 'GEMINI_API_KEY');
    if (!apiKey) throw new LlmError('GOOGLE_GENERATIVE_AI_API_KEY (or GEMINI_API_KEY) is not set.');
    return {
      provider: 'gemini',
      baseUrl: (env(overrides, 'GEMINI_BASE_URL') || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, ''),
      model: env(overrides, 'GEMINI_MODEL') || 'gemini-2.5-flash',
      apiKey,
      maxTokens,
    };
  }

  if (provider === 'meta') {
    const apiKey = env(overrides, 'META_API_KEY') || env(overrides, 'MODEL_API_KEY');
    if (!apiKey) throw new LlmError('META_API_KEY (or MODEL_API_KEY) is not set.');
    return {
      provider: 'meta',
      baseUrl: (env(overrides, 'META_BASE_URL') || 'https://api.meta.ai/v1').replace(/\/$/, ''),
      model: env(overrides, 'META_MODEL') || 'muse-ember-1.1',
      apiKey,
      maxTokens,
      reasoningEffort: env(overrides, 'LLM_REASONING_EFFORT') || 'low',
    };
  }

  if (provider === 'openai' || provider === 'openai-compatible') {
    const apiKey = env(overrides, 'LLM_API_KEY') || env(overrides, 'OPENAI_API_KEY') || 'no-key';
    const baseUrl = env(overrides, 'LLM_BASE_URL') || env(overrides, 'OPENAI_BASE_URL') || 'https://api.openai.com/v1';
    return {
      provider: 'openai-compatible',
      baseUrl: baseUrl.replace(/\/$/, ''),
      model: env(overrides, 'LLM_MODEL') || env(overrides, 'OPENAI_MODEL') || 'gpt-4o-mini',
      apiKey,
      maxTokens,
    };
  }

  throw new LlmError(`Unknown LLM_PROVIDER "${provider}". Use groq, gemini, meta or openai-compatible.`);
}

/** Safe description for logs / health checks (never includes the key). */
export function describeLlm(config: LlmConfig): { provider: string; model: string; base_url_host: string } {
  let host = '';
  try {
    host = new URL(config.baseUrl).host;
  } catch {
    host = config.baseUrl;
  }
  return { provider: config.provider, model: config.model, base_url_host: host };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normaliseToolCalls(raw: unknown): LlmToolCall[] {
  if (!Array.isArray(raw)) return [];
  const out: LlmToolCall[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const tc = item as { id?: string; type?: string; function?: { name?: string; arguments?: unknown } };
    const name = tc.function?.name;
    if (!name) continue;
    const rawArgs = tc.function?.arguments;
    const args = rawArgs === undefined || rawArgs === null ? '{}' : typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs);
    out.push({
      id: tc.id || `call_${out.length + 1}_${Math.random().toString(36).slice(2, 8)}`,
      type: 'function',
      function: { name, arguments: args },
    });
  }
  return out;
}

/**
 * One chat-completion call. Retries twice on 429/5xx/network errors with a short backoff.
 * Returns assistant text plus any tool calls to execute.
 */
export async function chatCompletion(
  config: LlmConfig,
  input: { messages: LlmMessage[]; tools?: LlmToolSpec[]; maxTokens?: number; timeoutMs?: number },
): Promise<LlmCompletion> {
  const url = `${config.baseUrl}/chat/completions`;
  const body: Record<string, unknown> = {
    model: config.model,
    messages: input.messages,
    max_tokens: input.maxTokens ?? config.maxTokens,
  };
  if (input.tools && input.tools.length > 0) {
    body.tools = input.tools;
    body.tool_choice = 'auto';
  }
  if (config.reasoningEffort) body.reasoning_effort = config.reasoningEffort;

  const attempts = 3;
  let lastError: LlmError | null = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 90_000);
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${config.apiKey}`,
            ...(config.headers ?? {}),
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      const text = await res.text();
      if (!res.ok) {
        let detail = text.slice(0, 400);
        try {
          const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
          const msg = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message ?? parsed.message;
          if (msg) detail = msg;
        } catch {
          /* keep raw text */
        }
        const retryable = res.status === 429 || res.status >= 500;
        lastError = new LlmError(`LLM request failed (${res.status}): ${detail}`, { status: res.status, retryable });
        if (retryable && attempt < attempts) {
          await sleep(800 * attempt * attempt);
          continue;
        }
        throw lastError;
      }

      let data: {
        choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown }; finish_reason?: string }>;
        usage?: LlmUsage;
      };
      try {
        data = JSON.parse(text);
      } catch {
        throw new LlmError('LLM returned a non-JSON response.');
      }
      const choice = data.choices?.[0];
      if (!choice) throw new LlmError('LLM returned no choices.');
      const rawContent = choice.message?.content;
      const content = typeof rawContent === 'string' ? rawContent : Array.isArray(rawContent) ? rawContent.map((p) => (p as { text?: string }).text ?? '').join('') : '';
      return {
        content: content.trim(),
        toolCalls: normaliseToolCalls(choice.message?.tool_calls),
        finishReason: choice.finish_reason ?? 'stop',
        usage: data.usage,
      };
    } catch (err) {
      if (err instanceof LlmError) {
        if (err.retryable && attempt < attempts && lastError === err) {
          await sleep(800 * attempt * attempt);
          continue;
        }
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      lastError = new LlmError(`LLM network error: ${message}`, { retryable: true });
      if (attempt < attempts) {
        await sleep(800 * attempt * attempt);
        continue;
      }
      throw lastError;
    }
  }
  throw lastError ?? new LlmError('LLM request failed.');
}
