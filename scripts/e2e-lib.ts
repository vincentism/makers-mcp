/**
 * e2e 脚本的公共部分：浏览器授权（本机回调 + PKCE）、换 token、调 MCP。
 * 环境变量（见 .env.example）：E2E_ISSUER、E2E_MCP_URL、E2E_CLIENT_ID。
 * 默认值是国际站测试环境，以及 xindeli 测试账号里部署的 makers-mcp 和 CIMD 测试客户端（scripts/e2e-client）；
 * 账号迁走后改成自己部署的地址。
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

export const ISSUER = process.env.E2E_ISSUER ?? "https://test-api.edgeone.ai";
export const MCP_URL = process.env.E2E_MCP_URL ?? "https://makers-mcp-r8eohjcs.edgeone.dev";
export const CLIENT_ID =
  process.env.E2E_CLIENT_ID ?? "https://makers-oauth-e2e-client-yqbdinpr.edgeone.dev/client.json";

export interface Authorization {
  code: string;
  redirectUri: string;
  verifier: string;
}

/**
 * 发起一次授权：脚本自己请求 authorize 拿到同意页地址，打印给用户，
 * 等浏览器回跳本机拿到 code。hint 会一起打印，提示用户这一次该勾哪些空间。
 */
export function authorizeInBrowser(hint: string): Promise<Authorization> {
  const b64url = (buf: Buffer) => buf.toString("base64url");
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));
  return new Promise((resolve, reject) => {
    let redirectUri = "";
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const error = url.searchParams.get("error");
      res
        .writeHead(200, { "content-type": "text/plain; charset=utf-8" })
        .end(error ? `授权失败：${error}` : "授权完成，可以关闭此页");
      server.close();
      if (error) return reject(new Error(`${error}: ${url.searchParams.get("error_description") ?? ""}`));
      if (url.searchParams.get("state") !== state) return reject(new Error("state 不匹配"));
      if (url.searchParams.get("iss") !== ISSUER) return reject(new Error(`iss 不匹配：${url.searchParams.get("iss")}`));
      resolve({ code: url.searchParams.get("code") ?? "", redirectUri, verifier });
    });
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
      const res = await fetch(authorize, { redirect: "manual" });
      const location = res.headers.get("location");
      if (res.status !== 302 || !location || new URL(location).searchParams.get("error")) {
        server.close();
        reject(new Error(`authorize 未跳转到同意页：HTTP ${res.status} ${location ?? (await res.text())}`));
        return;
      }
      console.log(`\n【${hint}】在已登录 test.edgeone.ai 的浏览器里打开同意页：\n${location}\n`);
    });
  });
}

export async function token(params: Record<string, string>) {
  const res = await fetch(`${ISSUER}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...params }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

export async function exchange(auth: Authorization) {
  return token({
    grant_type: "authorization_code",
    code: auth.code,
    redirect_uri: auth.redirectUri,
    code_verifier: auth.verifier,
  });
}

let rpcId = 0;
export async function mcp(accessToken: string, method: string, params: unknown = {}) {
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

/** 调一个 MCP 工具：成功返回 envelope 里的业务 data，失败保留完整 envelope 便于断言 */
export async function callTool(accessToken: string, name: string, args: Record<string, unknown> = {}) {
  const r = await mcp(accessToken, "tools/call", { name, arguments: args });
  const text: string = r.body?.result?.content?.[0]?.text ?? "";
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* 纯文本 */
  }
  const envelope = parsed as { ok?: boolean; data?: unknown };
  const data = envelope.ok === true ? envelope.data : parsed;
  return { status: r.status, isError: Boolean(r.body?.result?.isError), data };
}

export const show = (label: string, value: unknown) =>
  console.log(`\n== ${label}\n${JSON.stringify(value, null, 2)}`);

/** 断言并打印：通过打 ✅，否则打 ❌，最后统一按失败数退出 */
const failures: string[] = [];
export function check(label: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? "✅" : "❌"} ${label}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
  if (!ok) failures.push(label);
}
export function finish() {
  console.log(`\n结果：${failures.length ? `${failures.length} 项失败：${failures.join("；")}` : "全部通过"}`);
  process.exit(failures.length ? 1 : 0);
}
