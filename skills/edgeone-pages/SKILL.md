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

# EdgeOne Pages — Development & Deployment Guide

Build and deploy full-stack applications on **EdgeOne Pages** — Edge Functions, Cloud Functions (Node.js / Go / Python), Middleware, and one-command deployment.

## How to use this skill (for a coding agent)

1. Read the **Top-Level Decision Tree** below to determine the task category
2. Follow the **Routing** table to load the relevant reference file
3. Use the instructions and code patterns from that reference to complete the user's request

## ⛔ Critical Rules (never skip)

### Deployment Rules
1. **CLI version ≥ `1.7.0`** for all CLI execution, with actual workspace/session/link capability checks. Writing code needs no CLI installation; stop if a compatible release is unavailable.
2. **Never truncate the deploy URL** — `EDGEONE_DEPLOY_URL` includes query parameters required for access. Always output the **complete** URL.
3. **Use [references/command-reference.md](references/command-reference.md) as the only authentication/workspace flow**: agent login and neutral selection, original session/continuation after reconnect, identity JSON true/false/null; no automatic relogin on verification errors. Connector auto is not business target consent.
4. **Global switching does not change `.edgeone/project.json`**. Existing projects keep ownership; relinking/creation requires explicit workspace/name/mode and original project snapshot. `partial_success` needs verification/reconfirmation, not deployment or retry creation.
5. **Credentials stay CLI-managed or securely injected in environment**. Never read private caches, request secrets in chat or persist separate token files. Preserve local env and ask before overwriting; only use flags supported by the invoked command.

### Development Rules
6. **Choose the right runtime for the task.** Follow the Development Decision Tree — never guess.
7. **Edge Functions run on V8, NOT Node.js.** Never use Node.js built-in modules (`fs`, `path`, `crypto` from Node) or npm packages in Edge Functions.
8. **Cloud Functions support three runtimes: Node.js, Go, and Python.** Place all function files under `cloud-functions/` directory. The platform detects the language by file extension (`.js`/`.ts` → Node.js, `.go` → Go, `.py` → Python).
9. **Node.js functions return a standard Web `Response` object**, not `res.send()` — unless using Express/Koa via the `[[default]].js` pattern.
10. **Go Handler mode** requires `http.HandlerFunc` signature; **Framework mode** uses standard framework code with auto port/path adaptation.
11. **Python entry files** are identified by class/app patterns (`class handler(BaseHTTPRequestHandler)`, `app = Flask(...)`, `app = FastAPI(...)`). Other `.py` files are treated as helper modules.
12. **Middleware is for lightweight request interception only.** Never put heavy computation or database calls in middleware.
13. **Always use `edgeone pages dev` for local development.** Never run a separate dev server for functions — the CLI handles everything on port 8088.
14. **Never configure `edgeone pages dev` as the `devCommand` in `edgeone.json` or as the `dev` script in `package.json`** — this causes infinite recursion.
15. **For framework projects (Next.js, Nuxt, etc.), use the framework's own middleware** — NOT the platform `middleware.js`.

---

## Top-Level Decision Tree

```
User wants to deploy / publish / ship / go live / release?
  → Deployment                                         → read references/deploy.md

User wants to develop functions / APIs / middleware / full-stack features?
  → Continue to Development Decision Tree below
```

---

## Development Decision Tree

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

### Runtime Comparison

| Feature | Edge Functions | Cloud Functions (Node.js) | Cloud Functions (Go) | Cloud Functions (Python) | Middleware |
|---------|--------------|--------------------------|---------------------|------------------------|------------|
| **Runtime** | V8 (like CF Workers) | Node.js v20.x | Go 1.26+ | Python 3.10 | V8 (edge) |
| **npm/packages** | ❌ Not supported | ✅ Full npm ecosystem | ✅ Go modules | ✅ pip (auto-detect) | ❌ Not supported |
| **Max code size** | 5 MB | 128 MB | 128 MB | 128 MB (incl. deps) | Part of edge bundle |
| **Max request body** | 1 MB | 6 MB | 6 MB | 6 MB | N/A (passes through) |
| **Max CPU / wall time** | 200 ms CPU | 120 s wall clock | 120 s wall clock | 120 s wall clock | Lightweight only |
| **KV Storage** | ✅ Yes (global variable) | ❌ No | ❌ No | ❌ No | ❌ No |
| **WebSocket** | ❌ No | ✅ Yes | ❌ No | ❌ No | ❌ No |
| **Framework support** | — | Express, Koa | Gin, Echo, Chi, Fiber | Flask, FastAPI, Django, Sanic | — |
| **Use case** | Lightweight APIs, edge compute | Complex APIs, full-stack | High-perf APIs, compiled speed | Data science, ML, rapid prototyping | Request preprocessing |

### Cloud Functions — Language Comparison

| Feature | Node.js | Go | Python |
|---------|---------|-----|--------|
| **File extension** | `.js` / `.ts` | `.go` | `.py` |
| **Handler style** | `export function onRequest(ctx)` → `Response` | `func Handler(w, r)` (Handler) or `func main()` (Framework) | `class handler(BaseHTTPRequestHandler)` or framework app instance |
| **Framework mode** | Express/Koa via `[[default]].js` | Gin/Echo/Chi/Fiber via entry `.go` file | Flask/FastAPI/Django via entry `.py` file |
| **Dependency management** | `package.json` (npm) | `go.mod` (auto) | `requirements.txt` + auto-detect |
| **Dev modes** | Handler / Framework | Handler / Framework | Handler / WSGI / ASGI |

---

## Routing

| Task | Read |
|------|------|
| Deploy / publish / ship / release | [references/deploy.md](references/deploy.md) |
| CLI commands, env vars, token management | [references/command-reference.md](references/command-reference.md) |
| Edge Functions (lightweight APIs, V8 runtime) | [references/edge-functions.md](references/edge-functions.md) |
| KV Storage (persistent key-value storage on edge) | [references/kv-storage.md](references/kv-storage.md) |
| Cloud Functions — Node.js (npm, database, Express/Koa, WebSocket) | [references/node-functions.md](references/node-functions.md) |
| Cloud Functions — Go (Gin, Echo, Chi, Fiber, net/http) | [references/go-functions.md](references/go-functions.md) |
| Cloud Functions — Python (Flask, FastAPI, Django, Sanic, Handler) | [references/python-functions.md](references/python-functions.md) |
| Middleware (redirects, rewrites, auth guards, A/B testing) | [references/middleware.md](references/middleware.md) |
| Project structure templates and common recipes | [references/recipes.md](references/recipes.md) |
| Debugging and troubleshooting | [references/troubleshooting.md](references/troubleshooting.md) |

---

## Project Setup (Quick Start)

Initialize the project:

```bash
edgeone pages init
```

Start local development:

```bash
edgeone pages dev            # Serves everything on http://localhost:8088/
```

For cloud-backed KV or remote env, verify identity/ownership and follow [references/command-reference.md](references/command-reference.md) before linking. Pure local preview is not permission to create or associate cloud resources. Existing associations stay in their original workspace; use explicit link modes only after target/creation consent.

Pull remote env only after confirming the target and permission to overwrite local files. It is not part of login, global switching or project linking:

```bash
edgeone pages env pull
```

Access env vars in functions via `context.env.KEY` (Node.js), `os.Getenv("KEY")` (Go), or `os.environ.get("KEY")` (Python).

For detailed project structures and recipes, see [references/recipes.md](references/recipes.md).
