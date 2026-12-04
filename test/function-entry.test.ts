import { readFileSync, existsSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { once } from "node:events";
import type { RequestListener } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as entry from "../cloud-functions/[[default]].js";
import { loadConfig } from "../src/config.js";
import { ENV, mockFetch, mcpRequest } from "./helpers.js";

type FrameworkApp = RequestListener & { fetch: (request: Request, env: typeof ENV) => Promise<Response> };
const originalFetch = globalThis.fetch;
const framework = () => {
  const app = (entry as unknown as { default?: FrameworkApp }).default;
  expect(app).toBeTypeOf("function");
  expect(app?.fetch).toBeTypeOf("function");
  return app!;
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function withServer(run: (base: string) => Promise<void>, platformHeaders = false) {
  const app = framework();
  const server = createServer((req, res) => {
    if (platformHeaders) {
      res.setHeader("functions-request-id", "platform-test-id");
      res.setHeader("eo-pages-inner-scf-status", "200");
      res.setHeader("eo-pages-inner-status-intercept", "false");
    }
    app(req, res);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing server address");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
}

describe("Makers 框架发布入口", () => {
  it("诊断开启时区分 GET/HEAD 并记录完成状态和内部头，不记录凭据或查询串", async () => {
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
    vi.stubEnv("MAKERS_MCP_DEBUG_HEADERS", "1");
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      await withServer(async base => {
        for (const method of ["GET", "HEAD"]) {
          const response = await originalFetch(base + "/.well-known/oauth-protected-resource?token=synthetic-query-secret", {
            method, headers: { Authorization: "Bearer synthetic-token-secret", Cookie: "synthetic-cookie-secret", "x-scf-request-id": "platform-test-id" },
          });
          expect(response.status).toBe(200);
          await response.arrayBuffer();
        }
      }, true);
      const records = log.mock.calls.map(call => JSON.parse(String(call[0])));
      expect(records.filter(record => record.event === "request.received")).toHaveLength(2);
      const finished = records.filter(record => record.event === "response.finish");
      expect(finished).toHaveLength(2);
      expect(finished.map(record => record.method)).toEqual(["GET", "HEAD"]);
      for (const record of finished) {
        expect(record).toMatchObject({ path: "/.well-known/oauth-protected-resource", scfRequestId: "platform-test-id", status: 200, headersSent: true,
          responseHeaders: { "functions-request-id": "platform-test-id", "eo-pages-inner-scf-status": "200", "eo-pages-inner-status-intercept": "false" } });
      }
      const text = JSON.stringify(log.mock.calls);
      for (const secret of ["synthetic-query-secret", "synthetic-token-secret", "synthetic-cookie-secret"]) expect(text).not.toContain(secret);
    } finally { log.mockRestore(); }
  });

  it("诊断默认关闭", async () => {
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
    vi.stubEnv("MAKERS_MCP_DEBUG_HEADERS", undefined);
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      await withServer(async base => { const response = await originalFetch(base + "/healthz"); expect(response.status).toBe(200); await response.arrayBuffer(); });
      expect(log).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it("独立启动脚本不再被 Makers CLI 当成前端服务自动启动", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(pkg.scripts.dev).toBeUndefined();
    expect(pkg.scripts.start).toBeUndefined();
    expect(pkg.scripts["dev:standalone"]).toContain("src/dev-server.ts");
  });

  it("一次列出全部缺少的配置项，不包含任何环境变量值", () => {
    let failure: unknown;
    try { loadConfig({ UNRELATED_SECRET: "synthetic-secret" }); } catch (error) { failure = error; }
    expect(failure).toMatchObject({ missing: ["MAKERS_PUBLIC_URL", "MAKERS_ISSUER", "MAKERS_API_BASE"] });
    expect(String(failure)).not.toContain("synthetic-secret");
  });

  it("缺配置返回可诊断的500，且日志和响应不回显Token", async () => {
    for (const key of Object.keys(ENV)) vi.stubEnv(key, undefined);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await withServer(async base => {
        const response = await originalFetch(base + "/.well-known/oauth-protected-resource", { headers: { Authorization: "Bearer synthetic-secret" } });
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: "server_configuration_error", missing: Object.keys(ENV) });
        expect(response.headers.get("Cache-Control")).toBe("no-store");
      });
      expect(log).toHaveBeenCalledOnce();
      expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic-secret");
    } finally { log.mockRestore(); }
  });

  it("TRACE 明确返回 405，不把禁止的HTTP方法误报成500", async () => {
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
    await withServer(async base => {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = httpRequest(base, { method: "TRACE" }, res => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
          res.on("error", reject);
        });
        req.on("error", reject);
        req.end();
      });
      expect(status).toBe(405);
    });
  });

  it("显式创建并导出 Express，只有一个框架 catch-all，不保留普通 index 路由", () => {
    framework();
    const source = readFileSync(new URL("../cloud-functions/[[default]].ts", import.meta.url), "utf8");
    expect(source).toMatch(/import express from ["']express["']/);
    expect(source).toMatch(/const app = express\(\)/);
    expect(source).toMatch(/export default app/);
    expect(source).not.toMatch(/export (?:async )?function onRequest/);
    expect(source).not.toMatch(/\.listen\(/);
    expect(existsSync(new URL("../cloud-functions/index.ts", import.meta.url))).toBe(false);
  });

  it("fetch 入口根 GET 返回健康状态，POST 保持 401 和正确 metadata", async () => {
    const app = framework();
    const health = await app.fetch(new Request(ENV.MAKERS_PUBLIC_URL), ENV);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok", server: "edgeone-makers", version: "0.1.0", transport: "streamable-http" });
    expect(health.headers.get("Cache-Control")).toBe("no-store");
    const denied = await app.fetch(mcpRequest("initialize", {}, null), ENV);
    expect(denied.status).toBe(401);
    expect(denied.headers.get("WWW-Authenticate")).toContain(`${ENV.MAKERS_PUBLIC_URL}/.well-known/oauth-protected-resource`);
  });

  it("fetch 入口元数据支持路径资源、HEAD 无正文、SSE GET 仍拒绝", async () => {
    const app = framework();
    const env = { ...ENV, MAKERS_PUBLIC_URL: `${ENV.MAKERS_PUBLIC_URL}/mcp` };
    const url = `${ENV.MAKERS_PUBLIC_URL}/.well-known/oauth-protected-resource/mcp`;
    const response = await app.fetch(new Request(url), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ resource: env.MAKERS_PUBLIC_URL, authorization_servers: [env.MAKERS_ISSUER] });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const head = await app.fetch(new Request(url, { method: "HEAD" }), env);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    const missing = await app.fetch(new Request(`${ENV.MAKERS_PUBLIC_URL}/unknown`, { method: "HEAD" }), ENV);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("");
    const sse = await app.fetch(new Request(ENV.MAKERS_PUBLIC_URL, { headers: { Accept: "text/event-stream" } }), ENV);
    expect(sse.status).toBe(405);
    expect(sse.headers.get("Allow")).toBe("POST");
  });

  it("fetch 环境按请求隔离，不把传入 env 写入 process.env", async () => {
    const app = framework();
    const environments = [ENV, { ...ENV, MAKERS_PUBLIC_URL: "https://second.example.com/mcp", MAKERS_ISSUER: "https://second-as.example.com" }];
    const previous = process.env.MAKERS_PUBLIC_URL;
    const responses = await Promise.all(environments.map(env => app.fetch(new Request(`${new URL(env.MAKERS_PUBLIC_URL).origin}/.well-known/oauth-protected-resource`), env)));
    for (let i = 0; i < responses.length; i++) expect(await responses[i]!.json()).toMatchObject({ resource: environments[i]!.MAKERS_PUBLIC_URL, authorization_servers: [environments[i]!.MAKERS_ISSUER] });
    expect(process.env.MAKERS_PUBLIC_URL).toBe(previous);
  });

  it("真实 Node HTTP 入口保留路径、查询、认证挑战、HEAD、预检和错误状态", async () => {
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
    await withServer(async base => {
      for (const path of ["/", "/healthz?probe=1", "/.well-known/oauth-protected-resource"]) {
        const response = await originalFetch(base + path);
        expect(response.status).toBe(200);
        expect(response.headers.get("X-Powered-By")).toBeNull();
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        await response.body?.cancel();
      }
      const denied = await originalFetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(denied.status).toBe(401);
      expect(denied.headers.get("WWW-Authenticate")).toContain(ENV.MAKERS_PUBLIC_URL);
      await denied.body?.cancel();
      const head = await originalFetch(base + "/.well-known/oauth-protected-resource", { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
      const options = await originalFetch(base, { method: "OPTIONS" });
      expect(options.status).toBe(204);
      expect(options.headers.get("Access-Control-Allow-Origin")).toBe("*");
      const missing = await originalFetch(base + "/unknown");
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ error: "not_found" });
    });
  });

  it("Node 入口完整传递 MCP JSON、Bearer、协议头，初始化和工具查询成功", async () => {
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
    const mock = mockFetch({});
    vi.stubGlobal("fetch", mock.fetch);
    await withServer(async base => {
      for (const [method, params] of [["initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "framework-test", version: "1" } }], ["tools/list", {}]] as const) {
        const response = await originalFetch(base, { method: "POST", headers: { Authorization: "Bearer mkat_framework", "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Mcp-Protocol-Version": "2025-11-25" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.error).toBeUndefined();
        expect(body.result).toBeDefined();
        if (method === "tools/list") expect(body.result.tools.map((tool: { name: string }) => tool.name)).toContain("list_workspaces");
      }
    });
    expect(mock.calls).toHaveLength(2);
    for (const call of mock.calls) expect(call.init.headers).toMatchObject({ Authorization: "Bearer mkat_framework" });
  });
});
