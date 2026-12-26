import { NextRequest } from 'next/server';
import { authenticateRequest, unauthorized } from '@/lib/api-auth';
import { isAppError } from '@/lib/errors';
import { trackOrder } from '@/lib/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const TERMINAL = new Set(['DELIVERED', 'CANCELLED']);
const POLL_MS = 5_000;
const MAX_TICKS = 20; // ~100s per SSE connection; EventSource reconnects automatically if still active.

function sseEvent(data: unknown, event = 'status'): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * GET /api/orders/[id]/stream
 * Server-Sent Events stream pushing derived order lifecycle updates live into the UI/chat.
 */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await authenticateRequest(req);
  if (!auth) return unauthorized();
  const { id } = await context.params;

  // Verify ownership before opening the stream.
  let initial;
  try {
    initial = await trackOrder(auth.user.id, { order_id: id });
  } catch (err) {
    if (isAppError(err)) {
      return Response.json({ error: { code: err.code, message: err.message } }, { status: err.httpStatus });
    }
    return Response.json({ error: { code: 'NOT_FOUND', message: 'Order not found.' } }, { status: 404 });
  }

  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: Uint8Array) => {
        if (closed) return;
        try {
          controller.enqueue(chunk);
        } catch {
          closed = true;
        }
      };

      const finish = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      req.signal.addEventListener('abort', finish);

      let lastStatus = initial.status;
      send(sseEvent({ ...initial, changed: true }));
      if (TERMINAL.has(initial.status)) {
        finish();
        return;
      }

      for (let tick = 0; tick < MAX_TICKS && !closed; tick++) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (closed) break;
        try {
          const current = await trackOrder(auth.user.id, { order_id: id });
          const changed = current.status !== lastStatus;
          if (changed) {
            lastStatus = current.status;
            send(sseEvent({ ...current, changed: true }));
          } else {
            // Keep-alive comment + current ETA every tick.
            send(sseEvent({ ...current, changed: false }, 'tick'));
          }
          if (TERMINAL.has(current.status)) {
            finish();
            return;
          }
        } catch {
          finish();
          return;
        }
      }
      finish();
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  });
}
