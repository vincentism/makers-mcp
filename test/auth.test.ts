import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { handleRequest } from "../src/server.js";
import { CN_ENV, ENV, ZONES_PAYLOAD, callTool, mcpRequest, mockFetch } from "./helpers.js";

const PRM_URL = "https://mcp.example.com/.well-known/oauth-protected-resource";

const toolNames = async (response: Response) => {
  const body = (await response.json()) as { result: { tools: { name: string }[] } };
  return body.result.tools.map((t) => t.name);
};

describe("MCP 和 OAuth 站点信息", () => {
  const initialize = () => {
    const protocolVersion = "2025-11-25";
    const req = mcpRequest("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "1" } });
    req.headers.set("Mcp-Protocol-Version", protocolVersion);
    return req;
  };

  it.each([
    ["https://makers-mcp.edgeone.link", "https://makers.edgeone.link", CN_ENV],
    ["https://makers-mcp.edgeone.ai", "https://pages.edgeone.ai", ENV],
  ])("%s 使用本站官网，OAuth 和 MCP 共用同源图标", async (resource, websiteUrl, base) => {
    const env = { ...base, MAKERS_PUBLIC_URL: `${resource}/` };
    const { fetch, calls } = mockFetch({});
    const logo = `${resource}/icons/makers.png`;
    const metadata = await handleRequest(new Request(`${resource}/.well-known/oauth-protected-resource`), env, { fetch });
    expect(metadata.status).toBe(200);
    expect(await metadata.json()).toMatchObject({
      resource,
      resource_name: "EdgeOne Makers",
      logo_uri: logo,
      authorization_servers: [env.MAKERS_ISSUER],
    });
    expect(calls).toHaveLength(0);

    const response = await handleRequest(initialize(), env, { fetch });
    expect(response.status).toBe(200);
    expect((await response.json()).result.serverInfo).toEqual({
      name: "edgeone-makers",
      version: "0.1.0",
      title: "EdgeOne Makers",
      websiteUrl,
      icons: [{ src: logo, mimeType: "image/png", sizes: ["128x128"] }],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(env.MAKERS_API_BASE);
  });

  it.each(["http://localhost:8088", "https://makers-mcp.edgeone.ai.example.org"])("%s 保留原有站点信息", async resource => {
    const env = { ...ENV, MAKERS_PUBLIC_URL: resource };
    const { fetch } = mockFetch({});
    const metadata = await handleRequest(new Request(`${resource}/.well-known/oauth-protected-resource`), env, { fetch });
    const body = await metadata.json();
    expect(body.resource).toBe(resource);
    expect(body).not.toHaveProperty("resource_name");
    expect(body).not.toHaveProperty("logo_uri");
    const response = await handleRequest(initialize(), env, { fetch });
    expect((await response.json()).result.serverInfo).toEqual({ name: "edgeone-makers", version: "0.1.0" });
  });

  it("公开的 Makers 图标为带透明通道的 128 × 128 PNG", () => {
    const png = readFileSync(new URL("../public/icons/makers.png", import.meta.url));
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([128, 128]);
    expect(png[25]).toBe(6); // RGBA
  });
});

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
    const res = await handleRequest(
      new Request("https://mcp.example.com/mcp", { method: "POST", body: "{}" }),
      env,
      { fetch },
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain(
      'resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("从其他域名（平台默认域名）访问时 308 到对外地址，保留路径和查询串", async () => {
    const { fetch, calls } = mockFetch({});
    for (const method of ["GET", "POST"]) {
      const res = await handleRequest(
        new Request("https://mcp.example.com/.well-known/oauth-protected-resource?a=1", {
          method,
          headers: { "eo-pages-host": "mcp.edgeone.dev" },
          ...(method === "POST" ? { body: "{}" } : {}),
        }),
        ENV,
        { fetch },
      );
      expect(res.status).toBe(308);
      expect(res.headers.get("Location")).toBe("https://mcp.example.com/.well-known/oauth-protected-resource?a=1");
    }
    expect(calls).toHaveLength(0);
  });

  it("从对外地址访问时照常返回元数据（域名大小写不敏感）", async () => {
    const { fetch } = mockFetch({});
    const res = await handleRequest(
      new Request(PRM_URL, { headers: { "eo-pages-host": "MCP.example.com" } }),
      ENV,
      { fetch },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ resource: "https://mcp.example.com" });
  });
});

