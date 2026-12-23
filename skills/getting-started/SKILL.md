---
name: getting-started
description: "EdgeOne Makers over MCP — sign in, choose a workspace, create a project, deploy and verify, without the CLI"
summary: "EdgeOne Makers MCP 入门：授权、项目、部署与环境变量"
metadata:
  priority: 7
  promptSignals:
    phrases:
      - "deploy"
      - "publish"
      - "ship"
      - "上线"
      - "发布"
      - "部署"
      - "create project"
      - "创建项目"
      - "新建项目"
      - "workspace"
      - "空间"
      - "environment variable"
      - "env var"
      - "环境变量"
      - "rollback"
      - "回滚"
      - "mcp"
      - "authorize"
      - "authorization"
      - "授权"
      - "登录"
      - "login"
      - "sign in"
    allOf: []
    anyOf: []
    noneOf: []
    minScore: 6
---
# Getting Started with the EdgeOne Makers MCP

This MCP manages EdgeOne Makers projects and deployments directly. You do not need the EdgeOne CLI, and you should not ask the user to install it: everything that needs an account, a project, or a deployment goes through the MCP tools.

## How this MCP works

- The user signs in once in the browser and chooses which workspace to authorize. The MCP keeps the credential; never ask for a token or put one into configuration or code.
- Every call names its target with a `workspaceId` and (for project tools) a `projectId`. Take them from `list_workspaces` and `list_projects`; never guess or reuse values from another conversation.
- Each result is wrapped in an envelope. `ok: false` means the call failed and `error.nextAction` tells you what to do; `warnings` lists non-fatal notes such as a link that could not be signed.
- A response with HTTP 401 means the authorization expired. Tell the user to authorize again; do not retry the same call.

## Sign in and choose a workspace

1. When the client connects, it opens a browser window. The user signs in to EdgeOne Makers and selects the workspace to authorize.
2. Call `list_workspaces` to see what this authorization covers. Each item has `workspaceId`, `name`, and, when the platform reports it, `status`.
3. If `status` is not `Normal`, or the workspace the user wants is missing, ask them to check the workspace in the EdgeOne Makers console or to authorize again with that workspace selected. Do not keep retrying.
4. Use `list_projects` with that `workspaceId` to find an existing project before creating a new one.

The China site and the international site have separate accounts. Which one applies is decided by the MCP address configured in the client; you do not choose it per call.

## Create a project

Call `create_project` with:

- `workspaceId` (required)
- `name` (1–54 characters)
- `area` (optional): `mainland`, `overseas`, or `global`. Omit it unless the user asks for a specific acceleration region.
- `platform` (optional): the client you are running in, in the form `mcp-<host>`, used only for statistics.

The result contains the new `projectId`. Creating a project does not deploy anything; call `deploy` next. Projects built from a Git repository cannot be created through this MCP — direct the user to the console for that.

## Deploy your files

Call `deploy` with:

- `workspaceId`, `projectId`
- `target`: `preview` or `production`. Use `preview` while iterating. Use `production` only after the user clearly asks to publish.
- `source`: `{ "type": "inline", "files": [{ "path": "index.html", "content": "..." }] }`
  - `path` is relative to the project root. Absolute paths, `..`, backslashes, and control characters are rejected.
  - Text files go in `content` as-is. Binary files use `"encoding": "base64"`.
  - Up to 1000 files per call, and the whole request must stay under about 6 MB.

The result contains `url`, a link that opens this deployment. For a preview it is the deployment's own address; for production it is the project's address. Keep the complete `url` exactly as returned — for some projects it includes access parameters, and the page returns 401 without them.

For a project larger than the inline limit, use `prepare_upload`, upload the zip from the client's own environment to the returned address with an HTTP `PUT`, then call `complete_upload`. If the client cannot reach public addresses or cannot perform `PUT`, fall back to `deploy` with fewer or smaller files, or direct the user to the console.

There is no local dev server in this MCP. To see a change, deploy again with `target: "preview"` and open the new `url`.

## Verify a deployment

- `list_deployments` returns the project's deployments, newest first, with `status` and a `previewUrl` that can be opened directly. For projects whose links need access parameters, an invalidated deployment has no link.
- If a deployment failed, `get_deployment_log` returns the address of the build log.
- Runtime errors inside a function are not available through this MCP; check them in the EdgeOne Makers console.

## Environment variables

- `list_env_vars` returns the variable keys of a project.
- `set_env_vars` adds or changes variables. A value cannot be empty; to remove one, use `delete_env_vars`.
- Functions read variables through `context.env` inside the function, never through `process.env` or `os.environ`.
- Variables take effect only after a new deployment: call `deploy` again after changing them.

Do not put secret values in the files you deploy, and do not repeat secret values back to the user.

## Roll back

`rollback_deployment` switches the production version back to an earlier deployment. Pass `workspaceId`, `projectId`, and the `deploymentId` of the target. Only a deployment that succeeded in production and is still valid can be used; preview deployments and invalidated ones are rejected. Confirm the result in the console afterwards.

## Limits and when to use the console

Use the EdgeOne Makers console for anything this MCP does not provide:

- Creating a project from a Git repository, or reviewing builds and runtime logs
- Creating and binding KV namespaces, and managing databases
- Custom domains and certificates
- Account, team, and workspace settings

For writing the code itself, read the matching skill: `node-functions`, `python-functions`, `go-functions`, `edge-functions`, `middleware`, `kv-storage`, and `recipes`. Search with the `search_guidance` tool, and read a full skill from `makers://skill/<name>`.
