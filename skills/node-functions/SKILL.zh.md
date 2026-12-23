---
name: node-functions
description: "EdgeOne Makers — Node.js cloud functions guidance"
summary: "EdgeOne Makers Node.js cloud functions"
metadata:
  priority: 6
  pathPatterns: []
  bashPatterns: []
  importPatterns: []
  promptSignals:
    phrases:
      - "cloud function"
      - "node function"
      - "express"
      - "koa"
      - "websocket"
      - "云函数"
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
# Node.js Functions

`cloud-functions/` 下的 Node.js v20.x 运行时函数。完整支持 npm 生态。适合复杂的后端逻辑、数据库访问、Express/Koa 框架以及 WebSocket。

> **运行时：** Node.js v20.x — 支持 ES modules、完整 npm 生态和 WebSocket。

## 基本函数

文件：`cloud-functions/api/data.js`

```javascript
export function onRequestGet(context) {
  return Response.json({
    message: 'Hello from Node.js Functions!',
    region: context.server.region,
  });
}

export async function onRequestPost(context) {
  const body = await context.request.json();
  // Process body...
  return Response.json({ received: body }, { status: 201 });
}
```

访问方式：`GET /api/data`、`POST /api/data`

## Handler 方法

| Handler | HTTP 方法 |
|---------|-------------|
| `onRequest(context)` | 所有方法（GET、POST、PATCH、PUT、DELETE、HEAD、OPTIONS） |
| `onRequestGet(context)` | GET |
| `onRequestPost(context)` | POST |
| `onRequestPatch(context)` | PATCH |
| `onRequestPut(context)` | PUT |
| `onRequestDelete(context)` | DELETE |
| `onRequestHead(context)` | HEAD |
| `onRequestOptions(context)` | OPTIONS |

所有 handler 都返回 `Response | Promise<Response>`。

## EventContext 对象

```javascript
export function onRequest(context) {
  const {
    uuid,       // EO-LOG-UUID unique request identifier
    request,    // Standard Request object
    params,     // Dynamic route params, e.g. { id: "123" }
    env,        // Environment variables from Makers console
    clientIp,   // Client IP address
    server,     // { region: string, requestId: string }
    geo,        // Client geolocation info
  } = context;

  return new Response('OK');
}
```

## 使用 npm 包

```javascript
// cloud-functions/api/notes.js
import { createClient } from '@edgeone/makers-pg';

export async function onRequestGet(context) {
  // MY_PG_* are injected by the project's PostgreSQL binding (makers-database Skill)
  const db = createClient(context.env.MY_PG_URL, context.env.MY_PG_SECRET_KEY);

  const { data, error } = await db.from('notes').select('id, body').limit(10);
  if (error) return Response.json({ error: error.message }, { status: 500 });

  return Response.json({ notes: data });
}
```

这是 EdgeOne Makers PostgreSQL，即平台托管的数据库：没有连接池，也没有 `postgres://` 连接字符串，只有一个 HTTPS Data API。必须先把数据库绑定到项目并重新部署，这些变量才会存在。外部 MySQL 的用法相同，只是使用它自己的驱动 —— `mysql2/promise`，配合 `context.env.DB_HOST`、`DB_USER`、`DB_PASSWORD` 和 `DB_NAME`。

⚠️ 请在项目根目录的 `package.json` 中安装依赖 —— 平台会自动构建它们。

## 集成 Express

文件：`cloud-functions/api/[[default]].js`

```javascript
import express from 'express';

const app = express();
app.use(express.json());

// Add logging middleware
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

// Root route → GET /api/
app.get('/', (req, res) => {
  res.json({ message: 'Hello from Express!' });
});

// GET /api/users/:id
app.get('/users/:id', (req, res) => {
  res.json({ userId: req.params.id });
});

// POST /api/users
app.post('/users', (req, res) => {
  res.status(201).json({ user: req.body });
});

// MUST export the app — do NOT call app.listen()
export default app;
```

**Express/Koa 的关键规则：**
- 框架的所有路由都放在**一个函数文件**中，使用 `[[...]]` 命名模式（例如 `[[default]].js`）
- 必须 `export default app` —— 不要调用 `app.listen()` 或启动 HTTP 服务器
- 无需设置端口监听 —— 由平台处理

## 集成 Koa

文件：`cloud-functions/api/[[default]].js`

