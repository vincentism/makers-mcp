/**
 * 同意页联调代理（测试环境用）：让本地跑的 portal 同意页能用每个人自己的测试站登录态调测试 cgi。
 *
 * 背景：同意页上点"允许"要调 /api/makers-oauth/*，必须到 trtc-cgi 并带上登录 Cookie。
 * 测试环境没有能承载同意页、又能把 .edgeone.ai 登录 Cookie 带给测试 cgi 的域名，所以用本代理：
 *   - 测试授权服务器把同意页指到 http://<本机 IP>:8787/makers/oauth/authorize（公司内网可访问）
 *   - 页面由本地 portal（packages/eocn，next dev）渲染，经本代理转发
 *   - 页面发出的 /api/makers-oauth/* 由本代理转到 https://test-api.edgeone.ai/makers-oauth/*，
 *     原样带上浏览器的 Cookie、x-csrfcode、User-Agent，登录校验由测试 cgi 真实完成
 *   - 浏览器访问的是 IP，拿不到 .edgeone.ai 的 Cookie：第一次打开时跳到 /__login，
 *     让使用者把自己在 test.edgeone.ai 登录后的 Cookie 粘贴进来，写到本域（只存在他自己的浏览器里）。
 *     必须在同一个浏览器里操作：CAM SaaS token 绑定登录时的浏览器 UA。
 *
 * 用法：
 *   1. 在 portal 的 packages/eocn 下用 Node 20 起 next dev：npx next dev -p 3100
 *   2. npx tsx scripts/consent-proxy.ts
 *
 * 环境变量：CONSENT_PROXY_PORT（8787）、CONSENT_PROXY_HOST（0.0.0.0）、PORTAL_DEV_URL（http://localhost:3100）、
 *          CONSENT_CGI（https://test-api.edgeone.ai/makers-oauth）
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const PORT = Number(process.env.CONSENT_PROXY_PORT ?? 8787);
const HOST = process.env.CONSENT_PROXY_HOST ?? "0.0.0.0";
const PORTAL = process.env.PORTAL_DEV_URL ?? "http://localhost:3100";
const CGI = process.env.CONSENT_CGI ?? "https://test-api.edgeone.ai/makers-oauth";
const COOKIE_NAMES = ["saas_token", "saas_uin", "saas_ownerUin"] as const;
const LOGIN_PATH = "/__login";

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** 只允许回到本代理上的同意页 / 已授权应用页，防止被当成开放跳转 */
const safeNext = (raw: string | null) => (raw && /^\/makers\/oauth\//.test(raw) ? raw : "/makers/oauth/grants");

function loginPage(next: string, error = ""): string {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="robots" content="noindex">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Makers OAuth 测试环境登录</title>
<style>body{font:14px/1.6 -apple-system,"PingFang SC",sans-serif;max-width:560px;margin:48px auto;padding:0 16px;color:#111}
label{display:block;margin:14px 0 4px;font-weight:600}input{width:100%;box-sizing:border-box;padding:8px;font:13px monospace}
button{margin-top:20px;padding:8px 20px;background:#006eff;color:#fff;border:0;border-radius:4px;font-size:14px}
.err{color:#d54941}.tip{color:#666;font-size:13px}code{background:#f3f3f3;padding:0 4px}</style>
<h2>Makers OAuth 测试环境登录</h2>
<p class="tip">测试环境的同意页跑在内网联调代理上，拿不到 <code>.edgeone.ai</code> 的登录 Cookie，需要手动带过来：</p>
<ol class="tip"><li>在<b>当前这个浏览器</b>打开 <a href="https://test.edgeone.ai/login" target="_blank" rel="noreferrer">test.edgeone.ai/login</a>，用测试环境国际站账号登录</li>
<li>DevTools → Application → Cookies → <code>https://test.edgeone.ai</code>，复制下面三个值</li></ol>
<p class="tip">Cookie 只写进你自己浏览器里的本站，代理不保存，只转发给 test-api.edgeone.ai。登录态绑定浏览器，换浏览器无效。</p>
${error ? `<p class="err">${escapeHtml(error)}</p>` : ""}
<form method="post" action="${LOGIN_PATH}">
<input type="hidden" name="next" value="${escapeHtml(next)}">
${COOKIE_NAMES.map((n) => `<label>${n}</label><input name="${n}" required autocomplete="off">`).join("\n")}
<button type="submit">保存并继续</button></form></html>`;
}

async function handleLogin(req: IncomingMessage, res: ServerResponse, url: URL) {
  if (req.method === "POST") {
    const form = new URLSearchParams(await readBody(req));
    const next = safeNext(form.get("next"));
    const values = COOKIE_NAMES.map((n) => [n, (form.get(n) ?? "").trim()] as const);
    if (values.some(([, v]) => !v || /[;\s]/.test(v))) {
      res.writeHead(400, { "content-type": "text/html; charset=utf-8" }).end(loginPage(next, "三个值都要填，且不能有空格或分号"));
      return;
    }
    res.writeHead(303, {
      location: next,
      "set-cookie": values.map(([k, v]) => `${k}=${encodeURIComponent(v)}; Path=/; SameSite=Lax; Max-Age=172800`),
    });
    res.end();
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(loginPage(safeNext(url.searchParams.get("next"))));
}

/**
 * /api/makers-oauth/* → 测试 cgi：只转 Cookie、x-csrfcode、User-Agent、content-type，不回传 Set-Cookie。
 * User-Agent 必须原样转：CAM SaaS token 绑定登录时的浏览器 UA（cgi 校验时传 ClientUA），换了 UA 会被判失效。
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
  const who = parseCookies(req.headers.cookie).saas_uin ?? "-";
  console.log(`[consent] ${req.socket.remoteAddress} uin=${who} ${req.method} ${path} → ${upstream.status} ${text.slice(0, 200)}`);
  res.writeHead(upstream.status, {
    "content-type": upstream.headers.get("content-type") ?? "application/json",
    "cache-control": "no-store",
  });
  res.end(text);
}

/** 其余请求转给本地 next dev；同意页没有登录 Cookie 时先去 /__login */
async function proxyPortal(req: IncomingMessage, res: ServerResponse, url: URL) {
  if (url.pathname.startsWith("/makers/oauth/") && !parseCookies(req.headers.cookie).saas_token) {
    res.writeHead(302, { location: `${LOGIN_PATH}?next=${encodeURIComponent(url.pathname + url.search)}` }).end();
    return;
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && k !== "host") headers[k] = v;
  const upstream = await fetch(new URL(url.pathname + url.search, PORTAL), {
    method: req.method,
    headers,
    body: ["GET", "HEAD"].includes(req.method ?? "GET") ? undefined : await readBody(req),
    redirect: "manual",
  });
  const out: Record<string, string> = {};
  upstream.headers.forEach((v, k) => {
    if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)) out[k] = v;
  });
  res.writeHead(upstream.status, out);
  res.end(Buffer.from(await upstream.arrayBuffer()));
}

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const handler =
    url.pathname === LOGIN_PATH
      ? handleLogin(req, res, url)
      : url.pathname.startsWith("/api/makers-oauth/")
        ? proxyConsent(req, res, url.pathname.slice("/api/makers-oauth".length))
        : proxyPortal(req, res, url);
  handler.catch((e) => {
    // next dev 的热更新 WebSocket 不转发，忽略
    if (url.pathname !== "/_next/webpack-hmr") console.error(`[consent] ${req.method} ${url.pathname} failed:`, e);
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
    res.end("proxy error");
  });
}).listen(PORT, HOST, () => {
  console.log(`同意页代理：http://${HOST}:${PORT}  （页面 → ${PORTAL}，/api/makers-oauth → ${CGI}）`);
});
