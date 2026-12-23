---
name: recipes
description: "EdgeOne Makers — project structure recipes"
summary: "EdgeOne Makers project structure recipes"
metadata:
  priority: 5
  pathPatterns: []
  bashPatterns: []
  importPatterns: []
  promptSignals:
    phrases:
      - "project structure"
      - "项目结构"
      - "scaffold"
      - "template"
      - "starter"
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

# 常用方案

> ⛔ **预览**：本 MCP 没有本地开发服务器。写完文件后，必须用 `deploy` 工具（`target: "preview"`）部署，再打开返回的预览 URL。一律不要通过 `file://` 协议打开 HTML 文件——API 路由只在已部署的项目上才能工作。

> ⚠️ **本 MCP 不会自动注入 AI Gateway 变量**：每个使用 AI Gateway 的项目（Agent 项目、调用 LLM 的 Cloud Functions）都需要 `AI_GATEWAY_API_KEY` 和 `AI_GATEWAY_BASE_URL`。部署前，必须用 `set_env_vars` 工具设置它们（值不能为空）；函数通过 `context.env` 读取它们。不要把密钥值写进要部署的文件里。

> 📝 **一律最后写 `index.html`**：写入 `index.html` 会立即触发 IDE 的 `file://` 预览——在 WorkBuddy 中无法避免。要尽量缩短预览显示异常的时间窗口，必须**先写完所有依赖**：`style.css`、`script.js`、**Cloud Functions**（`functions/` 下的文件）、静态资源，以及页面加载的一切内容。然后再**最后**写 `index.html`——这样 file:// 预览打开时所有资源都已就位，并且会一直保持到部署后的预览将其替换为止（见上文「预览」）。另外，每个 `index.html` 都要一次性写完；不要先搭一个空壳再反复编辑填充（每次保存都会重新渲染并闪烁）。对于很小的单页工具，直接把 CSS 和 JS 内联进一个 `index.html` 即可。

> 🔗 **一律用页面相对 URL 加载资源，绝不用根绝对路径**：在这些无需构建的项目中，没有任何环节会改写 `index.html`，所以要写 `<link rel="stylesheet" href="style.css">` 和 `<script src="script.js"></script>`——**而不是** `href="/style.css"` 或 `src="/script.js"`。开发预览发布在某个路径前缀之下，开头的 `/` 会跳出该前缀：文档本身仍返回 `200`，而每个资源都 `404`，于是页面到达时没有样式、脚本也没有执行，而且控制台里没有任何指向原因的线索。相对 URL 在预览环境下是正确的，部署后在 `/` 下*也*同样正确。请把页面和资源都放在项目根目录，这样相对形式就始终是一个不带路径的文件名。这一条只针对标记所加载的资源——`fetch('/api/messages')` 和 `<a href="/about">` 仍然保持根绝对路径。

> ⛔ **逐字照搬方案中的文件命名——两个会静默失败的陷阱**：在编写任何 Cloud Function 之前，先在下面找到对应的场景并沿用其确切文件名。命名错误通常**不会**抛出明确的错误——而是会静默回退：
> 1. **每个函数文件都必须带语言扩展名**——`.js`（Node）、`.py`（Python）、`.go`（Go）。没有扩展名的文件（例如 `api/upload-url`、`api/file`）**不会被识别为函数**；平台会静默地返回静态 `index.html` 兜底页面，于是 `/api/*` "莫名其妙"地返回 HTML 而不是 JSON。请把它们命名为 `api/upload-url.js`、`api/file.js`。
> 2. **`[[default]].js` 是其所在目录的兜底（catch-all）函数（`api/[[default]].js` → `/api/*`），并且两种导出方式都可行**——既可以是框架实例（`export default app`，Express/Koa），*也*可以是普通的 `onRequest`/`onRequestGet`/… 处理函数。已在部署环境上验证：`[[default]].js` 中一个**没有** `export default app` 的裸 `onRequest`，可以正常以 `200 application/json` 响应 `/foo/anything`。文档中*"构建器只有在存在 `export default app` 时才将该文件识别为函数"*这句话位于 **Express/Koa 框架**章节之下——它描述的是构建器如何识别框架实例；**不要**把它理解为"兜底函数必须有 `export default app`"。⚠️ 这句话并不适用于普通的 `onRequest` 处理函数。如果你使用了兜底函数 + `onRequest`，请在预览部署上验证一次该路由。当你实际并不需要兜底函数时，最稳妥的形式是为每个路由写一个具体文件（`api/messages.js`、`api/artworks/[id]/like.js`），参数通过 `[id]` 目录/文件传递，额外参数用查询字符串（`/api/file?key=...`）。

典型 EdgeOne Makers 应用的项目结构模板。

## 全栈应用 — Node.js（静态 + API）

```
my-app/
├── index.html              # Frontend
├── style.css
├── script.js
├── cloud-functions/
│   └── api/
│       ├── users.js        # GET/POST /api/users
│       └── users/[id].js   # GET/PUT/DELETE /api/users/:id
└── package.json
```

前端调用 API：
```javascript
const res = await fetch('/api/users');
const users = await res.json();
```

> 💾 **数据存在哪里？** 上面的 API 骨架返回的是空数据——要真正持久化记录、上传文件、投票或用户状态，必须用 **Blob** 作为后端存储。请参阅下文的方案以及 EdgeOne Makers 官方文档中的 Blob 存储指南。对于需要表、连接（join）或按用户进行行级隔离的数据，请改用 PostgreSQL——参见 EdgeOne Makers 官方文档。

## 带 Blob 持久化的动态站点（留言板 / 图库 / 投票 / 存档）

