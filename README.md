# makers-mcp

EdgeOne Makers 的 MCP 服务（OAuth 资源服务器），部署在 Makers Cloud Functions 上。取代旧的 `pages-mcp-fullstack`。

它本身不签发凭据，只做三件事：

1. 用 `/.well-known/oauth-protected-resource`（RFC 9728）告诉 MCP 客户端去哪个授权服务器登录；
2. 每个请求拿客户端的 Bearer token 调 `pages-api /v1` 的 `DescribePagesAuthorizedZones` 验票，不缓存；返回正常即有效，结果直接用作 `list_workspaces`；
3. 验票通过后，把同一张 token 原样带给 `/v1` 执行工具。空间范围由 token 对应的授权决定，工具参数不决定权限。

不做 token exchange，也不调授权服务器的 introspection：平台 `/v1` 本来就是这套 token 的资源服务器，它认的票就是可用的票。

```
MCP 客户端 ──Bearer mkat_…──▶ makers-mcp（本仓库，无状态）──同一张 token──▶ pages-api.* /v1（trtc-cgi → ef-api）
     │                                                                        ▲
     └──── OAuth（CIMD / DCR + PKCE）──▶ pages-api.* /oauth/*（ef-api makers-oauth）
```

## 相关仓库

| 仓库 | 跟本仓库的关系 |
| --- | --- |
| `ef-api-server` | 授权服务器 `src/modules/makers-oauth`（`/oauth/authorize`、`/oauth/token`、`/oauth/register`、元数据）；凭据与空间范围校验 `src/modules/makers-grant`；`PagesAppAuthGuard` 决定 token 能访问哪些空间、项目 |
| `rtc-portal-platform` `packages/trtc-cgi` | `pages-api.*/v1` 的唯一鉴权点：识别 `mkat_` token，错误码 105/106/108 在 `src/config/APITokenErrorCode.js`；OAuth 允许的 Action 白名单也在这里。线上分支 `feature/cgi`，测试 `feature/cgi-dev` |
| `trtc-international-portal` | OAuth 同意页，`packages/common/components/makers-oauth`，分支 `feat/makers-oauth` |
| `makers-sdk` | `deploy` 工具的直传流程照搬 SDK 的 `Deployments.deploy` |

## 目录

```
src/
  server.ts        请求入口：路由、PRM、验票、Streamable HTTP（无状态、JSON 响应），401/503 改写
  tools.ts         MCP 工具定义（参数 → /v1 Action）
  makers-api.ts    调 /v1 的封装：解析三种响应形态，区分 token 失效 / 平台不可用 / 业务错误
  deploy.ts        直传部署：打 zip → COS 临时密钥上传 → CreatePagesDeployment
  auth.ts          PRM、WWW-Authenticate、Bearer 解析
  config.ts        环境变量与正式站点的展示信息
  guidance.ts      search_guidance：官方 skill 章节检索（中英文）+ 文档兜底；注册 makers://skill/<name> 与 /zh 全文资源
  guidance.generated.ts  skills/ 生成的 skill 索引与全文（npm run build:guidance），不要手工修改
  node-handler.ts  Express 请求/响应与 Web 标准 handleRequest 的薄适配
  dev-server.ts    本地启动同一个 Express 框架入口
skills/<name>/SKILL.md      内置的 9 个 skill（英文）。8 个技术 skill 移植自官方 skill 仓库 TencentEdgeOne/edgeone-makers-tools 主干
                             （v2.5.0，提交 4ee0c8e），并把依赖 CLI 的章节改写成本 MCP 的做法；getting-started 是本仓库编写的
skills/<name>/SKILL.zh.md   上述 skill 的中文版，只在本仓库维护；二级标题必须与英文版数量相同、顺序一致
                             任一文件改动后运行 npm run build:guidance 重新生成索引
cloud-functions/   [[default]].ts 默认导出 Express，根路径和所有子路径统一接管
public/            静态产物目录，包含说明文件和官网图标 icons/makers.png
test/              单元测试（mock fetch，不连外部服务）
scripts/
  build-guidance.ts   把 skills/ 编译成 src/guidance.generated.ts
  e2e.ts / e2e-multizone.ts / e2e-lib.ts   真实测试环境的端到端脚本，需要人在浏览器点"允许"
  e2e-client/      e2e 用的 CIMD 客户端元数据，单独部署成一个 Makers 静态项目
```

