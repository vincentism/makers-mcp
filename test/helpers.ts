import { vi } from "vitest";

/** 国际站：平台 API 在 edgeone.ai 下。部署链接是否需要访问参数只取决于项目的加速区域，与站点无关。 */
export const ENV = {
  MAKERS_PUBLIC_URL: "https://mcp.example.com",
  MAKERS_ISSUER: "https://as.example.com",
  MAKERS_API_BASE: "https://api.edgeone.ai/v1",
};

/** 中国站：平台 API 不在 edgeone.ai 下。 */
export const CN_ENV = { ...ENV, MAKERS_API_BASE: "https://api.example.cn/v1" };

export type Call = { url: string; init: RequestInit; body: Record<string, unknown> };

const ZONES = {
  Code: 0,
  Data: { Response: { RequestId: "r", Zones: [{ ZoneId: "zone-a", ZoneName: "A", Status: "Normal" }] } },
};

/**
 * 假的 fetch，只服务 /v1。
 * probe 决定 DescribePagesAuthorizedZones 的返回；api 覆盖其它 Action。
 * 值可以是 Response 对象（用于模拟 HTTP 状态码），也可以是抛错。
 */
export function mockFetch(opts: {
  probe?: unknown;
  api?: Record<string, unknown>;
}) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    if (![ENV.MAKERS_API_BASE, CN_ENV.MAKERS_API_BASE].includes(url)) throw new Error(`unexpected fetch ${url}`);
    const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as Record<string, unknown>;
    calls.push({ url, init, body });
    const action = String(body.Action);
    const scripted = action === "DescribePagesAuthorizedZones" ? opts.probe : opts.api?.[action];
    if (scripted instanceof Error) throw scripted;
    if (scripted instanceof Response) return scripted;
    return new Response(JSON.stringify(scripted ?? ZONES), { status: 200 });
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

export const ZONES_PAYLOAD = ZONES;
export const zonesOf = (value: unknown) =>
  (value as { Data: { Response: { Zones: unknown[] } } }).Data.Response.Zones;
/** 自定义验票返回的空间列表，用于构造不同状态的空间。 */
export const zonesPayload = (zones: unknown[]) => ({ Code: 0, Data: { Response: { RequestId: "r", Zones: zones } } });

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

export const project = (fields: Record<string, unknown> = {}) =>
  ok({ Projects: [{ ProjectId: "p1", Name: "p1", PresetDomain: "p1.edgeone.cool", Area: "global", IsTld: 0, ...fields }] });
