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
# Debugging & Troubleshooting

## Verifying a Deployment

This MCP has no local dev server, so verify every change on a deployed preview URL.

1. Deploy with `target: "preview"` and open the `url` returned by `deploy`.
2. If a path returns `404`, confirm the deployment is ready with `list_deployments`, then check that the file path matches the route (`cloud-functions/api/data.js` serves `/api/data`).
3. If the build fails, read the log address returned by `get_deployment_log`.
4. A `401` on a default `*.edgeone.run` or `*.edgeone.cool` domain means the link needs access parameters. Use the `url` / `previewUrl` returned by this MCP, which already include them, or a custom domain bound to the project.
5. For runtime errors inside a function, this MCP does not return runtime logs yet; check them in the EdgeOne Makers console.

## General Issues

| Issue | Solution |
|-------|----------|
| Function not found / 404 | Check file location matches expected route path under `cloud-functions/` |
| Env vars not available | Check them with `list_env_vars`, set them with `set_env_vars`, then deploy again — functions read variables through `context.env` |
| Change not visible after editing files | Every change needs a new `deploy` call; there is no hot reload |
| Middleware runs on static assets | Add `config.matcher` to limit middleware to specific paths |

## Edge Functions

| Issue | Solution |
|-------|----------|
| `require is not defined` | Edge Functions use ES modules — use `import` instead |
| npm package fails | Edge Functions don't support npm — move to Cloud Functions (Node.js) |
| `Response.json()` not available | Use `new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })` |
| Exceeds CPU limit | Move heavy computation to Cloud Functions (120s limit vs 200ms) |

## KV Storage

| Issue | Solution |
|-------|----------|
| KV returns `undefined` | Check that the namespace is bound to this project in the console and that the key exists |
| `ReferenceError: my_kv is not defined` | KV not enabled or namespace not bound — enable KV in the console, create namespace, and bind to project |
| Accessing `context.env.KV` returns `undefined` | KV is a **global variable**, not on `context.env` — use `my_kv.get(...)` directly |
| KV `get()` returns a Promise | Missing `await` — always `await` KV operations |
| KV not working in Cloud Functions | KV is only available in Edge Functions — use EdgeOne Makers PostgreSQL (the `makers-database` Skill) or an external database in Cloud Functions |

## Cloud Functions — Node.js

| Issue | Solution |
|-------|----------|
| Express `app.listen()` error | Remove `app.listen()` — export the app directly with `export default app` |
| WebSocket not connecting | Ensure you're using Cloud Functions (Node.js), not Edge Functions |
| `res.send()` not working | Non-framework functions return Web `Response` objects, not Express-style `res` |
| Framework routes not matching | Check entry file uses `[[default]].js` pattern and routes don't include the file-system prefix |

## Cloud Functions — Go

| Issue | Solution |
|-------|----------|
| Build fails with Go errors | Ensure `go.mod` exists in project root with correct module path |
| Handler function not found | Handler mode requires `package handler` with an exported func matching `http.HandlerFunc` signature |
| Framework routes return 404 | Check entry file name — it determines the URL prefix (e.g. `api.go` → `/api` prefix) |
| Mixed mode error | Cannot mix Handler and Framework modes — choose one per project |
| Port binding error in Framework mode | Use `r.Run(":9000")` or similar — platform maps the port automatically |

## Cloud Functions — Python

| Issue | Solution |
|-------|----------|
| Python file not registered as route | File must contain entry pattern: `class handler(BaseHTTPRequestHandler)`, `app = Flask(...)`, `app = FastAPI(...)`, or `application = get_wsgi_application()` |
| Import errors / missing dependencies | Add to `cloud-functions/requirements.txt` or project root `requirements.txt` — auto-detect may miss some packages |
| Flask route returns 404 | Framework routes don't include file-system prefix — use `@app.route('/users')` not `@app.route('/api/users')` for `api/index.py` |
| FastAPI async issues | Ensure Python 3.10 compatible async patterns — `async def` handlers work natively |
| Django not working | Use `application = get_wsgi_application()` pattern in entry file |
| `__pycache__` or `venv` causing issues | These directories are auto-excluded from build — no action needed |
