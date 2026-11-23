# makers-mcp

EdgeOne Makers 的 MCP 服务（OAuth 资源服务器）。它本身不签发凭据，只做三件事：

1. 用 `/.well-known/oauth-protected-resource`（RFC 9728）告诉 MCP 客户端去哪个授权服务器登录；
2. 每个请求拿客户端的 Bearer token 调 `pages-api /v1` 的 `DescribePagesAuthorizedZones` 验票，不缓存；返回正常即有效，结果直接用作 `list_workspaces`；
3. 验票通过后，把同一张 token 原样带给 `/v1` 执行工具。空间范围由 token 对应的授权决定，工具参数不决定权限。

不做 token exchange，也不调授权服务器的 introspection：平台 `/v1` 本来就是这套 token 的资源服务器，它认的票就是可用的票。

## 本地运行

```bash
npm install
export MAKERS_PUBLIC_URL=http://localhost:8787 \
       MAKERS_ISSUER=https://pages-api.edgeone.ai \
       MAKERS_API_BASE=https://pages-api.edgeone.ai/v1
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

## 状态码约定

| `/v1` 的表现 | 对 MCP 客户端 |
| --- | --- |
| 网关 `Code` 为 105（无效）/ 106（过期）/ 108（缺失），或 HTTP 401 | 401 + `WWW-Authenticate`（带 `resource_metadata`），客户端重新授权或刷新 token |
| 网络失败、HTTP 5xx、响应无法解析 | 503 + `Retry-After`，不触发重新授权 |
| 业务错误（如未开通服务、Action 不允许） | 验票阶段返回 403；工具执行阶段作为工具错误返回（HTTP 200，`isError: true`） |

验票阶段（`DescribePagesAuthorizedZones`）与工具执行阶段的判定一致：`{Code:105,...}` 和 `{Response:{Error:{Code,Message}}}` 两种错误体都识别。

## 部署到 EdgeOne Makers

入口是 `cloud-functions/[[default]].ts`（根路径 catch-all，平台按 Web 标准调用 `onRequest(context)`，环境变量从 `context.env` 读）。1.7.0 起 CLI 用：

```bash
edgeone makers deploy
```

平台限制：请求体 6 MB、执行 120 秒——`deploy` 工具因此只适合直传小体积产物，大项目仍应走 CLI 或 Git 构建。
