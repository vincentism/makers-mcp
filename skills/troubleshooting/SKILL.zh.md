---
name: troubleshooting
description: "EdgeOne Pages — troubleshooting guidance"
summary: "EdgeOne Pages troubleshooting"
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

## 身份认证、工作区与项目目标

CLI >= 1.7.0 的能力检查以及统一的认证/关联流程请参阅 [command-reference.md](../edgeone-cli/SKILL.md)。全局切换工作区不会改动 `.edgeone/project.json`；`edgeone.json` 是配置文件。遇到 `selection_required` 时，重新连接后保留原有的会话/目录。Connector auto 仍需要确认业务目标。`whoami --json` 校验出错并不等于已登出：不要自动重新登录、读取私有缓存或替换凭据。项目范围的 `partial_success` 需要检查并重新确认关联，而不是重试部署或自动创建。请分别报告冲突、项目缺失、查找失败和用户取消这几种情况。

## 常见问题

| 问题 | 解决方案 |
|-------|----------|
| 找不到函数 / 404 | 检查文件位置是否与 `cloud-functions/` 下预期的路由路径一致 |
| 环境变量不可用 | 核对原始目标；仅在获得本地覆盖同意后再拉取环境变量，然后重启开发服务器 |
| 热更新不生效 | 确认使用的是 `edgeone pages dev`，而不是自定义开发服务器 |
| 中间件在静态资源上也运行 | 添加 `config.matcher`，将中间件限定到特定路径 |

## 边缘函数

| 问题 | 解决方案 |
|-------|----------|
| `require is not defined` | 边缘函数使用 ES 模块——请改用 `import` |
| npm 包不可用 | 边缘函数不支持 npm——请迁移到云函数（Node.js） |
| `Response.json()` 不可用 | 请使用 `new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })` |
| 超出 CPU 限制 | 将重计算迁移到云函数（限制 120s，而边缘函数为 200ms） |

## KV 存储

| 问题 | 解决方案 |
|-------|----------|
| KV 返回 `undefined` | 核对所属项目/工作区及 KV 绑定；仅在必要且已获授权时，按共享的显式关联流程操作 |
| `ReferenceError: my_kv is not defined` | 未启用 KV 或未绑定命名空间——在控制台启用 KV、创建命名空间并绑定到项目 |
| 访问 `context.env.KV` 返回 `undefined` | KV 是**全局变量**，不在 `context.env` 上——请直接使用 `my_kv.get(...)` |
| KV `get()` 返回 Promise | 缺少 `await`——对 KV 操作始终使用 `await` |
| KV 在云函数中不可用 | KV 仅在边缘函数中可用——云函数请使用外部数据库 |

## 云函数 —— Node.js

| 问题 | 解决方案 |
|-------|----------|
| Express `app.listen()` 报错 | 移除 `app.listen()`——直接通过 `export default app` 导出应用 |
| WebSocket 无法连接 | 确认使用的是云函数（Node.js），而不是边缘函数 |
| `res.send()` 不生效 | 非框架函数返回 Web `Response` 对象，而不是 Express 风格的 `res` |
| 框架路由匹配不上 | 检查入口文件是否使用 `[[default]].js` 模式，且路由不包含文件系统前缀 |

## 云函数 —— Go

| 问题 | 解决方案 |
|-------|----------|
| 构建失败并报 Go 错误 | 确认项目根目录存在 `go.mod` 且模块路径正确 |
| 找不到 Handler 函数 | Handler 模式要求 `package handler`，并导出一个符合 `http.HandlerFunc` 签名的函数 |
| 框架路由返回 404 | 检查入口文件名——它决定 URL 前缀（例如 `api.go` → `/api` 前缀） |
| 混合模式错误 | Handler 模式与 Framework 模式不能混用——每个项目只能选择其一 |
| Framework 模式下端口绑定报错 | 使用 `r.Run(":9000")` 或类似写法——平台会自动映射端口 |

## 云函数 —— Python

| 问题 | 解决方案 |
|-------|----------|
| Python 文件未注册为路由 | 文件必须包含入口模式：`class handler(BaseHTTPRequestHandler)`、`app = Flask(...)`、`app = FastAPI(...)` 或 `application = get_wsgi_application()` |
| 导入错误 / 缺少依赖 | 添加到 `cloud-functions/requirements.txt` 或项目根目录的 `requirements.txt`——自动检测可能会漏掉某些包 |
| Flask 路由返回 404 | 框架路由不包含文件系统前缀——对于 `api/index.py`，应使用 `@app.route('/users')` 而不是 `@app.route('/api/users')` |
| FastAPI 异步问题 | 确保使用兼容 Python 3.10 的异步写法——`async def` 处理函数原生支持 |
| Django 不工作 | 在入口文件中使用 `application = get_wsgi_application()` 模式 |
| `__pycache__` 或 `venv` 引发问题 | 这些目录会自动从构建中排除——无需处理 |