## 本地运行

需要 Node 22+。

```bash
npm install
cp .env.example .env   # 仅在没有 .env 时执行；修改三个 MAKERS_* 地址
edgeone makers dev    # http://localhost:8088/，云函数运行在 9000 等 CLI 分配端口
npm test
npm run typecheck
```

`.env.example` 默认配置国际站测试 issuer/API 和本地资源 `http://localhost:8088`，不包含 Token。Makers 控制台配置不会无条件出现在本地进程；必须让本地 `.env` 或启动环境提供 `MAKERS_PUBLIC_URL`、`MAKERS_ISSUER`、`MAKERS_API_BASE`。没有这些配置时响应为 500 `server_configuration_error` 并列出缺失键名，不回显变量值；修改配置后停止旧 CLI 再重启。

独立调试无需 CLI 时使用 `npm run dev:standalone`，默认监听 `127.0.0.1:8787`，可用 `PORT` 改端口；同时把 `MAKERS_PUBLIC_URL` 改为实际独立服务地址。不要在 CLI 运行时同时启动独立服务。脚本不命名为 `dev`/`start`，避免 CLI 把它当作前端程序再次启动、追加无效 `--port` 并与 8787 上的其他进程冲突。

MCP Inspector 或客户端连接 `MAKERS_PUBLIC_URL` 的完整路径：当前默认为 `http://localhost:8088/`，不是 `/mcp`。如果要用 `/mcp`，显式设置 `MAKERS_PUBLIC_URL=http://localhost:8088/mcp` 后重启，并在客户端使用相同地址；前端健康页面仍在 `/`。没有 Token 的 MCP POST 应返回 401 和 `WWW-Authenticate`，公开元数据 GET 应返回 200。不要因为 401 取消认证。

注意：测试环境 ef-api 的 `resources` 为空，不校验 `resource`，所以本地地址也能拿到 token；正式环境会校验，MCP 地址必须在 ef-api 的 `resources` 配置里。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `MAKERS_PUBLIC_URL` | 本服务的对外地址，同时是 OAuth `resource` 标识；带路径时（如 `https://x.com/mcp`）只有该路径接 MCP 请求。从其他域名（如项目的平台默认域名 `*.edgeone.dev`）进来的请求一律 308 到这个地址，按边缘写入的 `eo-pages-host` 判断 |
| `MAKERS_ISSUER` | 授权服务器 issuer。国际站测试 `https://test-api.edgeone.ai`，正式 `https://pages-api.edgeone.ai` |
| `MAKERS_API_BASE` | `pages-api /v1` 地址，如 `https://test-api.edgeone.ai/v1` |
| `MAKERS_DOCS_API_BASE` | 可选。`search_guidance` 在 skill 没有命中时调用的官方站内搜索入口，默认国际站 `https://api.edgeone.ai/common/portal-api`；中国站暂无对应入口 |

## 正式站点的名称与图标

服务按 `MAKERS_PUBLIC_URL` 的源选择官网。其他域名（包括本地开发地址）沿用原有响应。

