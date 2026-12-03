import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import * as root from "../cloud-functions/index.js";
import * as fallback from "../cloud-functions/[[default]].js";
import { handleRequest } from "../src/server.js";
import { ENV, mcpRequest } from "./helpers.js";

type Context = { request: Request; env: typeof ENV };
type Handler = (context: Context) => Promise<Response>;
const entries: Array<[string, Record<string, unknown>]> = [["index.ts", root], ["[[default]].ts", fallback]];

function handler(entry: Record<string, unknown>, name: string): Handler {
  expect(entry[name], `${name} must be a concrete method entry`).toBeTypeOf("function");
  return entry[name] as Handler;
}

describe("Makers 发布入口", () => {
  it.each(entries)("%s 显式声明 GET/HEAD/POST/OPTIONS，不依赖省略 methods 的全方法路由", (file) => {
    const source = readFileSync(new URL(`../cloud-functions/${file}`, import.meta.url), "utf8");
    const exported = [...source.matchAll(/^export (?:async )?function (onRequest\w*)\(/gm)].map(match => match[1]);
    expect(exported.sort()).toEqual(["onRequestGet", "onRequestHead", "onRequestOptions", "onRequestPost"]);
    expect(exported).not.toContain("onRequest");
  });

  it.each(entries)("%s 根 POST 未认证仍返回 401 和正确元数据链接", async (_file, entry) => {
    const response = await handler(entry, "onRequestPost")({ request: mcpRequest("initialize", {}, null), env: ENV });
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(`${ENV.MAKERS_PUBLIC_URL}/.well-known/oauth-protected-resource`);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("根 GET 提供非敏感健康状态，HEAD 无正文", async () => {
    const response = await handler(root, "onRequestGet")({ request: new Request(ENV.MAKERS_PUBLIC_URL), env: ENV });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", server: "edgeone-makers", version: "0.1.0", transport: "streamable-http" });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const head = await handler(root, "onRequestHead")({ request: new Request(ENV.MAKERS_PUBLIC_URL, { method: "HEAD" }), env: ENV });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("元数据 GET/HEAD 从真实子路径入口返回，MCP 带路径时正确暴露资源地址", async () => {
    const env = { ...ENV, MAKERS_PUBLIC_URL: `${ENV.MAKERS_PUBLIC_URL}/mcp` };
    const url = `${ENV.MAKERS_PUBLIC_URL}/.well-known/oauth-protected-resource/mcp`;
    const response = await handler(fallback, "onRequestGet")({ request: new Request(url), env });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ resource: env.MAKERS_PUBLIC_URL, authorization_servers: [env.MAKERS_ISSUER] });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const head = await handler(fallback, "onRequestHead")({ request: new Request(url, { method: "HEAD" }), env });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    const post = await handler(fallback, "onRequestPost")({ request: new Request(url, { method: "POST", body: "{}" }), env });
    expect(post.status).toBe(405);
    expect(post.headers.get("Allow")).toBe("GET, HEAD");
  });

  it("/healthz 不调用平台；MCP GET 不冒充 SSE，错误路径仍 404", async () => {
    const fetch = vi.fn(async () => { throw new Error("health must not call platform"); });
    const health = await handleRequest(new Request(`${ENV.MAKERS_PUBLIC_URL}/healthz`), ENV, { fetch });
    expect(health.status).toBe(200);
    expect(fetch).not.toHaveBeenCalled();
    const sse = await handler(root, "onRequestGet")({ request: new Request(ENV.MAKERS_PUBLIC_URL, { headers: { Accept: "text/event-stream" } }), env: ENV });
    expect(sse.status).toBe(405);
    expect(sse.headers.get("Allow")).toBe("POST");
    const missing = await handler(fallback, "onRequestGet")({ request: new Request(`${ENV.MAKERS_PUBLIC_URL}/unknown`), env: ENV });
    expect(missing.status).toBe(404);
    const missingHead = await handler(fallback, "onRequestHead")({ request: new Request(`${ENV.MAKERS_PUBLIC_URL}/unknown`, { method: "HEAD" }), env: ENV });
    expect(missingHead.status).toBe(404);
    expect(await missingHead.text()).toBe("");
    const sseHead = await handler(root, "onRequestHead")({ request: new Request(ENV.MAKERS_PUBLIC_URL, { method: "HEAD", headers: { Accept: "text/event-stream" } }), env: ENV });
    expect(sseHead.status).toBe(405);
    expect(await sseHead.text()).toBe("");
    const options = await handler(fallback, "onRequestOptions")({ request: new Request(ENV.MAKERS_PUBLIC_URL, { method: "OPTIONS" }), env: ENV });
    expect(options.status).toBe(204);
  });
});
