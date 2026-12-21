---
name: edgeone-pages
description: >-
  This skill covers both development and deployment on EdgeOne Pages (Tencent EdgeOne).
  Use it when the user wants to: (1) develop full-stack features — Edge Functions,
  Cloud Functions (Node.js / Go / Python), Middleware, KV Storage, WebSocket endpoints,
  or local dev workflows; (2) deploy, publish, ship, host, or release a project to
  EdgeOne Pages — e.g. "deploy my app", "create an API", "add a serverless function",
  "write middleware", "build a full-stack app", "use KV storage", "deploy to EdgeOne",
  "create a Go API", "build a Python backend", "use Flask/FastAPI/Gin on EdgeOne Pages",
  "上线", "发布", "发一版", "重新部署".
  Do NOT trigger for framework-native features (Next.js API routes, Next.js middleware,
  Nuxt server routes) or generic Express/Koa development outside an EdgeOne Pages project.
  Do NOT trigger for other platforms (Cloudflare Workers, Vercel Functions, AWS Lambda).
metadata:
  author: edgeone
  version: "5.0.0"
---

# EdgeOne Pages — 开发与部署指南

在 **EdgeOne Pages** 上构建并部署全栈应用 — Edge Functions、Cloud Functions（Node.js / Go / Python）、Middleware，以及一键部署。

## 如何使用本 skill（面向编码 Agent）

1. 阅读下方的**顶层决策树**，确定任务类别
2. 按照**路由**表加载对应的参考文件
3. 使用该参考中的说明和代码模式完成用户请求

## ⛔ 关键规则（绝不可跳过）

### 部署规则
1. **所有 CLI 执行均要求 CLI 版本 ≥ `1.7.0`**，并实际检查工作空间/会话/关联能力。编写代码无需安装 CLI；若没有兼容的发行版则停止。
2. **绝不截断部署 URL** — `EDGEONE_DEPLOY_URL` 包含访问所需的查询参数。始终输出**完整** URL。
3. **仅使用 [references/command-reference.md](references/command-reference.md) 作为认证/工作空间流程**：Agent 登录与中立选择、重连后恢复原始会话/续接、identity JSON 的 true/false/null；验证出错时不自动重新登录。Connector auto 不等于业务目标授权。
4. **全局切换不会更改 `.edgeone/project.json`**。已有项目保持其归属；重新关联/创建需要明确的工作空间/名称/模式以及原始项目快照。`partial_success` 需要验证/重新确认，而不是部署或重试创建。
5. **凭据由 CLI 管理，或通过环境安全注入**。绝不读取私有缓存、在聊天中索要密钥或持久化单独的 token 文件。保留本地环境变量，覆盖前先询问；只使用所调用命令支持的参数。

### 开发规则
6. **为任务选择正确的运行时。** 遵循开发决策树 — 绝不猜测。
7. **Edge Functions 运行在 V8 上，而不是 Node.js。** 绝不在 Edge Functions 中使用 Node.js 内置模块（Node 的 `fs`、`path`、`crypto`）或 npm 包。
8. **Cloud Functions 支持三种运行时：Node.js、Go 和 Python。** 所有函数文件放在 `cloud-functions/` 目录下。平台通过文件扩展名识别语言（`.js`/`.ts` → Node.js，`.go` → Go，`.py` → Python）。
9. **Node.js 函数返回标准 Web `Response` 对象**，而不是 `res.send()` — 除非通过 `[[default]].js` 模式使用 Express/Koa。
10. **Go Handler 模式**要求 `http.HandlerFunc` 签名；**Framework 模式**使用标准框架代码，自动适配端口/路径。
11. **Python 入口文件**通过类/应用模式识别（`class handler(BaseHTTPRequestHandler)`、`app = Flask(...)`、`app = FastAPI(...)`）。其他 `.py` 文件视为辅助模块。
12. **Middleware 仅用于轻量级请求拦截。** 绝不在 middleware 中进行重计算或数据库调用。
13. **本地开发始终使用 `edgeone pages dev`。** 绝不为函数单独运行开发服务器 — CLI 会在 8088 端口处理一切。
14. **绝不要把 `edgeone pages dev` 配置为 `edgeone.json` 中的 `devCommand` 或 `package.json` 中的 `dev` 脚本** — 这会导致无限递归。
15. **对于框架项目（Next.js、Nuxt 等），使用框架自身的 middleware** — 而不是平台的 `middleware.js`。

---

## 顶层决策树

```
User wants to deploy / publish / ship / go live / release?
  → Deployment                                         → read references/deploy.md

User wants to develop functions / APIs / middleware / full-stack features?
  → Continue to Development Decision Tree below
```

---

## 开发决策树