```javascript
import Koa from 'koa';
import Router from '@koa/router';
import bodyParser from 'koa-bodyparser';

const app = new Koa();
const router = new Router();

app.use(bodyParser());

router.get('/hello', (ctx) => {
  ctx.body = { message: 'Hello from Koa!' };
});

router.post('/data', (ctx) => {
  ctx.body = { received: ctx.request.body };
});

app.use(router.routes());
app.use(router.allowedMethods());

// MUST export — do NOT call app.listen()
export default app;
```

## 文件系统路由

```
cloud-functions/
├── index.js
├── hello-makers.js
├── api/
│   ├── users/
│   │   ├── list.js
│   │   ├── geo.js
│   │   └── [id].js
│   ├── visit/
│   │   └── index.js
│   └── [[default]].js
```

| 文件路径 | 路由 |
|-----------|-------|
| `cloud-functions/index.js` | `example.com/` |
| `cloud-functions/hello-makers.js` | `example.com/hello-makers` |
| `cloud-functions/api/users/list.js` | `example.com/api/users/list` |
| `cloud-functions/api/users/[id].js` | `example.com/api/users/:id` |
| `cloud-functions/api/[[default]].js` | `example.com/api/*`（兜底） |

> **注意：**
> - 末尾斜杠 `/` 是可选的：`/hello-makers` 和 `/hello-makers/` 都会路由到 `cloud-functions/hello-makers.js`
> - 如果 Node.js 路由与静态资源路由冲突，以静态资源优先
> - 路由区分大小写

### Express/Koa 框架路由

```
cloud-functions/
└── express/
    └── [[default]].js    # Express/Koa entry file, all routes inside
```

- 所有路由集中在**一个函数文件**中，采用 `[[...]]` 命名
- 无需启动 HTTP 服务器 —— 只需导出框架实例
- 只有存在 `export default app` 时，构建器才会把该文件识别为函数

## 动态路由

```javascript
// cloud-functions/api/users/[id].js
export function onRequestGet(context) {
  return new Response(`User id is ${context.params.id}`);
}
```

| 文件路径 | 示例 URL | 是否匹配？ |
|-----------|-------------|--------|
| `api/users/[id].js` | `/api/users/1024` | ✅ 是 |
| `api/users/[id].js` | `/api/users/vip/1024` | ❌ 否 |
| `api/[[default]].js` | `/api/books/list` | ✅ 是 |
| `api/[[default]].js` | `/api/1024` | ✅ 是 |

## WebSocket

文件：`cloud-functions/api/ws.js`

```javascript
export function onRequestGet(context) {
  const { request } = context;

  // Check for WebSocket upgrade
  const upgradeHeader = request.headers.get('Upgrade');
  if (upgradeHeader !== 'websocket') {
    return new Response('Expected WebSocket', { status: 426 });
  }

  // Create WebSocket pair
  const { socket, response } = new WebSocketPair();

  socket.addEventListener('message', (event) => {
    socket.send(`Echo: ${event.data}`);
  });

  socket.addEventListener('close', () => {
    console.log('WebSocket closed');
  });

  return response;
}
```

## 本地开发

本 MCP 不使用 EdgeOne CLI，云函数在这里没有本地开发服务器。请在预览部署上验证改动：

1. 调用 `deploy` 工具，传入 `target: "preview"`，并在 `source` 中传入项目文件（`type: "inline"`）。
2. 打开返回的预览 `url`，调用函数路径，例如 `GET /api/data`。
3. 如果部署失败，请通过 `get_deployment_log` 读取返回的构建日志地址。

## 限制

| 资源 | 限制 |
|----------|-------|
| 代码包大小 | 128 MB |
| 请求体 | 6 MB |
| 实际运行时间 | 120 秒 |
| 运行时 | Node.js v20.x |

⚠️ 不要在本地存储持久化文件 —— 持久数据请使用外部存储（例如 Tencent Cloud COS）。

## 模板项目

- **PostgreSQL（EdgeOne Makers PostgreSQL）**：[makers-pg-example](https://github.com/TencentEdgeOne/makers-pg-example) | [SDK 参考文档](https://makers.edgeone.link/document/postgresql-sdk-reference)
- **MySQL 连接**：[mysql-template](https://github.com/TencentEdgeOne/mysql-template/) | [预览](https://mysql-template.edgeone.run)
- **Express**：[express-template](https://github.com/TencentEdgeOne/express-template/) | [预览](https://express-template.edgeone.run)
- **Koa**：[koa-template](https://github.com/TencentEdgeOne/koa-template/) | [预览](https://koa-template.edgeone.run)
- **AI 语音聊天（WebSocket）**：[makers-ai-voice-chat](https://github.com/TencentEdgeOne/pages-ai-voice-chat) | [预览](https://pages-ai-voice-chat.edgeone.site)
