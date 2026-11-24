/**
 * Makers OAuth + makers-mcp 端到端联调脚本（测试环境）。
 *
 * 用法：npx tsx scripts/e2e.ts
 *   1. 脚本向授权服务器发起 authorize，拿到同意页地址；设置了 E2E_CONSENT_BASE 时把同意页换成本地
 *      （见 scripts/consent-proxy.ts），打印出来在浏览器打开 → 勾选空间 → 允许
 *   2. 浏览器回跳到本机 127.0.0.1:<port>/callback，脚本用 code + PKCE 换 token
 *   3. 用 access token 调 MCP：initialize、tools/list、list_workspaces、list_projects
 *   4. refresh 一次，确认旧 refresh 失效
 *
 * 环境变量（都有测试环境默认值）：E2E_ISSUER、E2E_MCP_URL、E2E_CLIENT_ID；
 * E2E_CONSENT_BASE（如 http://localhost:8787，不设则用授权服务器配置的同意页）
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const ISSUER = process.env.E2E_ISSUER ?? "https://test-api.edgeone.ai";
const MCP_URL = process.env.E2E_MCP_URL ?? "https://makers-mcp-r8eohjcs.edgeone.dev";
const CLIENT_ID = process.env.E2E_CLIENT_ID ?? "https://makers-oauth-e2e-client-yqbdinpr.edgeone.dev/client.json";
const CONSENT_BASE = process.env.E2E_CONSENT_BASE;

const b64url = (buf: Buffer) => buf.toString("base64url");
const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash("sha256").update(verifier).digest());
const state = b64url(randomBytes(16));

async function waitForCode(): Promise<{ code: string; redirectUri: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const error = url.searchParams.get("error");
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(error ? `授权失败：${error}` : "授权完成，可以关闭此页");
      server.close();
      if (error) return reject(new Error(`${error}: ${url.searchParams.get("error_description") ?? ""}`));
      if (url.searchParams.get("state") !== state) return reject(new Error("state 不匹配"));
      if (url.searchParams.get("iss") !== ISSUER) return reject(new Error(`iss 不匹配：${url.searchParams.get("iss")}`));
      resolve({ code: url.searchParams.get("code") ?? "", redirectUri });
    });
    let redirectUri = "";
    server.listen(0, "127.0.0.1", async () => {
      const port = (server.address() as { port: number }).port;
      redirectUri = `http://127.0.0.1:${port}/callback`;
      const authorize = new URL(`${ISSUER}/oauth/authorize`);
      authorize.search = new URLSearchParams({
        response_type: "code",
        client_id: CLIENT_ID,
        redirect_uri: redirectUri,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: MCP_URL,
        scope: "workspaces",
      }).toString();
      // 由脚本自己请求 authorize，拿到同意页地址（302 Location），必要时换成本地同意页
      const res = await fetch(authorize, { redirect: "manual" });
      const location = res.headers.get("location");
      if (res.status !== 302 || !location) {
        reject(new Error(`authorize 未跳转到同意页：HTTP ${res.status} ${await res.text()}`));
        server.close();
        return;
      }
      const consent = new URL(location);
      if (new URL(location).searchParams.get("error")) {
        reject(new Error(`authorize 返回错误：${location}`));
        server.close();
        return;
      }
      const page = CONSENT_BASE ? new URL(consent.pathname + consent.search, CONSENT_BASE).toString() : location;
      console.log(`\n在浏览器打开同意页：\n${page}\n`);
    });
  });
}

async function token(params: Record<string, string>) {
  const res = await fetch(`${ISSUER}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...params }),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

let rpcId = 0;
async function mcp(accessToken: string, method: string, params: unknown = {}) {
  const res = await fetch(`${MCP_URL}/`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const show = (label: string, value: unknown) => console.log(`\n== ${label}\n${JSON.stringify(value, null, 2)}`);

const { code, redirectUri } = await waitForCode();
const first = await token({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier });
show("code 换 token", { status: first.status, ...first.body, access_token: "(略)", refresh_token: "(略)" });
if (first.status !== 200) process.exit(1);
const access = String(first.body.access_token);
const refresh = String(first.body.refresh_token);


show("initialize", await mcp(access, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "e2e", version: "0" } }));
const tools = await mcp(access, "tools/list");
show("tools/list", tools.body?.result?.tools?.map((t: { name: string }) => t.name) ?? tools);
const workspaces = await mcp(access, "tools/call", { name: "list_workspaces", arguments: {} });
show("list_workspaces", workspaces);
show("list_projects（不指定空间）", await mcp(access, "tools/call", { name: "list_projects", arguments: {} }));

// ---- 业务工具：建项目 → 两次部署 → 查部署与日志 → 回滚 → 环境变量
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await mcp(access, "tools/call", { name, arguments: args });
  const text = r.body?.result?.content?.[0]?.text ?? "";
  let data: unknown = text;
  try { data = JSON.parse(text); } catch { /* 错误信息是纯文本 */ }
  return { status: r.status, isError: Boolean(r.body?.result?.isError), data };
};
const projectName = `e2e-oauth-${Date.now().toString(36)}`;
const created = await call("create_project", { name: projectName });
show(`create_project ${projectName}`, created);
const projectId = (created.data as { ProjectId?: string })?.ProjectId;
if (projectId) {
  const page = (n: number) => [{ path: "index.html", content: `<h1>makers oauth e2e #${n}</h1>` }];
  const d1 = await call("deploy", { project_id: projectId, files: page(1) });
  show("deploy #1", d1);
  const d2 = await call("deploy", { project_id: projectId, files: page(2) });
  show("deploy #2", d2);
  const list = await call("list_deployments", { project_id: projectId });
  show("list_deployments", list);
  const firstId = (d1.data as { DeploymentId?: string })?.DeploymentId;
  if (firstId) {
    show("get_deployment_log #1", await call("get_deployment_log", { project_id: projectId, deployment_id: firstId }));
    show("rollback_deployment → #1", await call("rollback_deployment", { project_id: projectId, deployment_id: firstId }));
  }
  show("set_env_vars", await call("set_env_vars", { project_id: projectId, env_vars: [{ key: "E2E_KEY", value: "v1" }] }));
  show("get_env_vars", await call("get_env_vars", { project_id: projectId }));
  show("delete_env_vars", await call("delete_env_vars", { project_id: projectId, keys: ["E2E_KEY"] }));
}

// ---- 越权：未授权的空间、不存在的项目（应被 ef-api PagesAppAuthGuard 拒绝）
show("越权：未授权空间 zone-not-granted", await call("list_projects", { workspace_id: "zone-not-granted" }));
show("越权：不属于授权空间的项目", await call("list_deployments", { project_id: "makers-not-mine" }));

const second = await token({ grant_type: "refresh_token", refresh_token: refresh });
show("refresh", { status: second.status, error: second.body.error, ok: Boolean(second.body.access_token) });
show("新 access token 调 list_workspaces", (await mcp(String(second.body.access_token), "tools/call", { name: "list_workspaces", arguments: {} })).status);
show("旧 access token 仍可用（refresh 不撤销旧 access）", (await mcp(access, "tools/list")).status);
const reuse = await token({ grant_type: "refresh_token", refresh_token: refresh });
show("旧 refresh 重放（应 invalid_grant，并撤销整个授权）", { status: reuse.status, error: reuse.body.error });
show("重放后新 access token（应 401）", (await mcp(String(second.body.access_token), "tools/list")).status);

const replay = await token({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier });
show("code 重放（应 invalid_grant）", { status: replay.status, error: replay.body.error });
