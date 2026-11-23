import { vi } from "vitest";

export const ENV = {
  MAKERS_PUBLIC_URL: "https://mcp.example.com",
  MAKERS_ISSUER: "https://as.example.com",
  MAKERS_API_BASE: "https://api.example.com/v1",
  MAKERS_INTROSPECT_CLIENT_ID: "mcp",
  MAKERS_INTROSPECT_CLIENT_SECRET: "secret",
};

export type Call = { url: string; init: RequestInit; body: unknown };

/** 假的 fetch：introspect 走 introspectResult，/v1 按 Action 查 apiResults。 */
export function mockFetch(opts: {
  introspect?: unknown | ((token: string) => unknown);
  introspectStatus?: number;
  introspectThrows?: boolean;
  api?: Record<string, unknown>;
}) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const raw = typeof init.body === "string" ? init.body : "";
    if (url === `${ENV.MAKERS_ISSUER}/oauth/introspect`) {
      const form = new URLSearchParams(raw);
      calls.push({ url, init, body: Object.fromEntries(form) });
      if (opts.introspectThrows) throw new TypeError("fetch failed");
      const result =
        typeof opts.introspect === "function" ? opts.introspect(form.get("token") ?? "") : opts.introspect;
      return new Response(JSON.stringify(result ?? { active: false }), { status: opts.introspectStatus ?? 200 });
    }
    if (url === ENV.MAKERS_API_BASE) {
      const body = JSON.parse(raw) as Record<string, unknown>;
      calls.push({ url, init, body });
      const result = opts.api?.[String(body.Action)] ?? { Code: 0, Data: { Response: { RequestId: "r" } } };
      return new Response(JSON.stringify(result), { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

export const ACTIVE = { active: true, client_id: "https://client.example/cimd.json", sub: "100001", scope: "workspaces", exp: 9999999999 };

let id = 0;
export function mcpRequest(method: string, params: unknown, token: string | null = "mkat_good") {
  id += 1;
  return new Request(`${ENV.MAKERS_PUBLIC_URL}/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "Mcp-Protocol-Version": "2025-06-18",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
}

export const callTool = (name: string, args: Record<string, unknown> = {}, token: string | null = "mkat_good") =>
  mcpRequest("tools/call", { name, arguments: args }, token);

export const ok = (response: Record<string, unknown>) => ({ Code: 0, Data: { Response: { RequestId: "r", ...response } } });