describe("验票（DescribePagesAuthorizedZones）", () => {
  it("没有 token 返回 401 和 WWW-Authenticate，不调 /v1", async () => {
    const { fetch, calls } = mockFetch({});
    const res = await handleRequest(mcpRequest("tools/list", {}, null), ENV, { fetch });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain(`resource_metadata="${PRM_URL}"`);
    expect(calls).toHaveLength(0);
  });

  it.each([105, 106, 108])("网关 code %i 返回 401", async (code) => {
    const { fetch } = mockFetch({ probe: { Code: code, Message: "token error" } });
    const res = await handleRequest(mcpRequest("tools/list", {}), ENV, { fetch });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain(`resource_metadata="${PRM_URL}"`);
  });

  it("HTTP 401 返回 401", async () => {
    const { fetch } = mockFetch({ probe: new Response(JSON.stringify({}), { status: 401 }) });
    const res = await handleRequest(mcpRequest("tools/list", {}), ENV, { fetch });
    expect(res.status).toBe(401);
  });

  it("网络失败或 HTTP 5xx 返回 503，不要求重新授权", async () => {
    const cases = [
      { probe: new TypeError("fetch failed") },
      { probe: new Response("{}", { status: 502 }) },
      { probe: new Response("<html>gateway error</html>", { status: 200 }) },
      // trtc-cgi 内部错误：没有 Code、也没有 Response
      { probe: { Message: "inner error", RequestId: "r" } },
    ];
    for (const opts of cases) {
      const { fetch } = mockFetch(opts);
      const res = await handleRequest(mcpRequest("tools/list", {}), ENV, { fetch });
      expect(res.status).toBe(503);
      expect(res.headers.get("WWW-Authenticate")).toBeNull();
    }
  });

  it("请求体不是 JSON 时返回 400，不调 /v1", async () => {
    const { fetch, calls } = mockFetch({});
    const req = new Request(`${ENV.MAKERS_PUBLIC_URL}/`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer mkat_good" },
      body: "{not json",
    });
    const res = await handleRequest(req, ENV, { fetch });
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("业务错误（如未开通）返回 403，不当成 token 失效", async () => {
    const { fetch } = mockFetch({
      probe: { Code: 0, Data: { Response: { RequestId: "r", Error: { Code: "FailedOperation", Message: "服务未开通" } } } },
    });
    const res = await handleRequest(mcpRequest("tools/list", {}), ENV, { fetch });
    expect(res.status).toBe(403);
    expect(res.headers.get("WWW-Authenticate")).toBeNull();
    expect(await res.json()).toMatchObject({ error: "access_denied" });
  });

  it("有效 token 可以列出工具，每次请求都验票（不缓存）", async () => {
    const { fetch, calls } = mockFetch({ probe: ZONES_PAYLOAD });
    for (let i = 0; i < 2; i++) {
      const res = await handleRequest(mcpRequest("tools/list", {}), ENV, { fetch });
      expect(res.status).toBe(200);
      expect(await toolNames(res)).toContain("list_workspaces");
    }
    expect(calls.filter((c) => c.body.Action === "DescribePagesAuthorizedZones")).toHaveLength(2);
  });

  it("工具调用期间遇到 105 时整次响应改成 401", async () => {
    const { fetch } = mockFetch({
      probe: ZONES_PAYLOAD,
      api: { DescribePagesProjects: { Code: 106, Message: "token expired" } },
    });
    const res = await handleRequest(callTool("list_projects", { workspaceId: "zone-a" }), ENV, { fetch });
    expect(res.status).toBe(401);
  });

  it("工具调用期间平台 5xx 时整次响应改成 503", async () => {
    const { fetch } = mockFetch({
      probe: ZONES_PAYLOAD,
      api: { DescribePagesProjects: new Response("{}", { status: 500 }) },
    });
    const res = await handleRequest(callTool("list_projects", { workspaceId: "zone-a" }), ENV, { fetch });
    expect(res.status).toBe(503);
  });

  it("MCP SSE GET 返回 405，未知路径 404", async () => {
    const { fetch } = mockFetch({});
    expect((await handleRequest(new Request("https://mcp.example.com/", { headers: { Accept: "text/event-stream" } }), ENV, { fetch })).status).toBe(405);
    expect(
      (await handleRequest(new Request("https://mcp.example.com/x", { method: "POST" }), ENV, { fetch })).status,
    ).toBe(404);
  });
});
