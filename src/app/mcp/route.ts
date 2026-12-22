import { NextRequest } from 'next/server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { getUserByBearerToken } from '@/lib/auth';
import { createMcpServer } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function jsonRpcError(status: number, code: number, message: string, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

/**
 * MCP Streamable HTTP endpoint (stateless mode: no session id, JSON responses, Bearer token
 * per request, no cookies). A fresh McpServer + transport pair is created for every POST so
 * the endpoint survives serverless cold starts.
 */
export async function POST(req: NextRequest) {
  const auth = await getUserByBearerToken(req.headers.get('authorization'));
  if (!auth) {
    return jsonRpcError(401, -32001, 'Unauthorized: missing or unknown bearer token. Send Authorization: Bearer <token>.', {
      'www-authenticate': 'Bearer realm="twiggy-genie"',
    });
  }

  let bodyText: string;
  try {
    bodyText = await req.text();
  } catch {
    return jsonRpcError(400, -32700, 'Parse error: could not read request body');
  }

  // Be lenient about the Accept header: the MCP spec wants both application/json and
  // text/event-stream, and some hand-written clients only send one of them.
  const accept = req.headers.get('accept') ?? '';
  const headers = new Headers(req.headers);
  if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
    headers.set('accept', 'application/json, text/event-stream');
  }
  headers.delete('content-length');
  headers.delete('content-encoding');

  const server = createMcpServer(auth.user.id);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless: no Mcp-Session-Id
    enableJsonResponse: true, // plain JSON responses, no SSE stream
  });
  await server.connect(transport);

  try {
    const webReq = new Request('http://localhost/api/mcp', { method: 'POST', headers, body: bodyText });
    const response = await transport.handleRequest(webReq);
    const out = new Response(response.body, { status: response.status, headers: response.headers });
    out.headers.set('cache-control', 'no-store');
    return out;
  } catch (err) {
    console.error('[mcp] handler error', err);
    return jsonRpcError(500, -32603, 'Internal error');
  } finally {
    // Stateless: release the transport after the response has been produced.
    void server.close().catch(() => {});
  }
}

/** GET is not offered (no server-initiated SSE stream in stateless mode). */
export async function GET() {
  return jsonRpcError(405, -32000, 'Method Not Allowed: use POST for MCP Streamable HTTP.', { allow: 'POST' });
}

export async function DELETE() {
  return jsonRpcError(405, -32000, 'Method Not Allowed: stateless MCP server has no sessions to delete.', { allow: 'POST' });
}

export async function PUT() {
  return jsonRpcError(405, -32000, 'Method Not Allowed: use POST.', { allow: 'POST' });
}
