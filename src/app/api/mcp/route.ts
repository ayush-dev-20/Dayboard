import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { handleRpc } from "@/modules/agents/mcp/server";
import { authenticate } from "@/modules/agents/mcp/tokens";

// The MCP endpoint (V3 feature 09 §7A). Bearer token only: no cookie is read, so a web page cannot use a signed-in browser to reach it.
// A missing, wrong, expired or revoked token, or MCP switched off for the person, is the same bare 401.

export const dynamic = "force-dynamic";
const MAX_BODY = 200_000;

export async function POST(request: Request) {
  if (!env.mcpEnabled) return new NextResponse(null, { status: 404 });
  const auth = await authenticate(request.headers.get("authorization"));
  if (!auth) {
    return new NextResponse(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  }
  const text = await request.text();
  if (text.length > MAX_BODY) return new NextResponse(null, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
  }
  try {
    if (Array.isArray(body)) {
      const out = [];
      for (const m of body.slice(0, 20)) {
        const r = await handleRpc(auth, m);
        if (r) out.push(r);
      }
      return out.length ? NextResponse.json(out) : new NextResponse(null, { status: 202 });
    }
    const r = await handleRpc(auth, body as never);
    return r ? NextResponse.json(r) : new NextResponse(null, { status: 202 });
  } catch (error) {
    logger.warn("mcp request failed", { error });
    return NextResponse.json({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32603, message: "Internal error" },
    });
  }
}

export function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
