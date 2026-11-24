/**
 * 本地同意页代理（只用于联调）：让本地跑的 portal 同意页能用真实登录态调测试 cgi。
 *
 * 背景：同意页上点"允许"要调 /api/makers-oauth/*，必须到 trtc-cgi 并带上控制台登录 Cookie。
 * 测试环境没有能承载同意页、又能把 Cookie 带给测试 cgi 的域名，所以本地 mock 这一层：
 *   - 浏览器打开 http://localhost:8787/makers/oauth/authorize?request_id=...
 *   - 页面本身由本地 portal（packages/eocn，next dev）渲染，经本代理转发
 *   - 页面发出的 /api/makers-oauth/* 由本代理转到 https://test-api.edgeone.ai/makers-oauth/*，
 *     原样带上浏览器 Cookie 和 x-csrfcode。登录校验仍由测试 cgi 真实完成。
 *   - 首次打开页面时，把 .local/consent-cookies.json 里的国际站登录 Cookie 写到 localhost，
 *     这样页面能算出 csrf，浏览器也会把 Cookie 发给代理。
 *
 * 用法：
 *   1. 登录 https://edgeone.ai ，在 DevTools → Application → Cookies 里复制
 *      saas_token、saas_uin、saas_ownerUin，写进 .local/consent-cookies.json（已 gitignore）：
 *      {"saas_token":"...","saas_uin":"...","saas_ownerUin":"..."}
 *   2. 在 portal 的 packages/eocn 下用 Node 20 起 next dev：npx next dev -p 3100
 *   3. npx tsx scripts/consent-proxy.ts
 *
 * 环境变量：CONSENT_PROXY_PORT（8787）、PORTAL_DEV_URL（http://localhost:3100）、
 *          CONSENT_CGI（https://test-api.edgeone.ai/makers-oauth）、CONSENT_COOKIES（.local/consent-cookies.json）
 */
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const PORT = Number(process.env.CONSENT_PROXY_PORT ?? 8787);
const PORTAL = process.env.PORTAL_DEV_URL ?? "http://localhost:3100";
const CGI = process.env.CONSENT_CGI ?? "https://test-api.edgeone.ai/makers-oauth";
const COOKIE_FILE = process.env.CONSENT_COOKIES ?? ".local/consent-cookies.json";
const COOKIE_NAMES = ["saas_token", "saas_uin", "saas_ownerUin"];

function loadCookies(): Record<string, string> {
  try {
    const raw = JSON.parse(readFileSync(COOKIE_FILE, "utf8")) as Record<string, unknown>;
    return Object.fromEntries(COOKIE_NAMES.filter((k) => typeof raw[k] === "string" && raw[k]).map((k) => [k, String(raw[k])]));
  } catch {
    return {};
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * /api/makers-oauth/* → 测试 cgi：只转 Cookie、x-csrfcode、User-Agent、content-type，不回传 Set-Cookie。
 * User-Agent 必须原样转：CAM 的 SaaS token 绑定登录时的浏览器 UA（cgi 校验时传 ClientUA），换了 UA 会被判失效。
 */
async function proxyConsent(req: IncomingMessage, res: ServerResponse, path: string) {
  const headers: Record<string, string> = { "content-type": req.headers["content-type"] ?? "application/json" };
  if (req.headers.cookie) headers.cookie = req.headers.cookie;
  if (req.headers["user-agent"]) headers["user-agent"] = req.headers["user-agent"];
  const csrf = req.headers["x-csrfcode"];
  if (typeof csrf === "string") headers["x-csrfcode"] = csrf;
  const upstream = await fetch(`${CGI}${path}`, {
    method: req.method,
    headers,
    body: req.method === "POST" ? await readBody(req) : undefined,
    redirect: "manual",
  });
  const text = await upstream.text();
  console.log(`[consent] ${req.method} ${path} → ${upstream.status} ${text.slice(0, 200)}`);
  res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" });
  res.end(text);
}

/** 其余请求转给本地 next dev；同意页 HTML 响应上补写登录 Cookie */
async function proxyPortal(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", PORTAL);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && k !== "host") headers[k] = v;
  const upstream = await fetch(url, {
    method: req.method,
    headers,
    body: ["GET", "HEAD"].includes(req.method ?? "GET") ? undefined : await readBody(req),
    redirect: "manual",
  });
  const out: Record<string, string | string[]> = {};
  upstream.headers.forEach((v, k) => {
    if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)) out[k] = v;
  });
  if (url.pathname.startsWith("/makers/oauth/")) {
    const cookies = loadCookies();
    if (!Object.keys(cookies).length) console.warn(`[consent] ${COOKIE_FILE} 里没有登录 Cookie，页面会跳去登录`);
    out["set-cookie"] = Object.entries(cookies).map(([k, v]) => `${k}=${v}; Path=/; SameSite=Lax`);
  }
  res.writeHead(upstream.status, out);
  res.end(Buffer.from(await upstream.arrayBuffer()));
}

createServer((req, res) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  const handler = path.startsWith("/api/makers-oauth/")
    ? proxyConsent(req, res, path.slice("/api/makers-oauth".length))
    : proxyPortal(req, res);
  handler.catch((e) => {
    console.error(`[consent] ${req.method} ${path} failed:`, e);
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
    res.end("proxy error");
  });
}).listen(PORT, "127.0.0.1", () => {
  console.log(`同意页代理：http://localhost:${PORT}  （页面 → ${PORTAL}，/api/makers-oauth → ${CGI}）`);
});
