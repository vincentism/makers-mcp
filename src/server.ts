import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { PRM_PATH, bearerToken, protectedResourceMetadata, unauthorized, type FetchFn } from "./auth.js";
import { loadConfig, makersSite, type Env } from "./config.js";
import type { Uploader } from "./deploy.js";
import { registerGuidanceResources } from "./guidance.js";
import { MakersApi, MakersApiUnavailableError, TokenRejectedError } from "./makers-api.js";
import { registerTools } from "./tools.js";
import { resolveDeploymentSource } from "./source.js";
import type { ObjectHeader, UploadUrlSigner } from "./upload.js";

export interface Dependencies {
  fetch?: FetchFn;
  upload?: Uploader;
  signer?: UploadUrlSigner;
  head?: ObjectHeader;
}

/** 验票用 Action：能拿到授权空间列表就说明 token 有效，结果同时给 list_workspaces 复用。 */
export const AUTH_PROBE_ACTION = "DescribePagesAuthorizedZones";

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Protocol-Version",
  "Access-Control-Expose-Headers": "WWW-Authenticate",
};

const withCors = (response: Response): Response => {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

/**
 * 入口（Web 标准 Request → Response），云函数与本地开发共用。
 * 路由：
 *   GET  /.well-known/oauth-protected-resource[/...]  受保护资源元数据（RFC 9728）
 *   POST /                                           MCP Streamable HTTP（无状态）
 */
export async function handleRequest(request: Request, env: Env, deps: Dependencies = {}): Promise<Response> {
  const response = withCors(await route(request, env, deps));
  if (request.method === "HEAD") {
    await response.body?.cancel();
    return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  return response;
}

async function route(request: Request, env: Env, deps: Dependencies): Promise<Response> {
  const config = loadConfig(env);
  const fetchFn = deps.fetch ?? fetch;
  const { pathname, search } = new URL(request.url);

  // OAuth resource 只有 MAKERS_PUBLIC_URL 一个，授权服务器也只认它。从平台默认域名等其他域名进来的请求
  // 拿到的元数据和自己连的地址对不上，客户端会拒绝（RFC 9728 §3.3），所以一律 308 到对外地址。
  // eo-pages-host 由边缘按用户实际访问的域名写入；本地开发没有这个头，不跳转。
  const canonical = new URL(config.publicUrl);
  const requestedHost = request.headers.get("eo-pages-host")?.trim().toLowerCase();
  if (requestedHost && requestedHost !== canonical.host) {
    return new Response(null, { status: 308, headers: { Location: `${canonical.origin}${pathname}${search}` } });
  }

  if (request.method === "OPTIONS") return new Response(null, { status: 204 });

  if (pathname === PRM_PATH || pathname.startsWith(`${PRM_PATH}/`)) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: "method_not_allowed" }, 405, { Allow: "GET, HEAD" });
    }
    const response = json(protectedResourceMetadata(config), 200, { "Cache-Control": "no-store" });
    return request.method === "HEAD" ? new Response(null, { status: response.status, headers: response.headers }) : response;
  }

  const mcpPath = new URL(config.publicUrl).pathname.replace(/\/+$/, "") || "/";
  const acceptsEventStream = (request.headers.get("Accept") ?? "").toLowerCase().includes("text/event-stream");
  if ((request.method === "GET" || request.method === "HEAD") &&
      (pathname === "/healthz" || (pathname === "/" && !acceptsEventStream))) {
    const response = json({ status: "ok", server: "edgeone-makers", version: "0.1.0", transport: "streamable-http" });
    return request.method === "HEAD" ? new Response(null, { status: response.status, headers: response.headers }) : response;
  }
  if ((pathname.replace(/\/+$/, "") || "/") !== mcpPath) return json({ error: "not_found" }, 404);

  // 无状态模式：没有 SSE 推送流，也没有会话可删。
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { Allow: "POST" });

  const token = bearerToken(request);
  if (!token) return unauthorized(config);

  // 先自己读完请求体再交给 SDK（parsedBody）：SDK 的流式读取在 Makers Cloud Functions 上读不到 body
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(await request.text());
  } catch {
    return json({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error: Invalid JSON" }, id: null }, 400);
  }

  const api = new MakersApi(config.apiBase, token, fetchFn);
  api.deploymentSource = resolveDeploymentSource(request.headers);

  // 验票：拿 token 调一次 /v1。成功即有效，结果复用给 list_workspaces。
  let authorizedZones: Record<string, unknown>;
  try {
    authorizedZones = await api.call(AUTH_PROBE_ACTION);
  } catch (error) {
    if (error instanceof TokenRejectedError) return unauthorized(config, "The access token is invalid or expired");
    if (error instanceof MakersApiUnavailableError) {
      return json({ error: "temporarily_unavailable", error_description: "Makers API unavailable" }, 503, {
        "Retry-After": "5",
      });
    }
    // 其余是可读的业务错误（如服务未开通）：token 本身有效，按 403 交给客户端，不触发重新授权。
    const message = error instanceof Error ? error.message : String(error);
    return json({ error: "access_denied", error_description: message }, 403);
  }

  const site = makersSite(config);
  const server = new McpServer({
    name: "edgeone-makers",
    version: "0.1.0",
    ...(site && {
      title: site.title,
      websiteUrl: site.websiteUrl,
      icons: [{ src: site.logoUri, mimeType: "image/png", sizes: ["128x128"] }],
    }),
  });
  registerTools(server, api, {
    authorizedZones,
    ...(deps.upload ? { upload: deps.upload } : {}),
    ...(deps.signer ? { signer: deps.signer } : {}),
    ...(deps.head ? { head: deps.head } : {}),
    docsApiBase: config.docsApiBase,
    fetch: fetchFn,
  });
  registerGuidanceResources(server);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    // 整个结果算完再返回，这样工具里遇到 token 被拒时还能把整次响应改成 401。
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    const response = await transport.handleRequest(request, { parsedBody });
    // 工具回调里抛出的错误会被 MCP SDK 转成 JSON-RPC 错误，只能靠标记把整次响应改写。
    if (api.tokenRejected) {
      await response.body?.cancel();
      return unauthorized(config, "The access token was rejected by the Makers API");
    }
    if (api.unavailable) {
      await response.body?.cancel();
      return json({ error: "temporarily_unavailable", error_description: "Makers API unavailable" }, 503, {
        "Retry-After": "5",
      });
    }
    return response;
  } finally {
    await transport.close();
    await server.close();
  }
}
