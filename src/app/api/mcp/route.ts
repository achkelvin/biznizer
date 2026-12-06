import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { getPublicEnv, isAuthDisabled } from "@/lib/env";
import { MCP_TOOLS, TOOL_ARGS, demoToolResult, isToolName, serverInstructions } from "@/lib/mcp/tools";

// Biznizer's MCP server: an AI assistant (Claude Code, Claude Desktop, or any client speaking the
// Model Context Protocol over Streamable HTTP) connects here to read the shop's figures.
//
// Stateless: each POST carries one JSON-RPC message (or a batch, for 2025-03-26 clients) and gets
// a plain JSON answer. No event stream and no sessions, so GET and DELETE are refused.
// The owner's connection key comes as "Authorization: Bearer bzk_...". The database checks it on
// every tool call (mcp_query); this file never stores or logs it, and it never goes in a URL.

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const KEY_PATTERN = /^bzk_[A-Za-z0-9_-]{20,100}$/;
const MAX_BODY_CHARACTERS = 100_000;
const MAX_BATCH = 20;
const SERVER_VERSION = "0.1.0";

type JsonObject = Record<string, unknown>;
type RpcId = string | number;

/** The key is unknown, revoked, or its maker is no longer the owner: the whole request gets 401. */
class KeyRefused extends Error {}
/** The database turned down the arguments; the assistant is told why so it can try again. */
class ToolInputError extends Error {}

// ---------- A light brake per key ----------
// Plenty for an assistant, but a runaway loop cannot hammer the database. Kept in memory, so
// each server instance counts on its own.

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 120;
const recentCalls = new Map<string, { start: number; count: number }>();

function allowCall(key: string) {
  const now = Date.now();
  const entry = recentCalls.get(key);
  if (!entry || now - entry.start > WINDOW_MS) {
    if (recentCalls.size > 1000) {
      for (const [stored, value] of recentCalls) if (now - value.start > WINDOW_MS) recentCalls.delete(stored);
    }
    recentCalls.set(key, { start: now, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= MAX_PER_WINDOW;
}

// ---------- Asking the shop ----------

let database: SupabaseClient | null = null;

function shopDatabase() {
  if (!database) {
    const env = getPublicEnv();
    // Not signed in as anyone: mcp_query() is granted to visitors and works out the shop from the key.
    database = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }
  return database;
}

async function askShop(key: string, tool: string, args: JsonObject): Promise<JsonObject> {
  if (isAuthDisabled()) {
    if (tool === "whoami") return { shop: "Demo shop", time_zone: "Asia/Jakarta" };
    if (!isToolName(tool)) throw new ToolInputError(`Unknown tool: ${tool}`);
    return demoToolResult(tool, args as never);
  }

  const { data, error } = await shopDatabase().rpc("mcp_query", { target_key: key, target_tool: tool, target_args: args });
  if (error) {
    if (error.code === "28000") throw new KeyRefused();
    if (error.code === "22023") throw new ToolInputError(error.message);
    console.error("MCP: the database could not answer", tool, error.code, error.message);
    throw new Error("The shop's database did not answer. Try again in a moment.");
  }
  return (data ?? {}) as JsonObject;
}

// ---------- JSON-RPC ----------

const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
const isRpcId = (value: unknown): value is RpcId => typeof value === "string" || (typeof value === "number" && Number.isFinite(value));

const answer = (id: RpcId, result: JsonObject) => ({ jsonrpc: "2.0", id, result });
const failure = (id: RpcId | null, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
const toolFailure = (message: string) => ({ content: [{ type: "text", text: message }], isError: true });

/** One message in, one answer out (null for notifications, which get no answer). */
async function handleMessage(message: unknown, key: string) {
  if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return failure(isObject(message) && isRpcId(message.id) ? message.id : null, -32600, "Invalid request");
  }
  // A notification (no id): notifications/initialized, notifications/cancelled and so on.
  if (!("id" in message)) return null;
  if (!isRpcId(message.id)) return failure(null, -32600, "Invalid request: the id must be a string or a number");

  const id = message.id;
  const params = isObject(message.params) ? message.params : {};

  switch (message.method) {
    case "initialize": {
      // Checks the key now, so a wrong one shows up when connecting rather than on the first question.
      const shop = await askShop(key, "whoami", {});
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const shopName = typeof shop.shop === "string" ? shop.shop : "the shop";
      const timeZone = typeof shop.time_zone === "string" ? shop.time_zone : "Asia/Jakarta";
      return answer(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "biznizer", title: `Biznizer (${shopName})`, version: SERVER_VERSION },
        instructions: serverInstructions(shopName, timeZone),
      });
    }
    case "ping":
      return answer(id, {});
    case "tools/list":
      return answer(id, { tools: MCP_TOOLS });
    case "tools/call": {
      const name = params.name;
      if (!isToolName(name)) return failure(id, -32602, `Unknown tool: ${typeof name === "string" ? name : "(none)"}`);
      const parsed = TOOL_ARGS[name].safeParse(params.arguments ?? {});
      if (!parsed.success) return answer(id, toolFailure(`The arguments for ${name} are not right:\n${z.prettifyError(parsed.error)}`));
      try {
        const data = await askShop(key, name, parsed.data);
        return answer(id, { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: false });
      } catch (error) {
        if (error instanceof KeyRefused) throw error;
        return answer(id, toolFailure(error instanceof Error ? error.message : "Something went wrong."));
      }
    }
    default:
      return failure(id, -32601, `Method not found: ${message.method}`);
  }
}

// ---------- HTTP ----------

const NO_STORE = { "Cache-Control": "no-store" };

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { ...NO_STORE, ...headers } });
}