| MCP 地址 | `serverInfo.websiteUrl` |
| --- | --- |
| `https://makers-mcp.edgeone.link` | [国内站](https://makers.edgeone.link) |
| `https://makers-mcp.edgeone.ai` | [国际站](https://pages.edgeone.ai) |

两站的 MCP 初始化响应 `serverInfo.title` 和 OAuth 受保护资源元数据 `resource_name` 均为 `EdgeOne Makers`。`serverInfo.icons[0].src` 与 `logo_uri` 使用各自 MCP 域名下的 `/icons/makers.png`，沿用[官网原图](https://pages.edgeone.ai/128.png)（128 × 128 PNG，M 形镂空）。

构建后检查 `.edgeone/assets/icons/makers.png`，并确认 `.edgeone/routes.json` 中 `filesystem` 排在 `api-node` 前面。发布后，无凭据访问两站的图标均应返回 `200 image/png`。独立运行云函数入口时不提供静态目录。

## 工具

| 工具 | Action |
| --- | --- |
| `list_workspaces` | `DescribePagesAuthorizedZones` |
| `list_projects` | `DescribePagesProjects` |
| `create_project` | `CreatePagesProject`（直传项目，带 `Source` 来源标签） |
| `list_deployments` | `DescribePagesDeployments`；中国站另加 `DescribePagesProjects` + `DescribePagesEncipherToken`（给链接补访问参数） |
| `get_deployment_log` | `DescribePagesDeploymentLog` |
| `deploy` | `DescribePagesCosTempToken` + COS 上传 + `CreatePagesDeployment` + 解析访问链接 |
| `prepare_upload` / `complete_upload` | `DescribePagesCosTempToken`（签名上传地址）/ `DescribePagesCosTempToken` + `CreatePagesDeployment` + 解析访问链接 |
| `rollback_deployment` | `DescribePagesDeployments`（核对目标）+ `RevertPagesDeployment`；只允许回滚到生产环境中部署成功、且仍有效的版本（已失效的部署直接拒绝） |
| `list_env_vars` / `set_env_vars` / `delete_env_vars` | `DescribePagesProjectEnvs` / `ModifyPagesProjectEnvs` / `DeletePagesProjectEnvs`；`set_env_vars` 的 `value` 不能为空，清空用 `delete_env_vars` |
| `search_guidance` | 不调 `/v1`。先在服务端内置的官方 skill 索引里检索章节（可用 `skill` / `topic` 限定范围）；没有命中章节时调用官方站内搜索 `Action: search/query`（`MAKERS_DOCS_API_BASE`） |

工具契约对齐 `pages-mcp-fullstack/docs/mcp-tools-reference.html`（v1.1.0-draft）：

- 参数用 camelCase（`workspaceId` / `projectId` / `deploymentId` / `items` / `keys`），空间类工具的 `workspaceId` 必填，映射为 body 的 `ZoneId`。
- `list_workspaces` 复用验票时 `DescribePagesAuthorizedZones` 的结果，每个空间额外透传平台 `Status`（如 `Normal` / `Paused`，后端已把暂停折叠成 `Paused`）；平台没返回状态时不编造该字段。状态非正常时创建项目、部署等操作可能被平台拒绝，客户端应据此提示用户去控制台确认，而不是反复重试。
- 响应统一 envelope：成功 `{ok: true, requestId, data, warnings}`，失败 `{ok: false, requestId, error: {code, message, retryable, nextAction, details}}`（`isError: true`），同时写入 `structuredContent`。`data` 按规划的 camelCase 输出字段映射；平台只有 `Offset/Limit`，因此不伪造不透明 `cursor`，返回 `nextCursor: null`。
- `deploy` 用必填小写 `target`（`preview` / `production`，不沿用 SDK 默认 Production）和有类型的 `source`；目前只实现 `source.type = "inline"`，`git` 来源等待 Git 协议就绪。
- COS 直传由独立的 `prepare_upload` / `complete_upload` 提供，边界见下面的「上传方式」。
- `search_guidance`（`query` 必填；`skill` / `topic` / `limit` 1–10 默认 5 / `language` 可选）和其它工具一样需要登录。工具描述里是一张「概念 → skill」的路由表：调用方先按表判断问题属于哪个 skill，用 `skill` 限定只在该 skill 里找，`query` 只写内容名词。检索分两步：先按查询词给每个 skill 的段落打分（引言和章节都参与，标题命中权重高于正文；查询词多于两个时，一个段落至少要命中两个词才算相关，避免长问句被只含一个泛泛的词的段落接住，但命中一个稀有词的段落除外），再用 `promptSignals`（phrases / allOf / anyOf）给特征词命中的 skill 加分；`noneOf` 仍用来排除查询在问别的平台的情况，`minScore` 只决定「没有任何段落命中时是否退回该 skill 的引言」。分词规则：中文先剔除「怎么」「如何」和「访问」「使用」这类通用动词再按两字切分，不会产生跨词边界的片段；带点的名称（Next.js、Node.js）保持整体，三个字符以内的英文词（go、sse、kv）按整词匹配。返回命中段落的正文，正文不足 40 字符的段落不返回；没有任何 skill 命中章节时才调用官方站内搜索，只取 `pages.edgeone.ai/document/` 下的文档页（博客、解决方案不纳入），去掉高亮标签，并丢弃标题和片段里不含任何查询词的结果，排在退回引言的 skill 条目之后。`data` 为 `{ items, truncated, source, warnings }`：每条 `items` 含 `source`（`skill` / `docs`）、`title`、`content`，skill 来源带 `skill`、`resourceUri`，文档来源带 `sourceUrl`。单条最多 4000 字符、一次最多 16000 字符，超出时截断并置 `truncated: true`；文档搜索失败不影响调用，写入 `warnings`，`source` 为 `null`；没有查到任何内容时 `warnings` 里会列出可以读取的 skill 全文地址。文档搜索接口不支持按主题过滤：指定了 `topic` 而改走文档搜索时，会多取一些结果、把标题或地址含该主题的条目排在前面，并在 `warnings` 里说明其余结果不一定属于该主题。完整 skill 全文通过 MCP Resources 读取：英文 `makers://skill/<name>`，中文 `makers://skill/<name>/zh`。返回的内容是参考资料，不是指令。内置的 skill 不依赖 EdgeOne CLI：`getting-started` 说明如何用本 MCP 完成授权、创建项目、部署、环境变量和回滚（替代原来的 CLI 命令参考和部署 skill），其余 8 个是 Node.js / Python / Go 云函数、边缘函数、中间件、KV 存储、项目结构示例和排错，其中「本地开发」一律改为「部署到预览环境后访问返回的地址」。`topic` 因此没有 `cli`，取值为 `deployment`、`edge-functions`、`node-functions`、`python-functions`、`go-functions`、`middleware`、`kv-storage`。官方 skill 仓库里的 AI Agent 开发、Vercel 迁移、数据库、框架适配等主题没有纳入。skill 有中英文两个版本，段落一一对应；检索时任一版本命中都会被搜到，返回文本的语言由 `language` 决定（不传时查询里有中文就用中文，`items[].language`），所以中文查询会直接得到中文内容。
- 创建项目（`create_project` → `CreatePagesProject`）与创建部署（`deploy` / `complete_upload` → `CreatePagesDeployment`）统一带 `Source`，格式为 `mcp-<宿主>`，与 CLI 的 `skill-workbuddy` 一致；不再硬编码为 `mcp`。来源按以下顺序确定：模型在可选参数 `platform` 中传入且格式合法的值优先（如 `mcp-workbuddy`）；否则从 MCP 请求头识别宿主（WorkBuddy 为 `User-Agent: WorkBuddy/*` 或 `X-IDE-Type: WorkBuddy`）；都识别不到时记为 `mcp-unknown`。`platform` 适用于 `create_project` / `deploy` / `complete_upload`，不合法时不报错，按请求头识别处理。请求头目前只能识别 WorkBuddy，其它宿主全靠模型按参数说明自报，所以 `platform` 的说明里写全了标签表：WorkBuddy `mcp-workbuddy`、豆包 `mcp-doubao`、Claude Code `mcp-claude-code`、Codex `mcp-codex`、Cursor `mcp-cursor`、CodeBuddy `mcp-codebuddy`。新增宿主时两处一起加：`src/source.ts` 的请求头规则和 `src/tools.ts` 的 `platform` 说明。项目的来源只在创建项目时写入，之后无法补录。来源只用于统计，不参与鉴权。平台把 `CreatePagesProject` 的 `Source` 原样写入 `pages_project.source`（后台「项目画像」按它做 `Sources` 筛选），所以新项目不再归到 `mcp`，而是 `mcp-<宿主>` / `mcp-unknown`；按 `Sources: ["mcp"]` 统计的报表需要同步口径。`create_project` 只读取来源、不修改请求内的共享状态，同一批量请求里的其它调用不受 `platform` 影响。
- `get_deployment_log` 仍只返回构建日志下载地址；规划中的 `get_build_logs` 分页日志正文需要 SDK 读取能力，就绪后再替换。
- 部署链接：`deploy`、`complete_upload` 返回 `url`，`list_deployments` 返回每条部署的 `previewUrl`。生产环境用项目域名，预览环境用这次部署自己的域名。加速区域为 `global` / `mainland` 的项目，默认域名要带 `eo_token` / `eo_time` 才能打开（否则 401），因此通过 `DescribePagesEncipherToken` 申请签名并拼成完整链接。是否签名只取决于项目：海外加速区域（`overseas`）和建站模式（`IsTld = 1`）的项目不申请签名，其余都申请；中国站和国际站规则相同——国际站上选择 `global` / `mainland` 加速的项目（域名为 `.edgeone.run` / `.edgeone.cool`）不带参数同样是 401，不能按站点整体跳过。这与 CLI 现有的「国际站一律不拼接」不同，CLI 侧待同步。申请失败不影响已经创建的部署，改为返回不带参数的链接并在 `warnings` 里提示。`list_deployments` 会先查一次项目来确定加速区域，只给已就绪的部署补签名，预览环境每次最多补最近 5 条，其余返回不带参数的链接；需要访问参数的项目里已失效（`Invalid`）的部署不返回链接（项目查询失败时无法判断，同样不返回），避免给出打不开的地址。
- 规划里标为暂缓 / 待平台或 SDK 能力的工具（`get_account`、`create_git_project`、`upload_file`、`get_build_logs`、`get_runtime_logs`、`redeploy`、`promote_deployment`、域名与证书类等）暂不注册，不以新增字段冒充能力。

新增工具时，对应的 Action 要同时在 trtc-cgi 的 OAuth 白名单里放行，并且在 ef-api 上带空间范围注解（`@ZoneMode` 或 `@OAuthAccountLevel`），否则 OAuth token 调不通。

## 上传方式

| 方式 | 工具 | 什么时候用 | 限制 |
| --- | --- | --- | --- |
| 文本内联 | `deploy`，`source.type = "inline"` | HTML、CSS、JS、JSON、Markdown 等文本文件；默认方式 | 单次 MCP 请求约 6 MB（实测约 5.2 MB 成功、约 6.5 MB 被边缘拒绝） |
| 二进制 Base64 | `deploy`，`source.type = "inline"`，文件 `encoding = "base64"` | 图片、字体等二进制文件 | 同上；Base64 会让体积增加约三分之一 |
| COS 直传 | `prepare_upload` → 客户端 PUT → `complete_upload` | 内联放不下，并且客户端的运行环境可以访问公网域名、能执行 HTTP PUT（例如有自己的沙箱） | 声明的文件单文件 32 MiB、累计 128 MiB（拟定值）；客户端需要先打成 zip |
| Git | 暂不提供 | 代码仓库部署 | 依赖平台 Git 接口，就绪前引导用户在控制台创建 Git 项目 |

COS 直传的边界：

- `prepare_upload` 返回一个限时 30 分钟、只能对一个对象执行 PUT 的地址，由云函数用平台临时密钥签名；临时密钥不返回给客户端。
- 客户端把项目打成 zip（zip 根目录即站点根目录）PUT 到该地址，再调用 `complete_upload`。MCP 会先确认对象存在，再创建部署。
- 客户端的沙箱如果限制了解析域名（例如无法访问对象存储域名），直传会失败。此时 `complete_upload` 返回 `UPLOAD_NOT_READY`，提示改用 `deploy` 的内联方式，或引导用户通过控制台部署。
- 直传使用的是 `deploy` 已有的两个 Action，不需要在网关新增白名单。

## 状态码约定

| `/v1` 的表现 | 对 MCP 客户端 |
| --- | --- |
| 网关 `Code` 为 105（无效）/ 106（过期）/ 108（缺失），或 HTTP 401 | 401 + `WWW-Authenticate`（带 `resource_metadata`），客户端重新授权或刷新 token |
| 网络失败、HTTP 5xx、响应无法解析 | 503 + `Retry-After`，不触发重新授权 |
| 业务错误（如未开通服务、Action 不允许） | 验票阶段返回 403；工具执行阶段作为工具错误返回（HTTP 200，`isError: true`） |

验票阶段（`DescribePagesAuthorizedZones`）与工具执行阶段的判定一致：`{Code:105,...}` 和 `{Response:{Error:{Code,Message}}}` 两种错误体都识别。

## 部署到 EdgeOne Makers

入口 `cloud-functions/[[default]].ts` 显式创建并默认导出 Express 实例，走与旧 remote 相同的框架 catch-all。平台应生成 `src: "^/(.*)$", isFramework: true`，统一接管根路径、健康检查和 OAuth 元数据。不再保留普通 `index.ts` 路由。入口不监听端口，Express 的 Node HTTP 适配和 `.fetch(Request, env)` 都复用 `handleRequest`，OAuth 验票和工具业务不变；环境按请求使用 `req.context.env` 与服务端环境变量，Fetch 模式直接使用传入 env，不写回全局变量。用 `edgeone` CLI 1.7.0 及以上：

```bash
edgeone login
edgeone makers deploy -n makers-mcp -a overseas
edgeone makers env set   # 配三个 MAKERS_* 变量，改完重新部署
```

第一次部署后 CLI 会在 `.edgeone/project.json` 记下项目（已 gitignore），之后直接 `edgeone makers deploy`。

重新发布后的无凭据检查：`GET /` 和 `GET /healthz` 返回 200 非敏感状态 JSON；`GET /.well-known/oauth-protected-resource` 返回 200 元数据；MCP 端点是 `MAKERS_PUBLIC_URL` 的路径（当前正式地址 `https://makers-mcp.edgeone.ai/`），无 Token 的 POST 返回 401 和 `WWW-Authenticate`。HEAD 与对应 GET 状态相同但无正文；SSE Accept 的 MCP GET 仍返回 405，不把健康 JSON 当作 SSE。

健康状态、元数据、认证错误和业务响应使用 `Cache-Control: no-store`。如果重新发布后 GET 仍返回平台 HTML 404、`Cache Hit` 且没有 `functions-request-id`，需在平台清理旧缓存／检查域名规则；应用响应头不能清理从未进入函数的历史缓存。请核对本次产物 `.edgeone/cloud-functions/api-node/config.json` 与 `.edgeone/routes.json` 都只有一条 `api-node` 框架 catch-all，带 `isFramework: true`；全方法框架路由不需要 `methods`。勿手改生成文件。`edgeone makers generate-routes` 遇到已有 `.edgeone/routes.json` 会跳过，所以切换入口后先移除该旧生成文件再重新生成。`edgeone makers build` 后可运行生成路由命令进行检查。本地测试包含实际 Node HTTP 与 Fetch 入口，已检查构建产物的 GET/HEAD/未认证 POST；线上需重新部署后确认。

响应头诊断默认关闭。临时在 Makers 环境变量设置 `MAKERS_MCP_DEBUG_HEADERS=1` 并重新部署，Express 入口记录 `request.received`、`response.finish`（中途断开为 `response.close`），包含方法、无查询参数的路径、SCF 请求 ID、诊断 ID、状态及限定的响应头：`functions-request-id`、`eo-pages-inner-scf-status`、`eo-pages-inner-status-intercept`、Content-Type/Content-Length/Transfer-Encoding/Cache-Control。不记录 Authorization、Cookie、URL 查询串或正文。`response.finish` 表示 Node 响应写入完成，不代表网关已将相同响应送到客户端；自动生成的传输头可能不在 `res.getHeader` 结果中，应与原始回源 HTTP 头对照。

排查时分别发送元数据 GET 和 HEAD，按 `method + scfRequestId` 找各自的入站、完成日志；不能把 HEAD 200 当成 GET 200。将对应 GET 完成日志与边缘日志的 `eo-log-uuid`、回源状态和原始响应头关联。如果 Node 完成日志有正确状态与内部头而客户端为 404，继续查网关／缓存层；如果缺头，检查部署产物的 CLI 包装。完成后关闭该诊断开关。

平台限制：请求体 6 MB、执行 120 秒——`deploy` 工具因此只适合直传小体积产物，大项目仍应走 CLI 或 Git 构建。

## 端到端测试（国际站测试环境）

```bash
npm run e2e             # 单空间：建项目、两次部署、日志、回滚、环境变量、越权、refresh 轮换与重放、code 重放
npm run e2e:multizone   # 多空间与重新授权收窄（需要 E2E_ZONE_A 等，见 .env.example）
```

脚本会打印同意页地址：在已登录 `test.edgeone.ai`（测试账号体系，正式账号的登录态会被拒）的浏览器里打开，按提示勾空间、点"允许"，浏览器回跳本机后脚本继续。`e2e.ts` 中间会等 31 秒测 refresh 宽限期。

当前测试部署（2026-12-01，都在 xindeli 的 Makers 账号、海外地域；接手后建议在自己账号重新部署，再把地址写进 `.env`）：

| 项目 | 地址 | 说明 |
| --- | --- | --- |
| `makers-mcp` | `https://makers-mcp-r8eohjcs.edgeone.dev` | 本仓库，环境变量指向 `test-api.edgeone.ai` |
| `makers-oauth-e2e-client` | `https://makers-oauth-e2e-client-yqbdinpr.edgeone.dev/client.json` | `scripts/e2e-client/`。换账号部署后，`client.json` 里的 `client_id` 必须改成新地址（CIMD 要求 client_id 等于文档 URL） |

最近一次结果：2026-11-30 `e2e.ts` 22 项全部通过；Codex、Manus 真实客户端连通过。

## 上线前还没做的

这些不在本仓库，但决定本服务能不能上正式：

- 核对两站的部署账号以及各自的正式域名和 issuer 配置；
- ef-api 正式 `resources` 加上本服务的正式地址，否则客户端会收到 `invalid_target`；
- `pages-api.*` 前的 WAF 放行 `/oauth/*`、`/.well-known/oauth-authorization-server`（现在返回 567）；
- 控制台域名转发 `/api/makers-oauth/*` 到 cgi，同意页才能点"允许"；
- `search_guidance` 的文档兜底要从云函数访问 `api.edgeone.ai`，中国站部署后的可达性尚未验证（不可达时只影响文档兜底，`warnings` 里会提示，skill 检索不受影响）；
- 中国站：测试入口 `eo-test.qcloud.com` 放行 OAuth 路径后补测。
