/**
 * e2e 脚本的公共部分：浏览器授权（本机回调 + PKCE）、换 token、调 MCP。
 * 环境变量见 scripts/e2e.ts。
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

export const ISSUER = process.env.E2E_ISSUER ?? "https://test-api.edgeone.ai";
export const MCP_URL = process.env.E2E_MCP_URL ?? "https://makers-mcp-r8eohjcs.edgeone.dev";
export const CLIENT_ID =
  process.env.E2E_CLIENT_ID ?? "https://makers-oauth-e2e-client-yqbdinpr.edgeone.dev/client.json";
const CONSENT_BASE = process.env.E2E_CONSENT_BASE;

export interface Authorization {
  code: string;
  redirectUri: string;
  verifier: string;
}

/**
 * 发起一次授权：脚本自己请求 authorize 拿到同意页地址（必要时换成本地同意页），打印给用户，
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
      const consent = new URL(location);
      const page = CONSENT_BASE ? new URL(consent.pathname + consent.search, CONSENT_BASE).toString() : location;
      console.log(`\n【${hint}】在浏览器打开同意页：\n${page}\n`);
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

/** 调一个 MCP 工具，把工具返回的文本按 JSON 解析（错误信息是纯文本，原样返回） */
export async function callTool(accessToken: string, name: string, args: Record<string, unknown> = {}) {
  const r = await mcp(accessToken, "tools/call", { name, arguments: args });
  const text: string = r.body?.result?.content?.[0]?.text ?? "";
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* 纯文本 */
  }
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