```
Request interception / redirect / rewrite / auth guard / A/B test?
  → Middleware                                        → read references/middleware.md

Lightweight API with ultra-low latency (simple logic, no npm)?
  → Edge Functions                                    → read references/edge-functions.md

KV persistent storage? (⚠️ enable KV in console first)
  → Edge Functions + KV Storage                       → read references/kv-storage.md

Complex backend with npm packages / database / WebSocket?
  → Cloud Functions (Node.js)                         → read references/node-functions.md

Express or Koa framework?
  → Cloud Functions (Node.js) with [[default]].js     → read references/node-functions.md

High-performance API with Go (Gin / Echo / Chi / Fiber)?
  → Cloud Functions (Go)                              → read references/go-functions.md

Python API with Flask / FastAPI / Django / Sanic?
  → Cloud Functions (Python)                          → read references/python-functions.md

Pure static site with no server-side logic?
  → No functions needed — just deploy static files    → read references/deploy.md

Need a project structure template?
  → read references/recipes.md
```

### 运行时对比

| 特性 | Edge Functions | Cloud Functions (Node.js) | Cloud Functions (Go) | Cloud Functions (Python) | Middleware |
|---------|--------------|--------------------------|---------------------|------------------------|------------|
| **运行时** | V8（类似 CF Workers） | Node.js v20.x | Go 1.26+ | Python 3.10 | V8（边缘） |
| **npm/包管理** | ❌ 不支持 | ✅ 完整 npm 生态 | ✅ Go modules | ✅ pip（自动检测） | ❌ 不支持 |
| **最大代码体积** | 5 MB | 128 MB | 128 MB | 128 MB（含依赖） | 边缘 bundle 的一部分 |
| **最大请求体** | 1 MB | 6 MB | 6 MB | 6 MB | 不适用（直接透传） |
| **最大 CPU / 墙钟时间** | 200 ms CPU | 120 s 墙钟时间 | 120 s 墙钟时间 | 120 s 墙钟时间 | 仅轻量级 |
| **KV Storage** | ✅ 支持（全局变量） | ❌ 不支持 | ❌ 不支持 | ❌ 不支持 | ❌ 不支持 |
| **WebSocket** | ❌ 不支持 | ✅ 支持 | ❌ 不支持 | ❌ 不支持 | ❌ 不支持 |
| **框架支持** | — | Express、Koa | Gin、Echo、Chi、Fiber | Flask、FastAPI、Django、Sanic | — |
| **适用场景** | 轻量 API、边缘计算 | 复杂 API、全栈 | 高性能 API、编译型速度 | 数据科学、ML、快速原型 | 请求预处理 |

### Cloud Functions — 语言对比

| 特性 | Node.js | Go | Python |
|---------|---------|-----|--------|
| **文件扩展名** | `.js` / `.ts` | `.go` | `.py` |
| **Handler 风格** | `export function onRequest(ctx)` → `Response` | `func Handler(w, r)`（Handler）或 `func main()`（Framework） | `class handler(BaseHTTPRequestHandler)` 或框架应用实例 |
| **Framework 模式** | 通过 `[[default]].js` 使用 Express/Koa | 通过入口 `.go` 文件使用 Gin/Echo/Chi/Fiber | 通过入口 `.py` 文件使用 Flask/FastAPI/Django |
| **依赖管理** | `package.json`（npm） | `go.mod`（自动） | `requirements.txt` + 自动检测 |
| **开发模式** | Handler / Framework | Handler / Framework | Handler / WSGI / ASGI |

---

## 路由

| 任务 | 阅读 |
|------|------|
| 部署 / 发布 / 上线 / 释放 | [references/deploy.md](references/deploy.md) |
| CLI 命令、环境变量、token 管理 | [references/command-reference.md](references/command-reference.md) |
| Edge Functions（轻量 API、V8 运行时） | [references/edge-functions.md](references/edge-functions.md) |
| KV Storage（边缘持久化键值存储） | [references/kv-storage.md](references/kv-storage.md) |
| Cloud Functions — Node.js（npm、数据库、Express/Koa、WebSocket） | [references/node-functions.md](references/node-functions.md) |
| Cloud Functions — Go（Gin、Echo、Chi、Fiber、net/http） | [references/go-functions.md](references/go-functions.md) |
| Cloud Functions — Python（Flask、FastAPI、Django、Sanic、Handler） | [references/python-functions.md](references/python-functions.md) |
| Middleware（重定向、重写、鉴权守卫、A/B 测试） | [references/middleware.md](references/middleware.md) |
| 项目结构模板与常见做法 | [references/recipes.md](references/recipes.md) |
| 调试与故障排查 | [references/troubleshooting.md](references/troubleshooting.md) |

---

## 项目初始化（快速开始）

初始化项目：

```bash
edgeone pages init
```

启动本地开发：

```bash
edgeone pages dev            # Serves everything on http://localhost:8088/
```

如需云端支持的 KV 或远程环境变量，请先验证身份/归属，并在关联前遵循 [references/command-reference.md](references/command-reference.md)。仅做本地预览不等于获得创建或关联云资源的授权。已有关联保留在其原始工作空间中；只有在获得目标/创建授权后才能使用显式的关联模式。

只有在确认目标和覆盖本地文件的权限之后，才拉取远程环境变量。它不属于登录、全局切换或项目关联的一部分：

```bash
edgeone pages env pull
```

在函数中通过 `context.env.KEY`（Node.js）、`os.Getenv("KEY")`（Go）或 `os.environ.get("KEY")`（Python）访问环境变量。

有关详细的项目结构和常见做法，请参阅 [references/recipes.md](references/recipes.md)。