任何需要真实后端但不涉及关系数据的生成式站点的默认形态。前端 → Cloud Function → Blob。无需在控制台做任何配置。

```
my-app/
├── index.html              # Frontend (form + list)
├── script.js
├── cloud-functions/
│   └── api/
│       └── messages.js     # GET lists entries, POST appends one
├── package.json            # depends on @edgeone/pages-blob
```

**cloud-functions/api/messages.js** — 每条记录一个文件（模式 1）：
```javascript
import { getStore } from "@edgeone/pages-blob";

export async function onRequest({ request }) {
  const store = getStore({ name: "guestbook", consistency: "strong" });

  if (request.method === "POST") {
    const { name, text } = await request.json();
    const id = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    await store.setJSON(`entries/${id}.json`, { id, name, text, ts: Date.now() });
    return Response.json({ ok: true, id });
  }

  const { blobs } = await store.list({ prefix: "entries/" });
  const items = await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })));
  items.sort((a, b) => b.ts - a.ts);
  return Response.json({ items });
}
```

**index.html** 以相对于自身的方式加载资源，并以根绝对路径调用 API：
```html
<link rel="stylesheet" href="style.css" />
<script src="script.js"></script>
```

```javascript
await fetch('/api/messages', {                     // post
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name, text }),
});
const { items } = await fetch('/api/messages').then((r) => r.json());  // list
```

其他形态只需替换键的命名方案：存档用 `users/<uid>.json`，投票用 `counts/<option>.json`（强一致性），文件上传用 `uploads/<id>.jpg` + `items/<id>.json`。完整模式参见 EdgeOne Makers 官方文档中的 Blob 存储指南。

## 全栈应用 — Go（Gin 框架）

```
my-app/
├── index.html              # Frontend
├── style.css
├── script.js
├── cloud-functions/
│   └── api.go              # Gin app — all /api/* routes
├── go.mod
└── package.json
```

**cloud-functions/api.go:**
```go
package main

import (
    "net/http"
    "github.com/gin-gonic/gin"
)

func main() {
    r := gin.Default()
    r.GET("/users", listUsersHandler)
    r.POST("/users", createUserHandler)
    r.GET("/users/:id", getUserHandler)
    r.Run(":9000")
}
```

## 全栈应用 — Python（Flask）

```
my-app/
├── index.html              # Frontend
├── style.css
├── script.js
├── cloud-functions/
│   └── api/
│       └── index.py        # Flask app — all /api/* routes
├── cloud-functions/requirements.txt
└── package.json
```

**cloud-functions/api/index.py:**
```python
from flask import Flask, jsonify, request

app = Flask(__name__)

@app.route('/users', methods=['GET'])
def get_users():
    return jsonify({'users': []})

@app.route('/users', methods=['POST'])
def create_user():
    data = request.get_json()
    return jsonify({'message': 'Created', 'user': data}), 201
```

## 全栈应用 — Python（FastAPI）

```
my-app/
├── index.html
├── cloud-functions/
│   └── api/
│       └── index.py        # FastAPI app — all /api/* routes
├── cloud-functions/requirements.txt
└── package.json
```

**cloud-functions/api/index.py:**
```python
from fastapi import FastAPI

app = FastAPI()

@app.get('/items')
async def list_items():
    return {'items': []}

@app.get('/items/{item_id}')
async def get_item(item_id: int):
    return {'item_id': item_id}
```

## 全栈应用 — Go（Handler 模式）

```
my-app/
├── index.html
├── cloud-functions/
│   └── api/
│       ├── users/
│       │   ├── list.go     # GET /api/users/list
│       │   └── [id].go     # GET /api/users/:id
│       └── hello.go        # GET /api/hello
├── go.mod
└── package.json
```

## 边缘 API + KV 计数器

⚠️ **前置条件**：必须先在控制台启用 KV Storage 并绑定一个命名空间。参见 `kv-storage` skill（`makers://skill/kv-storage`）

```
my-app/
├── index.html
├── edge-functions/
│   └── api/
│       └── visit.js        # Edge function with KV
└── package.json
```

**edge-functions/api/visit.js:**
```javascript
export async function onRequest() {
  // ⚠️ my_kv is a global variable (name set when binding namespace in console)
  let count = await my_kv.get('visits') || '0';
  count = String(Number(count) + 1);
  await my_kv.put('visits', count);
  
  return new Response(JSON.stringify({ visits: count }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
```

**配置步骤：**
1. 登录 EdgeOne Makers 控制台
2. 进入「KV Storage」→ 点击「立即申请」
3. 创建一个命名空间（例如 `my-kv-store`）
4. 绑定到项目，变量名设为 `my_kv`
5. 用 `deploy` 工具部署并打开预览 URL 进行测试

## Express 全栈

```
my-app/
├── index.html
├── cloud-functions/
│   └── api/
│       └── [[default]].js  # Express app handles all /api/*
└── package.json
```

## 中间件 + API 组合

```
my-app/
├── middleware.js            # Auth guard for /api/*
├── cloud-functions/
│   └── api/
│       ├── public.js       # No auth needed (matcher excludes it)
│       └── data.js         # Protected by middleware
└── package.json
```

## 多语言 Cloud Functions

可以在同一个 `cloud-functions/` 目录中使用不同的语言：

```
my-app/
├── index.html
├── cloud-functions/
│   ├── api/
│   │   ├── users.js        # Node.js — /api/users
│   │   └── hello.py        # Python — /api/hello
│   └── service.go          # Go — /service
├── go.mod
├── cloud-functions/requirements.txt
└── package.json
```

> **注意：** 每个文件都会作为独立的函数构建和部署，拥有各自的运行时。平台通过文件扩展名识别语言。
