import { and, eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { db, schema } from '@/db';
import { authenticateRequest, errorResponse, readJson, unauthorized } from '@/lib/api-auth';
import { runAgent, type AgentEvent } from '@/lib/agent';
import { createServiceTools } from '@/lib/agent-tools';
import { AppError, errorPayload, isAppError } from '@/lib/errors';
import { LlmError, resolveLlmConfig } from '@/lib/llm';
import { getEnvironmentContext, formatEnvironmentContextLine } from '@/lib/context';
import { getPastOrderPreferences } from '@/lib/service/orders';
import { messagesFromHistory } from '@/lib/agent';
import type { LlmMessage } from '@/lib/llm';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ndjson(obj: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(obj) + '\n');
}

/**
 * POST /api/chat  { message: string, conversation_id?: string }
 * Streams newline-delimited JSON events:
 *   {type:"conversation", conversation_id}
 *   {type:"step", step}
 *   {type:"tool_call", id, name, args}
 *   {type:"tool_result", id, name, ok, data}
 *   {type:"usage", usage}
 *   {type:"text", text}
 *   {type:"error", message, code?}
 *   {type:"done", steps}
 * The full LLM transcript (including tool results) is stored in Postgres keyed by user, so
 * the next turn can reuse the confirmation id from the preview shown earlier.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();

  const body = await readJson(req);
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) {
    return errorResponse(new AppError('NOT_FOUND', 'message is required.'), 'chat');
  }
  if (message.length > 4000) {
    return errorResponse(new AppError('NOT_FOUND', 'message is too long (max 4000 characters).'), 'chat');
  }
  const requestedId = typeof body.conversation_id === 'string' && UUID_RE.test(body.conversation_id) ? body.conversation_id : null;

  let llm;
  try {
    llm = resolveLlmConfig();
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'LLM is not configured.';
    console.error('[chat] LLM config error', detail);
    return Response.json(
      { error: { code: 'LLM_NOT_CONFIGURED', message: `The assistant is not configured on this deployment (${detail}).` } },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }

  // Load existing conversation owned by this user, or create a new one.
  let conversationId: string | null = null;
  let history: LlmMessage[] = [];
  if (requestedId) {
    const [existing] = await db
      .select()
      .from(schema.conversations)
      .where(and(eq(schema.conversations.id, requestedId), eq(schema.conversations.userId, auth.user.id)))
      .limit(1);
    if (existing) {
      conversationId = existing.id;
      history = Array.isArray(existing.messages) ? (existing.messages as LlmMessage[]) : [];
    }
  }
  if (!conversationId) {
    const [created] = await db.insert(schema.conversations).values({ userId: auth.user.id, messages: [] }).returning({ id: schema.conversations.id });
    conversationId = created.id;
  }

  // Keep the conversation bounded: last 60 messages, but always start from a user message.
  let trimmed = history.slice(-60);
  const firstUser = trimmed.findIndex((m) => m.role === 'user');
  if (firstUser > 0) trimmed = trimmed.slice(firstUser);
  trimmed.push({ role: 'user', content: message });

  const tools = createServiceTools(auth.user.id);
  const [pastPrefs, envCtx] = await Promise.all([
    getPastOrderPreferences(auth.user.id).catch(() => null),
    getEnvironmentContext(auth.profile.city).catch(() => null),
  ]);
  const profile = {
    diet: auth.profile.diet,
    allergens: auth.profile.allergens,
    city: auth.profile.city,
    budget: auth.profile.defaultBudget,
    address: auth.profile.address,
    pastOrders: pastPrefs?.summaryLine ?? null,
    environmentContext: envCtx ? formatEnvironmentContextLine(envCtx) : null,
  };
  const activeConversationId = conversationId;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: unknown) => {
        try {
          controller.enqueue(ndjson(event));
        } catch {
          /* client went away */
        }
      };
      send({ type: 'conversation', conversation_id: activeConversationId });

      let finalConversation: LlmMessage[] = trimmed;
      try {
        const result = await runAgent({
          tools,
          conversation: trimmed,
          profile,
          llm,
          maxSteps: 14,
          onEvent: (event: AgentEvent) => {
            if (event.type !== 'done') send(event);
          },
        });
        finalConversation = result.conversation;
        send({ type: 'done', steps: result.steps });
      } catch (err) {
        console.error('[chat] agent error', err);
        let friendly = 'Something went wrong while talking to the assistant. Please try again.';
        let code: string | undefined;
        if (err instanceof LlmError) {
          friendly =
            err.status === 429
              ? 'The assistant is getting too many requests right now. Please wait a few seconds and try again.'
              : 'The assistant could not be reached just now. Please try again in a moment.';
          code = 'LLM_ERROR';
        }
        finalConversation = [...trimmed, { role: 'assistant', content: friendly }];
        send({ type: 'error', message: friendly, code });
        send({ type: 'text', text: friendly });
        send({ type: 'done', steps: 0 });
      }

      try {
        await db
          .update(schema.conversations)
          .set({ messages: finalConversation, updatedAt: new Date() })
          .where(and(eq(schema.conversations.id, activeConversationId), eq(schema.conversations.userId, auth.user.id)));
      } catch (err) {
        console.error('[chat] failed to save conversation', err);
      }
      try {
        controller.close();
      } catch {
        /* already closed */
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}

/** GET /api/chat?conversation_id=... returns the text history for reloading a chat. */
export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  try {
    const id = req.nextUrl.searchParams.get('conversation_id') ?? '';
    if (!UUID_RE.test(id)) return Response.json({ conversation_id: null, messages: [] });
    const [existing] = await db
      .select()
      .from(schema.conversations)
      .where(and(eq(schema.conversations.id, id), eq(schema.conversations.userId, auth.user.id)))
      .limit(1);
    if (!existing) return Response.json({ conversation_id: null, messages: [] });
    const messages = messagesFromHistory(existing.messages as LlmMessage[]);
    return Response.json({ conversation_id: existing.id, messages }, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    if (isAppError(err)) return Response.json(errorPayload(err), { status: err.httpStatus });
    console.error('[chat] GET error', err);
    return Response.json({ conversation_id: null, messages: [] });
  }
}
