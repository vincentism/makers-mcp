# makers-mcp

EdgeOne Makers 的 MCP 服务（OAuth 资源服务器）。它本身不签发凭据，只做三件事：

1. 用 `/.well-known/oauth-protected-resource`（RFC 9728）告诉 MCP 客户端去哪个授权服务器登录；
2. 每个请求拿客户端的 Bearer token 调授权服务器的 `/oauth/introspect`（RFC 7662）验票，不缓存；
3. 验票通过后，把同一张 token 原样带给 `pages-api /v1` 执行工具。空间范围由 token 对应的授权决定，工具参数不决定权限。

## 本地运行

```bash
npm install
export MAKERS_PUBLIC_URL=http://localhost:8787 \
       MAKERS_ISSUER=https://pages-api.edgeone.ai \
       MAKERS_API_BASE=https://pages-api.edgeone.ai/v1 \
       MAKERS_INTROSPECT_CLIENT_ID=<授权服务器分配的客户端 id> \
       MAKERS_INTROSPECT_CLIENT_SECRET=<对应密钥>
npm run dev          # http://localhost:8787/
npm test             # 单元测试（mock fetch，不依赖任何外部服务）
npm run typecheck
```

用 MCP Inspector 连 `http://localhost:8787/` 即可调试；没有 token 时它应当返回 401 并带 `WWW-Authenticate`。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `MAKERS_PUBLIC_URL` | 本服务的对外地址，同时是 OAuth `resource` 标识；带路径时（如 `https://x.com/mcp`）只有该路径接 MCP 请求 |
| `MAKERS_ISSUER` | 授权服务器 issuer，如 `https://pages-api.edgeone.ai` |
| `MAKERS_API_BASE` | `pages-api /v1` 地址 |
| `MAKERS_INTROSPECT_CLIENT_ID` / `MAKERS_INTROSPECT_CLIENT_SECRET` | 调 `/oauth/introspect` 的 HTTP Basic 凭据 |

## 工具

| 工具 | Action |
| --- | --- |
| `list_workspaces` | `DescribePagesAuthorizedZones` |
| `list_projects` | `DescribePagesProjects` |
| `create_project` | `CreatePagesProject`（直传项目） |
| `list_deployments` | `DescribePagesDeployments` |
| `get_deployment_log` | `DescribePagesDeploymentLog` |
| `deploy` | `DescribePagesCosTempToken` + COS 上传 + `CreatePagesDeployment` |
| `rollback_deployment` | `RevertPagesDeployment` |
| `get_env_vars` / `set_env_vars` / `delete_env_vars` | `DescribePagesProjectEnvs` / `ModifyPagesProjectEnvs` / `DeletePagesProjectEnvs` |

空间类工具都有可选的 `workspace_id`（映射为 body 的 `ZoneId`）：只授权一个空间时可不填，多个时必须填。

`/v1` 返回 105（token 无效）或 106（过期）时，整个 MCP 响应会被改成 HTTP 401，客户端据此刷新 token。

## 部署到 EdgeOne Makers

入口是 `cloud-functions/[[default]].ts`（根路径 catch-all，平台按 Web 标准调用 `onRequest(context)`，环境变量从 `context.env` 读）。1.7.0 起 CLI 用：

```bash
edgeone makers deploy
```

平台限制：请求体 6 MB、执行 120 秒——`deploy` 工具因此只适合直传小体积产物，大项目仍应走 CLI 或 Git 构建。
