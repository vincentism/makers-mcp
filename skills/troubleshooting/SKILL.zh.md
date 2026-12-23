---
name: troubleshooting
description: "EdgeOne Makers — troubleshooting guidance"
summary: "EdgeOne Makers troubleshooting"
metadata:
  priority: 5
  pathPatterns: []
  bashPatterns: []
  importPatterns: []
  promptSignals:
    phrases:
      - "debug"
      - "troubleshoot"
      - "报错"
      - "失败"
      - "error"
      - "构建失败"
      - "deploy failed"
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
# 调试与故障排查

## 验证部署

本 MCP 没有本地开发服务器，因此请在已部署的预览 URL 上验证每一处改动。

1. 使用 `target: "preview"` 进行部署，并打开 `deploy` 返回的 `url`。
2. 如果某个路径返回 `404`，请先通过 `list_deployments` 确认部署已就绪，再检查文件路径是否与路由匹配（`cloud-functions/api/data.js` 对应 `/api/data`）。
3. 如果构建失败，请阅读 `get_deployment_log` 返回的日志地址。
4. 如果在默认的 `*.edgeone.run` 或 `*.edgeone.cool` 域名上出现 `401`，说明该链接需要访问参数。请使用本 MCP 返回的 `url` / `previewUrl`（其中已包含访问参数），或者使用绑定到该项目的自定义域名。
5. 对于函数内部的运行时错误，本 MCP 目前尚不返回运行时日志；请在 EdgeOne Makers 控制台中查看。

## 常见问题

| 问题 | 解决方法 |
|-------|----------|
| 找不到函数 / 404 | 检查文件位置是否与 `cloud-functions/` 下预期的路由路径一致 |
| 环境变量不可用 | 通过 `list_env_vars` 检查变量，通过 `set_env_vars` 设置变量，然后重新部署——函数通过 `context.env` 读取变量 |
| 编辑文件后改动未生效 | 每处改动都需要重新调用 `deploy`；没有热重载 |
| 中间件在静态资源上运行 | 添加 `config.matcher`，将中间件限制在特定路径 |

## Edge Functions

| 问题 | 解决方法 |
|-------|----------|
| `require is not defined` | Edge Functions 使用 ES 模块——请改用 `import` |
| npm 包不可用 | Edge Functions 不支持 npm——请改用 Cloud Functions（Node.js） |
| `Response.json()` 不可用 | 请使用 `new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })` |
| 超出 CPU 限制 | 将重计算任务迁移到 Cloud Functions（限制为 120s，而 Edge Functions 为 200ms） |

## KV Storage

| 问题 | 解决方法 |
|-------|----------|
| KV 返回 `undefined` | 检查该命名空间是否已在控制台中绑定到此项目，以及 key 是否存在 |
| `ReferenceError: my_kv is not defined` | 未启用 KV 或未绑定命名空间——请在控制台中启用 KV、创建命名空间并绑定到项目 |
| 访问 `context.env.KV` 返回 `undefined` | KV 是**全局变量**，不在 `context.env` 上——请直接使用 `my_kv.get(...)` |
| KV 的 `get()` 返回 Promise | 缺少 `await`——对 KV 操作务必使用 `await` |
| KV 在 Cloud Functions 中不可用 | KV 仅在 Edge Functions 中可用——在 Cloud Functions 中请使用 EdgeOne Makers PostgreSQL（参见 `makers-database` Skill）或外部数据库 |

## Cloud Functions — Node.js

| 问题 | 解决方法 |
|-------|----------|
| Express 的 `app.listen()` 报错 | 移除 `app.listen()`——通过 `export default app` 直接导出应用 |
| WebSocket 无法连接 | 请确保使用的是 Cloud Functions（Node.js），而不是 Edge Functions |
| `res.send()` 不起作用 | 非框架函数返回的是 Web `Response` 对象，而不是 Express 风格的 `res` |
| 框架路由无法匹配 | 检查入口文件是否使用 `[[default]].js` 模式，以及路由是否未包含文件系统前缀 |

## Cloud Functions — Go

| 问题 | 解决方法 |
|-------|----------|
| 构建失败并报 Go 错误 | 请确保项目根目录中存在 `go.mod`，且模块路径正确 |
| 找不到 Handler 函数 | Handler 模式要求 `package handler`，并包含一个符合 `http.HandlerFunc` 签名的导出函数 |
| 框架路由返回 404 | 检查入口文件名——它决定了 URL 前缀（例如 `api.go` 对应 `/api` 前缀） |
| 混合模式错误 | Handler 模式和 Framework 模式不能混用——每个项目只能选择其一 |
| Framework 模式下端口绑定报错 | 使用 `r.Run(":9000")` 或类似写法——平台会自动映射端口 |

## Cloud Functions — Python

| 问题 | 解决方法 |
|-------|----------|
| Python 文件未注册为路由 | 文件必须包含入口模式：`class handler(BaseHTTPRequestHandler)`、`app = Flask(...)`、`app = FastAPI(...)` 或 `application = get_wsgi_application()` |
| 导入错误 / 缺少依赖 | 添加到 `cloud-functions/requirements.txt` 或项目根目录的 `requirements.txt`——自动检测可能会遗漏某些包 |
| Flask 路由返回 404 | 框架路由不包含文件系统前缀——对于 `api/index.py`，应使用 `@app.route('/users')` 而不是 `@app.route('/api/users')` |
| FastAPI 异步问题 | 请确保使用兼容 Python 3.10 的异步写法——`async def` 处理函数可原生支持 |
| Django 无法工作 | 在入口文件中使用 `application = get_wsgi_application()` 模式 |
| `__pycache__` 或 `venv` 导致问题 | 这些目录会自动从构建中排除——无需处理 |
