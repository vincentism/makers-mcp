import { describe, expect, it } from "vitest";

import { handleRequest } from "../src/server.js";
import { ACTIVE, ENV, callTool, mcpRequest, mockFetch } from "./helpers.js";

const PRM_URL = "https://mcp.example.com/.well-known/oauth-protected-resource";

describe("受保护资源元数据", () => {
  it("根路径和带后缀的变体都返回 PRM", async () => {
    const { fetch } = mockFetch({});
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const res = await handleRequest(new Request(`https://mcp.example.com${path}`), ENV, { fetch });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        resource: "https://mcp.example.com",
        authorization_servers: ["https://as.example.com"],
        scopes_supported: ["workspaces"],
        bearer_methods_supported: ["header"],
      });
    }
  });

  it("资源带路径时 resource_metadata 按 RFC 9728 拼上路径", async () => {
    const { fetch } = mockFetch({});
    const env = { ...ENV, MAKERS_PUBLIC_URL: "https://mcp.example.com/mcp" };
    const req = new Request("https://mcp.example.com/mcp", { method: "POST", body: "{}" });
    const res = await handleRequest(req, env, { fetch });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain(
      'resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"',
    );
  });
});

describe("鉴权", () => {
  it("没有 token 返回 401 和 WWW-Authenticate，不调 introspect", async () => {
    const { fetch, calls } = mockFetch({});
    const res = await handleRequest(mcpRequest("tools/list", {}, null), ENV, { fetch });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain(`resource_metadata="${PRM_URL}"`);
    expect(calls).toHaveLength(0);
  });

  it("introspect active:false 返回 401", async () => {
    const { fetch, calls } = mockFetch({ introspect: { active: false } });
    const res = await handleRequest(mcpRequest("tools/list", {}), ENV, { fetch });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toMatch(/^Bearer resource_metadata=/);
    expect(calls[0]!.body).toMatchObject({ token: "mkat_good" });
    expect(calls[0]!.init.headers).toMatchObject({ Authorization: `Basic ${Buffer.from("mcp:secret").toString("base64")}` });
  });

  it("aud 不是本服务时返回 401", async () => {
    const { fetch } = mockFetch({ introspect: { ...ACTIVE, aud: "https://other.example.com" } });
    const res = await handleRequest(mcpRequest("tools/list", {}), ENV, { fetch });
    expect(res.status).toBe(401);
  });

  it("introspect 网络失败或 5xx 返回 503，不要求重新授权", async () => {
    for (const opts of [{ introspectThrows: true }, { introspectStatus: 500, introspect: {} }]) {
      const { fetch } = mockFetch(opts);
      const res = await handleRequest(mcpRequest("tools/list", {}), ENV, { fetch });
      expect(res.status).toBe(503);
      expect(res.headers.get("WWW-Authenticate")).toBeNull();
    }
  });

  it("有效 token 可以列出工具，每次请求都 introspect（不缓存）", async () => {
    const { fetch, calls } = mockFetch({ introspect: { ...ACTIVE, aud: "https://mcp.example.com/" } });
    for (let i = 0; i < 2; i++) {
      const res = await handleRequest(mcpRequest("tools/list", {}), ENV, { fetch });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { tools: { name: string }[] } };
      expect(body.result.tools.map((t) => t.name)).toContain("list_workspaces");
    }
    expect(calls.filter((c) => c.url.endsWith("/oauth/introspect"))).toHaveLength(2);
  });

  it("/v1 返回 105 或 106 时整次响应改成 401", async () => {
    for (const code of [105, 106]) {
      const { fetch } = mockFetch({
        introspect: ACTIVE,
        api: { DescribePagesAuthorizedZones: { Code: code, Message: "token error" } },
      });
      const res = await handleRequest(callTool("list_workspaces"), ENV, { fetch });
      expect(res.status).toBe(401);
      expect(res.headers.get("WWW-Authenticate")).toContain(`resource_metadata="${PRM_URL}"`);
    }
  });

  it("GET / 返回 405，未知路径 404", async () => {
    const { fetch } = mockFetch({});
    expect((await handleRequest(new Request("https://mcp.example.com/"), ENV, { fetch })).status).toBe(405);
    expect((await handleRequest(new Request("https://mcp.example.com/x", { method: "POST" }), ENV, { fetch })).status).toBe(404);
  });
});