function refuseKey(message: string) {
  return json(401, failure(null, -32001, message), { "WWW-Authenticate": 'Bearer realm="biznizer", error="invalid_token"' });
}

function bearerKey(request: Request) {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  return match && KEY_PATTERN.test(match[1]) ? match[1] : null;
}

export async function POST(request: Request) {
  // Browsers send an Origin; MCP clients do not. A page on another site may not call in (DNS rebinding).
  const origin = request.headers.get("origin");
  if (origin) {
    let sameHost = false;
    try {
      sameHost = new URL(origin).host === request.headers.get("host");
    } catch {}
    if (!sameHost) return json(403, failure(null, -32600, "Requests from other websites are not allowed"));
  }

  const version = request.headers.get("mcp-protocol-version");
  if (version && !PROTOCOL_VERSIONS.includes(version)) {
    return json(400, failure(null, -32600, `Unsupported MCP protocol version ${version}. Supported: ${PROTOCOL_VERSIONS.join(", ")}`));
  }

  const key = bearerKey(request);
  if (!key) return refuseKey("Send your Biznizer connection key in the Authorization header: Bearer bzk_... Make one on the Connections page.");
  if (!allowCall(key)) return json(429, failure(null, -32000, "Too many requests. Wait a minute and try again."), { "Retry-After": "60" });

  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_CHARACTERS) return json(413, failure(null, -32600, "Request too large"));
  const text = await request.text();
  if (text.length > MAX_BODY_CHARACTERS) return json(413, failure(null, -32600, "Request too large"));

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, failure(null, -32700, "Parse error: the body must be JSON"));
  }

  try {
    if (Array.isArray(body)) {
      if (body.length === 0 || body.length > MAX_BATCH) return json(400, failure(null, -32600, `A batch must hold 1 to ${MAX_BATCH} messages`));
      const replies = [];
      for (const message of body) {
        const reply = await handleMessage(message, key);
        if (reply) replies.push(reply);
      }
      return replies.length ? json(200, replies) : new Response(null, { status: 202, headers: NO_STORE });
    }
    const reply = await handleMessage(body, key);
    return reply ? json(200, reply) : new Response(null, { status: 202, headers: NO_STORE });
  } catch (error) {
    if (error instanceof KeyRefused) return refuseKey("This connection key is not valid, or it was revoked. Make a new one on the Connections page.");
    console.error("MCP: request failed", error instanceof Error ? error.message : error);
    return json(500, failure(null, -32603, "Internal error"));
  }
}

// No event stream to open and no session to end: this server answers each POST on its own.
export function GET() {
  return new Response(null, { status: 405, headers: { Allow: "POST", ...NO_STORE } });
}

export function DELETE() {
  return new Response(null, { status: 405, headers: { Allow: "POST", ...NO_STORE } });
}
