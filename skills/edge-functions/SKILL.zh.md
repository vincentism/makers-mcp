---
name: edge-functions
description: "EdgeOne Makers — edge functions guidance"
summary: "EdgeOne Makers edge functions"
metadata:
  priority: 7
  pathPatterns: []
  bashPatterns: []
  importPatterns: []
  promptSignals:
    phrases:
      - "edge function"
      - "边缘函数"
      - "addEventListener"
      - "v8 runtime"
    allOf: []
    anyOf:
      - "edgeone"
      - "pages"
    noneOf:
      - "cloudflare"
      - "vercel"
      - "aws lambda"
      - "netlify"
    minScore: 6
  validate: []
---

# 边缘函数

基于 V8 的轻量级函数，在边缘运行。非常适合简单 API、KV 存储访问以及超低延迟响应。

> **运行时：**V8（类似 Cloudflare Workers）——不是 Node.js。不要使用 Node.js 内置模块或 npm 包。
>
> ⚠️ 此 V8 运行时中**不可用** `Response.json()`。请始终改用 `new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })`。

## 基础函数

文件：`edge-functions/api/hello.js`

```javascript
export default function onRequest(context) {
  return new Response('Hello from Edge Functions!');
}
```

访问方式：`GET /api/hello`

## HTTP 方法处理函数

```javascript
// edge-functions/api/users.js

// Handle all methods
export function onRequest(context) {
  return new Response('Any method');
}

// Or use specific method handlers:
export function onRequestGet(context) {
  return new Response(JSON.stringify({ users: [] }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function onRequestPost(context) {
  const body = await context.request.json();
  return new Response(JSON.stringify({ created: true }), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
}
```

## EventContext 对象

```javascript
export function onRequest(context) {
  const {
    request,    // Standard Request object
    params,     // Dynamic route params, e.g. { id: "123" }
    env,        // Environment variables from Makers console
    waitUntil,  // Extend function lifetime for async tasks
  } = context;

  // GEO info available via:
  const geo = context.request.eo;
  // geo.geo.countryName, geo.geo.cityName, geo.geo.latitude, etc.

  return new Response('OK');
}
```

## 动态路由

```javascript
// edge-functions/api/users/[id].js
// Matches: /api/users/123, /api/users/abc

export function onRequestGet(context) {
  const userId = context.params.id;
  return new Response(JSON.stringify({ userId }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
```

```javascript
// edge-functions/api/[[default]].js
// Catches all unmatched routes under /api/

export function onRequest(context) {
  return new Response('Catch-all route', { status: 404 });
}
```

## KV 存储（仅限 Edge Functions）

> 交叉引用：如果你的代码使用了 `context.store` 或 KV API，请同时阅读 `kv-storage` skill（`makers://skill/kv-storage`）。

⚠️ **前提条件**：在使用 KV 之前，你必须先在 EdgeOne Makers 控制台开通 KV 存储、创建命名空间并将其绑定到你的项目。完整的配置说明请参见 `kv-storage` skill（`makers://skill/kv-storage`）。

KV 命名空间是一个**全局变量**（名称在控制台绑定时设置）——它**不在** `context.env` 上。

```javascript
// edge-functions/api/counter.js

export async function onRequest(context) {
  // ⚠️ my_kv is a GLOBAL variable (name set when binding namespace in console)
  // Do NOT use context.env.KV ❌
  
  // Read
  const count = await my_kv.get('page_views') || '0';
  const newCount = parseInt(count) + 1;

  // Write
  await my_kv.put('page_views', String(newCount));

  return new Response(JSON.stringify({ views: newCount }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
```

完整的 KV 存储 API 参考和使用指南，请参见：`kv-storage` skill（`makers://skill/kv-storage`）。

## 支持的运行时 API

Edge Functions 运行在 V8 上，支持以下 Web 标准 API：
- **Fetch API** — `fetch()`，用于出站 HTTP 请求
- **Cache API** — `caches.open()`、`cache.match()`、`cache.put()`
- **Headers / Request / Response** — 标准 Web API 对象
- **Streams** — `ReadableStream`、`WritableStream`、`TransformStream`
- **Web Crypto** — `crypto.subtle`，用于加密/签名
- **Encoding** — `TextEncoder`、`TextDecoder`
- **URL / URLSearchParams** — URL 解析

⚠️ **不可用**：Node.js 内置模块（`fs`、`path`、`http`、来自 Node 的 `crypto`）、`require()`、npm 包。

## 限制

| 资源 | 限制 |
|----------|-------|
| 代码包大小 | 5 MB |
| 请求体 | 1 MB |
| 每次调用的 CPU 时间 | 200 ms |
| 语言 | 仅 JavaScript (ES2023+) |
